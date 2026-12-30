---
title: Size an install
description: "How many runs an install can do at one time, what sets that number, and what the worker, the API and the database need."
sidebar:
  order: 6
---

The sandbox provider sets how many runs work at one time, not the machine of Factoree. A run reserves 3 sandboxes while it works. Size the provider first, then the product limits, then the worker.

## Runs at one time

The smallest of these numbers wins:

| Limit | Runs that it allows | Where you set it |
|---|---|---|
| **Parallel runs** of the product | 2 by default, 1 to 100 | The product page |
| **Live sandbox limit** of the provider | The limit divided by 3 | **Install settings > Sandbox providers** |
| **Memory budget in MB** of the provider | The budget divided by 3 times the sandbox memory | **Install settings > Sandbox providers** |

Example: a Kiln host has 32 GB of memory. You keep 8 GB for the host and set the [memory budget](/reference/glossary/#memory-budget) to 24576 MB. A sandbox has 4096 MB by default, so a run reserves 12288 MB. The host takes 2 runs at one time.

A repository can ask for larger sandboxes in its config. Its runs then reserve more, so the same budget holds fewer runs.

Factoree does not know how much memory a Kiln host has. With no limit and no budget, it starts as many sandboxes as the product limits allow, and the host can run out of memory. Set one of the two for each host of your own.

### What happens above a limit

- Above **Parallel runs**, a run waits in `QUEUED`. The order is the order of delegation.
- With no room on a provider, the run goes to the next provider. With no room on any, it waits in `PREPARING`.
- Factoree keeps the work sandbox of a run for 24 hours after its preparation by default. When it needs the room, it deletes the oldest one first.
- A run that waits for an answer in Linear holds no run slot. Its one work sandbox stays until a run needs the room or its 24 hours end. Factoree then prepares a new one after the answer.

Setup runs, QA sweeps, benchmarks and test reviews also use sandboxes of the same providers. Leave room for them.

## The processes

These are measured values of an install with no run at work.

| Item | Measured value |
|---|---|
| Memory of the API | 153 to 199 MiB |
| Memory of the worker | 266 to 331 MiB |
| Memory of the Temporal server | 93 to 106 MiB |
| Memory of PostgreSQL | 125 to 134 MiB |
| The `factoree` database | 11 MB |
| The `temporal` and `temporal_visibility` databases | 9 MB each |

They are the least that an install needs. They are not a size for a busy install. The memory of the worker during runs and the growth of the database for each run are not measured. Watch both in your own install.

The worker needs more than the API: it checks out repositories with git and runs a Chromium browser. The agents, the builds and the tests run in the sandboxes, not in the worker. For Kubernetes, start with these values and correct them with your own metrics:

```yaml
api:
  resources:
    requests: { cpu: 100m, memory: 256Mi }
    limits: { memory: 512Mi }
worker:
  resources:
    requests: { cpu: 500m, memory: 1Gi }
    limits: { memory: 2Gi }
```

The worker writes its checkouts to `/tmp`. It needs no volume that survives a restart, except with the evidence store `filesystem`. Then put `FACTOREE_EVIDENCE_LOCAL_ROOT` on a persistent volume, because its default is `/tmp/factoree-evidence`.

## The database

The `factoree` database keeps every run. The databases of Temporal keep the history of an ended workflow for the retention of the namespace, which is 7 days with Docker Compose. Watch the size:

```sh
docker compose exec -T postgres psql -U factoree \
  -c 'SELECT datname, pg_size_pretty(pg_database_size(datname)) FROM pg_database'
```

The screenshots and videos of a run go to Linear, to the [object store](/guides/connect/object-store/) or to the filesystem, not into the database. The screenshots of QA sweep findings do go into the `factoree` database. Kept transcripts go to the object store. Without an object store, they go into the `factoree` database and make it grow.

## Do more at one time

Do these in order, and stop when runs no longer wait:

1. Raise **Parallel runs** when runs wait in `QUEUED`.
2. Raise the live sandbox limit or the memory budget when runs wait in `PREPARING` and the provider has room.
3. Add a second provider. Runs then use both. See [Spillover](/guides/connect/spillover/).
4. Add workers when the worker uses all of its CPU or its memory. With Helm, set `worker.replicas`. With Docker Compose, run `docker compose up -d --scale worker=2`.

The workers share the limits, because the count of the sandboxes is in the database. When one worker stops, a different one takes over its agent sessions.

One API pod is enough for the webhooks and the UI of most teams. You can raise `api.replicas` after setup is complete.

## Related

- [Queues and limits](/concepts/system/queues-and-limits/)
- [Limits](/reference/limits/)
- [Monitor an install](/operate/monitor/)
