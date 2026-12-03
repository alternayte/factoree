#!/usr/bin/env bash
# docs/specs/live-matrix.md, DI-21.395. docs/build/live-matrix.md holds a section per spec, and a
# passed row records the git blob hash of its spec at the pass. A change of the spec fails here
# until each passed row of it is `not run`, so "again when the spec changes" needs no memory.
set -euo pipefail
cd "$(dirname "$0")/.."
node --experimental-strip-types --no-warnings tools/live-matrix.ts check
