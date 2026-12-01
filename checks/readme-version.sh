#!/usr/bin/env bash
# docs/specs/operations-and-key-rotation.md. The version pin examples of the README install
# section name the current release, the version of package.json. The README named 0.6.14 for
# twenty releases, so the release bump now fails here until the README follows.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').version")
bad=0
for expected in "FACTOREE_IMAGE=ghcr.io/alternayte/factoree:${version}" "oci://ghcr.io/alternayte/charts/factoree --version ${version}"; do
  if ! grep -qF -- "${expected}" README.md; then
    echo "checks/readme-version.sh: README.md must name the current release: ${expected}" >&2
    bad=1
  fi
done
if grep -nE 'ghcr\.io/alternayte/factoree:[0-9]+\.[0-9]+\.[0-9]+|charts/factoree --version [0-9]+\.[0-9]+\.[0-9]+' README.md | grep -vF -- "${version}" >&2; then
  echo "checks/readme-version.sh: README.md names a release other than ${version} above" >&2
  bad=1
fi
[ "${bad}" -eq 0 ] && echo "checks/readme-version.sh: README.md names release ${version}."
exit "${bad}"
