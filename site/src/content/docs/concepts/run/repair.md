---
title: Repair
description: "What happens after a failed check: the findings that go back to the implementer, the budget of the run, and the failures that no repair can fix."
sidebar:
  order: 9
---

A [repair](/reference/glossary/#repair) is a new attempt of the implementer after a failed check. A run has 2 repairs by default. One budget covers the whole run, whatever failed.

**In:** the findings of the failed checks. **Out:** a new patch, which passes through every check again.

```mermaid
flowchart TD
    accTitle: The repair loop
    accDescr: A failure in verification, user validation or review leads to a repair while the budget lasts. The implementer then works again and every check runs again. With no budget left, the run fails.
    A["Implementer changes the code"] --> B["Verify commands"]
    B -- pass --> C["User validation"]
    C -- pass --> D["Review"]
    D -- pass --> E["Publish"]
    B -- fail --> F{"Repair left?"}
    C -- fail --> F
    D -- blocking finding --> F
    F -- yes --> A
    F -- no --> G["The run fails"]
```

## What Factoree does

1. It collects the findings: each failed command with its log, each failed assertion, and each blocking finding of the review. When user validation fails, it waits for the reviewer, so one repair gets both.
2. It counts the repair and says so in Linear.
3. It starts a new implementer session in the same work sandbox. The files of the last attempt are still there. The contracts stay frozen.
4. It captures a new patch, builds new check sandboxes and runs every check again: the verify commands, a new validation plan and a new review. A pass of an earlier attempt does not carry over.

## What starts a repair

| Failure | Words in the message |
|---|---|
| A verify command failed | "deterministic verification did not pass" |
| An assertion failed | "user validation did not pass" |
| The reviewer found a blocking defect | "the independent review found blocking findings" |
| The early Sayso review found a defect (Preview) | "the Sayso review found defects" |
| The patch holds a secret | "the patch adds a secret" |
| The implementer changed `openspec/` (Preview) | "the implementer changed openspec/, which Factoree writes itself" |

An implementer session that hangs also spends one repair, when one is left: Factoree resumes it once.

## What a repair cannot fix

On its own, each of these problems ends the run without a repair, because new code does not help:

- A check that Factoree could not run, or that needs a person.
- A review report that Factoree cannot use.
- A sandbox without enough memory or disk.
- A host that the sandbox refuses.
- An implementer that did not finish.
- A model provider that does not answer after 3 sessions.

An [unstable assertion](/concepts/run/validate-and-review/#user-validation) on its own starts no repair either. The run continues to a draft pull request.

## The budget

Set **Repair budget (attempts)** on the product page, from 0 to 10. A repository can set `repair.maxAttempts` in `.factoree/config.yaml`, which wins over the product. With 0, no repair starts.

When a check fails and the budget is spent, the run ends and publishes nothing by itself. The end reason names the check that failed last: [`VERIFICATION_FAILED`](/reference/end-reasons/#verification_failed), [`VALIDATION_FAILED`](/reference/end-reasons/#validation_failed), [`REVIEW_BLOCKING_FINDINGS`](/reference/end-reasons/#review_blocking_findings) or [`SECRET_IN_PATCH`](/reference/end-reasons/#secret_in_patch).

One case differs: a confirmed major finding of the early Sayso review does not end the run. It goes to **Needs your attention**. (Preview)

After a failed run, you have two ways to continue in Linear:

- Reply with guidance. A [follow-up run](/reference/glossary/#follow-up-run) starts with your reply as a decision, a new work sandbox and a new budget.
- Reply `publish as draft`. Factoree opens a draft pull request from the last patch. It refuses this when the review found a blocker, and for a change set. [Stop, draft or retry](/guides/work/stop-draft-retry/#publish-a-failed-run-as-a-draft) has the rules.

## In FAC-107

FAC-107 needed no repair. The first patch passed every check, and the proof pack says `repairs 0 of 2`.

## An example from Acme

This example is invented. Acme delegates an issue for its Shop: "The cart must refuse a quantity of 0."

1. The implementer changes the cart form. All verify commands pass.
2. The browser check passes: the form shows an error for 0.
3. The check on the API fails: `POST /api/cart` still accepts 0.
4. Factoree writes in Linear:

   > Factoree starts repair 1 of 2, because user validation did not pass. The implementer receives 1 finding. Factoree posts again when it checks the new change.

5. The implementer gets the failed assertion and adds the rule to the API.
6. Factoree runs all checks again on the new patch: the commands, the browser check, the API check, the review and the base run. All pass.

The pull request opens after one repair, and the proof pack says `repairs 1 of 2`.

## Next

- [Publish and proof pack](/concepts/run/publish-and-proof-pack/): what follows a pass.
- [Stop, draft or retry](/guides/work/stop-draft-retry/): continue after a failure.
- [Runs that fail](/troubleshoot/runs-that-fail/): find the cause.
