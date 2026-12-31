---
title: Refine
description: "How the refiner turns an issue into criteria that a check can prove, what Factoree accepts by itself, and what it refuses to build."
sidebar:
  order: 3
---

The [refiner](/reference/glossary/#refiner) turns the issue into acceptance criteria, each with a check that can prove it. It reads the code before anyone changes it. It proposes, and Factoree decides which proposals to accept.

**In:** the issue, the first criteria, the [context contract](/concepts/run/context-contract/) and the code at the base commit. **Out:** accepted criteria, and a list of what Factoree does not build.

## What happens

1. The run waits for a free run slot of the product (`QUEUED`), then for room on a sandbox provider.
2. Factoree creates the [work sandbox](/reference/glossary/#work-sprite), checks out the base commit and runs the bootstrap (`PREPARING`).
3. The refiner starts as a fresh session (`REFINING`). It reads the code, the images, the verify commands and read-only copies of the other repositories of the product. It must not change a file.
4. It returns one proposal as data. Factoree checks each part of it with fixed rules.

## Stated, implied and new criteria

Each criterion carries its origin. A stated or implied criterion also carries an exact quote of the issue. A new one has no quote.

| Origin | Meaning | What Factoree does |
|---|---|---|
| Stated | A sentence of the issue says it. | Accepts it when a check can prove it. |
| [Implied](/reference/glossary/#implied-criterion) | No sentence says it, but the quoted sentence directly implies it. | The same, and names it under **Needs your attention** in the [proof pack](/reference/glossary/#proof-pack) in Linear. |
| [New](/reference/glossary/#new-criterion) | It adds behaviour that no sentence implies. | Does not build it. The pull request lists it as not built. |

Factoree looks for the quote in the title, the description and the comments. When it does not find the quote, the criterion counts as new.

```mermaid
flowchart TD
    accTitle: What Factoree does with a proposed criterion
    accDescr: A criterion that the issue states or implies, with a quote that Factoree finds, goes on. Any other one is not built. A criterion with a check that Factoree can run is accepted. One that a person must judge on a page becomes a screenshot. One with no check is a requirement only.
    A["Criterion from the refiner"] --> B{"Stated or implied, with a quote from the issue?"}
    B -- "no: counts as new" --> N["Not built"]
    B -- yes --> D{"What can prove it?"}
    D -- "a check that Factoree can run" --> F["Accepted"]
    D -- "only a person, on a page" --> E["Needs your eye"]
    D -- "no check" --> X["Requirement without a check"]
```

A criterion also names its check, and what that check must give on the code before the change: fail or pass. The [validation contract](/concepts/run/validation-contract/) freezes both.

## Criteria that no check can prove

The implementer and the reviewer get such a criterion as a requirement. The reviewer looks for it in the change. It never counts as proven.

| Case | Where you see it | What happens to the run |
|---|---|---|
| Only a person can judge it on a page, for example "the button has a visible border" | A screenshot under **Needs your eye**, in the pull request and in the proof pack | The run goes on with its other criteria. |
| No check can prove it at all, for example "do not add a dependency" | **Needs your attention** | The run goes on with its other criteria. |
| The issue asks only for a look | The same as the first case | The refiner adds one check that the page still shows the element, so the run goes on. |
| Factoree accepted no criterion | Linear | Factoree uses the criteria or the sentences of the issue, and chooses a check for each one by its words. When it finds no check for one of them, the run ends with [`VALIDATION_MANUAL_REQUIRED`](/reference/end-reasons/#validation_manual_required) before any code is written. |

Borders, colours, fonts, spacing and sizes belong to the first case, because a browser check reads only text and whether an element shows.

## Questions

The refiner can find a point that the issue leaves open. For each one, it proposes an answer with a reason or a source. Factoree takes the proposed answer [as decided](/reference/glossary/#determined-proposal), posts it in Linear and lists it under **Needs your attention**. It does not wait for you. If the answer is wrong, request a change on the pull request, or reply in Linear while the pull request is open.

At this point Factoree asks you, and waits, in two cases only. Two sources of the same authority disagree. Or the issue needs a fact that only a person has, such as a phone number: the refiner then quotes the sentence that needs it, and it reads the issue again with your answer. Questions that you wrote in the issue come earlier, in [Delegate and route](/concepts/run/delegate-and-route/).

## Other parts of the proposal

- **More documents.** The refiner searches the context sources of the product and selects what the implementer needs.
- **Another repository.** It can add a repository of the product as a target, when it cites the file and the line that need the change. Factoree then freezes the context again and prepares the sandbox again.
- **Missing hosts.** It names each host that the work needs and the sandbox cannot reach.
- **Spec delta.** With [OpenSpec](/guides/configure/openspec/) on, it proposes the requirements that the change adds, modifies or removes. This [spec delta](/reference/glossary/#spec-delta) freezes with the validation contract.

## What can go wrong

| Event | Result |
|---|---|
| The proposal has more criteria than **Refiner criteria limit** (20 by default), in **Limits** on the product page | The refiner gets one chance to correct it. Then [`REFINEMENT_UNAVAILABLE`](/reference/end-reasons/#refinement_unavailable). Split the issue or raise the limit. |
| The refiner changed a file, or its proposal is not usable | `REFINEMENT_UNAVAILABLE` |
| The work needs a host that the sandbox cannot reach | [`CONFIGURATION_INVALID`](/reference/end-reasons/#configuration_invalid), with the host in the message. Allow the host, then reply. |
| The session writes no output for the [silence limit](/reference/glossary/#silence-limit) | Factoree starts one new session. A second silence ends the run with [`AGENT_HUNG`](/reference/end-reasons/#agent_hung). |
| The model provider does not answer | Factoree tries 3 sessions, then ends the run with [`PROVIDER_UNREACHABLE`](/reference/end-reasons/#provider_unreachable). |

## The example issue

The [example issue](/concepts/run/overview/#the-example-issue) of these pages, "Library count is wrong for one title and for a search", asked for two things:

> With one title in the library, the page says "1 titles". It must say "1 title".
>
> With text in the search box of the library, the list gets shorter but the count stays the same. The count must be the number of titles that the list shows.

The refiner worked for 109 seconds and made five criteria:

| Criterion | Origin |
|---|---|
| One title and no search text: "1 title" | Stated |
| With search text, the count equals the number of titles the list shows | Stated |
| Two or more titles and no search text: "2 titles" stays | Stated |
| The search leaves one title: "1 title" | Implied |
| The search matches nothing: "0 titles" | Implied |

Factoree gave the reason for each implied one. For both, it cited the last sentence of the issue text above.

The refiner also found a gap: the issue does not say if the count shows "0 titles" or is hidden when the search matches nothing. It proposed "0 titles" and cited the same sentence. Factoree took the answer and asked nobody. It listed all of this under **Needs your attention**. No criterion was new.

## Next

- [Validation contract](/concepts/run/validation-contract/): the criteria freeze.
- [Agent roles](/concepts/system/agent-roles/): the limits of each agent.
- [Answer questions](/guides/work/answer-questions/): when Factoree waits for you.
