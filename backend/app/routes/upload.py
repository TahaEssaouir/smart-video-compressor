from __future__ import annotations

import asyncio
import os
from typing import BinaryIO

from fastapi import APIRouter, HTTPException, Query, Request

from app.config import settings
from app.models.video import UploadInitRequest, UploadState
from app.services.compression_service import recommend
from app.services.ffprobe_service import ProbeError, analyze
from app.services.storage_service import VideoSession, new_id, registry
from app.utils.file_utils import extension_of, free_space, remove_path

router = APIRouter(prefix="/api/videos", tags=["upload"])

_FLUSH_THRESHOLD = 8 * 1024 * 1024


def _state(session: VideoSession) -> UploadState:
    return UploadState(
        id=session.id,
        filename=session.filename,
        size=session.size,
        received=session.received,
        chunk_size=settings.chunk_size,
        status=session.status,
    )


def _session_or_404(video_id: str) -> VideoSession:
    session = registry.get_video(video_id)
    if session is None:
        raise HTTPException(404, "Session introuvable ou expirée.")
    return session


@router.post("/upload", response_model=UploadState, status_code=201)
async def init_upload(body: UploadInitRequest) -> UploadState:
    """Opens a resumable chunked upload. Chunks are then sent with PUT /{id}/chunks."""
    ext = extension_of(body.filename)
    if ext in settings.unsupported_extensions:
        raise HTTPException(415, settings.unsupported_extensions[ext])
    if ext not in settings.allowed_extensions:
        allowed = ", ".join(sorted(e.lstrip(".").upper() for e in settings.allowed_extensions))
        raise HTTPException(415, f"Format « {ext or 'inconnu'} » non pris en charge. Formats acceptés : {allowed}.")
    if body.size > settings.max_upload_size:
        raise HTTPException(413, "Fichier trop volumineux pour la configuration actuelle.")

    reserved = registry.pending_upload_bytes()
    available = max(free_space(settings.uploads_dir) - reserved, 0)
    needed = body.size + settings.disk_safety_margin
    if available < needed:
        detail = " (hors imports en cours)" if reserved else ""
        raise HTTPException(
            507,
            f"Espace disque insuffisant : {available / 1024**3:.1f} Go libres{detail}, "
            f"{needed / 1024**3:.1f} Go nécessaires pour l'import.",
        )

    session = VideoSession(id=new_id(), filename=body.filename, extension=ext, size=body.size)
    session.partial_path.parent.mkdir(parents=True, exist_ok=True)
    session.partial_path.touch()
    registry.add_video(session)
    return _state(session)


@router.get("/{video_id}/upload", response_model=UploadState)
async def upload_status(video_id: str) -> UploadState:
    session = _session_or_404(video_id)
    session.touch()
    return _state(session)


async def _drain(request: Request) -> None:
    # Replying before the body is consumed makes clients see a connection reset instead of the 409.
    async for _ in request.stream():
        pass


def _write_at(handle: BinaryIO, offset: int, data: bytes) -> None:
    handle.seek(offset)
    handle.write(data)


@router.put("/{video_id}/chunks", response_model=UploadState)
async def upload_chunk(video_id: str, request: Request, offset: int = Query(ge=0)) -> UploadState:
    session = _session_or_404(video_id)
    if session.status != "uploading":
        raise HTTPException(409, "L'import est déjà terminé.")
    if not session.write_lock.acquire(blocking=False):
        await _drain(request)
        raise HTTPException(409, detail={"message": "Un autre fragment est en cours d'écriture.", "received": session.received})
    try:
        if offset != session.received:
            # The client resynchronises from `received` (resume after interruption).
            await _drain(request)
            raise HTTPException(409, detail={"message": "Décalage inattendu", "received": session.received})

        handle = await asyncio.to_thread(open, session.partial_path, "r+b")
        position = offset
        buffer = bytearray()
        try:
            async for piece in request.stream():
                buffer.extend(piece)
                if position + len(buffer) > session.size:
                    raise HTTPException(400, "Le fragment dépasse la taille annoncée du fichier.")
                if (position - offset) + len(buffer) > settings.max_chunk_size:
                    raise HTTPException(413, "Fragment trop volumineux.")
                if len(buffer) >= _FLUSH_THRESHOLD:
                    data = bytes(buffer)
                    buffer.clear()
                    await asyncio.to_thread(_write_at, handle, position, data)
                    position += len(data)
            if buffer:
                data = bytes(buffer)
                await asyncio.to_thread(_write_at, handle, position, data)
                position += len(data)
            await asyncio.to_thread(handle.flush)
        finally:
            await asyncio.to_thread(handle.close)

        # Only a fully received chunk advances the cursor: an interrupted
        # request is simply resent from the same offset.
        session.received = position
        session.touch()
        return _state(session)
    finally:
        session.write_lock.release()


@router.post("/{video_id}/complete")
async def complete_upload(video_id: str):
    session = _session_or_404(video_id)
    if session.status == "ready" and session.analysis:
        return session.analysis
    if session.received != session.size:
        raise HTTPException(409, f"Import incomplet : {session.received} / {session.size} octets reçus.")

    await asyncio.to_thread(os.replace, session.partial_path, session.path)
    session.status = "ready"
    session.touch()
    try:
        analysis = await asyncio.to_thread(analyze, session.path, session.filename)
    except ProbeError as exc:
        registry.remove_video(session.id)
        raise HTTPException(422, f"Analyse impossible : {exc}") from exc
    session.analysis = await asyncio.to_thread(recommend, session.id, analysis)
    return session.analysis


@router.delete("/{video_id}", status_code=204)
async def delete_video(video_id: str) -> None:
    removed = await asyncio.to_thread(registry.remove_video, video_id)
    if not removed:
        # Idempotent cleanup: files of an unknown id may still be on disk.
        for directory in (settings.uploads_dir,):
            for leftover in directory.glob(f"{video_id}*"):
                remove_path(leftover)
