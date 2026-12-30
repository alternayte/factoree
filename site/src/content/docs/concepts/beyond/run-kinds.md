---
title: Kinds of run
description: "Every kind of work that Factoree starts: what starts it, what it may change, and what it costs."
sidebar:
  order: 1
---

Factoree has six kinds of [run](/reference/glossary/), and several background jobs that are not runs. A person starts most of them. Some start by themselves.

One rule covers all of them: an agent claim is never evidence. Factoree runs the checks and decides from the results.

## The six kinds of run

| Kind | What starts it | What it leaves when it succeeds |
|---|---|---|
| New run | A person delegates a Linear issue to Factoree. Error watch and QA sweeps also delegate an issue that they proved. A merged setup delegates its [app-change issues](/reference/glossary/#app-change-issue). | A new pull request. At L0 and L1, a report. |
| Follow-up run | A person replies in the agent session of a failed run, or after a failed deploy. Also error watch, when an error continues after its fix. | The same as a new run. |
| Recovery run | Factoree starts it by itself, once, after a fault outside the issue, the configuration and the change. | The same as a new run. |
| PR follow-up run | A finding of a review app, a failed CI check, a human decision, or a base conflict on an open Factoree pull request. | One new verified commit on that pull request, or an answer. |
| Bring-current run | GitHub reports a merge conflict, or an L4 merge needs an up-to-date branch. | A merge commit of the base. No agent runs. |
| Trial (Preview) | A workspace admin starts a benchmark. | A result on the benchmark page. It publishes nothing and posts nothing. |

```mermaid
flowchart TD
    accTitle: How one kind of run leads to another
    A["A person delegates an issue"] --> B["New run"]
    B -->|passes| C["Open pull request"]
    B -->|"fails, a person replies"| D["Follow-up run"]
    B -->|"fails on an outside fault"| E["Recovery run"]
    B -->|"fails, a person asks for the draft"| F["Draft pull request"]
    D --> C
    E --> C
    C -->|"finding, failed check or human decision"| G["PR follow-up run"]
    C -->|"base conflict, or an L4 merge needs the new base"| H["Bring-current run"]
    H -->|"conflict or failed check"| G
```

[One run from start to end](/concepts/run/overview/) explains the stages of a new run.

## Follow-up run

A reply starts a follow-up run after `FAILED`, `FAILED_REVIEW`, `STALE_BASE` or `FAILED_CONFIGURATION`. It also starts one when the deploy of the merged change failed. The reply becomes a decision. The follow-up run refines again, with a new sandbox, a new repair budget and its own cost cap. After a failed run, it reads the last findings and the last patch as reference.

Factoree starts one by itself in one case: [error watch](/concepts/beyond/error-watch/) measures that a production error continues after its fix.

Otherwise, a reply to an ended run starts nothing. While a pull request is open, a reply in Linear is a human decision on that pull request.

## Recovery run

A recovery run starts after these end reasons: `INTERNAL_ERROR`, `PROVIDER_UNREACHABLE`, `REFINEMENT_UNAVAILABLE`, `REVIEW_UNAVAILABLE`, `VALIDATION_BLOCKED` and `PUBLICATION_FAILED`. It does not start when a new run would meet the same refusal: GitHub or the repository refused the push, the configuration blocked the checks, or the change touched a protected file of Factoree. It starts at once, or 10 minutes later after `PROVIDER_UNREACHABLE`. While it waits, its state is `WAITING_FOR_RECOVERY` and it holds no slot.

It takes the human answers of the failed run and what is left of its cost cap. Factoree starts none when:

- the failed run was a PR follow-up run or a bring-current run
- the failed run was itself a recovery run
- a human reply already started another run
- the run has a pull request
- the run changes two or more repositories
- the cost cap is spent.

A stop or a reply cancels a recovery run that has not started.

## PR follow-up run

A PR follow-up run keeps the pull request and starts from its head. Three things start it:

- **A review app or a CI check.** Factoree starts it by itself. It starts none for a check that also fails on the base. The limit is 3 per pull request. You set it in **Automatic follow-ups per PR**, from 1 to 20.
- **A human decision.** This is a "request changes" review, a mention of Factoree by a person with write access, or a reply in Linear. It has no limit.
- **A base conflict**, or a failed check after a clean merge of the base. It has no limit.

After a review, a failed check or a request of a person, Factoree first waits until the pull request is quiet for 2 minutes. A base conflict has no such wait. Each new event starts the 2 minutes again. A review app check that stays pending holds the wait for at most 30 minutes. The run can start earlier, when each review app has finished.

A fresh reviewer session reads the findings of review apps and keeps only those with a concrete defect. A blocker or a confirmed major of Sayso, a review app, skips this step. When a person requests a change and names a finding, the person decides, whatever this session says. When nothing is left to repair, an automatic run ends and changes nothing. A run that has only questions to answer, and nothing to repair, answers them and ends as `ANSWERED`. A run also ends as `ANSWERED`, with no commit, when Sayso withdrew each finding that the implementer contested. (Preview)

The run stops when a person pushes to the branch, or when the pull request merges or closes. One runs at a time per pull request.

## Bring-current run

Factoree merges the base into the branch on its own checkout. It checks the merge in a check sandbox with the stored checks and no agent. It pushes the merge commit only when the checks pass, and it never force-pushes. A conflict or a failed check pushes nothing and starts a PR follow-up run.

It uses a run slot and sandbox slots. It has no model cost.

## Trial

A trial starts from the base commit and the frozen contracts of a past run, so no refiner runs. The implementer has no web tools and reaches no GitHub host. The stored checks judge the result, and a fresh reviewer reads the change. See [Benchmarks](/concepts/beyond/benchmarks/).

## The draft of a failed run

A person can publish the last patch of a failed run as a draft pull request. This starts no agent and no sandbox. The run then has the state `DRAFT_PUBLISHED`. See [Stop, draft or retry](/guides/work/stop-draft-retry/).

## Work that is not a run

| Work | What starts it | What it may change |
|---|---|---|
| [Setup run](/concepts/beyond/setup-runs/) | A person. Also Factoree, after merged app changes or a sandbox fault. | A pull request with the configuration of the repository |
| [Retro](/concepts/beyond/retro/) | A schedule or a person | Nothing. It proposes findings. |
| [Self retro](/concepts/beyond/retro/#self-retro) | A schedule or an install admin | Nothing. It proposes findings about Factoree. |
| [Error watch](/concepts/beyond/error-watch/) (Preview) | Factoree, every 15 minutes, for an active product with an enabled error source | Creates Linear issues. It delegates the reproduced ones. |
| [QA sweep](/concepts/beyond/qa-sweeps/) | A schedule or a person | Creates and delegates Linear issues for proven, confirmed faults |
| [Test review](/concepts/beyond/test-reviews/) (Preview) | A person, or a retro when the product allows it | Nothing. It proposes findings. |
| Build-ahead | A new bootstrap key on the default branch, an accepted repository, a changed allow list or host credential, or a changed sandbox image, size or provider | A new warm snapshot. No agent runs. |

Schedules are off by default. Test reviews, error investigations, QA sweeps and trials give their sandbox to a run when a run needs it and no other room is left.

## What costs money

Each agent session costs model tokens. The sessions of runs, trials, setup runs, retros, test reviews, error investigations and QA sweeps count toward the monthly budget of the product. The self retro uses a credential of the install and counts toward no product. Bring-current runs, build-ahead and drafts start no agent.

## Read what a session did

Turn on **Keep transcripts** in the "Retro data" section of the product page. It is off by default, and it applies to later sessions only. The **Transcripts** section of the run page then lists each kept transcript with its role, attempt, size and time. A transcript shows each message, each tool call with its input and duration, and each tool result. **Download text** gives the text, up to 32 MiB.

Factoree redacts a transcript before it stores it, and keeps it for 30 days by default. Every member of the workspace can read it, in the UI or with the [API](/guides/background/api-keys-and-scripts/).

## Related

- [Agent roles](/concepts/system/agent-roles/)
- [Autonomy levels](/concepts/system/autonomy-levels/)
- [Run states](/reference/run-states/)
