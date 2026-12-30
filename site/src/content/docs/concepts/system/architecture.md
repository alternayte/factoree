---
title: Architecture
description: "The parts of Factoree, what each one does, how they connect, and which parts you run yourself."
sidebar:
  order: 1
---

Factoree has two processes, the API and the worker. Both come from one image. They share a PostgreSQL database and a Temporal service.

```mermaid
flowchart LR
    accTitle: The parts of a Factoree install and the services it uses
    accDescr: Linear, GitHub and the browser reach the API. The API and the worker use PostgreSQL and Temporal. The worker calls Linear, GitHub and the sandbox provider.
    U["Browser"] --> A["API and UI"]
    L["Linear"] -- webhooks --> A
    G["GitHub"] -- webhooks --> A
    A --> T["Temporal"]
    A --> D["PostgreSQL"]
    T --> W["Worker"]
    W --> D
    W --> L
    W --> G
    W --> S["Sandbox provider"]
    S --> M["Model provider"]
```

## The parts that you run

| Part | What it does |
|---|---|
| API | Receives the webhooks of Linear and GitHub, starts runs, and serves the UI, the setup wizard and the HTTP API. It listens on port 3000. |
| UI | Shows the runs, the pull requests, the results and the settings. The API serves it from the same address. You sign in with Linear. |
| Worker | Does the steps of each run: it controls the sandboxes, calls Linear and GitHub, publishes the patch, and runs the browser that takes the screenshots. It serves health and metrics on port 3001. |
| Temporal | Runs each run as one durable workflow. It keeps the timers, the retries and the position of the run. |
| PostgreSQL | Holds the workspaces, products, repositories, runs, contracts, evidence records and settings. Factoree encrypts each stored credential with `FACTOREE_MASTER_KEY`. |

The Compose file starts all of them on one machine. The Helm chart runs the API and the worker in your cluster and uses your PostgreSQL and your Temporal.

A run survives a restart of the worker, because Temporal holds its position. A new worker continues the run.

## The services that it uses

| Service | What Factoree uses it for | Required |
|---|---|---|
| Linear | The issues, the questions, the progress and the proof pack. People also sign in with it. | Yes |
| GitHub | The repositories, the pull requests, the checks and the webhooks, through a GitHub App that setup creates. | Yes |
| Sandbox provider | The machines in which agents and checks run: Kiln, E2B or Fly Sprites. | Yes |
| Model provider | The model of each agent session. The agent calls it from inside the sandbox. | Yes |
| Object store | One S3-compatible bucket for transcripts and evidence. | No |
| [Context sources](/guides/connect/context-sources/) | Extra documents for a run: repositories, Backstage, MCP servers and `llms.txt` files. | No |
| Exa, Sayso, a skill registry, error tools | Web research, early reviews, skills and production errors. Each one works only after you connect it. | No |

The CI of a repository can also host a live preview of the pull request. Factoree shows its link to people and never uses it as evidence.

Linear holds the thread of a run. The database holds the run itself, so the UI shows more than Linear does.

## The way of a run through the parts

1. Linear sends a webhook when a person delegates an issue.
2. The API checks the signature, finds the [product](/reference/glossary/) by the Linear team, and starts a workflow in Temporal.
3. The worker reads the issue, freezes the context, and waits for a run slot.
4. The worker creates a sandbox and starts the agent in it as a detached process.
5. The worker captures the patch and creates new sandboxes for the checks.
6. The worker applies the patch to a clean checkout of its own, compares the hash, and pushes the branch.
7. The worker opens the pull request and posts the proof pack in Linear.

[How a run works](/concepts/run/overview/) describes each step.

After the pull request opens, a second workflow follows it. It takes the reviews, the checks, the conflicts, the merge and the deploys.

## Products and workspaces

One install can serve several Linear workspaces. In a workspace, one Linear team belongs to one product. A product owns its repositories, secrets, limits, models and allowed hosts. A repository names its product in `.factoree/config.yaml`.

## Where the configuration lives

The environment holds only the infrastructure: the database URL, the master key, the Temporal connection, the ports and the public URL. Some variables can also lock an install setting. The other settings of the install and of each product are in the database. You change them in the UI, with no restart. Each repository keeps its own settings in `.factoree/config.yaml`.

## The release

Each release has one image, `ghcr.io/alternayte/factoree`. The image has these commands: `api`, `worker`, `migrate`, `upgrade-check` and `rotate-key`. `GET /version` names the release and the commit that run.

The sandbox image `ghcr.io/alternayte/factoree-sandbox` holds the toolchain and the coding agents. Each release pins it by digest. Kiln and E2B use it. Fly Sprites uses its own image.

## Related

- [Sandboxes](/concepts/system/sandboxes/): the machines in which the work happens.
- [Security model](/concepts/system/security-model/): the boundaries between the parts.
- [Requirements](/start/requirements/): what to prepare for an install.
- [Environment variables](/reference/environment/): each variable with its default.
