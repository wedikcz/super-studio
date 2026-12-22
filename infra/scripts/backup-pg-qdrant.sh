#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/opt/frontier-super-studio/backups}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$BACKUP_DIR"

echo "[1/2] Dumping PostgreSQL (frontier_studio)..."
docker compose -f infra/docker-compose.prod.yml exec -T postgres \
  pg_dump -U frontier -d frontier_studio --format=custom \
  > "${BACKUP_DIR}/pg_frontier_${STAMP}.dump"

echo "[2/2] Triggering Qdrant collection snapshot..."
curl -fsS -X POST "http://127.0.0.1:6333/snapshots" -o "${BACKUP_DIR}/qdrant_${STAMP}.json" || true

find "$BACKUP_DIR" -type f -mtime +14 -delete
echo "Backup complete: ${BACKUP_DIR}/pg_frontier_${STAMP}.dump"
