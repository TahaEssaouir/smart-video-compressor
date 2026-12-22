from __future__ import annotations

import time
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

from app.config import settings
from app.services.storage_service import registry

router = APIRouter(prefix="/api/compression", tags=["download"])

MEDIA_TYPES = {".mp4": "video/mp4", ".mov": "video/quicktime", ".mkv": "video/x-matroska"}


@router.api_route("/{job_id}/download", methods=["GET", "HEAD"])
async def download(job_id: str, request: Request) -> FileResponse:
    job = registry.get_job(job_id)
    if job is None or job.status != "completed" or job.result is None:
        raise HTTPException(404, "Aucun résultat à télécharger.")
    if job.export_path is None or not job.export_path.exists():
        raise HTTPException(410, "Le fichier compressé a expiré. Relancez la compression.")

    def mark_downloaded() -> None:
        # The original stays so another profile can be tried; only the export expires.
        if job.result:
            job.result.downloaded = True
        if job.export_expires_at is None:
            job.export_expires_at = time.time() + settings.export_ttl_after_download_seconds
        job.bump()

    return FileResponse(
        job.export_path,
        media_type=MEDIA_TYPES.get(job.export_path.suffix, "application/octet-stream"),
        filename=job.result.download_name,
        background=BackgroundTask(mark_downloaded) if request.method == "GET" else None,
    )


@router.get("/{job_id}/frames/{index}/{variant}")
async def frame(job_id: str, index: int, variant: Literal["original", "compressed"]) -> FileResponse:
    job = registry.get_job(job_id)
    if job is None:
        raise HTTPException(404, "Compression introuvable.")
    path = job.frames_dir / f"{variant}_{index}.png"
    if not path.exists():
        raise HTTPException(404, "Capture indisponible.")
    return FileResponse(path, media_type="image/png", headers={"Cache-Control": "private, max-age=3600"})
