from __future__ import annotations

import json
import re
import subprocess
from fractions import Fraction
from pathlib import Path
from typing import Any, Optional

from app.config import settings
from app.models.video import AudioStreamInfo, CanonInfo, HdrInfo, VideoAnalysis


class ProbeError(Exception):
    pass


def run_ffprobe(path: Path, extra_args: Optional[list[str]] = None, timeout: int = 120) -> dict[str, Any]:
    cmd = [
        settings.ffprobe_bin,
        "-v",
        "error",
        "-print_format",
        "json",
        *(extra_args or ["-show_format", "-show_streams"]),
        str(path),
    ]
    try:
        completed = subprocess.run(cmd, capture_output=True, timeout=timeout, check=False)
    except FileNotFoundError as exc:
        raise ProbeError("FFprobe est introuvable. Vérifiez l'installation de FFmpeg.") from exc
    except subprocess.TimeoutExpired as exc:
        raise ProbeError("L'analyse FFprobe a dépassé le délai imparti.") from exc
    if completed.returncode != 0:
        message = completed.stderr.decode("utf-8", "replace").strip().splitlines()
        raise ProbeError(message[-1] if message else "FFprobe n'a pas pu lire ce fichier.")
    try:
        return json.loads(completed.stdout.decode("utf-8", "replace") or "{}")
    except json.JSONDecodeError as exc:
        raise ProbeError("Réponse FFprobe illisible.") from exc


_PIX_FMT_RE = re.compile(r"^(?:yuvj?|yuva)(4[0-4]{2})p(\d{1,2})?(?:le|be)?$")
_SEMI_PLANAR = {
    "nv12": ("4:2:0", 8),
    "nv21": ("4:2:0", 8),
    "p010le": ("4:2:0", 10),
    "p016le": ("4:2:0", 16),
    "nv16": ("4:2:2", 8),
    "p210le": ("4:2:2", 10),
    "y210le": ("4:2:2", 10),
    "p410le": ("4:4:4", 10),
    "gray": ("4:0:0", 8),
    "gray10le": ("4:0:0", 10),
}


def describe_pix_fmt(pix_fmt: str, bits_per_raw_sample: Optional[str] = None) -> tuple[str, int]:
    """Returns (chroma subsampling, bit depth) for an FFmpeg pixel format."""
    if pix_fmt in _SEMI_PLANAR:
        return _SEMI_PLANAR[pix_fmt]
    match = _PIX_FMT_RE.match(pix_fmt)
    if match:
        layout, depth = match.groups()
        chroma = f"{layout[0]}:{layout[1]}:{layout[2]}"
        return chroma, int(depth) if depth else 8
    if pix_fmt.startswith(("gbr", "rgb", "bgr")):
        depth_match = re.search(r"(\d{2})", pix_fmt)
        return "4:4:4 (RGB)", int(depth_match.group(1)) if depth_match else 8
    if bits_per_raw_sample and bits_per_raw_sample.isdigit():
        return "inconnu", int(bits_per_raw_sample)
    return "inconnu", 8


def _fraction(value: Optional[str]) -> Optional[Fraction]:
    if not value or value in ("0/0", "N/A"):
        return None
    try:
        frac = Fraction(value)
    except (ValueError, ZeroDivisionError):
        return None
    return frac if frac > 0 else None


def _int(value: Any) -> Optional[int]:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _float(value: Any) -> Optional[float]:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _clean(value: Optional[str]) -> Optional[str]:
    if not value or value in ("unknown", "unspecified", "reserved"):
        return None
    return value


def _collect_tags(data: dict[str, Any]) -> list[tuple[str, str]]:
    tags: list[tuple[str, str]] = []
    for key, value in (data.get("format", {}).get("tags") or {}).items():
        tags.append((key, str(value)))
    for stream in data.get("streams", []):
        for key, value in (stream.get("tags") or {}).items():
            tags.append((key, str(value)))
    return tags


def _detect_canon(data: dict[str, Any], chroma: str, bit_depth: int, codec: str, path: Path) -> CanonInfo:
    signals: list[str] = []
    for key, value in _collect_tags(data):
        lowered = value.lower()
        if "canon" in lowered:
            signals.append(f"Métadonnée « {key} » = {value[:60]}")
        elif "xf-avc" in lowered or "xf avc" in lowered or "xf-hevc" in lowered:
            signals.append(f"Format Canon {value[:40]} ({key})")
    brand = (data.get("format", {}).get("tags") or {}).get("major_brand", "")
    if brand.strip().upper() in {"CAEP", "XAVC"}:
        signals.append(f"Brand conteneur « {brand.strip()} »")
    if re.match(r"^(MVI|A\d{3}C\d{3}|[A-Z]\d{3}[A-Z]\d{3})", path.stem.upper()):
        signals.append("Convention de nommage de fichier Canon")

    hint: Optional[str] = None
    format_name = data.get("format", {}).get("format_name", "")
    if "mxf" in format_name and codec in {"h264", "hevc"}:
        hint = "XF-AVC / XF-HEVC (MXF)"
    elif chroma == "4:2:2" and bit_depth >= 10:
        hint = f"{codec.upper()} 4:2:2 10-bit" + (" ALL-I" if codec in {"h264", "hevc"} else "")
    elif bit_depth >= 10:
        hint = f"{codec.upper()} 4:2:0 10-bit"

    return CanonInfo(detected=bool(signals), signals=signals[:4], profile_hint=hint)


def _mastering_metadata(path: Path) -> bool:
    try:
        frames = run_ffprobe(
            path,
            [
                "-select_streams",
                "v:0",
                "-read_intervals",
                "%+#1",
                "-show_frames",
                "-show_entries",
                "frame=side_data_list",
            ],
            timeout=60,
        )
    except ProbeError:
        return False
    for frame in frames.get("frames", []):
        for side in frame.get("side_data_list", []) or []:
            kind = side.get("side_data_type", "")
            if "Mastering display" in kind or "Content light" in kind:
                return True
    return False


def analyze(path: Path, original_name: str) -> VideoAnalysis:
    data = run_ffprobe(path)
    streams = data.get("streams", [])
    fmt = data.get("format", {})

    video_streams = [
        s for s in streams if s.get("codec_type") == "video" and not (s.get("disposition") or {}).get("attached_pic")
    ]
    if not video_streams:
        raise ProbeError("Aucun flux vidéo n'a été trouvé dans ce fichier.")
    video = video_streams[0]

    width = _int(video.get("width")) or 0
    height = _int(video.get("height")) or 0
    if not width or not height:
        raise ProbeError("Résolution vidéo introuvable : le fichier est peut-être corrompu.")

    fps_frac = _fraction(video.get("avg_frame_rate")) or _fraction(video.get("r_frame_rate")) or Fraction(0)
    duration = _float(fmt.get("duration")) or _float(video.get("duration")) or 0.0
    size = _int(fmt.get("size")) or path.stat().st_size

    pix_fmt = video.get("pix_fmt") or "unknown"
    chroma, bit_depth = describe_pix_fmt(pix_fmt, video.get("bits_per_raw_sample"))

    transfer = _clean(video.get("color_transfer"))
    hdr_kind = "PQ" if transfer == "smpte2084" else "HLG" if transfer == "arib-std-b67" else None
    hdr = HdrInfo(
        is_hdr=hdr_kind is not None,
        kind=hdr_kind,
        has_mastering_metadata=_mastering_metadata(path) if hdr_kind == "PQ" else False,
    )

    audio: list[AudioStreamInfo] = []
    for stream in streams:
        if stream.get("codec_type") != "audio":
            continue
        bit_depth_audio = _int(stream.get("bits_per_raw_sample")) or _int(stream.get("bits_per_sample")) or None
        audio.append(
            AudioStreamInfo(
                index=int(stream.get("index", 0)),
                codec=stream.get("codec_name", "inconnu"),
                codec_long=stream.get("codec_long_name"),
                sample_rate=_int(stream.get("sample_rate")),
                channels=_int(stream.get("channels")),
                channel_layout=stream.get("channel_layout"),
                bit_depth=bit_depth_audio or None,
                bitrate=_int(stream.get("bit_rate")),
            )
        )

    overall_bitrate = _int(fmt.get("bit_rate"))
    video_bitrate = _int(video.get("bit_rate"))
    if not video_bitrate and overall_bitrate:
        audio_total = sum(a.bitrate or 0 for a in audio)
        video_bitrate = max(overall_bitrate - audio_total, 0) or None

    fps = float(fps_frac) if fps_frac else 0.0
    bpp = (video_bitrate / (width * height * fps)) if (video_bitrate and fps) else None

    codec = video.get("codec_name", "inconnu")
    canon = _detect_canon(data, chroma, bit_depth, codec, Path(original_name))

    warnings: list[str] = []
    field_order = video.get("field_order")
    interlaced = field_order not in (None, "progressive", "unknown")
    if interlaced:
        warnings.append("Source entrelacée : l'entrelacement est conservé tel quel (aucun désentrelacement).")
    if _fraction(video.get("avg_frame_rate")) and _fraction(video.get("r_frame_rate")):
        if abs(float(_fraction(video["avg_frame_rate"])) - float(_fraction(video["r_frame_rate"]))) > 0.01:
            warnings.append("Fréquence d'images variable détectée : les horodatages d'origine seront conservés.")
    if bpp is not None and bpp < 0.08:
        warnings.append(
            "La source est déjà fortement compressée : le gain de taille sera limité, "
            "et une recompression agressive dégraderait la qualité."
        )
    if duration <= 0:
        warnings.append("Durée introuvable : la progression sera approximative.")

    return VideoAnalysis(
        filename=original_name,
        container=fmt.get("format_long_name") or fmt.get("format_name", "inconnu"),
        size=size,
        duration=duration,
        width=width,
        height=height,
        fps=round(fps, 3),
        fps_fraction=f"{fps_frac.numerator}/{fps_frac.denominator}" if fps_frac else "0/1",
        frame_count=_int(video.get("nb_frames")),
        video_codec=codec,
        video_codec_long=video.get("codec_long_name"),
        video_profile=video.get("profile"),
        video_bitrate=video_bitrate,
        overall_bitrate=overall_bitrate,
        pix_fmt=pix_fmt,
        bit_depth=bit_depth,
        chroma_subsampling=chroma,
        color_range=_clean(video.get("color_range")),
        color_primaries=_clean(video.get("color_primaries")),
        color_transfer=transfer,
        color_space=_clean(video.get("color_space")),
        interlaced=interlaced,
        hdr=hdr,
        audio=audio,
        canon=canon,
        bits_per_pixel=round(bpp, 4) if bpp is not None else None,
        warnings=warnings,
    )
