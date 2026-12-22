from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect

from app.config import settings
from app.models.video import CompressionPlan, CompressionSettings, JobSnapshot
from app.services.compression_service import build_plan, start_job
from app.services.ffmpeg_service import FFmpegError
from app.services.storage_service import registry

router = APIRouter(tags=["compression"])

TERMINAL = {"completed", "failed", "cancelled"}


@router.post("/api/compression/preview", response_model=CompressionPlan)
async def preview(config: CompressionSettings) -> CompressionPlan:
    """Returns the exact FFmpeg plan for these settings, without running it."""
    session = registry.get_video(config.video_id)
    if session is None or session.analysis is None:
        raise HTTPException(404, "Vidéo introuvable ou non analysée.")
    try:
        return await asyncio.to_thread(
            build_plan, session.analysis.analysis, config, session.path, settings.processing_dir / "preview"
        )
    except FFmpegError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/api/compression/start", response_model=JobSnapshot, status_code=202)
async def start(config: CompressionSettings) -> JobSnapshot:
    try:
        job = await asyncio.to_thread(start_job, config)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(409, str(exc)) from exc
    except FFmpegError as exc:
        raise HTTPException(422, str(exc)) from exc
    return job.snapshot()


@router.get("/api/compression/{job_id}/status", response_model=JobSnapshot)
async def status(job_id: str) -> JobSnapshot:
    job = registry.get_job(job_id)
    if job is None:
        raise HTTPException(404, "Compression introuvable ou expirée.")
    return job.snapshot()


@router.post("/api/compression/{job_id}/cancel", response_model=JobSnapshot)
async def cancel(job_id: str) -> JobSnapshot:
    job = registry.get_job(job_id)
    if job is None:
        raise HTTPException(404, "Compression introuvable ou expirée.")
    if job.cancel():
        await asyncio.to_thread(job.wait_finished, 20)
    return job.snapshot()


@router.websocket("/ws/compression/{job_id}")
async def progress_socket(websocket: WebSocket, job_id: str) -> None:
    await websocket.accept()
    job = registry.get_job(job_id)
    if job is None:
        await websocket.send_json({"type": "error", "message": "Compression introuvable ou expirée."})
        await websocket.close(code=4404)
        return

    sent_version = -1
    last_sent = 0.0
    loop = asyncio.get_running_loop()
    try:
        while True:
            now = loop.time()
            # Elapsed time keeps moving even when FFmpeg is silent (queue, VMAF).
            if job.version != sent_version or now - last_sent >= 1.0:
                sent_version = job.version
                last_sent = now
                await websocket.send_json({"type": "snapshot", "job": job.snapshot().model_dump(mode="json")})
                if job.status in TERMINAL:
                    break
            await asyncio.sleep(0.25)
    except WebSocketDisconnect:
        return
    await websocket.close()
