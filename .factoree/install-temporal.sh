#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
sdk_version="$(node -p "require('./node_modules/@temporalio/testing/package.json').version")"
tmp="${TMPDIR:-/tmp}"
cache="${HOME}/.cache/factoree-temporal"
mkdir -p "${cache}" "${tmp}"
cli="$(mise which temporal)"
printf '#!/usr/bin/env bash\nexec "%s" "$@"\n' "${cli}" > "${tmp}/temporal-sdk-typescript-${sdk_version}"
chmod 0755 "${tmp}/temporal-sdk-typescript-${sdk_version}"
arch="$(uname -m)"
case "${arch}" in
  x86_64) platform="amd64" ;;
  aarch64|arm64) platform="arm64" ;;
  *) echo "unsupported architecture: ${arch}" >&2; exit 1 ;;
esac
server="${cache}/temporal-test-server_1.42.0_linux_${platform}"
if [ ! -x "${server}" ]; then
  asset="temporal-test-server_1.42.0_linux_${platform}.tar.gz"
  archive="${cache}/${asset}"
  if [ ! -s "${archive}" ]; then
    curl -fsSL --retry 3 "https://github.com/temporalio/sdk-java/releases/download/v1.42.0/${asset}" -o "${archive}"
  fi
  extract="${cache}/extract"
  rm -rf "${extract}"
  mkdir -p "${extract}"
  tar -xzf "${archive}" -C "${extract}"
  binary="$(find "${extract}" -type f -name temporal-test-server | head -n 1)"
  install -m 0755 "${binary}" "${server}"
  rm -rf "${extract}" "${archive}"
fi
printf '#!/usr/bin/env bash\nexec "%s" "$@"\n' "${server}" > "${tmp}/temporal-test-server-sdk-typescript-${sdk_version}"
chmod 0755 "${tmp}/temporal-test-server-sdk-typescript-${sdk_version}"
