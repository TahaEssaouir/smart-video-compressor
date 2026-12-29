from __future__ import annotations

import logging
import os
import shlex
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

from app.config import settings
from app.models.video import (
    AnalyzeResponse,
    Codec,
    CompressionPlan,
    CompressionResult,
    CompressionSettings,
    JobSnapshot,
    JobStatus,
    ProfileId,
    ProfileRecommendation,
    VideoAnalysis,
)
from app.services import quality_service
from app.services.ffmpeg_service import (
    SOFTWARE_ENCODERS,
    FFmpegError,
    FFmpegProcess,
    capabilities,
    wait_until_ready,
)
from app.services.storage_service import new_id, registry
from app.utils.file_utils import file_size, free_space, remove_path, safe_stem

logger = logging.getLogger(__name__)

# ---------- Profiles ----------

PROFILE_LABELS: dict[ProfileId, tuple[str, str]] = {
    "quality": ("Quality First", "Priorité absolue à la fidélité visuelle. Le fichier reste plus lourd."),
    "balanced": ("Balanced", "Le meilleur compromis entre fidélité et taille pour un podcast."),
    "maximum": ("Maximum Compression", "Réduction maximale, réglages adaptés à la source."),
}

SOFTWARE_CRF: dict[Codec, dict[ProfileId, int]] = {
    "hevc": {"quality": 18, "balanced": 21, "maximum": 24},
    "av1": {"quality": 24, "balanced": 30, "maximum": 35},
    "h264": {"quality": 16, "balanced": 19, "maximum": 22},
}
HARDWARE_QUALITY: dict[ProfileId, int] = {"quality": 20, "balanced": 23, "maximum": 26}
DEFAULT_SPEED: dict[ProfileId, str] = {"quality": "slow", "balanced": "medium", "maximum": "slow"}

SOFTWARE_PRESETS: dict[Codec, dict[str, str]] = {
    "hevc": {"slow": "slow", "medium": "medium", "fast": "fast"},
    "h264": {"slow": "slow", "medium": "medium", "fast": "fast"},
    "av1": {"slow": "4", "medium": "6", "fast": "8"},
}

CODEC_LABELS: dict[Codec, str] = {"hevc": "H.265 / HEVC", "av1": "AV1", "h264": "H.264 / AVC"}
MP4_AUDIO = {"aac", "mp3", "ac3", "eac3", "opus", "alac", "flac"}


def _adaptive_crf(codec: Codec, profile: ProfileId, analysis: VideoAnalysis) -> int:
    crf = SOFTWARE_CRF[codec][profile]
    if analysis.height >= 2160 and profile != "quality":
        crf += 1  # Finer pixel pitch hides slightly coarser quantisation at 4K.
    if analysis.height <= 720:
        crf -= 1
    if analysis.bits_per_pixel is not None and analysis.bits_per_pixel < 0.08:
        crf -= 2  # Avoid stacking generation loss on an already compressed source.
    return max(crf, 0)


def recommend(video_id: str, analysis: VideoAnalysis) -> AnalyzeResponse:
    wait_until_ready()
    svt_ok = capabilities.software.get("av1", False)
    max_codec: Codec = "av1" if svt_ok and analysis.chroma_subsampling == "4:2:0" else "hevc"

    profiles: list[ProfileRecommendation] = []
    for profile_id in ("quality", "balanced", "maximum"):
        codec: Codec = max_codec if profile_id == "maximum" else "hevc"
        label, description = PROFILE_LABELS[profile_id]  # type: ignore[index]
        profiles.append(
            ProfileRecommendation(
                id=profile_id,  # type: ignore[arg-type]
                label=label,
                description=description,
                codec=codec,
                crf=_adaptive_crf(codec, profile_id, analysis),  # type: ignore[arg-type]
                speed=DEFAULT_SPEED[profile_id],  # type: ignore[arg-type]
            )
        )

    bpp = analysis.bits_per_pixel
    if bpp is not None and bpp < 0.08:
        recommended: ProfileId = "quality"
        reason = "La source est déjà très compressée : seul un réglage prudent évite une perte visible."
    elif analysis.hdr.is_hdr or (analysis.bit_depth >= 10 and analysis.chroma_subsampling == "4:2:2"):
        recommended = "balanced"
        reason = (
            f"Source {analysis.bit_depth}-bit {analysis.chroma_subsampling}"
            + (f" {analysis.hdr.kind}" if analysis.hdr.kind else "")
            + " : HEVC conserve la profondeur de couleur et le sous-échantillonnage d'origine."
        )
    else:
        recommended = "balanced"
        reason = "Pour une vidéo de podcast (plans fixes, peu de mouvement), Balanced réduit fortement la taille sans perte visible attendue."
    if bpp is not None and bpp > 0.5:
        reason += f" Le débit source est très élevé ({bpp:.2f} bit/pixel) : le gain attendu est important."

    return AnalyzeResponse(
        video_id=video_id,
        analysis=analysis,
        profiles=profiles,
        recommended_profile=recommended,
        recommendation_reason=reason,
    )


# ---------- Plan ----------


def _pix_fmt(chroma: str, depth: int) -> str:
    layout = {"4:2:0": "420", "4:2:2": "422", "4:4:4": "444"}.get(chroma, "420")
    return f"yuv{layout}p" if depth <= 8 else f"yuv{layout}p{depth}le"


def _choose_pixel_format(
    codec: Codec, analysis: VideoAnalysis, mode: str, hardware: bool, hw_10bit: bool, warnings: list[str]
) -> tuple[str, str, int]:
    src_chroma = analysis.chroma_subsampling
    chroma = src_chroma if src_chroma in {"4:2:0", "4:2:2", "4:4:4"} else "4:2:0"
    if src_chroma.startswith("4:4:4 (RGB)"):
        chroma = "4:4:4"
    depth = analysis.bit_depth if analysis.bit_depth in (8, 10, 12) else (12 if analysis.bit_depth > 12 else 10)

    if mode == "compat":
        chroma = "4:2:0"
        depth = 8 if codec == "h264" else min(depth, 10)

    if hardware:
        if chroma != "4:2:0":
            warnings.append(f"L'encodeur matériel n'accepte que le 4:2:0 : conversion depuis {src_chroma}.")
            chroma = "4:2:0"
        if depth > 8 and not hw_10bit:
            warnings.append("L'encodeur matériel ne gère pas le 10-bit : réduction à 8-bit (risque de banding).")
            depth = 8
        depth = min(depth, 10)
        return ("p010le" if depth == 10 else "nv12"), chroma, depth

    if codec == "av1":
        if chroma != "4:2:0":
            warnings.append(f"SVT-AV1 n'encode qu'en 4:2:0 : conversion depuis {src_chroma}.")
            chroma = "4:2:0"
        if depth > 10:
            warnings.append("SVT-AV1 est limité à 10-bit.")
            depth = 10
    elif codec == "h264" and depth > 10:
        warnings.append("x264 est limité à 10-bit.")
        depth = 10

    if mode == "preserve" and (chroma != src_chroma or depth != analysis.bit_depth) and not warnings:
        warnings.append(f"Format de pixel adapté : {src_chroma} {analysis.bit_depth}-bit → {chroma} {depth}-bit.")
    if mode == "compat" and (chroma != src_chroma or depth != analysis.bit_depth):
        warnings.append(
            f"Mode compatibilité : {src_chroma} {analysis.bit_depth}-bit → {chroma} {depth}-bit "
            "(perte d'information chromatique assumée)."
        )
    return _pix_fmt(chroma, depth), chroma, depth


def _container(codec: Codec, analysis: VideoAnalysis, audio_mode: str) -> str:
    if audio_mode == "aac" or all(a.codec in MP4_AUDIO for a in analysis.audio):
        return "mp4"
    return "mkv" if codec == "av1" else "mov"


def _audio_args(analysis: VideoAnalysis, audio_mode: str) -> tuple[list[str], str]:
    if not analysis.audio:
        return ["-an"], "Aucune piste audio"
    if audio_mode == "copy":
        codecs = ", ".join(sorted({a.codec for a in analysis.audio}))
        return ["-c:a", "copy"], f"{len(analysis.audio)} piste(s) copiée(s) sans réencodage ({codecs})"
    args = ["-c:a", "aac"]
    for i, stream in enumerate(analysis.audio):
        channels = stream.channels or 2
        bitrate = 192 if channels == 1 else 320 if channels == 2 else min(64 * channels + 128, 640)
        args += [f"-b:a:{i}", f"{bitrate}k"]
    return args, f"{len(analysis.audio)} piste(s) en AAC haut débit (192–320 kb/s par piste stéréo/mono)"


def _hardware_video_args(encoder: str, preset_speed: str, q: int) -> list[str]:
    if encoder.endswith("_nvenc"):
        preset = {"slow": "p7", "medium": "p5", "fast": "p3"}[preset_speed]
        return ["-c:v", encoder, "-preset", preset, "-tune", "hq", "-rc", "vbr", "-cq", str(q), "-b:v", "0"]
    if encoder.endswith("_qsv"):
        preset = {"slow": "veryslow", "medium": "medium", "fast": "faster"}[preset_speed]
        return ["-c:v", encoder, "-preset", preset, "-global_quality", str(q)]
    quality = {"slow": "quality", "medium": "balanced", "fast": "speed"}[preset_speed]
    args = ["-c:v", encoder, "-quality", quality, "-rc", "cqp", "-qp_i", str(q), "-qp_p", str(q)]
    if encoder.startswith("h264"):
        args += ["-qp_b", str(q)]
    return args


def build_plan(analysis: VideoAnalysis, config: CompressionSettings, input_path: Path, output_path: Path) -> CompressionPlan:
    wait_until_ready()
    profile = config.profile
    default_codec: Codec = "hevc"
    if profile == "maximum" and capabilities.software.get("av1") and analysis.chroma_subsampling == "4:2:0":
        default_codec = "av1"
    codec: Codec = config.codec or default_codec
    speed = config.speed or DEFAULT_SPEED[profile]
    warnings: list[str] = []

    hw = None
    if config.encoder == "hardware":
        hw = capabilities.hardware_for(codec, ten_bit=analysis.bit_depth > 8) or capabilities.hardware_for(
            codec, ten_bit=False
        )
        if hw is None:
            warnings.append(f"Aucun encodeur matériel {CODEC_LABELS[codec]} disponible : encodage logiciel utilisé.")

    pix_fmt, chroma, depth = _choose_pixel_format(
        codec, analysis, config.pixel_format, hardware=hw is not None, hw_10bit=bool(hw and hw.supports_10bit), warnings=warnings
    )
    container = _container(codec, analysis, config.audio)
    output_path = output_path.with_suffix(f".{container}")

    if hw:
        q = config.crf if config.crf is not None else HARDWARE_QUALITY[profile]
        video_args = _hardware_video_args(hw.name, speed, q)
        encoder_name = hw.name
        encoder_label = f"{hw.vendor} ({hw.name})"
        rate_label = f"Qualité constante {q} (matériel)"
        preset = speed
        warnings.append(
            "L'encodage matériel est bien plus rapide mais, à taille égale, moins efficace que x265 : "
            "vérifiez le score de qualité."
        )
    else:
        encoder_name = SOFTWARE_ENCODERS[codec]
        if not capabilities.software.get(codec, False):
            raise FFmpegError(f"L'encodeur {encoder_name} n'est pas disponible dans cette installation FFmpeg.")
        q = config.crf if config.crf is not None else _adaptive_crf(codec, profile, analysis)
        preset = SOFTWARE_PRESETS[codec][speed]
        encoder_label = {"hevc": "x265 (logiciel)", "av1": "SVT-AV1 (logiciel)", "h264": "x264 (logiciel)"}[codec]
        rate_label = f"CRF {q}"
        video_args = ["-c:v", encoder_name, "-preset", preset, "-crf", str(q)]
        if codec == "hevc":
            x265_params = ["log-level=error", "aq-mode=3"]
            if profile == "quality":
                x265_params.append("no-sao=1")
            if analysis.hdr.kind == "PQ":
                x265_params += ["hdr10=1", "hdr10-opt=1"]
            video_args += ["-x265-params", ":".join(x265_params)]
        elif codec == "h264":
            video_args += ["-aq-mode", "3"]

    video_args += ["-pix_fmt", pix_fmt]
    if codec == "hevc" and container in {"mp4", "mov"}:
        video_args += ["-tag:v", "hvc1"]

    color_args: list[str] = []
    for flag, value in (
        ("-color_primaries", analysis.color_primaries),
        ("-color_trc", analysis.color_transfer),
        ("-colorspace", analysis.color_space),
        ("-color_range", analysis.color_range),
    ):
        if value:
            color_args += [flag, value]

    audio_args, audio_summary = _audio_args(analysis, config.audio)

    command = [
        "ffmpeg",
        "-hide_banner",
        "-nostdin",
        "-y",
        "-v",
        "error",
        "-nostats",
        "-progress",
        "pipe:1",
        "-stats_period",
        "0.5",
        "-i",
        str(input_path),
        "-map",
        "0:v:0",
        "-map",
        "0:a?",
        "-map_metadata",
        "0",
        "-fps_mode",
        "passthrough",
        *video_args,
        *color_args,
        *audio_args,
        "-max_muxing_queue_size",
        "4096",
        str(output_path),
    ]
    command[0] = settings.ffmpeg_bin

    preserves = [
        f"Résolution {analysis.width}×{analysis.height}",
        f"{analysis.fps:g} images/s",
    ]
    if chroma == analysis.chroma_subsampling and depth == analysis.bit_depth:
        preserves.append(f"{chroma} {depth}-bit")
    if analysis.hdr.is_hdr:
        preserves.append(f"HDR {analysis.hdr.kind}")
    elif analysis.color_primaries:
        preserves.append(f"Colorimétrie {analysis.color_primaries}")
    if config.audio == "copy" and analysis.audio:
        preserves.append("Audio d'origine (bit à bit)")

    if analysis.hdr.kind == "PQ" and codec == "h264":
        warnings.append("H.264 en HDR PQ est rarement lu correctement : préférez HEVC ou AV1.")
    if codec == "h264" and config.pixel_format == "preserve" and (depth > 8 or chroma != "4:2:0"):
        warnings.append(
            f"H.264 {chroma} {depth}-bit est peu compatible : activez « Compatibilité maximale » si c'est l'objectif."
        )
    if config.crf is not None and not hw:
        warnings.append(f"CRF manuel ({config.crf}) : la recommandation adaptative est remplacée.")

    return CompressionPlan(
        codec=codec,
        encoder=encoder_name,
        encoder_label=encoder_label,
        hardware=hw is not None,
        crf=q,
        rate_control_label=rate_label,
        preset=preset,
        pix_fmt=pix_fmt,
        bit_depth=depth,
        chroma_subsampling=chroma,
        container=container,
        audio_summary=audio_summary,
        preserves=preserves,
        warnings=warnings,
        command=command,
    )


def command_preview(plan: CompressionPlan) -> str:
    return " ".join(shlex.quote(part) for part in plan.command)


# ---------- Jobs ----------

class _FifoSlots:
    """Caps concurrent encodes and serves waiting jobs in arrival order."""

    def __init__(self, capacity: int) -> None:
        self._free = capacity
        self._waiting: list[str] = []
        self._cond = threading.Condition()

    def enqueue(self, job_id: str) -> None:
        with self._cond:
            self._waiting.append(job_id)

    def acquire(self, job_id: str, timeout: float) -> bool:
        with self._cond:
            if self._cond.wait_for(lambda: self._free > 0 and self._waiting[0] == job_id, timeout):
                self._waiting.pop(0)
                self._free -= 1
                self._cond.notify_all()
                return True
            return False

    def abandon(self, job_id: str) -> None:
        with self._cond:
            if job_id in self._waiting:
                self._waiting.remove(job_id)
                self._cond.notify_all()

    def release(self) -> None:
        with self._cond:
            self._free += 1
            self._cond.notify_all()


_slots = _FifoSlots(max(settings.max_concurrent_jobs, 1))
_start_lock = threading.Lock()


@dataclass
class Job:
    id: str
    video_id: str
    config: CompressionSettings
    plan: CompressionPlan
    analysis: VideoAnalysis
    input_path: Path
    output_path: Path
    download_name: str
    status: JobStatus = "queued"
    stage: str = "En file d'attente"
    progress: float = 0.0
    out_time: float = 0.0
    speed: Optional[float] = None
    encode_fps: Optional[float] = None
    current_size: int = 0
    created_at: float = field(default_factory=time.time)
    started_at: Optional[float] = None
    encode_seconds: float = 0.0
    finished_at: Optional[float] = None
    last_activity: float = field(default_factory=time.time)
    result: Optional[CompressionResult] = None
    error: Optional[str] = None
    export_path: Optional[Path] = None
    export_expires_at: Optional[float] = None
    version: int = 0
    _process: Optional[FFmpegProcess] = None
    _cancel: threading.Event = field(default_factory=threading.Event)
    _done: threading.Event = field(default_factory=threading.Event)

    @property
    def frames_dir(self) -> Path:
        return settings.processing_dir / f"{self.id}_frames"

    @property
    def is_active(self) -> bool:
        return self.status in ("queued", "encoding", "verifying")

    @property
    def cancelled(self) -> bool:
        return self._cancel.is_set()

    def bump(self, **changes: object) -> None:
        for key, value in changes.items():
            setattr(self, key, value)
        self.version += 1
        self.last_activity = time.time()

    def attach(self, process: Optional[FFmpegProcess]) -> None:
        self._process = process
        if process and self._cancel.is_set():
            process.kill()

    def cancel(self) -> bool:
        if not self.is_active:
            return False
        self._cancel.set()
        if self._process:
            self._process.kill()
        return True

    def wait_finished(self, timeout: float) -> None:
        self._done.wait(timeout)

    def discard_export(self) -> None:
        remove_path(self.export_path)
        if self.result:
            self.result.expires_in = 0
        self.export_path = None
        self.export_expires_at = None
        self.version += 1

    def discard_files(self) -> None:
        remove_path(self.output_path)
        remove_path(self.frames_dir)
        remove_path(self.export_path)
        for leftover in settings.processing_dir.glob(f"{self.id}*"):
            remove_path(leftover)

    def queue_position(self) -> Optional[int]:
        if self.status != "queued":
            return None
        ahead = [j for j in registry.jobs.values() if j.is_active and j.created_at < self.created_at]
        return len(ahead) + 1

    def snapshot(self) -> JobSnapshot:
        now = self.finished_at or time.time()
        elapsed = now - self.started_at if self.started_at else 0.0
        eta = None
        if self.status == "encoding" and self.speed and self.speed > 0 and self.analysis.duration:
            eta = max(self.analysis.duration - self.out_time, 0) / self.speed
        result = self.result
        if result and self.export_expires_at:
            result.expires_in = max(int(self.export_expires_at - time.time()), 0)
        return JobSnapshot(
            id=self.id,
            video_id=self.video_id,
            status=self.status,
            stage=self.stage,
            progress=round(self.progress, 2),
            elapsed=round(elapsed, 1),
            eta=round(eta, 1) if eta is not None else None,
            speed=self.speed,
            encode_fps=self.encode_fps,
            out_time=round(self.out_time, 3),
            duration=self.analysis.duration,
            current_size=self.current_size,
            queue_position=self.queue_position(),
            plan=self.plan,
            result=result,
            error=self.error,
        )

    # ----- worker -----

    def run(self) -> None:
        try:
            if not self._wait_for_slot():
                self._finish_cancelled()
                return
            try:
                self._encode_and_verify()
            finally:
                _slots.release()
        except Exception as exc:  # noqa: BLE001 - surfaced to the user, never swallowed silently
            logger.exception("Tâche %s en échec", self.id)
            remove_path(self.output_path)
            self.bump(status="failed", stage="Échec", error=str(exc) or exc.__class__.__name__, finished_at=time.time())
        finally:
            self._done.set()

    def _wait_for_slot(self) -> bool:
        while not self._cancel.is_set():
            if _slots.acquire(self.id, timeout=0.5):
                if self._cancel.is_set():
                    _slots.release()
                    return False
                return True
            self.version += 1  # queue position may have changed
        _slots.abandon(self.id)
        return False

    def _finish_cancelled(self) -> None:
        remove_path(self.output_path)
        remove_path(self.frames_dir)
        self.bump(status="cancelled", stage="Annulée", finished_at=time.time())

    def _check_disk(self, required: int) -> None:
        available = free_space(settings.processing_dir)
        if available < required:
            raise FFmpegError(
                f"Espace disque insuffisant : {available / 1024**3:.1f} Go libres, "
                f"{required / 1024**3:.1f} Go nécessaires au minimum."
            )

    def _encode_and_verify(self) -> None:
        self.bump(status="encoding", stage=f"Encodage {CODEC_LABELS[self.plan.codec]} ({self.plan.encoder})", started_at=time.time())
        self._check_disk(int(self.analysis.size * 0.25) + settings.disk_safety_margin)

        settings.processing_dir.mkdir(parents=True, exist_ok=True)
        process = FFmpegProcess(self.plan.command)
        process.start()
        self.attach(process)

        duration = self.analysis.duration or 0
        last_disk_check = 0.0
        disk_error: Optional[str] = None
        for update in process.progress():
            progress = min(update.out_time / duration * 100, 99.9) if duration else 0.0
            # FFmpeg's own fps counter is skewed by encoder lookahead at start-up.
            encode_fps = update.speed * self.analysis.fps if update.speed and self.analysis.fps else update.encode_fps
            self.bump(
                out_time=update.out_time,
                progress=progress,
                speed=update.speed,
                encode_fps=round(encode_fps, 2) if encode_fps else None,
                current_size=update.total_size or file_size(self.output_path),
            )
            if time.time() - last_disk_check > 5:
                last_disk_check = time.time()
                if free_space(settings.processing_dir) < settings.disk_safety_margin:
                    disk_error = "Espace disque presque épuisé : encodage interrompu pour protéger le système."
                    process.kill()
        code = process.wait()
        self.attach(None)
        self.encode_seconds = time.time() - (self.started_at or time.time())

        if self._cancel.is_set():
            self._finish_cancelled()
            return
        if disk_error:
            raise FFmpegError(disk_error)
        if code != 0:
            raise FFmpegError(f"L'encodage a échoué (code {code}) : {process.error_message()}")

        verify_started = time.time()
        self.bump(status="verifying", stage="Vérification de la lisibilité", progress=100.0, speed=None, encode_fps=None)
        checks, critical_ok = quality_service.verify_output(self, self.output_path)
        if self._cancel.is_set():
            self._finish_cancelled()
            return
        if not critical_ok:
            failed = "; ".join(f"{c.label} : {c.detail}" for c in checks if not c.ok)
            raise FFmpegError(f"La vidéo produite n'a pas passé la vérification ({failed}). L'original est conservé.")

        quality = quality_service.measure_quality(self, self.output_path)
        if self._cancel.is_set():
            self._finish_cancelled()
            return

        settings.exports_dir.mkdir(parents=True, exist_ok=True)
        export_path = settings.exports_dir / f"{self.id}{self.output_path.suffix}"
        os.replace(self.output_path, export_path)  # same volume: rename, no copy

        final_size = file_size(export_path)
        original = self.analysis.size
        out_probe = quality_service.last_probe(self)
        result = CompressionResult(
            original_size=original,
            final_size=final_size,
            saved_bytes=max(original - final_size, 0),
            reduction_percent=round((1 - final_size / original) * 100, 2) if original else 0.0,
            codec=CODEC_LABELS[self.plan.codec],
            encoder_label=self.plan.encoder_label,
            width=out_probe.get("width", self.analysis.width),
            height=out_probe.get("height", self.analysis.height),
            fps=out_probe.get("fps", self.analysis.fps),
            pix_fmt=out_probe.get("pix_fmt", self.plan.pix_fmt),
            duration=out_probe.get("duration", self.analysis.duration),
            container=self.plan.container.upper(),
            encode_seconds=round(self.encode_seconds, 1),
            verify_seconds=round(time.time() - verify_started, 1),
            checks=checks,
            quality=quality,
            download_name=self.download_name,
        )
        self.bump(
            export_path=export_path,
            result=result,
            status="completed",
            stage="Terminé",
            finished_at=time.time(),
        )
        logger.info("Tâche %s terminée : %s → %s octets", self.id, original, final_size)


def start_job(config: CompressionSettings) -> Job:
    with _start_lock:
        return _start_job(config)


def _start_job(config: CompressionSettings) -> Job:
    session = registry.get_video(config.video_id)
    if session is None or session.status != "ready" or session.analysis is None:
        raise LookupError("Vidéo introuvable ou import incomplet.")
    existing = registry.jobs_for(session.id)
    if any(j.is_active for j in existing):
        raise RuntimeError("Une compression est déjà en cours pour cette vidéo.")
    for previous in existing:
        registry.remove_job(previous.id)  # one export per video keeps disk usage bounded

    job_id = new_id()
    output_path = settings.processing_dir / job_id
    plan = build_plan(session.analysis.analysis, config, session.path, output_path)
    output_path = output_path.with_suffix(f".{plan.container}")
    download_name = f"{safe_stem(session.filename)}_{plan.codec}_{config.profile}.{plan.container}"

    job = Job(
        id=job_id,
        video_id=session.id,
        config=config,
        plan=plan,
        analysis=session.analysis.analysis,
        input_path=session.path,
        output_path=output_path,
        download_name=download_name,
    )
    registry.add_job(job)
    _slots.enqueue(job.id)
    session.touch()
    threading.Thread(target=job.run, name=f"job-{job_id}", daemon=True).start()
    return job
