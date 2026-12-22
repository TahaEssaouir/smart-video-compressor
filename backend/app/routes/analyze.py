from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException

from app.models.video import AnalyzeResponse
from app.services.compression_service import recommend
from app.services.ffprobe_service import ProbeError, analyze
from app.services.storage_service import registry

router = APIRouter(prefix="/api/videos", tags=["analyze"])


@router.get("/{video_id}/analyze", response_model=AnalyzeResponse)
async def analyze_video(video_id: str, refresh: bool = False) -> AnalyzeResponse:
    session = registry.get_video(video_id)
    if session is None:
        raise HTTPException(404, "Session introuvable ou expirée.")
    if session.status != "ready":
        raise HTTPException(409, "L'import de la vidéo n'est pas terminé.")
    session.touch()
    if session.analysis and not refresh:
        return session.analysis
    try:
        analysis = await asyncio.to_thread(analyze, session.path, session.filename)
    except ProbeError as exc:
        raise HTTPException(422, f"Analyse impossible : {exc}") from exc
    session.analysis = await asyncio.to_thread(recommend, session.id, analysis)
    return session.analysis
