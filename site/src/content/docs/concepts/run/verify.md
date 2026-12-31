---
title: Verify
description: "How Factoree runs the build, test and other verify commands of a repository on the captured patch, in a new sandbox, and what a failure does."
sidebar:
  order: 7
---

Factoree runs the verify commands of the repository itself, in a new sandbox that no implementer touched. Each attempt gets a new one. The work sandbox holds what the agent left there, such as files, packages and processes, so a pass in it proves nothing about the patch. A command passes only when it ends with exit code 0. No agent takes part, and no agent output counts.

**In:** the patch and its hash. **Out:** the result of each command, stored with its times, its exit code and the hashes of its output.

```mermaid
flowchart TD
    accTitle: Verification of one attempt
    accDescr: Factoree builds a new check sandbox, applies the patch, compares the hash and runs every verify command. All must pass. A failure starts a repair, or ends the run when no repair is left.
    A["New check sandbox from the base commit"] --> B["Apply the patch"]
    B --> C["Compare the patch hash"]
    C --> D["Bootstrap and services"]
    D --> E["Run every verify command"]
    E --> F{"All exit codes 0?"}
    F -- yes --> G["User validation and review"]
    F -- no --> H{"Repair left?"}
    H -- yes --> I["Repair"]
    H -- no --> J["VERIFICATION_FAILED"]
```

## What Factoree does

1. It deletes the [check sandbox](/reference/glossary/#check-sprite) of the attempt before, if there was one.
2. It builds a new one from the base commit, with `.factoree/config.yaml` of the base commit. So the patch cannot change the commands that judge it.
3. It applies the patch, captures it again in this sandbox and compares the hash. So the checks judge exactly the captured change, and Factoree later publishes that same patch.
4. It starts the services and runs the bootstrap.
5. It runs each command of `verify`, in the order of the configuration (`VERIFYING`). It runs all of them, also after a failure, so a repair gets every problem at once.

While the commands run, Factoree already builds a second check sandbox for the [reviewer](/concepts/run/validate-and-review/).

## How a command runs

| Point | Rule |
|---|---|
| Shell | `sh -c`, in the root of the repository |
| Environment | A clean one: `LANG=C.UTF-8`, the variables of the command, and the test secrets that the product marks for injection |
| Credentials | The credentials of the model runner are not visible to it. |
| Pass | Exit code 0. All commands together have at most 60 minutes, and never more than the time that the run has left. |
| Record | The command, start, end, exit code, and the SHA-256 of both outputs |
| Log | Only for a failed command, at most 32 KiB, with secrets removed |

You define the commands in `.factoree/config.yaml`. See [Write config.yaml](/guides/configure/write-config-yaml/).

## What can go wrong

| Event | Result |
|---|---|
| A command fails and a repair is left | [Repair](/concepts/run/repair/). The implementer gets the name, the command, the exit code and the log of each failure. |
| A command fails and no repair is left | [`VERIFICATION_FAILED`](/reference/end-reasons/#verification_failed). Factoree publishes nothing. |
| The kernel stopped a command because the sandbox had no memory, or the disk was full | The run ends as `FAILED_CONFIGURATION` and spends no repair, because the change is not the cause. Factoree starts a [setup run](/concepts/beyond/setup-runs/) for the repository. |
| The check sandbox cannot start | The run ends with the cause. The change is not judged. |

A repository whose tests fail on its default branch fails here too: repair the default branch first. The [setup run](/concepts/beyond/setup-runs/) proves the commands before the first run.

## The example issue

The [example issue](/concepts/run/overview/#the-example-issue) of these pages asks a demo app to show the right count of titles.

The check sandbox was ready 39 seconds after the implementer ended. The repository has three verify commands, and all passed on the first attempt:

| Name | Command | Time | Exit code |
|---|---|---|---|
| `build` | `DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1 dotnet build Anthology.slnx` | 8.8 s | 0 |
| `test` | `DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1 dotnet test Anthology.slnx` | 28.1 s | 0 |
| `web` | `cd src/Anthology/ClientApp && npm run generate && npx vite build` | 3.5 s | 0 |

These commands show that the app builds and that its existing tests pass. They do not show that the page says "1 title". The next stage proves that.

## Next

- [Validate and review](/concepts/run/validate-and-review/): prove each criterion.
- [Sandboxes](/concepts/system/sandboxes/): the sandboxes of a run.
- [Runs that fail](/troubleshoot/runs-that-fail/): find the cause of a failed command.
