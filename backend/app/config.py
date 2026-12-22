from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent

GiB = 1024**3
MiB = 1024**2


def _env_int(name: str, default: int) -> int:
    value = os.getenv(name)
    return int(value) if value else default


def _env_list(name: str, default: list[str]) -> list[str]:
    value = os.getenv(name)
    if not value:
        return default
    return [item.strip() for item in value.split(",") if item.strip()]


@dataclass(frozen=True)
class Settings:
    storage_dir: Path = field(default_factory=lambda: Path(os.getenv("SVC_STORAGE_DIR", BASE_DIR / "storage")))
    ffmpeg_bin: str = os.getenv("FFMPEG_BIN", "ffmpeg")
    ffprobe_bin: str = os.getenv("FFPROBE_BIN", "ffprobe")

    chunk_size: int = _env_int("SVC_CHUNK_SIZE", 32 * MiB)
    max_chunk_size: int = 256 * MiB
    max_upload_size: int = _env_int("SVC_MAX_UPLOAD_SIZE", 500 * GiB)

    max_concurrent_jobs: int = _env_int("SVC_MAX_CONCURRENT_JOBS", 1)
    session_ttl_seconds: int = _env_int("SVC_SESSION_TTL", 6 * 3600)
    export_ttl_after_download_seconds: int = _env_int("SVC_EXPORT_TTL_AFTER_DOWNLOAD", 30 * 60)
    cleanup_interval_seconds: int = _env_int("SVC_CLEANUP_INTERVAL", 300)

    # Encoding is aborted if free space drops below this margin.
    disk_safety_margin: int = _env_int("SVC_DISK_MARGIN", 2 * GiB)

    cors_origins: list[str] = field(
        default_factory=lambda: _env_list("SVC_CORS_ORIGINS", ["http://localhost:3000", "http://127.0.0.1:3000"])
    )
    # Empty means the API is open (local use). Required for any public deployment.
    access_code: str = os.getenv("SVC_ACCESS_CODE", "")

    allowed_extensions: frozenset[str] = frozenset(
        {".mp4", ".mov", ".mxf", ".m4v", ".mts", ".m2ts", ".avi", ".mkv", ".webm"}
    )
    # Formats FFmpeg cannot decode: rejected before a 40 GB upload starts.
    unsupported_extensions: dict[str, str] = field(
        default_factory=lambda: {
            ".crm": "Cinema RAW Light (.CRM) n'est pas décodable par FFmpeg. "
            "Exportez d'abord la séquence depuis Canon RAW Development ou DaVinci Resolve (ProRes, XF-AVC…).",
            ".cr3": "Les fichiers .CR3 sont des photos RAW, pas des vidéos.",
        }
    )

    @property
    def uploads_dir(self) -> Path:
        return self.storage_dir / "uploads"

    @property
    def processing_dir(self) -> Path:
        return self.storage_dir / "processing"

    @property
    def exports_dir(self) -> Path:
        return self.storage_dir / "exports"


settings = Settings()
