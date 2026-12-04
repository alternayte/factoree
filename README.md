# Factoree

Factoree is a self-hosted control plane for coding agents. You delegate a Linear issue to Factoree. Factoree freezes a context contract and a validation contract, runs a coding agent in an isolated sandbox, and then verifies, validates and reviews the change in a fresh sandbox. It publishes the exact verified patch as a GitHub pull request and posts a Proof Pack to the Linear issue.

An agent claim is never evidence. Factoree runs the checks itself and decides from the artefacts.

Factoree is a Temporal worker and an HTTP API in TypeScript on Node 24, with PostgreSQL for its state. One image, `ghcr.io/alternayte/factoree`, holds both.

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

Set `FACTOREE_PUBLIC_URL` to the HTTPS URL where Linear and GitHub reach the API on port 3000. Keep `.env`: the master key in it decrypts the credentials that Factoree stores. To pin a release, add `FACTOREE_IMAGE=ghcr.io/alternayte/factoree:0.35.0` to `.env`.

**Kubernetes** with Helm. The chart deploys the API, the worker and a migration Job. It uses your PostgreSQL and your Temporal service:

```sh
kubectl create secret generic factoree-db --from-literal=url='postgresql://factoree:...@db:5432/factoree'
kubectl create secret generic factoree-master-key --from-literal=key="$(openssl rand -hex 32)"
helm install factoree oci://ghcr.io/alternayte/charts/factoree --version 0.35.0 \
  --set temporal.address=temporal-frontend.temporal.svc:7233 \
  --set publicURL=https://factoree.example.com
```

[`deploy/helm/factoree/values.yaml`](deploy/helm/factoree/values.yaml) lists every value: the Temporal namespace, task queue and API key, resources, the ingress and the image tag.

[docs/operations.md](docs/operations.md) tells you what to back up, how to restore, how to rotate the master key, and what to size.

## Environment

The environment holds only infrastructure. Factoree keeps every other setting in its database, and you change it in the web UI.

| Variable | Purpose |
|---|---|
| `FACTOREE_DATABASE_URL` | The PostgreSQL URL. |
| `FACTOREE_MASTER_KEY` | 32 bytes of hexadecimal. It encrypts the stored credentials. |
| `FACTOREE_MASTER_KEY_PREVIOUS` | The old master key during a key rotation. Leave it empty otherwise. [docs/operations.md](docs/operations.md) gives the steps. |
| `FACTOREE_TEMPORAL_ADDRESS` | The Temporal frontend, for example `temporal:7233`. |
| `FACTOREE_TEMPORAL_NAMESPACE` | The Temporal namespace. The default is `default`. |
| `FACTOREE_TEMPORAL_TASK_QUEUE` | The Temporal task queue. The default is `factoree`. |
| `FACTOREE_TEMPORAL_API_KEY` | The API key of a Temporal Cloud namespace. Leave it empty for a self-hosted Temporal. |
| `FACTOREE_PUBLIC_URL` | The external base URL of the API. |
| `FACTOREE_PORT` | The port of the API. The default is `3000`. |
| `FACTOREE_WORKER_PORT` | The port of the worker `/healthz`, `/readyz` and `/metrics`. The default is `3001`. It has no auth, so publish it to no public network. |
| `FACTOREE_LOG_LEVEL` | `debug`, `info`, `warn` or `error`. |

## Quickstart

1. Read the setup token from the API log. On a database with no finished setup, each start of the API writes one line with a new token:

   ```sh
   docker compose logs api | grep "enter the setup token"
   ```

   The line reads `setup is not complete. Open <FACTOREE_PUBLIC_URL>/setup and enter the setup token <token>`. A restart of the API replaces the token.

2. Open `<FACTOREE_PUBLIC_URL>/setup` and enter the token.
3. **GitHub App.** Factoree creates its GitHub App from a manifest. GitHub asks you to confirm and returns to setup.
4. **Linear app.** In Linear, create an OAuth application (Settings, API, OAuth applications) with the two callback URLs and the webhook URL that the step shows. Enter its client ID, client secret and webhook signing secret, then install the app in your Linear workspace.
5. **GitHub App install.** Install the App on the accounts that own the repositories that Factoree changes.
6. **Sandbox provider.** Choose Kiln, E2B or Fly Sprites and enter its URL and key. A released image pins its sandbox image, so the image field can stay empty. Set the live sandbox limit to the limit of your provider account.
7. **First product.** Choose a Linear team. Enter the model and, if the model needs one, its API key. The product starts at L2 unless you choose another level.
8. **Finish.** The setup token stops working. From then on, sign in with Linear. A Linear workspace admin is a Factoree admin and changes the install and product settings in the UI. Scripts send an API key from the API keys screen as `Authorization: Bearer <key>`.
9. Add a `.factoree/config.yaml` to a repository that the GitHub App can reach. Start from [`examples/node-web-app`](examples/node-web-app/.factoree/config.yaml) or [`examples/go-service`](examples/go-service/.factoree/config.yaml).
10. Delegate a Linear issue of the product's team to Factoree. Factoree posts its progress on the issue. When the change passes every check, it links the pull request and posts the proof pack.

A product runs at most `maxConcurrentRuns` runs at one time, 2 by default. A run over the limit waits in the state `QUEUED`, and the issue shows `Queued: N runs ahead.` Factoree never starts more live sandboxes than the live sandbox limit. At the limit it deletes its oldest retained sandbox, or it waits for a free one.

## The image

The image has these commands:

| Command | Purpose |
|---|---|
| `api` | Start the HTTP API. |
| `worker` | Start the Temporal worker. |
| `migrate` | Apply the database migrations. |
| `upgrade-check` | Exit 78 when an open run cannot replay on this release. |
| `rotate-key` | Re-encrypt every stored credential from `FACTOREE_MASTER_KEY_PREVIOUS` to `FACTOREE_MASTER_KEY`. |
| `--version` | Print the version, the commit and the build date. |

`GET /version` on the API returns the same values. Each release pins the digest of its sandbox image, `ghcr.io/alternayte/factoree-sandbox`, in the image.

## Preview features

Each feature below has a live check in [docs/build/live-matrix.md](docs/build/live-matrix.md) that has not passed on a release. The UI shows "Preview" on its page or setting. `npm run gen` writes this list from the matrix.

<!-- preview-features:start -->
- `agent-reattach`: [Agent reattach](docs/specs/agent-reattach.md)
- `agent-session-usage-and-hangs`: [Agent session usage and hangs](docs/specs/agent-session-usage-and-hangs.md)
- `autonomy-levels`: [Autonomy levels](docs/specs/autonomy-levels.md)
- `blocked-by-wait`: [Blocked-by wait](docs/specs/blocked-by-wait.md)
- `browser-network-control`: [Browser network control](docs/specs/browser-network-control.md)
- `by-eye-criteria-and-selector-recheck`: [By-eye criteria and selector re-check](docs/specs/by-eye-criteria-and-selector-recheck.md)
- `change-sets`: [Change sets](docs/specs/change-sets.md)
- `check-faults`: [Check faults](docs/specs/check-faults.md)
- `check-isolation`: [Check isolation](docs/specs/check-isolation.md)
- `claude-code-runner`: [Claude Code runner](docs/specs/claude-code-runner.md)
- `context-authority-and-cited-conflicts`: [Context authority and cited conflicts](docs/specs/context-authority-and-cited-conflicts.md)
- `cost-limits`: [Cost limits](docs/specs/cost-limits.md)
- `draft-of-failed-run`: [Draft of a failed run](docs/specs/draft-of-failed-run.md)
- `drain-mode`: [Drain mode](docs/specs/drain-mode.md)
- `e2b-sandbox-provider`: [E2B sandbox provider](docs/specs/e2b-sandbox-provider.md)
- `early-review-sprite`: [Early review sprite](docs/specs/early-review-sprite.md)
- `egress-honesty-and-issue-status`: [Egress honesty and Linear issue status](docs/specs/egress-honesty-and-issue-status.md)
- `external-context-delivery`: [External context delivery](docs/specs/external-context-delivery.md)
- `factory-floor`: [Factory floor](docs/specs/factory-floor.md)
- `floor-active`: [Floor active stations](docs/specs/floor-active.md)
- `floor-full-screen`: [Floor full screen, look and collapsible sidebar](docs/specs/floor-full-screen.md)
- `floor-growth`: [Floor crew and growth](docs/specs/floor-growth.md)
- `floor-replay`: [Floor replay controls](docs/specs/floor-replay.md)
- `host-credentials`: [Host credentials](docs/specs/host-credentials.md)
- `implementer-self-check`: [Implementer self-check](docs/specs/implementer-self-check.md)
- `kiln-sandbox-provider`: [Kiln sandbox provider](docs/specs/kiln-sandbox-provider.md)
- `kiln-sandbox-size`: [Kiln sandbox size](docs/specs/kiln-sandbox-size.md)
- `live-matrix`: [Live matrix](docs/specs/live-matrix.md)
- `model-picker`: [Model picker](docs/specs/model-picker.md)
- `operations-and-key-rotation`: [Operations and key rotation](docs/specs/operations-and-key-rotation.md)
- `own-proposals-and-parallel-runs`: [Own proposals and parallel runs](docs/specs/own-proposals-and-parallel-runs.md)
- `pr-body-for-humans`: [PR body for humans](docs/specs/pr-body-for-humans.md)
- `pr-comments`: [PR comments](docs/specs/pr-comments.md)
- `pr-feedback-loop`: [PR feedback loop](docs/specs/pr-feedback-loop.md)
- `pr-live-state`: [PR live state](docs/specs/pr-live-state.md)
- `pr-review-merge-and-deploy`: [PR review, merge and deploy](docs/specs/pr-review-merge-and-deploy.md)
- `preview-host-and-e2b-egress`: [Preview host and E2B egress](docs/specs/preview-host-and-e2b-egress.md)
- `private-stack-onboarding`: [Private stack onboarding](docs/specs/private-stack-onboarding.md)
- `product-copy`: [Product copy](docs/specs/product-copy.md)
- `proof-pack-and-visual-evidence`: [Proof Pack and visual evidence](docs/specs/proof-pack-and-visual-evidence.md)
- `proof-without-a-page`: [Proof without a page](docs/specs/proof-without-a-page.md)
- `refiner-agent`: [Refiner agent](docs/specs/refiner-agent.md)
- `registry-mapping`: [Registry mapping](docs/specs/registry-mapping.md)
- `release-0-1-0`: [Release 0.1.0](docs/specs/release-0-1-0.md)
- `repository-membership`: [Repository membership](docs/specs/repository-membership.md)
- `repository-setup-and-services`: [Repository setup and services](docs/specs/repository-setup-and-services.md)
- `results-page`: [Results page](docs/specs/results-page.md)
- `retro-agent`: [Retro agent](docs/specs/retro-agent.md)
- `retro-web-research`: [Retro web research and live signals](docs/specs/retro-web-research.md)
- `run-diagnostics`: [Run diagnostics](docs/specs/run-diagnostics.md)
- `run-failure-detail`: [Run failure detail](docs/specs/run-failure-detail.md)
- `run-recovery`: [Run recovery](docs/specs/run-recovery.md)
- `run-speed`: [Run speed](docs/specs/run-speed.md)
- `run-visibility`: [Run visibility](docs/specs/run-visibility.md)
- `run-workflow-structure`: [Run workflow structure](docs/specs/run-workflow-structure.md)
- `s3-object-store`: [S3 object store for evidence and transcripts](docs/specs/s3-object-store.md)
- `sandbox-memory-and-size`: [Sandbox memory and size](docs/specs/sandbox-memory-and-size.md)
- `sandbox-provider-spillover`: [Sandbox provider spillover](docs/specs/sandbox-provider-spillover.md)
- `secret-in-patch`: [Secret in patch](docs/specs/secret-in-patch.md)
- `self-retro`: [Self retro](docs/specs/self-retro.md)
- `setup-app-change-issues`: [Setup app-change issues](docs/specs/setup-app-change-issues.md)
- `setup-speed-and-history`: [Setup speed and history](docs/specs/setup-speed-and-history.md)
- `skill-registry`: [Skill registry](docs/specs/skill-registry.md)
- `validator-prompt-facts`: [Validator prompt facts](docs/specs/validator-prompt-facts.md)
- `webhook-recovery`: [Webhook recovery](docs/specs/webhook-recovery.md)
- `work-item-images-and-links`: [Work item images, links and comments](docs/specs/work-item-images-and-links.md)
- `worker-health-and-metrics`: [Worker health and metrics](docs/specs/worker-health-and-metrics.md)
<!-- preview-features:end -->

## Documentation

| Document | What it holds |
|---|---|
| [docs/factoree-sdd.md](docs/factoree-sdd.md) | The design. |
| [docs/specs/](docs/specs/) | The specs that amend the design. |
| [docs/architecture.md](docs/architecture.md) | The architecture. |
| [docs/operations.md](docs/operations.md) | Backup, restore, master key rotation and sizing. |
| [docs/build/live-matrix.md](docs/build/live-matrix.md) | Each live check of each spec, with its state and evidence. |
| [docs/quickstart.md](docs/quickstart.md) | One live run from a checkout, for development. |
| [docs/repository-readiness.md](docs/repository-readiness.md) | What a repository needs before setup, and how a new app goes from a design doc to pull requests. |
| [examples/](examples/) | `.factoree/config.yaml` files to start from. |
| [CONTRIBUTING.md](CONTRIBUTING.md) | How to build, test and submit a change. |
| [TESTING.md](TESTING.md) | The test layers and the release checks. |
| [SECURITY.md](SECURITY.md) | How to report a security defect. |
| [CHANGELOG.md](CHANGELOG.md) | What changed. |

## License

Factoree is free software under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only). If you run a changed version of Factoree as a network service, you must offer its source code to the users of that service.
