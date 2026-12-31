#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
revision="$(node -p "require('./node_modules/playwright-core/browsers.json').browsers.find((b) => b.name === 'chromium-headless-shell').revision")"
dest="${HOME}/.cache/ms-playwright/chromium_headless_shell-${revision}"
shell="$(find /opt/factoree/browser/chrome-headless-shell -maxdepth 3 -type d -name chrome-headless-shell-linux64 2>/dev/null | head -n 1)"
if [ -n "${shell}" ]; then
  mkdir -p "${dest}"
  ln -sfn "${shell}" "${dest}/chrome-headless-shell-linux64"
  touch "${dest}/INSTALLATION_COMPLETE" "${dest}/DEPENDENCIES_VALIDATED"
else
  npx playwright install chromium-headless-shell
fi
npx playwright install ffmpeg
