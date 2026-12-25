---
title: Context contract
description: "The frozen list of sources that a run may rely on: what Factoree collects, how it ranks two sources that disagree, and what the agents see."
sidebar:
  order: 4
---

The [context contract](/reference/glossary/#context-contract) is the frozen list of sources that a run relies on. Each item has a version, an authority and a reason. So an agent works from known documents of one commit, and you can see later what it knew.

Factoree builds the contract itself, before a sandbox starts. It reads the files through GitHub and runs no code of the repository.

**In:** the goal and the target repositories. **Out:** a contract with a SHA-256, and a pinned base commit for each repository. An edit of the issue after this point changes nothing in the run. The set of repositories closes with the [validation contract](/concepts/run/validation-contract/).

```mermaid
flowchart TD
    accTitle: How the context contract freezes
    accDescr: Factoree pins the commit, collects items, ranks them and freezes the first version. The refiner can add a document or cite a conflict. Authority resolves a conflict, or a person answers. A new version then freezes.
    A["Pin the base commit"] --> B["Collect and classify the sources"]
    B --> C["Freeze the first version"]
    C --> D["Refiner reads the code and the sources"]
    D --> E{"New document, conflict or target?"}
    E -- no --> Z["The first version stays"]
    E -- "document or target" --> N["Freeze a new version"]
    E -- conflict --> F{"One source has more authority?"}
    F -- yes --> N
    F -- no --> Q["Ask in Linear"]
    Q -- answer --> N
```

## What Factoree does

1. **It pins the commit.** Each repository gets the commit SHA of its default branch. The whole run works from this commit, also when the branch moves.
2. **It collects the sources:** the issue, `.factoree/config.yaml`, the root README, Markdown in `docs/`, accepted decision records, API contracts such as OpenAPI, AsyncAPI, Protocol Buffers and GraphQL files, tests, and OpenSpec specs. It takes a source file only when its path contains a topic word of the issue. It leaves out a decision record that is superseded, deprecated or rejected.
3. **It adds reference repositories.** It can select at most 3 other repositories by itself, to read only.
4. **It classifies each item.** The first items, up to 20 and 64 KiB, are `required`: the agents get them first. Images of the issue, and documents that the refiner selects, are `required` on top of this limit. The others are `reference`: the agents get their names and can open them. The repository itself is `discoverable`.
5. **It checks the identity.** `.factoree/config.yaml` at the pinned commit must name the product of the run.
6. **It freezes the contract.** The contract holds the hash of each required item and not its text. Only the quotes of a conflict are stored.

A run at `L0` ends here with a report.

### External documents

A product can have [context sources](/guides/connect/context-sources/), for example another repository or an MCP server. Factoree searches them with the words of the issue. A hit is only a [suggestion](/reference/glossary/#context-suggestion). It joins the contract when the refiner opens it and selects it.

The refiner searches through the [context gateway](/reference/glossary/#context-gateway), an MCP server of Factoree with a token for that session. When the sandbox cannot reach it, the refiner works without the search, and the suggestions join as they are. The run page shows each search in **Context search**.

## When two sources disagree

Factoree compares sources of the same kind only. The first one in each row wins:

| Question | Order of authority |
|---|---|
| What the product must do | The decision in the issue, an approved product spec, product documents |
| How the system is built | An accepted decision record, an approved architecture spec, architecture documents, the README |
| What an interface looks like | The machine-readable contract, contract tests, API documents, other text |

Architecture documents are the Markdown files that `context.authority` in `.factoree/config.yaml` names, and the OpenSpec specs of the repository. The agents can read the other files in `docs/`, but such a file is never one side of a conflict. Source code and tests are never one side either. They are evidence of what the code does now.

A [conflict](/reference/glossary/#context-conflict) exists only when the refiner quotes both items and Factoree finds both quotes in the pinned files. An opinion of the refiner is not enough. When both have the same authority, Factoree asks you which one governs.

## What can go wrong

| Event | Result |
|---|---|
| Nobody answers which source governs | [`CONTEXT_UNRESOLVED`](/reference/end-reasons/#context_unresolved) |
| A repository or a branch does not exist, or the GitHub App cannot read it | [`CONFIGURATION_INVALID`](/reference/end-reasons/#configuration_invalid) |
| The configuration names another product | The run ends as `BLOCKED_ROUTING` |
| Factoree cannot read one of the first files | The run continues. The item becomes `discoverable`. |

## In FAC-107

The contract held 179 items of `alternayte/anthology` at one commit, and no conflict:

| Kind | Items |
|---|---|
| Source files | 148 |
| Tests | 27 |
| The issue | 1 |
| `.factoree/config.yaml` | 1 |
| README | 1 |
| Machine-readable contract, `openapi.json` | 1 |

The proof pack listed 12 of them, among them the configuration, the README and the test files. The refiner cited no conflict and added no repository, so Factoree asked nothing.

## Next

- [Refine](/concepts/run/refine/): the agent that reads these sources first.
- [Context sources](/guides/connect/context-sources/): connect documents outside the repository.
- [Limits and defaults](/reference/limits/#context): the limits of the context.
