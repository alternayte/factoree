# docs/specs/kiln-sandbox-provider.md. The Factoree sandbox image. Every Kiln sandbox starts from it.
# The runner CLIs and the browser tools live root-owned in /opt/factoree, so an agent, which runs
# as the user `agent`, cannot replace them (B-2). A change here reaches a run only through a
# reviewed commit, a CI build and a new KILN_IMAGE digest.
FROM node:24-bookworm-slim

ARG OPENCODE_VERSION=1.19.5
# docs/specs/claude-code-runner.md. A pinned Claude Code. DISABLE_UPDATES below keeps it pinned.
ARG CLAUDE_CODE_VERSION=2.1.319
ARG AGENT_BROWSER_VERSION=0.37.1
ARG PUPPETEER_BROWSERS_VERSION=3.2.6

# git for the checkouts, iproute2 and procps for the preview port check, unzip for the browser
# download, and the shared libraries and fonts chrome-headless-shell needs for a screenshot.
# libicu72 because a .NET process, such as the Azure Functions host, stops at start without ICU.
# dnsmasq-base for the DNS log of an E2B sandbox (docs/specs/preview-host-and-e2b-egress.md).
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl git iproute2 procps unzip libicu72 dnsmasq-base \
      fonts-liberation libasound2 libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 libcairo2 libcups2 \
      libdbus-1-3 libgbm1 libglib2.0-0 libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcb1 \
      libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 \
 && rm -rf /var/lib/apt/lists/*

# The install scripts run by hand, because a later npm runs none. Each package ships its Linux
# binary, so its script only links it.
RUN npm install -g --prefix /opt/factoree --ignore-scripts --no-audit --no-fund \
      "opencode-ai@${OPENCODE_VERSION}" "agent-browser@${AGENT_BROWSER_VERSION}" \
      "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
 && (cd /opt/factoree/lib/node_modules/opencode-ai && node postinstall.mjs) \
 && (cd /opt/factoree/lib/node_modules/@anthropic-ai/claude-code && node install.cjs) \
 && (cd /opt/factoree/lib/node_modules/agent-browser && node scripts/postinstall.js) \
 && npx -y "@puppeteer/browsers@${PUPPETEER_BROWSERS_VERSION}" install chrome-headless-shell@stable --path /opt/factoree/browser \
 && shell="$(find /opt/factoree/browser -type f -name chrome-headless-shell | head -n 1)" \
 && test -n "$shell" \
 && rm -f /opt/factoree/bin/agent-browser \
 && printf '#!/bin/sh\nexport AGENT_BROWSER_EXECUTABLE_PATH="%s"\nexec node /opt/factoree/lib/node_modules/agent-browser/bin/agent-browser.js "$@"\n' "$shell" > /opt/factoree/bin/agent-browser \
 && chmod 755 /opt/factoree/bin/agent-browser \
 && chown -R root:root /opt/factoree \
 && chmod -R go-w /opt/factoree \
 && rm -rf /root/.npm

# docs/specs/repository-setup-and-services.md. Rootless Docker, Docker Compose and mise. Docker
# runs only as the sandbox user, never as root, so no socket can replace a root-owned file (B-2).
# uidmap gives the setuid newuidmap and newgidmap, and slirp4netns the container network.
RUN apt-get update \
 && apt-get install -y --no-install-recommends gnupg \
 && install -m 0755 -d /etc/apt/keyrings \
 && curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian bookworm stable" > /etc/apt/sources.list.d/docker.list \
 && curl -fsSL https://mise.jdx.dev/gpg-key.pub | gpg --dearmor -o /etc/apt/keyrings/mise.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/mise.gpg] https://mise.jdx.dev/deb stable main" > /etc/apt/sources.list.d/mise.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      docker-ce docker-ce-cli containerd.io docker-ce-rootless-extras docker-compose-plugin \
      uidmap slirp4netns iptables mise \
 && rm -rf /var/lib/apt/lists/*
# DI-21.30. An E2B guest boots systemd, which would start the root daemons of these packages.
RUN ln -sf /dev/null /etc/systemd/system/docker.service \
 && ln -sf /dev/null /etc/systemd/system/docker.socket \
 && ln -sf /dev/null /etc/systemd/system/containerd.service

COPY factoree-docker-start /opt/factoree/bin/factoree-docker-start
# DI-21.13. A container runtime bind-mounts /etc/hosts, so an image layer holds none, and a Kiln
# guest boots without one. rootlesskit copies /etc up and opens /etc/hosts, so Docker needs it.
COPY hosts /etc/hosts
RUN chown root:root /opt/factoree/bin/factoree-docker-start && chmod 755 /opt/factoree/bin/factoree-docker-start
# docs/specs/preview-host-and-e2b-egress.md. The preview proxy, and the DNS log start of E2B.
COPY factoree-preview-proxy /opt/factoree/bin/factoree-preview-proxy
COPY factoree-dns-start /opt/factoree/bin/factoree-dns-start
RUN chown root:root /opt/factoree/bin/factoree-preview-proxy /opt/factoree/bin/factoree-dns-start \
 && chmod 755 /opt/factoree/bin/factoree-preview-proxy /opt/factoree/bin/factoree-dns-start
# docs/specs/sandbox-memory-and-size.md. The peak memory and disk of a sandbox.
COPY factoree-resource-sampler /opt/factoree/bin/factoree-resource-sampler
RUN chown root:root /opt/factoree/bin/factoree-resource-sampler && chmod 755 /opt/factoree/bin/factoree-resource-sampler
# docs/specs/system-packages.md. The Debian packages of bootstrap.systemPackages. sudo runs only
# the root-owned helper, which reads only the Debian archive of this image's release over HTTPS.
COPY factoree-system-packages /opt/factoree/bin/factoree-system-packages
RUN apt-get update \
 && apt-get install -y --no-install-recommends sudo \
 && rm -rf /var/lib/apt/lists/* \
 && . /etc/os-release \
 && install -m 0755 -d /opt/factoree/etc/apt \
 && keyring=/usr/share/keyrings/debian-archive-keyring.gpg \
 && printf 'deb [signed-by=%s] https://deb.debian.org/debian %s main\ndeb [signed-by=%s] https://deb.debian.org/debian %s-updates main\ndeb [signed-by=%s] https://deb.debian.org/debian-security %s-security main\n' \
      "$keyring" "$VERSION_CODENAME" "$keyring" "$VERSION_CODENAME" "$keyring" "$VERSION_CODENAME" > /opt/factoree/etc/apt/debian.list \
 && chown -R root:root /opt/factoree/etc /opt/factoree/bin/factoree-system-packages \
 && chmod 644 /opt/factoree/etc/apt/debian.list \
 && chmod 755 /opt/factoree/bin/factoree-system-packages

# Kiln runs every command as this user. Its home holds the workspace and the agent state. Rootless
# Docker maps the container users onto its subordinate ids.
RUN useradd --create-home --uid 1001 --shell /bin/bash agent \
 && (grep -q '^agent:' /etc/subuid || echo 'agent:165536:65536' >> /etc/subuid) \
 && (grep -q '^agent:' /etc/subgid || echo 'agent:165536:65536' >> /etc/subgid) \
 && echo 'agent ALL=(root) NOPASSWD: /opt/factoree/bin/factoree-system-packages' > /etc/sudoers.d/factoree-system-packages \
 && chmod 440 /etc/sudoers.d/factoree-system-packages \
 && visudo -cf /etc/sudoers.d/factoree-system-packages

ENV PATH=/opt/factoree/bin:/home/agent/.local/share/mise/shims:/home/agent/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
# docs/specs/claude-code-runner.md. The root-owned CLI cannot update itself, and Claude Code sends
# no telemetry: the agent phase allows the model host only.
ENV DISABLE_UPDATES=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
