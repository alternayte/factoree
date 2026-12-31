---
title: Validation contract
description: "The frozen definition of success of a run: what it fixes before any code changes, which checks exist, and what the user validator plans later."
sidebar:
  order: 5
---

The [validation contract](/reference/glossary/#validation-contract) says what success means, and it freezes before the implementer starts. No agent can change it afterwards. So the agent that writes the code cannot also lower the bar.

Factoree builds the contract itself from the accepted criteria of the [refiner](/concepts/run/refine/). When none was accepted, it uses the first criteria of the issue. No agent works in this stage (`BUILDING_VALIDATION_CONTRACT`).

**In:** the accepted criteria. **Out:** one assertion per criterion, stored with the SHA-256 of the whole contract.

```mermaid
flowchart LR
    accTitle: What is frozen before the change, and what is planned after it
    accDescr: Criteria freeze as assertions before the implementer starts. After the change, the user validator writes the steps. Factoree checks the steps against the frozen contract and runs them.
    A["Accepted criteria"] --> B["Frozen validation contract"]
    B --> C["Implementer writes the change"]
    C --> D["Verify commands pass"]
    D --> E["User validator writes the steps"]
    B --> E
    E --> F{"Plan fits the contract?"}
    F -- yes --> G["Factoree runs the steps"]
    F -- "no: one correction" --> E
```

## What an assertion fixes

| Part | Example |
|---|---|
| Id | `VAL-UI-001` |
| Criterion | `AC-R1` |
| Statement and target | What must be true, and the page, address or command that shows it |
| Method | `browser` |
| Result on the base commit | `fails` or `passes`: what the same check gives without the change |
| Evidence that must exist | Screenshot, network log and assertion log |

The result on the base commit is a prediction. The [base run](/concepts/run/validate-and-review/#the-base-run) tests it later.

## The methods

| Method | Id | What Factoree does | Required evidence |
|---|---|---|---|
| `command` | `VAL-CMD-…` | Runs a command and reads the exit code and the output | Command output |
| `test` | `VAL-TEST-…` | Runs a test of the repository | Test report |
| `http` | `VAL-API-…` | Sends requests to the running app and reads the answers | Request and response |
| `browser` | `VAL-UI-…` | Uses the running app in a browser | Screenshot, network log, assertion log |

A command can also be a [probe](/reference/glossary/#probe): a named, read-only command of the repository that shows the state of a service.

Two more methods exist, `code_review` and `manual`. Factoree cannot run them. A contract that holds one ends the run before any code changes. The refiner stage normally removes such criteria earlier.

## Before and after the implementer

**Frozen before.** The assertions: the statement, the method, the target, the predicted base result, the evidence. With OpenSpec on, also the spec delta. The implementer receives all of it, with this rule: "This contract is frozen. You must not change it, and you must not weaken an assertion".

**Planned after.** The exact steps. The code must exist before someone can say which button to press. So the [user validator](/reference/glossary/#user-validator), a fresh agent, writes the validation plan after the [verify commands](/concepts/run/verify/) pass. It sees the frozen contract, the repository and the address of the app, which can still be starting. The implementer does not receive this plan.

The plan cannot change the contract. Factoree refuses a plan when one of these rules fails:

- Each entry belongs to an assertion of the contract, and no assertion has two entries.
- The entry uses the method of the assertion.
- A browser entry opens a page before it uses it, and checks at least one result.
- A browser entry uses no CSS class to find an element.
- Addresses are relative to the running app.
- Accounts and probes exist in `.factoree/config.yaml`.

The validator gets all errors at once and one chance to correct them. An assertion with no entry does not cause a correction: its result is `BLOCKED`.

## What can go wrong

| Event | Result |
|---|---|
| The contract has no assertion at all | Factoree asks you in Linear for a result that it can observe. Without an answer in 24 hours: [`VALIDATION_UNRESOLVED`](/reference/end-reasons/#validation_unresolved). |
| An assertion needs a person | [`VALIDATION_MANUAL_REQUIRED`](/reference/end-reasons/#validation_manual_required), before any code changes |
| The second plan also breaks a rule | [`VALIDATION_BLOCKED`](/reference/end-reasons/#validation_blocked) |

## The example issue

The [example issue](/concepts/run/overview/#the-example-issue) of these pages asks a demo app to show the right count of titles.

The contract held five assertions, all with the method `browser` and the page `/library/`:

| Id | Statement, shortened | Predicted on the base commit |
|---|---|---|
| `VAL-UI-001` | One title, no search text: "1 title" | `fails` |
| `VAL-UI-002` | With search text, the count equals the titles in the list | `fails` |
| `VAL-UI-003` | Two or more titles, no search text: "2 titles" | `passes` |
| `VAL-UI-004` | The search leaves one title: "1 title" | `fails` |
| `VAL-UI-005` | The search matches nothing: "0 titles" | `fails` |

`VAL-UI-003` protects a sentence of the issue: "the page keeps the current text". The page did this already, so the contract predicted a pass.

The first assertion in full:

> With exactly one title in the library and no search text, the count under the Library heading reads "1 title". Check: /library/

The run stored this contract between the end of the refiner and the start of the implementer. Nothing changed it afterwards.

## Next

- [Implement](/concepts/run/implement/): the agent that works against this contract.
- [Validate and review](/concepts/run/validate-and-review/): how Factoree runs the plan.
- [Evidence](/concepts/system/evidence/): why a claim of an agent never counts.
