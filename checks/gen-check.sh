#!/usr/bin/env bash
# Fails when a generated file differs from what the generators write now: api/openapi.json from
# the route schemas, the UI client in ui/src/api from api/openapi.json, and the preview features
# in ui/src/generated/preview-features.json and README.md from docs/build/live-matrix.md
# (docs/specs/live-matrix.md), and the reference pages of the docs site from the code
# (docs/specs/docs-site.md). Run it after
# `npm run build`, because the OpenAPI document comes from dist/bin/openapi.js.
# `npm run gen` and `just gen` rewrite all of them. The check compares against the working tree, not git, so it holds
# before a commit as well as in CI.
set -euo pipefail
cd "$(dirname "$0")/.."

scratch="$(mktemp -d)"
trap 'rm -rf "${scratch}"' EXIT

node dist/bin/openapi.js > "${scratch}/openapi.json"
if ! diff -u api/openapi.json "${scratch}/openapi.json"; then
  echo "api/openapi.json is stale. Run: just gen" >&2
  exit 1
fi

cp -R ui/src/api "${scratch}/api"
(cd ui && npm run --silent gen:api >/dev/null)
if ! diff -r "${scratch}/api" ui/src/api; then
  # Put the files back, so the check leaves the working tree as it found it.
  rm -rf ui/src/api
  cp -R "${scratch}/api" ui/src/api
  echo "ui/src/api is stale. Run: just gen" >&2
  exit 1
fi
node --experimental-strip-types --no-warnings tools/live-matrix.ts gen-check
node --experimental-transform-types --no-warnings --import ./tests/live/register-loader.mjs tools/docs/reference.ts gen-check
echo "Generated files are current."
