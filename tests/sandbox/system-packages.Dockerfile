# docs/specs/system-packages.md. The helper and its sudo rule, set up by the same script as
# sandbox/Dockerfile, on the same base. CI builds it with the sandbox/ context, as the image, and runs
# tests/sandbox/system-packages.sh in it.
FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY factoree-system-packages /opt/factoree/bin/factoree-system-packages
COPY setup-system-packages.sh /tmp/setup-system-packages.sh
RUN sh /tmp/setup-system-packages.sh && rm /tmp/setup-system-packages.sh
RUN useradd --create-home --uid 1001 --shell /bin/bash agent
# CI mounts tests/sandbox/system-packages.sh at /test.sh: the root .dockerignore leaves out tests/.
CMD ["sh", "/test.sh"]
