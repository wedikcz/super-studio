#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

if [[ ! -f ".env" ]]; then
  echo "Error: .env file not found. Copy .env.example to .env and fill runtime secrets first." >&2
  exit 1
fi

PROFILES="${COMPOSE_PROFILES:-sandbox,observability,local-llm}"
IFS=',' read -ra PROFILE_LIST <<< "$PROFILES"
PROFILE_ARGS=()
for p in "${PROFILE_LIST[@]}"; do
  p_trimmed="$(echo "$p" | xargs)"
  if [[ -n "$p_trimmed" ]]; then
    PROFILE_ARGS+=("--profile" "$p_trimmed")
  fi
done

echo "[1/3] Building non-root Frontier Super-Studio gateway image..."
docker compose -f infra/docker-compose.prod.yml --env-file .env build frontier-gateway

echo "[2/3] Bringing up VM product stack (profiles: $PROFILES)..."
docker compose -f infra/docker-compose.prod.yml --env-file .env "${PROFILE_ARGS[@]}" up -d --remove-orphans

echo "[3/3] Verifying health endpoint..."
for i in {1..15}; do
  if docker compose -f infra/docker-compose.prod.yml exec -T frontier-gateway curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1; then
    echo "Frontier Super-Studio product stack is healthy."
    exit 0
  fi
  sleep 2
done

echo "Warning: Gateway healthcheck did not turn green within 30s; inspect docker compose logs." >&2
exit 1
