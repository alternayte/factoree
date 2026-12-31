#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export FACTOREE_DATABASE_URL="${FACTOREE_DATABASE_URL:-postgresql://factoree:factoree@localhost:5433/factoree}"
npx prisma migrate deploy
