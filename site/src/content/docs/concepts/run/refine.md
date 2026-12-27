---
title: Refine
description: "How the refiner turns an issue into criteria that a check can prove, what Factoree accepts by itself, and what it refuses to build."
sidebar:
  order: 3
---

The [refiner](/reference/glossary/#refiner) turns the issue into acceptance criteria, each with a check that can prove it. It reads the code before anyone changes it. It proposes, and Factoree decides which proposals to accept.

**In:** the issue, the first criteria, the [context contract](/concepts/run/context-contract/) and the code at the base commit. **Out:** accepted criteria, and a list of what Factoree does not build.

```mermaid
flowchart TD
    accTitle: What Factoree does with a proposed criterion
    accDescr: A criterion with an exact quote of the issue and a check that Factoree can run is accepted. A new criterion is not built. One that a person must judge on a page becomes a screenshot. Any other one goes to the implementer and the reviewer without a check.
    A["Criterion from the refiner"] --> B{"Quote found in the issue text?"}
    B -- no --> N["Not built"]
    B -- yes --> C{"Stated or implied?"}
    C -- "neither: new" --> N
    C -- yes --> D{"Factoree can run its check?"}
    D -- yes --> F["Accepted"]
    D -- "no: a person must judge a page" --> E["Needs your eye"]
    D -- no --> X["Requirement without a check"]
```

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
| [Implied](/reference/glossary/#implied-criterion) | No sentence says it, but the quoted sentence directly implies it. | The same, and names it under **Needs your attention**. |
| [New](/reference/glossary/#new-criterion) | It adds behaviour that no sentence implies. | Does not build it. The pull request lists it as not built. |

Factoree looks for the quote in the title, the description and the comments. When it does not find the quote, the criterion counts as new.

A criterion also names its check, and what that check must give on the code before the change: fail or pass. The [validation contract](/concepts/run/validation-contract/) freezes both.

A criterion that only a person can judge, for example "the page looks calm" or "the button has a visible border", becomes a screenshot under **Needs your eye** when it is visible on a page. Borders, colours, fonts, spacing and sizes always go there, because a browser check reads only text and whether an element shows. The implementer and the reviewer get it as a requirement. The same is true for a criterion that no check can prove at all, for example "do not add a dependency". The reviewer looks for each one in the change, and none of them counts as proven. It never fails the run while the refiner has at least one other criterion. When an issue asks only for a look, the refiner adds one check that the page still shows the element, so the run goes on. When it has no criterion with a check, Factoree uses the sentences of the issue as the criteria. If only a person can judge one of them, the run ends with `VALIDATION_MANUAL_REQUIRED` before any code is written.

## Questions

The refiner can find a point that the issue leaves open. For each one, it proposes an answer with a reason or a source. Factoree takes this [determined proposal](/reference/glossary/#determined-proposal), posts it in Linear and lists it under **Needs your attention**. It does not wait for you. If the answer is wrong, request a change on the pull request, or reply in Linear while the pull request is open.

At this point Factoree asks you, and waits, in two cases only. Two sources of the same authority disagree. Or the issue needs a fact that only a person has, such as a phone number: the refiner then quotes the sentence that needs it, and it reads the issue again with your answer. Questions that you wrote in the issue come earlier, in [Delegate and route](/concepts/run/delegate-and-route/).

## Other parts of the proposal

- **More documents.** The refiner searches the context sources of the product and selects what the implementer needs.
- **Another repository.** It can add a repository of the product as a target, when it cites the file and the line that need the change. Factoree then freezes the context again and prepares the sandbox again.
- **Missing hosts.** It names each host that the work needs and the sandbox cannot reach.
- **Spec delta.** (Preview) With [OpenSpec](/guides/configure/openspec/) on, it proposes the requirements that the change adds, modifies or removes. This [spec delta](/reference/glossary/#spec-delta) freezes with the validation contract.

## What can go wrong

| Event | Result |
|---|---|
| The proposal has more criteria than **Refiner criteria limit** (20 by default) | The refiner gets one chance to correct it. Then [`REFINEMENT_UNAVAILABLE`](/reference/end-reasons/#refinement_unavailable). Split the issue or raise the limit. |
| The refiner changed a file, or its proposal is not usable | `REFINEMENT_UNAVAILABLE` |
| The work needs a host that the sandbox cannot reach | [`CONFIGURATION_INVALID`](/reference/end-reasons/#configuration_invalid), with the host in the message. Allow the host, then reply. |
| The session writes no output for the [silence limit](/reference/glossary/#silence-limit) | Factoree starts one new session. A second silence ends the run with [`AGENT_HUNG`](/reference/end-reasons/#agent_hung). |
| The model provider does not answer | Factoree tries 3 sessions, then ends the run with [`PROVIDER_UNREACHABLE`](/reference/end-reasons/#provider_unreachable). |

## In FAC-107

The refiner worked for 109 seconds. From two bullet points and one closing sentence it made five criteria:

| Criterion | Origin |
|---|---|
| One title and no search text: "1 title" | Stated |
| With search text, the count equals the number of titles the list shows | Stated |
| Two or more titles and no search text: "2 titles" stays | Stated |
| The search leaves one title: "1 title" | Implied |
| The search matches nothing: "0 titles" | Implied |

Factoree gave the reason for each implied one, for example:

> Factoree added the implied criterion "When the library search filters the list to exactly one title, the count under the Library heading reads "1 title"", because the ticket says "The count must be the number of titles that the list shows".

The refiner also found a gap: "When the library has titles but the search text matches none, should the count show "0 titles" or be hidden?" It proposed "0 titles" and cited the same sentence. Factoree took the answer and asked nobody. It listed all of this under **Needs your attention**. No criterion was new.

## Next

- [Validation contract](/concepts/run/validation-contract/): the criteria freeze.
- [Agent roles](/concepts/system/agent-roles/): the limits of each agent.
- [Answer questions](/guides/work/answer-questions/): when Factoree waits for you.
