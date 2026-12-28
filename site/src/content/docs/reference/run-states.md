---
title: Run states
description: "Each state of a run, what it means, what you do about it and what the run holds while it is there."
generated: true
editUrl: false
sidebar:
  order: 3
---

A run has one state at a time. The run page and the API show the names below. A run slot counts against **Parallel runs** of the product. Sandbox slots count against the live sandbox limit of the provider.

## States of an open run

| State | Meaning | What you do | What it holds |
|---|---|---|---|
| `RECEIVED` | Factoree accepted the delegation and created the run. | Nothing. Factoree continues by itself. | Nothing |
| `REFINING` | Factoree turns the issue into criteria and checks. The status appears twice: first while Factoree reads the issue, and again while the refiner reads the code. | Nothing. Factoree continues by itself. It can ask a question in Linear. | Nothing at first. While the refiner works: a run slot and its sandbox slots. |
| `WAITING_FOR_INPUT` | Factoree asked a question in Linear and waits for the answer. | Answer the question in the Linear thread. Without an answer in 24 hours, the run ends. | No slot. After preparation the work sandbox stays, until a run needs its room. |
| `RESOLVING_CONTEXT` | Factoree collects and freezes the context of the run from its sources. | Nothing. Factoree continues by itself. | Nothing |
| `BUILDING_VALIDATION_CONTRACT` | Factoree freezes the assertions that define success, before any code changes. | Nothing. Factoree continues by itself. | A run slot and its sandbox slots |
| `QUEUED` | The product already runs its maximum number of parallel runs. The queue follows the order of delegation. A run that got its answer also waits here for a slot. | Wait, or raise **Parallel runs** on the product page. | Nothing |
| `PREPARING` | Factoree creates the work sandbox, checks out the code and runs the bootstrap. It also waits here when no sandbox provider has room. | Nothing. Factoree continues by itself. When it stays here, check the sandbox providers in **Install settings**. | A run slot and its sandbox slots |
| `IMPLEMENTING` | The implementer changes the code in the work sandbox. | Nothing. Factoree continues by itself. | A run slot and its sandbox slots |
| `VERIFYING` | Factoree runs the verify commands of the repository on the captured patch, in a new check sandbox. | Nothing. Factoree continues by itself. | A run slot and its sandbox slots |
| `USER_VALIDATING` | Factoree runs the checks of the validation contract against the change. | Nothing. Factoree continues by itself. | A run slot and its sandbox slots |
| `REVIEWING` | A fresh reviewer reads the change, and Factoree waits for its report. | Nothing. Factoree continues by itself. | A run slot and its sandbox slots |
| `REPAIRING` | A check failed. The implementer gets the failure and tries again within the repair budget. | Nothing. Factoree continues by itself. | A run slot and its sandbox slots |
| `PUBLISHING` | Factoree reproduces the verified patch in a clean checkout, pushes it and opens the pull request. | Nothing. Factoree continues by itself. | A run slot and its sandbox slots |
| `BLOCKED_TARGET` | The product has several repositories, and Factoree asked in Linear which one to change. | Answer with the repository. Without an answer in 24 hours, the run ends. | Nothing |
| `WAITING_FOR_BLOCKERS` | An open Linear issue blocks this one. | Finish the blocker or remove the relation. Factoree then starts the run. | Nothing |
| `WAITING_FOR_UPDATE` | Drain mode was on when the run arrived. | Turn off drain mode or upgrade the worker. Factoree then starts the run. | Nothing |
| `WAITING_FOR_BUDGET` | The product spent its monthly budget. | Raise the monthly budget on the product page, or wait for the next month in UTC. | Nothing |
| `WAITING_FOR_RECOVERY` | Factoree starts this run by itself after a fault outside the issue. It starts at once, or 10 minutes after the model provider was unreachable. **Preview.** | Nothing. Factoree continues by itself. | Nothing |

## States of an ended run

A failed run becomes `DRAFT_PUBLISHED` when a person publishes its last patch as a draft.

| State | Meaning | What you do | What it holds |
|---|---|---|---|
| `READY_FOR_HUMAN` | The run passed. The pull request is open, and the proof pack is in Linear. | Review the pull request and merge it. At L4, the rules of the repository can merge it. | No slot. The work sandbox stays until its age passes the sandbox retention of the product. |
| `REPORTED` | A run at L0 or L1 posted its report in Linear. These levels open no pull request. | Read the report. To get a pull request, raise the autonomy level and delegate the issue again. | No slot. The work sandbox stays until its age passes the sandbox retention of the product. |
| `ANSWERED` | A PR follow-up run answered the questions on the pull request, or found that a CI check failed for a reason that no change repairs. It pushed no commit. | Read the answers on the pull request. For a failed check, remove the cause and run the check again. | No slot. The work sandbox stays until its age passes the sandbox retention of the product. |
| `STALE_BASE` | The base branch moved and the patch no longer applied. Only an old release writes this status. | Reply in the Linear thread to start a follow-up run on the new base. | No slot. The work sandbox stays until its age passes the sandbox retention of the product. |
| `FAILED_CONFIGURATION` | The configuration of the repository, the product or the install stopped the run. | Read the message and repair what it names. Then reply in the Linear thread to start a follow-up run. | No slot. The work sandbox stays until its age passes the sandbox retention of the product. |
| `FAILED` | The run stopped. Its end reason says why. | Find the end reason on the [End reasons](/reference/end-reasons/) page. A reply in the Linear thread starts a follow-up run. | No slot. The work sandbox stays until its age passes the sandbox retention of the product. |
| `FAILED_REVIEW` | The review still has a blocking finding, and the repair budget is spent. | Read the finding. Reply with guidance to start a follow-up run, or reply `publish as draft` to get the last patch. Factoree publishes no draft while the review names a `blocker`. | No slot. The work sandbox stays until its age passes the sandbox retention of the product. |
| `CANCELLED` | A person stopped the run. | Delegate the issue again to start a new run. | No slot. The work sandbox stays until its age passes the sandbox retention of the product. |
| `BLOCKED_ROUTING` | The configuration of the target repository names a different product than the one that owns the run. | Correct the product or the team key in the `identity` block of the repository. Then delegate the issue again. A reply starts nothing. | Nothing |
| `DRAFT_PUBLISHED` | The run failed, and a person asked for its last patch. Factoree published it as a draft pull request. The end reason stays. | Finish the change on the draft by hand. Factoree never marks it ready. | No slot. The work sandbox stays until its age passes the sandbox retention of the product. |
