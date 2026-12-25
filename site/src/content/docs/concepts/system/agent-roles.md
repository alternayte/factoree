---
title: Agent roles
description: "Each agent role of Factoree: when it runs, what it receives, what it returns and what it can change."
sidebar:
  order: 2
---

An agent writes code and reports. It never decides that a change is correct. Factoree runs the checks and decides from the results.

Each role is a session of a coding agent in a sandbox. Each session starts with no memory of another session. One exception exists: Factoree can continue the same session, for example after a hang or to correct a plan that it refused.

## The four roles of a run

```mermaid
flowchart LR
    accTitle: The four agent roles of a run and what Factoree does between them
    accDescr: The refiner proposes criteria. Factoree freezes them. The implementer writes the change. Factoree captures the patch and verifies it. The user validator and the reviewer then work side by side.
    R["Refiner"] --> F["Factoree freezes the criteria"]
    F --> I["Implementer"]
    I --> C["Factoree captures and verifies the patch"]
    C -- failure --> I
    C --> V["User validator"]
    C --> W["Reviewer"]
    V --> D["Factoree decides"]
    W --> D
    D -- failure --> I
```

| Role | When it runs | What it returns | What it can change |
|---|---|---|---|
| Refiner | Once per run, when the work sandbox is ready | Criteria, a way to prove each one, questions, and more target repositories when the change needs them | Nothing. Factoree checks each proposal and freezes only what passes. |
| Implementer | Once per attempt | The change in the worktree | The files of the target repositories in the work sandbox |
| User validator | Once per attempt, after the verify commands pass | A plan with one check per criterion, which Factoree runs | Nothing |
| Reviewer | Once per attempt, beside the user validator | Findings, each with a severity, a rule and a place in the diff | Nothing |

### What each role receives

- **The refiner** gets the issue, the frozen context and the code. When the run can take more target repositories, it also reads clones of the other repositories of the product.
- **The implementer** gets the goal, the frozen criteria, the context, the rules of the repository and the skills. In a repair, it also gets the failures.
- **The user validator** gets the goal, the frozen criteria and the address of the running app. It does not get the transcript or the summary of the implementer, or a finding of the reviewer.
- **The reviewer** gets the goal, the frozen criteria, the context, the diff and the result of the verify commands. It does not get the transcript or the summary of the implementer, or the results of the user validation.

The verdict of the reviewer does not decide. Factoree decides per finding. A finding blocks when its severity is `blocker` or `high`, it is no style preference, and its evidence names a file that the run changed. A finding that cites a criterion must cite one that is in the frozen contract.

## Triage

A reviewer session also does the triage of a pull request. It reads the findings of [review apps](/guides/connect/review-apps/) and keeps only a finding with a real defect, a rule and evidence. Factoree answers each dropped finding on the pull request. A request of a person skips the triage.

## The roles outside a run

| Role | When it runs | What it does | What it can change |
|---|---|---|---|
| Setup agent | In a [setup run](/concepts/beyond/setup-runs/) | Writes the configuration of one repository. Factoree proves each part. | Files in `.factoree/` only |
| Retro agent | In a [retro](/concepts/beyond/retro/), on a schedule or on request | Reads ended runs and proposes improvements. A person decides which ones become issues. | Nothing |
| Investigator (Preview) | In [error watch](/concepts/beyond/error-watch/), for a chosen production error | Reads the code at the deployed commit, names the cause and can propose a check that shows the error | Nothing |
| Mapper (Preview) | In a [QA sweep](/concepts/beyond/qa-sweeps/), when a repository has a new commit | Reads the code and lists the areas of the app | Nothing |
| Explorer (Preview) | In a QA sweep, once per area and commit | Uses the running app and reports defects. It cannot open the source code. | Nothing |
| Refuter (Preview) | In a QA sweep, for a finding that failed 3 of 3 times | Reads the code and tries to disprove the finding | Nothing |

"Nothing" does not mean that the session has no write access to its sandbox. It means that no change of that session reaches a patch or a pull request. For the refiner and the reviewer, Factoree compares the worktree before and after the session. Before it publishes, it captures the patch again and compares the hash, so a change by the user validator stops the publication.

## The settings of a role

You set the runner, the model and the effort of each role in **Agents per role** on the product page. A role with no setting uses the default of the product. The refuter is different: with no runner and no model of its own, it takes a model of another family than the explorer when the product has a key for one.

- The runner is opencode or Claude Code. A new product uses opencode.
- The setup agent uses the effort of the implementer, when it has none.
- Triage uses the settings of the reviewer.
- The settings of the retro agent are on the **Retro** page.

A product that uses Claude Code for a role needs `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` as a runner credential. Without one, the run ends before a sandbox starts, and the message names the roles.

## When a session stops

A session that writes no output for 10 minutes is hung. You can change this **Silence limit (minutes)** for each product. A silent session that still works, for example on a long test, gets at least 35 minutes.

Factoree stops a hung session and tries once more. A second hang in the same step ends the run as `AGENT_HUNG`. For the implementer, the second try uses one repair. With no repair left, the first hang ends the run.

When the model provider does not answer, Factoree starts at most 3 sessions for the step. After the third, the run ends as `PROVIDER_UNREACHABLE`.

## Read what a session did

Turn on **Keep transcripts** in the section **Retro data** of the product page. It is off by default. Factoree then stores a redacted transcript of each agent session in a run, for 30 days by default. The section **Transcripts** of the run page lists them. The roles outside a run keep no transcript. A transcript shows each message, each tool call with its input, and each result. Each member of the workspace can read it. A session that ended before you turned on the setting has none.

The API gives the same data at `GET /admin/runs/:id/transcripts` and `GET /admin/runs/:id/transcripts/:role/:attempt`.

## Related

- [How a run works](/concepts/run/overview/): the steps between the roles.
- [Models and runners](/guides/connect/models-and-runners/): choose a model for a role.
- [Evidence](/concepts/system/evidence/): what Factoree does with the output of a role.
- [Security model](/concepts/system/security-model/): what a session can read and reach.
