from __future__ import annotations

import json
import logging
import os
import re
from pathlib import Path
from typing import TYPE_CHECKING, Any

from app.config import settings
from app.models.video import QualityReport, QualitySample, VerificationCheck
from app.services.ffmpeg_service import FFmpegProcess, capabilities, run_quick
from app.services.ffprobe_service import ProbeError, describe_pix_fmt, run_ffprobe
from app.utils.file_utils import remove_path

if TYPE_CHECKING:
    from app.services.compression_service import Job

logger = logging.getLogger(__name__)

_probes: dict[str, dict[str, Any]] = {}

SAMPLE_COUNT = 3
SAMPLE_SECONDS = 8.0


def last_probe(job: "Job") -> dict[str, Any]:
    return _probes.pop(job.id, {})


def _fps(value: str | None) -> float:
    if not value or "/" not in value:
        return 0.0
    num, den = value.split("/")
    return float(num) / float(den) if float(den) else 0.0


def _decode_check(path: Path, start: float, seconds: float) -> str | None:
    cmd = [
        settings.ffmpeg_bin,
        "-hide_banner",
        "-nostdin",
        "-v",
        "error",
        "-xerror",
        "-ss",
        f"{max(start, 0):.3f}",
        "-t",
        f"{seconds:.3f}",
        "-i",
        str(path),
        "-map",
        "0:v:0",
        "-map",
        "0:a?",
        "-f",
        "null",
        "-",
    ]
    completed = run_quick(cmd, timeout=600)
    errors = completed.stderr.decode("utf-8", "replace").strip()
    if completed.returncode != 0 or errors:
        return errors.splitlines()[-1] if errors else f"code {completed.returncode}"
    return None


def verify_output(job: "Job", path: Path) -> tuple[list[VerificationCheck], bool]:
    """Checks that the encode is readable and kept the source's essentials.

    Returns the checks and whether all critical ones passed.
    """
    src = job.analysis
    checks: list[VerificationCheck] = []
    try:
        data = run_ffprobe(path)
    except ProbeError as exc:
        return [VerificationCheck(label="Fichier lisible", ok=False, detail=str(exc))], False

    streams = data.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    if video is None:
        return [VerificationCheck(label="Fichier lisible", ok=False, detail="Aucun flux vidéo dans le résultat.")], False
    audio = [s for s in streams if s.get("codec_type") == "audio"]
    checks.append(VerificationCheck(label="Fichier lisible", ok=True, detail=f"{video.get('codec_name')} · {data['format'].get('format_name')}"))

    duration = float(data.get("format", {}).get("duration") or 0)
    tolerance = max(0.5, src.duration * 0.002)
    duration_ok = abs(duration - src.duration) <= tolerance or src.duration == 0
    checks.append(
        VerificationCheck(label="Durée", ok=duration_ok, detail=f"{duration:.2f} s (source {src.duration:.2f} s)")
    )

    width, height = int(video.get("width", 0)), int(video.get("height", 0))
    res_ok = (width, height) == (src.width, src.height)
    checks.append(VerificationCheck(label="Résolution", ok=res_ok, detail=f"{width}×{height}"))

    fps = _fps(video.get("avg_frame_rate")) or _fps(video.get("r_frame_rate"))
    fps_ok = abs(fps - src.fps) < 0.02 or src.fps == 0
    checks.append(VerificationCheck(label="Images par seconde", ok=fps_ok, detail=f"{fps:.3f} i/s (source {src.fps:.3f})"))

    pix_fmt = video.get("pix_fmt", "")
    chroma, depth = describe_pix_fmt(pix_fmt)
    pix_ok = chroma == job.plan.chroma_subsampling and depth == job.plan.bit_depth
    same_as_source = chroma == src.chroma_subsampling and depth == src.bit_depth
    checks.append(
        VerificationCheck(
            label="Couleur",
            ok=pix_ok,
            detail=f"{chroma} {depth}-bit" + (" (identique à la source)" if same_as_source else f" (source {src.chroma_subsampling} {src.bit_depth}-bit)"),
        )
    )

    if src.color_transfer:
        trc = video.get("color_transfer")
        checks.append(
            VerificationCheck(
                label="HDR / transfert" if src.hdr.is_hdr else "Colorimétrie",
                ok=trc == src.color_transfer,
                detail=f"{trc or 'non signalé'} (source {src.color_transfer})",
            )
        )

    audio_ok = len(audio) == len(src.audio)
    detail = f"{len(audio)} piste(s)"
    if audio and job.config.audio == "copy":
        same = all(a.get("codec_name") == s.codec for a, s in zip(audio, src.audio))
        audio_ok = audio_ok and same
        detail += " copiée(s) à l'identique" if same else " (codec modifié)"
    checks.append(VerificationCheck(label="Audio", ok=audio_ok, detail=detail))

    job.bump(stage="Décodage de contrôle (début, milieu, fin)")
    points = [0.0, max(duration / 2 - 1, 0), max(duration - 3, 0)] if duration > 6 else [0.0]
    decode_errors = []
    for point in points:
        if job.cancelled:
            break
        error = _decode_check(path, point, min(3.0, duration or 3.0))
        if error:
            decode_errors.append(f"à {point:.0f} s : {error}")
    checks.append(
        VerificationCheck(
            label="Décodage",
            ok=not decode_errors,
            detail="Aucune erreur de décodage" if not decode_errors else "; ".join(decode_errors)[:200],
        )
    )

    _probes[job.id] = {
        "width": width,
        "height": height,
        "fps": round(fps, 3),
        "pix_fmt": pix_fmt,
        "duration": round(duration, 3),
    }

    critical = {"Fichier lisible", "Durée", "Résolution", "Images par seconde", "Décodage"}
    critical_ok = all(c.ok for c in checks if c.label in critical)
    return checks, critical_ok


def _segments(duration: float, mode: str) -> list[tuple[float, float]]:
    if mode == "full" or duration <= SAMPLE_SECONDS * SAMPLE_COUNT * 1.5:
        return [(0.0, duration)]
    return [
        (max(min(duration * fraction - SAMPLE_SECONDS / 2, duration - SAMPLE_SECONDS), 0.0), SAMPLE_SECONDS)
        for fraction in (0.15, 0.5, 0.85)
    ]


def _verdict(vmaf_mean: float | None, vmaf_min: float | None, ssim: float | None) -> tuple[str, str]:
    if vmaf_mean is None:
        if ssim is None:
            return "Mesure indisponible", "fair"
        if ssim >= 0.98:
            return "SSIM très élevé : structure de l'image très bien préservée.", "good"
        return "SSIM en retrait : contrôlez visuellement les zones détaillées.", "fair"
    low = vmaf_min if vmaf_min is not None else vmaf_mean
    if vmaf_mean >= 95 and low >= 90:
        return "Différence visuelle très improbable sur les segments mesurés.", "excellent"
    if vmaf_mean >= 93:
        return "Différences difficilement perceptibles en lecture normale.", "good"
    if vmaf_mean >= 88:
        return "Différences possibles sur les détails fins et les aplats sombres.", "fair"
    return "Perte de qualité probablement visible : choisissez un profil plus qualitatif.", "poor"


def _extract_frame(source: Path, at: float, target: Path) -> None:
    cmd = [
        settings.ffmpeg_bin,
        "-hide_banner",
        "-nostdin",
        "-v",
        "error",
        "-y",
        "-ss",
        f"{at:.3f}",
        "-i",
        str(source),
        "-map",
        "0:v:0",
        "-frames:v",
        "1",
        "-pix_fmt",
        "rgb24",
        "-compression_level",
        "3",
        str(target),
    ]
    completed = run_quick(cmd, timeout=180)
    if completed.returncode != 0:
        logger.warning("Capture impossible à %.2f s : %s", at, completed.stderr.decode("utf-8", "replace")[-200:])


def measure_quality(job: "Job", path: Path) -> QualityReport:
    mode = job.config.quality_check
    src = job.analysis
    segments = _segments(src.duration, mode)
    report = QualityReport(mode=mode)
    job.frames_dir.mkdir(parents=True, exist_ok=True)

    vmaf_values: list[float] = []
    vmaf_mins: list[float] = []
    ssim_values: list[float] = []
    weights: list[float] = []
    fmt = "yuv420p10le" if src.bit_depth > 8 else "yuv420p"
    model = "vmaf_4k_v0.6.1" if src.height >= 2160 else "vmaf_v0.6.1"

    for index, (start, seconds) in enumerate(segments):
        if job.cancelled:
            break
        frame_time = start + seconds / 2
        sample = QualitySample(
            start=round(start, 3),
            duration=round(seconds, 3),
            frame_time=round(frame_time, 3),
            frame_index=index,
        )

        if mode != "off" and (capabilities.has_vmaf or capabilities.has_ssim):
            job.bump(stage=f"Mesure de qualité VMAF / SSIM — segment {index + 1}/{len(segments)}")
            log_name = f"{job.id}_vmaf_{index}.json"
            log_path = settings.processing_dir / log_name
            if capabilities.has_vmaf:
                metric = (
                    f"[d][r]libvmaf=model='version={model}':feature='name=float_ssim':"
                    f"log_fmt=json:log_path={log_name}:n_threads={os.cpu_count() or 4}"
                )
            else:
                metric = "[d][r]ssim"
            graph = (
                f"[0:v]setpts=PTS-STARTPTS,format={fmt}[d];"
                f"[1:v]setpts=PTS-STARTPTS,format={fmt}[r];{metric}"
            )
            cmd = [
                settings.ffmpeg_bin,
                "-hide_banner",
                "-nostdin",
                "-v",
                "error" if capabilities.has_vmaf else "info",
                "-nostats",
                "-progress",
                "pipe:1",
                "-ss",
                f"{start:.3f}",
                "-t",
                f"{seconds:.3f}",
                "-i",
                str(path),
                "-ss",
                f"{start:.3f}",
                "-t",
                f"{seconds:.3f}",
                "-i",
                str(job.input_path),
                "-lavfi",
                graph,
                "-f",
                "null",
                "-",
            ]
            process = FFmpegProcess(cmd, cwd=settings.processing_dir)
            process.start()
            job.attach(process)
            shown = 0.0
            for update in process.progress():
                if seconds:
                    pct = min(update.out_time / seconds * 100, 100)
                    if pct < shown + 1:
                        continue
                    shown = pct
                    job.bump(stage=f"Mesure de qualité VMAF / SSIM — segment {index + 1}/{len(segments)} · {pct:.0f} %")
            code = process.wait()
            job.attach(None)
            if job.cancelled:
                break
            if code != 0:
                report.error = f"Mesure interrompue : {process.error_message()}"
            elif capabilities.has_vmaf and log_path.exists():
                pooled = json.loads(log_path.read_text(encoding="utf-8")).get("pooled_metrics", {})
                vmaf = pooled.get("vmaf", {})
                ssim = pooled.get("float_ssim", {})
                if "mean" in vmaf:
                    sample.vmaf = round(vmaf["mean"], 2)
                    vmaf_values.append(vmaf["mean"])
                    vmaf_mins.append(vmaf.get("min", vmaf["mean"]))
                if "mean" in ssim:
                    sample.ssim = round(ssim["mean"], 5)
                    ssim_values.append(ssim["mean"])
                weights.append(seconds)
            else:
                match = re.search(r"All:([0-9.]+)", " ".join(process.stderr_tail))
                if match:
                    sample.ssim = round(float(match.group(1)), 5)
                    ssim_values.append(float(match.group(1)))
                    weights.append(seconds)
            remove_path(log_path)
            report.measured_seconds += seconds

        job.bump(stage=f"Captures de comparaison visuelle — {index + 1}/{len(segments)}")
        _extract_frame(job.input_path, frame_time, job.frames_dir / f"original_{index}.png")
        _extract_frame(path, frame_time, job.frames_dir / f"compressed_{index}.png")
        report.samples.append(sample)

    def weighted(values: list[float]) -> float | None:
        if not values:
            return None
        w = weights[: len(values)] if len(weights) >= len(values) else [1.0] * len(values)
        return sum(v * k for v, k in zip(values, w)) / sum(w)

    vmaf_mean = weighted(vmaf_values)
    ssim_mean = weighted(ssim_values)
    report.vmaf_mean = round(vmaf_mean, 2) if vmaf_mean is not None else None
    report.vmaf_min = round(min(vmaf_mins), 2) if vmaf_mins else None
    report.ssim_mean = round(ssim_mean, 5) if ssim_mean is not None else None
    report.measured_seconds = round(report.measured_seconds, 1)
    if mode == "off":
        report.verdict, report.verdict_level = "Mesure objective désactivée : seule la comparaison visuelle est disponible.", None
    else:
        report.verdict, report.verdict_level = _verdict(report.vmaf_mean, report.vmaf_min, report.ssim_mean)  # type: ignore[assignment]
    return report
