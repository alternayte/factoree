---
title: Implement
description: "What the implementer receives, what it may do in the work sandbox, and how Factoree takes the change out as a patch with a hash."
sidebar:
  order: 6
---

The [implementer](/reference/glossary/#implementer) writes the change in the work sandbox. When it finishes, Factoree takes the change out as a patch. The patch is the only result that counts: what the agent says about its work is never evidence.

**In:** the frozen contracts and the repository. **Out:** a patch against the base commit, with its SHA-256.

```mermaid
flowchart LR
    accTitle: The boundary between the implementer and the check sandbox
    accDescr: The implementer works in the work sandbox. Factoree captures the patch, scans it for secrets and applies it to a clean base commit in a new check sandbox.
    subgraph W["Work sandbox"]
      A["Implementer changes files"] --> B["Files that differ from the base commit"]
    end
    B --> C["Factoree captures the patch and its hash"]
    C --> D{"Secret in the patch?"}
    D -- yes --> R["Repair"]
    D -- no --> E
    subgraph K["New check sandbox"]
      E["Base commit plus the patch"]
    end
```

## What the implementer receives

- The goal, and each decision that Factoree or a person recorded.
- The whole [validation contract](/concepts/run/validation-contract/), and the [context contract](/concepts/run/context-contract/) with its required items.
- The constraints of the issue, and each requirement that no check can prove, such as "the button has a visible border".
- The images of the issue.
- The repository, ready to work: the bootstrap ran before. Reference repositories are there to read only.
- The instructions and skills of the repository, and the skills of the [skill registry](/guides/connect/skill-registry/).
- The verify commands that Factoree runs afterwards, and the hosts that the sandbox reaches.
- In a [repair](/concepts/run/repair/), the findings of the failed attempt.

It never receives a Linear token, a GitHub credential that can write, or a production secret. See [Security model](/concepts/system/security-model/).

## What it may do

It may change files in the target repositories, run commands and run the checks itself. A check that it runs helps the agent and proves nothing.

It must not:

- change the validation contract,
- push to a git remote,
- write to a reference repository,
- work around a host that the sandbox refuses, for example with a copy of a package,
- change files in `openspec/`, when OpenSpec is on. Factoree writes them.

When the change also needs a repository outside the run, the implementer names it. Factoree lists it as not built.

## How Factoree takes the change

1. The session ends. Factoree uses its own git to compare the files with the base commit.
2. It computes the SHA-256 of the difference. This hash names the attempt from now on.
3. It scans the patch for secrets. A patch with a secret never reaches a check sandbox. The implementer gets a repair to remove it.
4. It builds a new sandbox from the base commit and applies the patch there. [Verify](/concepts/run/verify/) starts.

A repair uses the same work sandbox, so it continues from the current files.

## What can go wrong

| Event | Result |
|---|---|
| The agent does not finish the change | [`IMPLEMENTATION_FAILED`](/reference/end-reasons/#implementation_failed), with the last output of the agent. No repair starts. |
| The work needs a host that the sandbox refuses | [`CONFIGURATION_INVALID`](/reference/end-reasons/#configuration_invalid), with the host. Allow it, then reply in Linear. |
| No output for the [silence limit](/reference/glossary/#silence-limit) | Factoree stops the session and resumes it once. This costs one repair. After a second silence, or with no repair left, the run ends with [`AGENT_HUNG`](/reference/end-reasons/#agent_hung). |
| The model provider does not answer | Factoree tries 3 sessions, and can use a new work sandbox for the last one. This costs no repair. Then [`PROVIDER_UNREACHABLE`](/reference/end-reasons/#provider_unreachable). |
| The run reaches its cost cap | [`COST_CAP_REACHED`](/reference/end-reasons/#cost_cap_reached) |
| The patch still holds a secret and no repair is left | [`SECRET_IN_PATCH`](/reference/end-reasons/#secret_in_patch) |

## The example issue

The [example issue](/concepts/run/overview/#the-example-issue) of these pages asks a demo app to show the right count of titles.

The implementer worked for 13 seconds, in 5 turns, and its session cost $0.0055. It ran on opencode with the effort `max`. The patch changed one line of the library page:

```diff
-              {items.length} titles
+              {filtered.length} {filtered.length === 1 ? 'title' : 'titles'}
```

One line answers both bullet points. `filtered` holds the titles that the list shows, so the count follows the search. The condition gives "title" for one and "titles" for every other number.

The patch had 663 bytes and touched one file. Factoree named it by the hash `2ec788022c2e…`, and the same hash appears again when it publishes. The first attempt passed, so the implementer ran once.

## Next

- [Verify](/concepts/run/verify/): the first checks on the patch.
- [Models and runners](/guides/connect/models-and-runners/): choose the model of each role.
- [Egress and credentials](/concepts/system/egress-and-credentials/): what a sandbox reaches.
