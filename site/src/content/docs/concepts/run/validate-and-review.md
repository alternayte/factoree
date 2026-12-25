---
title: Validate and review
description: "How Factoree proves each criterion on the running app, repeats the checks without the change, and lets a fresh reviewer read the patch."
sidebar:
  order: 8
---

After the verify commands pass, Factoree proves each criterion on the running app, and a fresh agent reviews the patch. Then the base run repeats the checks without the change. It shows which checks depend on the change.

**In:** the verified patch and the frozen [validation contract](/concepts/run/validation-contract/). **Out:** a result per assertion with its evidence, the findings of the review, and the base results.

```mermaid
flowchart TD
    accTitle: Validation, review and the base run
    accDescr: The user validator plans the steps and Factoree runs them, while the reviewer reads the patch in another sandbox. When both pass, Factoree repeats the checks on the base commit.
    A["Verify commands pass"] --> B["User validator writes the plan"]
    A --> C["Reviewer reads the patch"]
    B --> D["Factoree runs the checks"]
    D --> E{"All pass?"}
    C --> F{"Blocking finding?"}
    E -- no --> R["Repair"]
    F -- yes --> R
    E -- yes --> G["Base run"]
    F -- no --> G
    G --> H["Publish"]
```

## User validation

The [user validator](/reference/glossary/#user-validator) is a fresh agent in the [check sandbox](/reference/glossary/#check-sprite) (`USER_VALIDATING`). It writes the steps for each assertion. Factoree starts the app, signs in the accounts that the plan needs, and runs the steps itself. It decides from the results. The validator does not.

| Result | Meaning | What follows |
|---|---|---|
| `PASS` | Every step passed, and the required evidence exists. | The run continues. |
| `FAIL` | A step failed, or required evidence is missing. Factoree usually runs a failed browser check a second time first. | [Repair](/concepts/run/repair/) |
| `UNSTABLE` | A browser check failed, then passed in the same sandbox. | No repair. When nothing else failed, the pull request opens as a draft. |
| `BLOCKED` | Factoree could not run the check. | When no assertion failed, the run ends with [`VALIDATION_BLOCKED`](/reference/end-reasons/#validation_blocked). |

An [unstable assertion](/reference/glossary/#unstable-assertion) proves nothing. After a repair, Factoree also looks at the earlier attempts. When every failed assertion passed before with the same check, and the reviewer passes the change, these assertions are unstable too.

**Selector re-check.** A browser check can fail only because its selector names the wrong element. Then a [selector re-check](/reference/glossary/#selector-re-check) starts: the validator gets one chance to change the selectors of that check, and nothing else. Factoree runs it once more. This spends no repair.

## The review

The [reviewer](/reference/glossary/#reviewer) is also a fresh agent. It works beside the validator, in its own sandbox with the same patch. The state `REVIEWING` means that Factoree waits for its report.

The reviewer reports findings. Factoree decides which ones block. A finding blocks only when all of these are true:

- Its severity is `blocker` or `high`.
- Its category is not style.
- It names the requirement that the change breaks: an assertion of the contract, a repository rule or a constraint. An assertion id that does not exist does not count.
- Its evidence names a file that the patch changes.

Every other finding goes to the proof pack, and the run continues. The reviewer also writes the summary of the change and the list of places to look at.

**Early review.** (Preview) With a [Sayso connection](/guides/connect/sayso/), Sayso reads the patch at the same time, before a pull request exists. A blocker starts a repair. Factoree waits at most 30 minutes. When the review is missing, the proof pack says so.

**Changes to checks.** (Preview) A patch can change a test or another file that defines a check. Factoree marks it. When the patch edits an existing test file and the review passes, Factoree also runs the original tests against the new code. The [check file policy](/guides/configure/check-file-policy/) of the product decides what follows. A mark never starts a repair.

## The base run

A check that passes with the change can also pass without it. Then it proves nothing about the change. So Factoree runs the same checks once more in a [base sandbox](/reference/glossary/#base-sprite): the base commit without the change. Only the test files that the contract names are added. No agent works there.

It compares each result with the prediction that the contract froze:

| Predicted | Result on the base commit | Label |
|---|---|---|
| `fails` | Fails | **Proven**: the change makes it pass. |
| `passes` | Passes | **Holds**: it worked before, and the change keeps it. |
| Either | The other one | **Not proven** |
| Either | No result | **Base did not run** |

For a check that is **Not proven**, the validator rewrites the check once in a run, and Factoree runs it on both versions. If it fails on the change, a repair starts. If it is still **Not proven**, the pull request opens as a draft at every autonomy level.

A base run that cannot start never fails the run. You turn it off with **Base run** on the product page. A change set has none.

## What can go wrong

| Event | Result |
|---|---|
| An assertion fails and no repair is left | [`VALIDATION_FAILED`](/reference/end-reasons/#validation_failed) |
| A finding blocks and no repair is left | [`REVIEW_BLOCKING_FINDINGS`](/reference/end-reasons/#review_blocking_findings), state `FAILED_REVIEW` |
| The report of the reviewer is not usable | [`REVIEW_UNAVAILABLE`](/reference/end-reasons/#review_unavailable) |
| The repository has no preview, and a check needs the app | `VALIDATION_BLOCKED`. Add `preview` to `.factoree/config.yaml`. |

## In FAC-107

The validator planned for 159 seconds. Factoree then ran five browser checks in 52 seconds, and all passed. It kept screenshots, videos, network logs and assertion logs. The app ran with five [fakes](/reference/glossary/#fake) for external services, for example TMDB and Open Library.

The reviewer ended after 12 seconds with no finding.

The base run gave the results that the contract predicted:

| Check | With the change | Without it | Label |
|---|---|---|---|
| One title: "1 title" | Pass | Fail | Proven |
| The count follows the search | Pass | Fail | Proven |
| Two titles: "2 titles" | Pass | Pass | Holds |
| The search leaves one title: "1 title" | Pass | Fail | Proven |
| The search matches nothing: "0 titles" | Pass | Fail | Proven |

Both kinds are right. The old page never showed "1 title", so the first check waited for it and stopped:

> The selector `text="1 title"` never matched within 30 s.

The third check guards the text that the issue wants to keep. A failure without the change would mean that the check is wrong.

## Next

- [Repair](/concepts/run/repair/): what a failure starts.
- [Publish and proof pack](/concepts/run/publish-and-proof-pack/): where the results go.
- [Evidence](/concepts/system/evidence/): what Factoree stores for each check.
