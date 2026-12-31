#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export FACTOREE_DATABASE_URL="${FACTOREE_DATABASE_URL:-postgresql://factoree:factoree@localhost:5433/factoree}"
export FACTOREE_MASTER_KEY="${FACTOREE_MASTER_KEY:-2d75df6d9d5305fd53bce411f41d6dad8ef9453547c13e640ce86e66aabf864a}"
export FACTOREE_PUBLIC_URL="${FACTOREE_PUBLIC_URL:-http://localhost:3000}"
export FACTOREE_PORT="${FACTOREE_PORT:-3000}"
export FACTOREE_TEMPORAL_ADDRESS="${FACTOREE_TEMPORAL_ADDRESS:-localhost:7233}"
export FACTOREE_TEMPORAL_NAMESPACE="${FACTOREE_TEMPORAL_NAMESPACE:-default}"
export FACTOREE_TEMPORAL_TASK_QUEUE="${FACTOREE_TEMPORAL_TASK_QUEUE:-factoree}"
export FACTOREE_LOG_LEVEL="${FACTOREE_LOG_LEVEL:-warn}"
npm run build
npm run ui:build
temporal server start-dev --headless --ip 127.0.0.1 --port 7233 --ui-port 8233 --log-level error >/tmp/factoree-temporal.log 2>&1 &
temporal_pid=$!
trap 'kill "${temporal_pid}" 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do
  if bash -c 'exec 3<>/dev/tcp/127.0.0.1/7233' 2>/dev/null; then
    break
  fi
  sleep 0.5
done
node dist/bin/api.js
