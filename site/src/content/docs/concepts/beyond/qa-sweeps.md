---
title: QA sweeps
description: "How agents use your running product to find defects, and how Factoree repeats each finding before it becomes an issue."
since: 0.47.0
specs: [qa-sweep]
sidebar:
  order: 6
---

In a [QA sweep](/reference/glossary/), agents use the running product in a browser and look for defects. Factoree then repeats each finding itself. Only a fault that fails 3 of 3 times, and that a second agent confirms in the code, becomes a delegated issue by itself.

A sweep starts on a schedule or when a workspace admin clicks **Run now**. The schedule is off by default. The explorers use the [preview](/reference/config-yaml/) of the product in a sandbox, not your production system.

```mermaid
flowchart TD
    accTitle: From the code to a delegated issue
    A["Mapper lists the areas of the code"] --> B["Explorers use the running product"]
    B --> C["Factoree repeats each finding 3 times"]
    C -->|"fails 3 of 3"| D["Refuter reads the code"]
    C -->|"other result"| E["A person decides"]
    D -->|"Real, and a fault"| F["Issue, delegated"]
    D -->|"any other verdict, or an expectation"| E
    F --> G["A run must first fail, then pass, the same steps"]
```

## Three agents, each with a limited view

| Role | What it sees | What it does |
|---|---|---|
| [Mapper](/reference/glossary/) | The code | Lists at most 40 [areas](/reference/glossary/) per repository, with their routes and source files. It runs only when the default branch has a new commit. |
| [Explorer](/reference/glossary/) | The running product, the documentation, the product goal and the known findings. Not the source code. | Uses one area as a person does and proposes at most 10 findings. |
| [Refuter](/reference/glossary/) | The code and the proven finding | Tries to disprove the finding. |

The explorer does not see the code, so it judges the product by what a person sees. If a sandbox provider cannot hide the code, no explorer starts.

The refuter starts fresh. When the product holds a key for another model family, and you set no model for the refuter, it uses that other family.

At most 3 explorers work at the same time. Areas that no explorer has tested come first, then changed areas, then the area that waited longest. A sweep explores an area once per commit.

## Three kinds of finding

| Kind | Meaning | How Factoree checks it |
|---|---|---|
| Fault | The product broke: a page crash, a page error or a server error. | Repeats the steps in 3 new sandboxes |
| Expectation | The product contradicts a quoted source: the product goal, a document or a Linear issue. | Checks that the quote exists, then repeats the steps |
| Look | Something looks wrong. | No check. It has a screenshot. |

The result of the three runs is one of these:

- **Failed 3 of 3**: every run failed in the same way. The finding is proven.
- **Flaky**: some runs failed.
- **Not reproduced**: no run failed.
- **Not checked**: Factoree could not finish the runs.

The refuter answers **Real**, **Not a bug** or **Unsure**. It must cite lines of code. When no cited line exists, Factoree records **Unsure**.

A defect that an earlier sweep already found counts on the earlier finding.

## What starts by itself

Factoree creates and delegates an issue by itself only for a fault that is proven and that the refuter calls **Real**. The default limit is 5 issues per product and day. More findings wait for the next days. Each issue starts a run, which costs money beyond the cap of the sweep.

A person decides about every other finding. The page of the finding has **Create issue** and **Dismiss**.

The run that fixes the defect gets the proven steps as a frozen criterion. The steps must fail on the old code and pass on the new code.

Issues of a sweep have the label `qa-sweep`. The first sweep of a product caps this label at L3, so a person merges the fix.

## What a sweep costs

A sweep starts no new session after it spent its cap. The default cap is 10 USD per sweep. The cost counts toward the monthly budget of the product. A spent budget or drain mode holds a sweep.

A sweep ends after 12 hours at the latest. The next one goes on with the areas that are left. When a run needs a sandbox and no other room is left, it takes one from the sweep.

## Related

- [Run a QA sweep](/guides/background/qa-sweep/)
- [Accounts for signed-in checks](/guides/configure/accounts/)
- [Limits of a QA sweep](/reference/limits/#qa-sweep-preview)
