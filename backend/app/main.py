from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import settings
from app.routes import analyze, compress, download, upload
from app.security import AccessCodeMiddleware
from app.services import ffmpeg_service
from app.services.storage_service import prepare_storage, registry
from app.utils.file_utils import free_space

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logger = logging.getLogger("smart-video-compressor")


async def _cleanup_loop() -> None:
    while True:
        await asyncio.sleep(settings.cleanup_interval_seconds)
        try:
            await asyncio.to_thread(registry.cleanup_expired)
        except Exception:  # noqa: BLE001 - the loop must survive
            logger.exception("Nettoyage périodique en échec")


@asynccontextmanager
async def lifespan(_: FastAPI):
    prepare_storage()
    detection = asyncio.create_task(asyncio.to_thread(ffmpeg_service.refresh_capabilities))
    cleanup = asyncio.create_task(_cleanup_loop())
    yield
    cleanup.cancel()
    detection.cancel()
    for job in list(registry.jobs.values()):
        job.cancel()


app = FastAPI(title="Smart Video Compressor API", version="1.0.0", lifespan=lifespan)

# Added before CORS so that CORS stays outermost and 401 responses carry its headers.
app.add_middleware(AccessCodeMiddleware, code=settings.access_code)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition"],
)

app.include_router(upload.router)
app.include_router(analyze.router)
app.include_router(compress.router)
app.include_router(download.router)


@app.get("/api/system")
async def system() -> dict:
    caps = ffmpeg_service.capabilities
    return {
        "ready": caps.ready,
        "ffmpeg_version": caps.ffmpeg_version,
        "software_encoders": caps.software,
        "hardware_encoders": [
            {"name": h.name, "vendor": h.vendor, "codec": h.codec, "supports_10bit": h.supports_10bit}
            for h in caps.hardware
        ],
        "vmaf": caps.has_vmaf,
        "ssim": caps.has_ssim,
        "free_space": free_space(settings.storage_dir),
        "max_concurrent_jobs": settings.max_concurrent_jobs,
        "chunk_size": settings.chunk_size,
        "active_jobs": sum(1 for j in registry.jobs.values() if j.is_active),
    }


@app.get("/")
async def root() -> dict:
    return {"service": "Smart Video Compressor API", "health": "/api/health"}


@app.get("/api/health")
async def health() -> dict:
    return {"status": "ok", "access_code_required": bool(settings.access_code)}
