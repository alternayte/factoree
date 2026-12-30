---
title: Requirements
description: "What you need before you install Factoree: the machine, the services, the URL, the accounts, the rights and the hosts to open."
sidebar:
  order: 1
---

You need one machine with Docker, or a Kubernetes cluster. The Docker Compose file brings PostgreSQL and Temporal. On Kubernetes, you bring both. You also need a public HTTPS URL, a Linear workspace, a GitHub account, a sandbox provider and a model key. Collect them before you start. You set the URL before the install, and the setup wizard asks for the rest.

## Machine or cluster

| | Docker Compose | Kubernetes |
|---|---|---|
| You bring | One machine with Docker Engine and Docker Compose v2 | A cluster, Helm 3, PostgreSQL and Temporal |
| PostgreSQL | The compose file starts PostgreSQL 16 | Your own. Factoree is tested with PostgreSQL 16 |
| Temporal | The compose file starts it | Your own service, or Temporal Cloud with an API key |
| TLS | You put a proxy in front | Your Ingress |

One image, `ghcr.io/alternayte/factoree`, is available for `linux/amd64` and `linux/arm64`. The API and the worker both use it.

Agents do not run on this machine. They run in the [sandboxes](/concepts/system/sandboxes/) of a provider. An install with no run uses less than 1 GB of memory. Read [Size an install](/operate/size-an-install/) for the numbers.

[Temporal](https://temporal.io) is the service that keeps each run alive when a process restarts. Factoree does not work without it.

## A public HTTPS URL

One URL serves the UI, the API and the webhooks, for example `https://factoree.example.com`. Choose it first. The GitHub App and the Linear application both store it.

| Path | Who calls it |
|---|---|
| `/webhooks/linear` | Linear |
| `/webhooks/github` | GitHub |
| `/context-gateway/mcp`, `/retro-gateway/mcp` | Agents in the sandboxes, for the search in context sources and for the retro |
| `/artifacts/` | Readers of a screenshot or video link in Linear or on a pull request |
| `/webhooks/errors/` | New Relic, Sentry or Datadog, only when you give one of them an alert URL for error watch |
| Each other path | The browsers of your people, and your scripts |

Linear and GitHub must reach their webhook path from the internet. Each webhook carries a signature, and Factoree refuses a wrong one.

The tools of error watch must reach `/webhooks/errors/`, when you give them an alert URL. When evidence goes to the object store, `/artifacts/` must also answer from the internet, because Linear and GitHub load the pictures from it. You can keep the other paths private. Then set `FACTOREE_SANDBOX_URL` to a public URL that serves the two gateway paths only. When the variable is empty, the sandboxes use the public URL, and a cloud sandbox cannot reach a private one. This variable is in **Preview**.

## Accounts and rights

| Where | What you need | Why |
|---|---|---|
| Linear | An admin of the workspace | A workspace admin approves the app. The admins of this workspace then administer the [install](/reference/glossary/#install) |
| GitHub | An owner of the organization, or your personal account | Factoree creates a private GitHub App there, and you install it on the repositories |
| Sandbox provider | One of [Kiln](/guides/connect/kiln/), [E2B](/guides/connect/e2b/) or [Fly Sprites](/guides/connect/sprites/), with its API key | Each agent and each check runs in a sandbox |
| Model provider | An API key, such as `ANTHROPIC_API_KEY` or `DEEPSEEK_API_KEY` | The agents use your key. Factoree holds no model account |

The live sandbox limit of the provider must be 3 or more, because each run reserves 3 sandboxes. Leave the limit empty for no limit.

Factoree takes work from Linear only, and it publishes to GitHub only. The exact permissions are in [GitHub and Linear access](/reference/github-permissions/).

### GitHub Enterprise Server

Factoree works with one GitHub server per install. The setup wizard has two fields for GitHub Enterprise Server: **GitHub URL**, and **GitHub API URL**, which ends with `/api/v3`. Your server must reach `/webhooks/github`. The worker and the sandboxes must reach your server.

## A repository

The setup run opens a pull request when the dependencies install and at least one check passes in a new sandbox. Prepare the first repository for that:

- Commit the lockfile of each package manager, so that each sandbox installs the same packages.
- Name the toolchain in a file that [mise](https://mise.jdx.dev) can read, for example `.tool-versions`.
- Have one check that passes on a fresh clone: a lint, a typecheck or a test.

## Hosts to open

The API and the worker make these outbound calls on port 443. Open them when your network blocks outbound traffic.

| Host | For |
|---|---|
| `api.linear.app`, and the upload host that Linear names for a file | Issues, agent sessions and evidence |
| `github.com` and `api.github.com`, or your GitHub Enterprise Server | Clones, pushes and pull requests |
| `*.blob.core.windows.net` | The log of a failed CI job on github.com. GitHub sends the download there |
| The URL of your Kiln host, `e2b.app` with its subdomains, or `api.sprites.dev` and `*.sprites.app` | Sandboxes and their previews |
| `models.dev` | The list of models with their prices |
| `ghcr.io` and `docker.io` | The images. The machine or the cluster pulls them |

A feature that you turn on later adds its own host: the object store, Sayso, Exa for web search, or New Relic, Sentry and Datadog for error watch.

The sandboxes also make calls: to the model provider, to GitHub and to the package registries of the repository. Factoree limits these calls. See [Egress and credentials](/concepts/system/egress-and-credentials/) and [Ecosystem hosts](/reference/hosts/).

## Next

- [Install with Docker Compose](/start/install-docker-compose/)
- [Install on Kubernetes](/start/install-kubernetes/)
- [When to use Factoree](/overview/when-to-use-it/)
