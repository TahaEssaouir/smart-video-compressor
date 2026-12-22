#!/usr/bin/env bash
# Installs the Smart Video Compressor backend on an Oracle Cloud Always Free
# Ubuntu VM (Ampere A1). Usage, from a clone of the repository:
#   bash deploy/oracle/setup.sh https://your-site.vercel.app [api.example.com]
set -euo pipefail

FRONTEND_ORIGIN="${1:?Usage: bash setup.sh https://your-site.vercel.app [domain]}"
FRONTEND_ORIGIN="${FRONTEND_ORIGIN%/}"
cd "$(dirname "$0")"

if ! command -v docker >/dev/null 2>&1; then
  echo "==> Installing Docker"
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER"
fi

# Oracle's Ubuntu images ship iptables rules that reject everything but SSH,
# on top of the VCN security list (which must also allow TCP 80 and 443).
echo "==> Opening ports 80 and 443 in the VM firewall"
for port in 80 443; do
  sudo iptables -C INPUT -p tcp --dport "$port" -j ACCEPT 2>/dev/null \
    || sudo iptables -I INPUT 1 -p tcp --dport "$port" -j ACCEPT
done
if command -v netfilter-persistent >/dev/null 2>&1; then
  sudo netfilter-persistent save
fi

PUBLIC_IP="$(curl -fsS https://checkip.amazonaws.com | tr -d '[:space:]')"
DOMAIN="${2:-${PUBLIC_IP//./-}.sslip.io}"

if [ ! -f .env ]; then
  ACCESS_CODE="$(tr -dc 'A-HJ-NP-Za-km-z2-9' </dev/urandom | head -c 20 || true)"
  cat > .env <<EOF
SVC_DOMAIN=$DOMAIN
SVC_CORS_ORIGINS=$FRONTEND_ORIGIN
SVC_ACCESS_CODE=$ACCESS_CODE
SVC_MAX_CONCURRENT_JOBS=1
SVC_MAX_UPLOAD_SIZE=107374182400
EOF
  chmod 600 .env
fi
mkdir -p storage

echo "==> Building and starting (first build takes a few minutes)"
sudo docker compose up -d --build

echo "==> Waiting for the HTTPS certificate and the API"
for _ in $(seq 1 60); do
  if curl -fsS "https://$DOMAIN/api/health" >/dev/null 2>&1; then
    echo
    echo "Backend ready: https://$DOMAIN"
    echo "Access code:   $(grep '^SVC_ACCESS_CODE=' .env | cut -d= -f2-)"
    echo "Set the address as NEXT_PUBLIC_API_URL on Vercel, then redeploy the interface."
    exit 0
  fi
  sleep 5
done

echo "The API does not answer on https://$DOMAIN yet." >&2
echo "Check the VCN security list (ingress TCP 80 and 443 from 0.0.0.0/0) and" >&2
echo "the logs: sudo docker compose -f $(pwd)/docker-compose.yml logs" >&2
exit 1
