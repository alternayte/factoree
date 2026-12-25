---
title: Commands
description: "The commands of the Factoree image, with the environment that each one needs and its exit codes."
generated: true
editUrl: false
sidebar:
  order: 8
---

The image `ghcr.io/alternayte/factoree` takes one command as its argument.

```sh
docker run --rm ghcr.io/alternayte/factoree --version
```

Without a command that it knows, the image prints the usage and exits with `64`.

## `api`

Serves the web UI, the HTTP API and the webhooks. It is the default command of the image. Until setup is complete, its log shows the setup token at each start.

**Needs:** Each required variable of the [environment](/reference/environment/).

| Exit code | Meaning |
|---|---|
| `1` | A variable is missing or not valid, or an error stopped the process. |

## `worker`

Runs the workflows and creates the sandboxes. It serves `/healthz`, `/readyz` and `/metrics` on its own port.

**Needs:** Each required variable of the [environment](/reference/environment/).

| Exit code | Meaning |
|---|---|
| `1` | A variable is missing or not valid, or an error stopped the process. |
| `78` | Open runs cannot continue on this release. The log names them. Start the old release again, and let the runs end in drain mode. |

## `migrate`

Applies the database migrations. Run it before you start a new release.

**Needs:** `FACTOREE_DATABASE_URL` only.

| Exit code | Meaning |
|---|---|
| `0` | The database is up to date. |
| `78` | `FACTOREE_DATABASE_URL` is not set. |
| Other | A migration failed, or the database does not answer. The output names the cause. |

## `upgrade-check`

Checks if this release can continue the open runs. Run it with the new image before you replace the old release.

**Needs:** Each required variable of the [environment](/reference/environment/).

| Exit code | Meaning |
|---|---|
| `0` | Each open run can continue on this release. |
| `78` | At least one open run cannot continue. The output lists each one. |
| `1` | The check itself failed, for example because Temporal does not answer. |

## `rotate-key`

Encrypts each stored credential again, from the old master key to the new one, in one transaction.

**Needs:** `FACTOREE_DATABASE_URL`, `FACTOREE_MASTER_KEY` with the new key, and `FACTOREE_MASTER_KEY_PREVIOUS` with the old key.

| Exit code | Meaning |
|---|---|
| `0` | Each credential uses the new key. The output counts them for each table. |
| `78` | A key is missing or not valid, or both keys are equal. |
| `1` | One credential does not open with either key, or the database does not answer. Nothing changed. |

## `--version`

Prints the version, the commit and the build date. `version` does the same.

**Needs:** Nothing.

| Exit code | Meaning |
|---|---|
| `0` | Always. |

## `--help`

Prints the list of the commands. `help` and `-h` do the same.

**Needs:** Nothing.

| Exit code | Meaning |
|---|---|
| `0` | Always. |
