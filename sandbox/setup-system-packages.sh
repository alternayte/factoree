#!/bin/sh
# docs/specs/system-packages.md. Run as root at image build. Adds sudo, the sources list of the
# helper and the sudoers rule that allows `agent` only the helper. sandbox/Dockerfile and the CI
# test of the helper (tests/sandbox/system-packages.Dockerfile) both run it.
set -eu
apt-get update
apt-get install -y --no-install-recommends sudo
rm -rf /var/lib/apt/lists/*
# shellcheck disable=SC1091 # the file of the image
. /etc/os-release
install -m 0755 -d /opt/factoree/etc/apt
keyring=/usr/share/keyrings/debian-archive-keyring.gpg
printf 'deb [signed-by=%s] https://deb.debian.org/debian %s main\ndeb [signed-by=%s] https://deb.debian.org/debian %s-updates main\ndeb [signed-by=%s] https://deb.debian.org/debian-security %s-security main\n' \
  "$keyring" "$VERSION_CODENAME" "$keyring" "$VERSION_CODENAME" "$keyring" "$VERSION_CODENAME" >/opt/factoree/etc/apt/debian.list
chown -R root:root /opt/factoree/etc /opt/factoree/bin/factoree-system-packages
chmod 644 /opt/factoree/etc/apt/debian.list
chmod 755 /opt/factoree/bin/factoree-system-packages
echo 'agent ALL=(root) NOPASSWD: /opt/factoree/bin/factoree-system-packages' >/etc/sudoers.d/factoree-system-packages
chmod 440 /etc/sudoers.d/factoree-system-packages
visudo -cf /etc/sudoers.d/factoree-system-packages
