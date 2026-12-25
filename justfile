# The local harness. Every recipe that runs Node puts the Node 24 toolchain first on PATH,
# because the Homebrew `node` on this machine is Node 25 and it is broken.
node_path := "/opt/homebrew/opt/node@24/bin"

# List every recipe. This is the default, so a plain `just` documents itself.
default:
    @just --list

# Install the npm dependencies of the API and of the UI, then generate the Prisma client.
install:
    #!/usr/bin/env bash
    set -euo pipefail
    export PATH="{{node_path}}:$PATH"
    npm ci
    npm ci --prefix ui
    export FACTOREE_DATABASE_URL="$(grep -m1 '^FACTOREE_DATABASE_URL=' .env | cut -d= -f2-)"
    npm run db:generate

# Start the local PostgreSQL container and wait for it to accept a connection.
up:
    #!/usr/bin/env bash
    set -euo pipefail
    docker compose up -d
    for _ in $(seq 1 30); do
        if docker compose exec -T postgres pg_isready -U factoree -d factoree >/dev/null 2>&1; then
            echo "PostgreSQL accepts a connection."
            exit 0
        fi
        sleep 1
    done
    echo "PostgreSQL did not accept a connection in time." >&2
    exit 1

# Stop the local PostgreSQL container. The named volume stays. Use `just nuke` to delete it.
down:
    docker compose down

# Apply the Prisma migrations to the local PostgreSQL database.
migrate:
    #!/usr/bin/env bash
    set -euo pipefail
    export PATH="{{node_path}}:$PATH"
    export FACTOREE_DATABASE_URL="$(grep -m1 '^FACTOREE_DATABASE_URL=' .env | cut -d= -f2-)"
    npm run db:migrate

# Start a public tunnel to the local HTTP API, so a real Linear webhook can reach it.
# This recipe uses `ngrok`, because this machine provides `ngrok` and not `cloudflared`.
tunnel:
    #!/usr/bin/env bash
    set -euo pipefail
    if ! command -v ngrok >/dev/null 2>&1; then
        echo "ngrok is not installed. Install it first. Run: brew install ngrok" >&2
        exit 1
    fi
    ngrok http 3000

# Start the Temporal dev server in the foreground.
temporal:
    PATH="{{node_path}}:$PATH" temporal server start-dev

# Start the Backstage stub and the MCP stub together.
stubs:
    #!/usr/bin/env bash
    set -euo pipefail
    export PATH="{{node_path}}:$PATH"
    while IFS="=" read -r key value; do
        [[ -z "${key}" || -z "${value}" || "${key}" == \#* ]] && continue
        export "${key}=${value}"
    done < .env
    trap 'kill 0' EXIT
    node --experimental-strip-types tools/local/backstage-stub.ts &
    node --experimental-strip-types tools/local/mcp-stub.ts &
    wait

# Start the Temporal worker with the local environment file.
worker:
    #!/usr/bin/env bash
    set -euo pipefail
    export PATH="{{node_path}}:$PATH"
    while IFS="=" read -r key value; do
        [[ -z "${key}" || -z "${value}" || "${key}" == \#* ]] && continue
        export "${key}=${value}"
    done < .env
    npm run build
    node dist/bin/worker.js

# Drive one real Fly Sprite through every sandbox step of a Run, and report each step.
smoke *ARGS:
    #!/usr/bin/env bash
    set -euo pipefail
    export PATH="{{node_path}}:$PATH"
    while IFS="=" read -r key value; do
        [[ -z "${key}" || -z "${value}" || "${key}" == \#* ]] && continue
        export "${key}=${value}"
    done < .env
    npm run build
    node tools/local/sandbox-smoke.mjs {{ARGS}}

# Start the HTTP API and the UI with the local environment file. Until setup ends, the log names
# the one-time setup token. Open FACTOREE_PUBLIC_URL/setup and enter it.
api:
    #!/usr/bin/env bash
    set -euo pipefail
    export PATH="{{node_path}}:$PATH"
    while IFS="=" read -r key value; do
        [[ -z "${key}" || -z "${value}" || "${key}" == \#* ]] && continue
        export "${key}=${value}"
    done < .env
    npm run build
    npm run ui:build
    node dist/bin/api.js

# Write the OpenAPI document from the route schemas, the UI client from the document, and the
# preview features of the UI and the README from docs/build/live-matrix.md, and the reference pages of
# the docs site from the code.
gen:
    #!/usr/bin/env bash
    set -euo pipefail
    export PATH="{{node_path}}:$PATH"
    npm run gen

# Fail when api/openapi.json, the UI client, the preview features or the reference pages differ from what `just gen` writes.
gen-check:
    #!/usr/bin/env bash
    set -euo pipefail
    export PATH="{{node_path}}:$PATH"
    npm run build
    npm run gen:check

# Run the full non-live verification, one stage at a time, with a real aggregate exit code.
verify:
    #!/usr/bin/env bash
    set -uo pipefail
    export PATH="{{node_path}}:$PATH"
    status=0
    log="$(mktemp)"

    run_stage() {
        local name="$1"
        shift
        echo "== ${name} =="
        "$@" >"${log}" 2>&1
        local code=$?
        cat "${log}"
        if [ "${code}" -ne 0 ]; then
            echo "== ${name} failed with exit ${code} =="
            status=1
        fi
    }

    run_stage migrations ./checks/migrations.sh
    run_stage agents-md ./checks/agents-md.sh
    run_stage lint npm run lint
    run_stage typecheck npm run typecheck
    run_stage unit npm test
    run_stage build npm run build
    run_stage ui-lint npm run ui:lint
    run_stage ui-build npm run ui:build
    run_stage gen-check npm run gen:check
    run_stage integration npm run test:integration
    run_stage workflow npm run test:workflow

    rm -f "${log}"
    exit "${status}"

# Docker must run. Pass a ref to upgrade from another commit, for example: just upgrade-test v0.1.0
# Migrate a database of the previous release tag, or of REF, to the working tree.
upgrade-test *REF:
    #!/usr/bin/env bash
    set -euo pipefail
    export PATH="{{node_path}}:$PATH"
    ./scripts/upgrade-test.sh {{REF}}

# Build the factoree image from the working tree as factoree:dev.
image:
    #!/usr/bin/env bash
    set -euo pipefail
    docker build -f deploy/docker/Dockerfile \
        --build-arg VERSION="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' package.json)-dev" \
        --build-arg COMMIT="$(git rev-parse HEAD)" \
        --build-arg BUILD_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
        -t factoree:dev .

# Lint and render the Helm chart, without and with the worker PodMonitor.
chart:
    helm lint deploy/helm/factoree
    helm template factoree deploy/helm/factoree >/dev/null
    helm template factoree deploy/helm/factoree --set worker.metrics.podMonitor.enabled=true >/dev/null

# Run the first-run scenario against an install on the local sandbox provider. Its pass fills no
# row of docs/build/live-matrix.md.
live-local:
    #!/usr/bin/env bash
    set -euo pipefail
    export PATH="{{node_path}}:$PATH"
    while IFS="=" read -r key value; do
        [[ -z "${key}" || -z "${value}" || "${key}" == \#* ]] && continue
        export "${key}=${value}"
    done < .env
    npm run acceptance:live:local

# Run the first-run scenario against an install on Fly Sprites. Its pass fills no row of
# docs/build/live-matrix.md.
live-sprite:
    #!/usr/bin/env bash
    set -euo pipefail
    export PATH="{{node_path}}:$PATH"
    while IFS="=" read -r key value; do
        [[ -z "${key}" || -z "${value}" || "${key}" == \#* ]] && continue
        export "${key}=${value}"
    done < .env
    npm run acceptance:live:sprite

# Run live scenarios against the install at LIVE_FACTOREE_URL: all of them in order, or the named
# ones (first-run, pr-follow-up, bring-current, l4-merge-deploy, change-set, drain-upgrade,
# setup-fresh). Each prints its rows of docs/build/live-matrix.md. A missing key or fixture exits 78.
live *SCENARIOS:
    #!/usr/bin/env bash
    set -euo pipefail
    export PATH="{{node_path}}:$PATH"
    if [ -f .env ]; then
        while IFS="=" read -r key value; do
            [[ -z "${key}" || -z "${value}" || "${key}" == \#* ]] && continue
            export "${key}=${value}"
        done < .env
    fi
    npm run --silent acceptance:live -- {{SCENARIOS}}

# Build the docs site into site/dist and check every link.
docs:
    #!/usr/bin/env bash
    set -euo pipefail
    export PATH="{{node_path}}:$PATH"
    [ -d site/node_modules ] || npm ci --prefix site
    npm run --prefix site build

# Serve the docs site with live reload on http://localhost:4321.
docs-dev:
    #!/usr/bin/env bash
    set -euo pipefail
    export PATH="{{node_path}}:$PATH"
    [ -d site/node_modules ] || npm ci --prefix site
    npm run --prefix site dev

# Let fresh agents mark the docs site: answers, truth and pages, or one of them, and only the named
# questions or pages. It runs the local claude CLI and spends model money. DOCS_JUDGE_MODEL names the model.
docs-judge *ARGS: docs
    PATH="{{node_path}}:$PATH" node --experimental-strip-types --no-warnings tools/docs/judge.ts {{ARGS}}

# Take the screenshots of the Factoree UI for the docs site, all of them or only the named ones, from
# invented demo data in a throwaway install. `--list` prints each name and what the picture shows. It
# needs Docker, the temporal CLI and agent-browser. It reads neither .env nor the local database.
docs-shots *NAMES:
    #!/usr/bin/env bash
    set -euo pipefail
    export PATH="{{node_path}}:$PATH"
    if [[ "{{NAMES}}" != *--list* ]]; then
        [ -d site/node_modules ] || npm ci --prefix site
        npm run build
        npm run ui:build
    fi
    node --experimental-transform-types --no-warnings --import ./tests/live/register-loader.mjs tools/docs/docs-shots.ts {{NAMES}}

# Deploy site/dist to the Cloudflare Pages project factoree-docs with the signed-in wrangler.
# main is the production branch: https://factoree-docs.pages.dev.
docs-deploy: docs
    npx --yes wrangler@4 pages deploy site/dist --project-name=factoree-docs --branch=main

# Stop the local PostgreSQL container and delete its named volume.
nuke:
    @echo "WARNING: this command deletes the factoree_postgres_data volume. That data is gone."
    docker compose down --volumes
