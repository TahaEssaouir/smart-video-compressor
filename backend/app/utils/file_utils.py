from __future__ import annotations

import logging
import re
import shutil
import unicodedata
from pathlib import Path

logger = logging.getLogger(__name__)


def safe_stem(filename: str, max_length: int = 120) -> str:
    stem = Path(filename).stem
    normalized = unicodedata.normalize("NFKD", stem).encode("ascii", "ignore").decode()
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", normalized).strip("._-")
    return (cleaned or "video")[:max_length]


def extension_of(filename: str) -> str:
    return Path(filename).suffix.lower()


def free_space(path: Path) -> int:
    path.mkdir(parents=True, exist_ok=True)
    return shutil.disk_usage(path).free


def remove_path(path: Path | None) -> None:
    if path is None:
        return
    try:
        if path.is_dir():
            shutil.rmtree(path, ignore_errors=True)
        elif path.exists():
            path.unlink()
    except OSError as exc:
        # Windows keeps a lock while a reader (player, antivirus) has the file open.
        logger.warning("Impossible de supprimer %s : %s", path, exc)


def clear_directory(path: Path) -> int:
    path.mkdir(parents=True, exist_ok=True)
    removed = 0
    for child in path.iterdir():
        if child.name == ".gitkeep":
            continue
        remove_path(child)
        removed += 1
    return removed


def file_size(path: Path) -> int:
    try:
        return path.stat().st_size
    except OSError:
        return 0
