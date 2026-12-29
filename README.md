# Factoree

Factoree is a self-hosted control plane for coding agents. You delegate a Linear issue to Factoree. Factoree freezes a context contract and a validation contract, runs a coding agent in an isolated sandbox, and then verifies, validates and reviews the change in a fresh sandbox. It publishes the exact verified patch as a GitHub pull request and posts a Proof Pack to the Linear issue.

An agent claim is never evidence. Factoree runs the checks itself and decides from the artefacts.

Factoree is a Temporal worker and an HTTP API in TypeScript on Node 24, with PostgreSQL for its state. One image, `ghcr.io/alternayte/factoree`, holds both.

**Documentation: https://factoree-docs.pages.dev.** It says what Factoree is, how it works, and how to install, connect, run and repair it. A coding agent can start from [llms.txt](https://factoree-docs.pages.dev/llms.txt).

## Requirements

Factoree needs a Linear workspace and a GitHub organisation or user account. You delegate work and answer Factoree's questions in Linear. GitHub holds the code and the pull requests. Factoree does not support other work sources.

## Install

**Docker Compose** on one machine. It starts PostgreSQL, a Temporal server on the same PostgreSQL, a one-time migration, the API and the worker from the released images, with no checkout:

```sh
mkdir factoree && cd factoree
curl -fsSLO https://raw.githubusercontent.com/alternayte/factoree/main/deploy/compose/compose.yml
printf 'FACTOREE_MASTER_KEY=%s\nFACTOREE_PUBLIC_URL=%s\n' "$(openssl rand -hex 32)" 'https://factoree.example.com' > .env
docker compose up -d
curl -s http://localhost:3000/version
```

Set `FACTOREE_PUBLIC_URL` to the HTTPS URL where Linear and GitHub reach the API on port 3000. If that URL is private, set `FACTOREE_SANDBOX_URL` to a public URL at which a sandbox reaches the context and retro gateways. Keep `.env`: the master key in it decrypts the credentials that Factoree stores. To pin a release, add `FACTOREE_IMAGE=ghcr.io/alternayte/factoree:0.52.1` to `.env`.

**Kubernetes** with Helm. The chart deploys the API, the worker and a migration Job. It uses your PostgreSQL and your Temporal service:

```sh
kubectl create secret generic factoree-db --from-literal=url='postgresql://factoree:...@db:5432/factoree'
kubectl create secret generic factoree-master-key --from-literal=key="$(openssl rand -hex 32)"
helm install factoree oci://ghcr.io/alternayte/charts/factoree --version 0.52.1 \
  --set temporal.address=temporal-frontend.temporal.svc:7233 \
  --set publicURL=https://factoree.example.com
```

Then open `<FACTOREE_PUBLIC_URL>/setup` with the setup token from the API log. [Get started](https://factoree-docs.pages.dev/start/requirements/) gives every step: TLS in front, the first setup, the first repository and the first run.

## Preview features

Each feature below has a live check in [docs/build/live-matrix.md](docs/build/live-matrix.md) that has not passed on a release. The UI shows "Preview" on its page or setting. `npm run gen` writes this list from the matrix.

<!-- preview-features:start -->
- `benchmark`: [Benchmark](docs/specs/benchmark.md)
- `caught-crash`: [Caught crash](docs/specs/caught-crash.md)
- `check-file-policy`: [Check file policy](docs/specs/check-file-policy.md)
- `clear-visual-evidence`: [Clear visual evidence](docs/specs/clear-visual-evidence.md)
- `commit-format`: [Commit format](docs/specs/commit-format.md)
- `docs-site`: [Docs site](docs/specs/docs-site.md)
- `error-watch`: [Error watch](docs/specs/error-watch.md)
- `host-credential-health`: [Host credential health](docs/specs/host-credential-health.md)
- `missing-facts`: [Missing facts](docs/specs/missing-facts.md)
- `openspec-design-record`: [OpenSpec design record](docs/specs/openspec-design-record.md)
- `outside-failures`: [Outside failures](docs/specs/outside-failures.md)
- `proof-without-a-page`: [Proof without a page](docs/specs/proof-without-a-page.md)
- `qa-sweep`: [QA sweep](docs/specs/qa-sweep.md)
- `read-transcripts`: [Read transcripts](docs/specs/read-transcripts.md)
- `run-visibility`: [Run visibility](docs/specs/run-visibility.md)
- `sandbox-url`: [Sandbox URL](docs/specs/sandbox-url.md)
- `sayso-early-review`: [Sayso early review](docs/specs/sayso-early-review.md)
- `sayso-integration`: [Sayso integration](docs/specs/sayso-integration.md)
- `session-progress`: [Session progress](docs/specs/session-progress.md)
- `signal-source-headers`: [Signal source headers](docs/specs/signal-source-headers.md)
- `system-packages`: [System packages](docs/specs/system-packages.md)
- `test-review`: [Test review](docs/specs/test-review.md)
- `unattended-runs`: [Unattended runs](docs/specs/unattended-runs.md)
- `waiting-slot`: [Waiting slot](docs/specs/waiting-slot.md)
<!-- preview-features:end -->

## Develop Factoree

| Document | What it holds |
|---|---|
| [CONTRIBUTING.md](CONTRIBUTING.md) | How to build, test and submit a change. |
| [TESTING.md](TESTING.md) | The test layers and the release checks. |
| [docs/quickstart.md](docs/quickstart.md) | One live run from a checkout. |
| [docs/factoree-sdd.md](docs/factoree-sdd.md) | The design. |
| [docs/specs/](docs/specs/) | The specs that amend the design. |
| [docs/build/live-matrix.md](docs/build/live-matrix.md) | Each live check of each spec, with its state and evidence. |
| [site/README.md](site/README.md) | How to change the documentation site. |
| [examples/](examples/) | `.factoree/config.yaml` files to start from. |
| [SECURITY.md](SECURITY.md) | How to report a security defect. |
| [CHANGELOG.md](CHANGELOG.md) | What changed. |

## License

Factoree is free software under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only). If you run a changed version of Factoree as a network service, you must offer its source code to the users of that service.
