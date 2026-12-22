"""End-to-end check against a running backend.

Usage: python scripts/e2e_test.py <video> [profile] [codec] [encoder]
Set SVC_API_URL to target a remote server and SVC_ACCESS_CODE if it requires one.
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import time
import urllib.request
from pathlib import Path

import websockets

API = os.getenv("SVC_API_URL", "http://127.0.0.1:8000").rstrip("/")
ACCESS_CODE = os.getenv("SVC_ACCESS_CODE", "")


def call(method: str, path: str, body: bytes | dict | None = None, raw: bool = False):
    data = json.dumps(body).encode() if isinstance(body, dict) else body
    request = urllib.request.Request(API + path, data=data, method=method)
    if ACCESS_CODE:
        request.add_header("X-Access-Code", ACCESS_CODE)
    if isinstance(body, dict):
        request.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(request, timeout=600) as response:
        payload = response.read()
        return payload if raw else (json.loads(payload) if payload else None)


async def follow(job_id: str) -> dict:
    last = {}
    url = f"{API.replace('http', 'ws', 1)}/ws/compression/{job_id}"
    if ACCESS_CODE:
        url += f"?code={ACCESS_CODE}"
    async with websockets.connect(url) as socket:
        async for message in socket:
            event = json.loads(message)
            job = event.get("job", {})
            last = job
            print(f"  {job.get('status'):10} {job.get('progress'):6.1f}%  {job.get('stage')}  speed={job.get('speed')}")
    return last


def main() -> None:
    video = Path(sys.argv[1])
    profile = sys.argv[2] if len(sys.argv) > 2 else "balanced"
    codec = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] != "-" else None
    encoder = sys.argv[4] if len(sys.argv) > 4 else "software"

    print(call("GET", "/api/system"))
    state = call("POST", "/api/videos/upload", {"filename": video.name, "size": video.stat().st_size})
    vid, chunk = state["id"], state["chunk_size"]
    started = time.time()
    with video.open("rb") as handle:
        offset = 0
        while data := handle.read(chunk):
            state = call("PUT", f"/api/videos/{vid}/chunks?offset={offset}", data)
            offset = state["received"]
    print(f"upload {offset} bytes in {time.time() - started:.1f}s")

    analysis = call("POST", f"/api/videos/{vid}/complete")
    a = analysis["analysis"]
    print(json.dumps({k: a[k] for k in ("width", "height", "fps", "video_codec", "pix_fmt", "bit_depth", "chroma_subsampling", "color_transfer", "hdr", "canon", "bits_per_pixel", "warnings")}, indent=1))
    print("recommended:", analysis["recommended_profile"], "-", analysis["recommendation_reason"])

    config = {"video_id": vid, "profile": profile, "codec": codec, "encoder": encoder}
    plan = call("POST", "/api/compression/preview", config)
    print("plan:", plan["encoder_label"], plan["rate_control_label"], plan["pix_fmt"], plan["container"], plan["warnings"])
    print(" ".join(plan["command"]))

    job = call("POST", "/api/compression/start", config)
    final = asyncio.run(follow(job["id"]))
    print(json.dumps(final.get("result") or final.get("error"), indent=1, ensure_ascii=False))

    if final.get("status") == "completed":
        payload = call("GET", f"/api/compression/{job['id']}/download", raw=True)
        print("downloaded", len(payload), "bytes")
        frame = call("GET", f"/api/compression/{job['id']}/frames/0/compressed", raw=True)
        print("frame png", len(frame), "bytes")
    call("DELETE", f"/api/videos/{vid}")
    print("deleted session")


if __name__ == "__main__":
    main()
