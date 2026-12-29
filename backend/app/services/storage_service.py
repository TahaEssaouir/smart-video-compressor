from __future__ import annotations

import logging
import secrets
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Literal, Optional

from app.config import settings
from app.models.video import AnalyzeResponse
from app.utils.file_utils import clear_directory, remove_path

if TYPE_CHECKING:
    from app.services.compression_service import Job

logger = logging.getLogger(__name__)


def new_id() -> str:
    return secrets.token_urlsafe(12)


@dataclass
class VideoSession:
    id: str
    filename: str
    extension: str
    size: int
    received: int = 0
    status: Literal["uploading", "ready"] = "uploading"
    created_at: float = field(default_factory=time.time)
    last_activity: float = field(default_factory=time.time)
    analysis: Optional[AnalyzeResponse] = None
    job_ids: list[str] = field(default_factory=list)
    write_lock: threading.Lock = field(default_factory=threading.Lock)

    @property
    def partial_path(self) -> Path:
        return settings.uploads_dir / f"{self.id}{self.extension}.part"

    @property
    def path(self) -> Path:
        return settings.uploads_dir / f"{self.id}{self.extension}"

    def touch(self) -> None:
        self.last_activity = time.time()


class Registry:
    """In-memory state. Everything disappears with the process, by design."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self.videos: dict[str, VideoSession] = {}
        self.jobs: dict[str, "Job"] = {}

    def add_video(self, session: VideoSession) -> None:
        with self._lock:
            self.videos[session.id] = session

    def get_video(self, video_id: str) -> Optional[VideoSession]:
        with self._lock:
            return self.videos.get(video_id)

    def pending_upload_bytes(self) -> int:
        """Bytes still expected by uploads in progress, already promised on disk."""
        cutoff = time.time() - 600  # an abandoned upload stops reserving space
        with self._lock:
            return sum(
                v.size - v.received
                for v in self.videos.values()
                if v.status == "uploading" and v.last_activity >= cutoff
            )

    def add_job(self, job: "Job") -> None:
        with self._lock:
            self.jobs[job.id] = job
            video = self.videos.get(job.video_id)
            if video:
                video.job_ids.append(job.id)

    def get_job(self, job_id: str) -> Optional["Job"]:
        with self._lock:
            return self.jobs.get(job_id)

    def jobs_for(self, video_id: str) -> list["Job"]:
        with self._lock:
            return [j for j in self.jobs.values() if j.video_id == video_id]

    def remove_job(self, job_id: str) -> None:
        with self._lock:
            job = self.jobs.pop(job_id, None)
        if job:
            job.discard_files()

    def remove_video(self, video_id: str) -> bool:
        with self._lock:
            session = self.videos.pop(video_id, None)
            jobs = [j for j in self.jobs.values() if j.video_id == video_id]
        if not session:
            return False
        for job in jobs:
            job.cancel()
            job.wait_finished(timeout=15)
            self.remove_job(job.id)
        remove_path(session.partial_path)
        remove_path(session.path)
        logger.info("Session %s supprimée", video_id)
        return True

    def cleanup_expired(self) -> None:
        now = time.time()
        with self._lock:
            videos = list(self.videos.values())
            jobs = list(self.jobs.values())

        for job in jobs:
            if job.export_expires_at and now >= job.export_expires_at and not job.is_active:
                logger.info("Export %s expiré après téléchargement", job.id)
                job.discard_export()

        for session in videos:
            active = any(j.is_active for j in jobs if j.video_id == session.id)
            last_job_activity = max(
                (j.last_activity for j in jobs if j.video_id == session.id), default=session.last_activity
            )
            idle = now - max(session.last_activity, last_job_activity)
            if not active and idle > settings.session_ttl_seconds:
                logger.info("Session %s expirée (inactive depuis %.0f s)", session.id, idle)
                self.remove_video(session.id)


registry = Registry()


def prepare_storage() -> None:
    """No state survives a restart, so leftovers are orphans."""
    for directory in (settings.uploads_dir, settings.processing_dir, settings.exports_dir):
        removed = clear_directory(directory)
        if removed:
            logger.info("%d fichier(s) orphelin(s) supprimé(s) dans %s", removed, directory)
