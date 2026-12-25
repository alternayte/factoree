#!/usr/bin/env bash
# docs/specs/operations-and-key-rotation.md, docs/specs/docs-site.md. The version pins of the README
# and of the docs site name the current release, the version of package.json. The README named 0.6.14
# for twenty releases, so the release bump now fails here until both follow.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').version")
site=site/src/content/docs
bad=0
for expected in "FACTOREE_IMAGE=ghcr.io/alternayte/factoree:${version}" "oci://ghcr.io/alternayte/charts/factoree --version ${version}"; do
  for place in README.md "${site}/start"; do
    if ! grep -rqF -- "${expected}" "${place}"; then
      echo "checks/readme-version.sh: ${place} must name the current release: ${expected}" >&2
      bad=1
    fi
  done
done
if grep -rnE 'ghcr\.io/alternayte/factoree:[0-9]+\.[0-9]+\.[0-9]+|charts/factoree --version [0-9]+\.[0-9]+\.[0-9]+' README.md "${site}" | grep -vF -- "${version}" >&2; then
  echo "checks/readme-version.sh: a release other than ${version} is named above" >&2
  bad=1
fi
[ "${bad}" -eq 0 ] && echo "checks/readme-version.sh: the README and the docs site name release ${version}."
exit "${bad}"
