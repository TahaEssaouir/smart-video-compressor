#!/usr/bin/env bash
# Starts Smart Video Compressor with Docker on macOS or Linux.
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker n'est pas installé : https://docs.docker.com/get-docker/" >&2
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  echo "Docker ne répond pas. Démarrez Docker Desktop (ou le service docker), puis relancez." >&2
  exit 1
fi

[ -f .env ] || cp .env.example .env

setting() {
  local value
  value="$(grep -E "^$1=" .env | tail -n 1 | cut -d= -f2- | tr -d '\r"' || true)"
  echo "${value:-$2}"
}
WEB_PORT="$(setting SVC_WEB_PORT 3000)"
STORAGE="$(setting SVC_HOST_STORAGE ./docker-data)"
mkdir -p "$STORAGE"

echo "Préparation de Smart Video Compressor. Le premier lancement prend plusieurs minutes."
if ! docker compose up -d --build --wait --wait-timeout 180; then
  echo "Le lancement a échoué. Si un port est déjà utilisé, modifiez SVC_WEB_PORT ou SVC_API_PORT dans .env." >&2
  echo "Journaux : docker compose logs" >&2
  exit 1
fi

URL="http://localhost:$WEB_PORT"
echo
echo "Smart Video Compressor est prêt : $URL"
echo "Fichiers temporaires : $STORAGE"
echo "Pour arrêter : bash stop-docker.sh"
if [ "${1:-}" != "--no-browser" ]; then
  if [ "$(uname)" = "Darwin" ]; then open "$URL"; elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL" >/dev/null 2>&1 || true; fi
fi
