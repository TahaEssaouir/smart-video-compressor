"""Upload resume, rejection and cleanup checks against a running backend.

Start the backend with SVC_SESSION_TTL=20 SVC_CLEANUP_INTERVAL=5 to exercise expiry.
Usage: python scripts/robustness_test.py <video>
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

API = "http://127.0.0.1:8000"
ACCESS_CODE = os.getenv("SVC_ACCESS_CODE", "")
STORAGE = Path(__file__).resolve().parents[1] / "storage"


def call(method: str, path: str, body: bytes | dict | None = None) -> tuple[int, object]:
    data = json.dumps(body).encode() if isinstance(body, dict) else body
    request = urllib.request.Request(API + path, data=data, method=method)
    if ACCESS_CODE:
        request.add_header("X-Access-Code", ACCESS_CODE)
    if isinstance(body, dict):
        request.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(request, timeout=300) as response:
            raw = response.read()
            return response.status, (json.loads(raw) if raw and method != "HEAD" else None)
    except urllib.error.HTTPError as error:
        raw = error.read()
        return error.code, (json.loads(raw) if raw else None)


def check(label: str, condition: bool, detail: object = "") -> None:
    print(f"[{'OK' if condition else 'FAIL'}] {label} {detail}")
    if not condition:
        sys.exit(1)


def stored_files() -> list[str]:
    return sorted(p.name for p in STORAGE.rglob("*") if p.is_file() and p.name != ".gitkeep")


def main() -> None:
    video = Path(sys.argv[1])
    data = video.read_bytes()

    status, body = call("POST", "/api/videos/upload", {"filename": "A001C002_CLIP.CRM", "size": 10_000})
    check("Canon RAW .CRM refusé avant l'envoi", status == 415, body)

    status, body = call("POST", "/api/videos/upload", {"filename": "notes.txt", "size": 10})
    check("Extension inconnue refusée", status == 415)

    status, state = call("POST", "/api/videos/upload", {"filename": video.name, "size": len(data)})
    vid, chunk = state["id"], state["chunk_size"]

    status, _ = call("PUT", f"/api/videos/{vid}/chunks?offset=0", data[:chunk])
    check("Premier fragment accepté", status == 200)

    status, body = call("PUT", f"/api/videos/{vid}/chunks?offset=0", data[:chunk])
    check("Fragment rejoué détecté (409 + position)", status == 409 and body["detail"]["received"] == chunk, body)

    status, body = call("POST", f"/api/videos/{vid}/complete")
    check("Finalisation refusée si incomplet", status == 409)

    # Simulates a browser reload: the client only knows the id and asks where to resume.
    status, state = call("GET", f"/api/videos/{vid}/upload")
    check("Reprise : position serveur", state["received"] == chunk, state["received"])
    offset = state["received"]
    while offset < len(data):
        status, state = call("PUT", f"/api/videos/{vid}/chunks?offset={offset}", data[offset : offset + chunk])
        offset = state["received"]

    status, analysis = call("POST", f"/api/videos/{vid}/complete")
    check("Fichier repris complet et analysé", status == 200 and analysis["analysis"]["size"] == len(data))
    uploaded = STORAGE / "uploads" / f"{vid}{video.suffix.lower()}"
    check("Fichier reconstitué identique à l'original", uploaded.read_bytes() == data)

    status, job = call(
        "POST",
        "/api/compression/start",
        {"video_id": vid, "profile": "balanced", "encoder": "hardware", "quality_check": "off"},
    )
    check("Compression matérielle démarrée", status == 202, job["plan"]["encoder"])
    status, again = call("POST", "/api/compression/start", {"video_id": vid, "profile": "quality"})
    check("Deuxième compression simultanée refusée", status == 409, again)

    while True:
        status, snap = call("GET", f"/api/compression/{job['id']}/status")
        if snap["status"] in ("completed", "failed", "cancelled"):
            break
        time.sleep(1)
    check("Compression terminée", snap["status"] == "completed", snap.get("error"))

    status, _ = call("HEAD", f"/api/compression/{job['id']}/download")
    check("HEAD sur le téléchargement", status == 200)

    print("Fichiers avant expiration :", stored_files())
    print("Attente de l'expiration de session (TTL court)…")
    for _ in range(60):
        time.sleep(2)
        if not stored_files():
            break
    check("Session expirée : tous les fichiers supprimés", not stored_files(), stored_files())
    status, _ = call("GET", f"/api/videos/{vid}/analyze")
    check("Identifiant oublié après expiration", status == 404)

    status, state = call("POST", "/api/videos/upload", {"filename": video.name, "size": len(data)})
    call("PUT", f"/api/videos/{state['id']}/chunks?offset=0", data[:chunk])
    status, _ = call("DELETE", f"/api/videos/{state['id']}")
    check("DELETE supprime un import partiel", status == 204 and not stored_files(), stored_files())


if __name__ == "__main__":
    main()
