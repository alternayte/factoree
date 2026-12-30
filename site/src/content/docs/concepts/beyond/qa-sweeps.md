---
title: QA sweeps
description: "How agents use your running product to find defects, and how Factoree repeats a finding before it starts a fix."
since: 0.47.0
specs: [qa-sweep]
sidebar:
  order: 6
---

In a [QA sweep](/reference/glossary/), agents use the running product in a browser and look for defects. Factoree then repeats the findings that a check can prove. Only a fault that fails 3 of 3 times, and that a second agent confirms in the code, becomes a delegated issue by itself.

A sweep starts on a schedule or when a workspace admin clicks **Run now**. The schedule is off by default. The explorers use the [preview](/reference/config-yaml/) of the product in a sandbox, not your production system.

```mermaid
flowchart TD
    accTitle: From the code to a delegated issue
    A["Mapper lists the areas of the code"] --> B["Explorers use the running product"]
    B --> C["Factoree repeats faults and expectations 3 times"]
    B -->|"only looks wrong"| E["A person decides"]
    C -->|"fails 3 of 3"| D["Refuter reads the code"]
    C -->|"other result"| E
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

The refuter starts fresh. When you set no model for it, Factoree prefers a model of another family than the explorer, if the product holds a suitable key.

At most 3 explorers work at the same time. New and changed areas usually come first. Every third explorer takes the area that waited longest. A sweep explores an area once per commit.

## Three kinds of finding

| Kind | Meaning | How Factoree checks it |
|---|---|---|
| Fault | The product broke: a page crash, a page error, a server error or an error page of the app. | Repeats the steps in 3 new sandboxes |
| Expectation | The product contradicts a quoted source: the product goal, a document or a Linear issue. | Checks that the quote exists, then repeats the steps |
| Look | Something looks wrong. | No check. It has a screenshot. |

An expectation becomes a fault when the product answers 500 or more in all three runs.

A product can catch its own crash and show an error page, such as "Something went wrong!". Factoree calls that a fault when the browser console holds the error and the same step fails in all three runs.

The result of the three runs is one of these:

- **Failed 3 of 3**: every run failed in the same way. The finding is proven.
- **Flaky**: at least one run showed a defect, and the runs did not agree on it.
- **Step failed**: a step failed, but nothing shows that the product broke. The step itself can be wrong. The finding names the step.
- **Not reproduced**: every step passed in every run.
- **Not checked**: Factoree could not finish the runs.

The refuter answers **Real**, **Not a bug** or **Unsure**. It must cite lines of code. When no cited line exists, Factoree records **Unsure**.

The page of a finding starts with a verdict in one line. The expected result, the actual result and the numbered steps follow, with a video of the first failed run when the check used a browser. The Linear issue says the same. Factoree writes this text from the check that it ran, not from the words of the explorer.

When a sweep finds the same defect again, Factoree keeps one finding for it. A defect that comes back after its fix is a new finding.

## What starts by itself

Factoree creates and delegates an issue by itself only for a fault that is proven and that the refuter calls **Real**. The default limit is 5 issues per product and day. More findings wait for the next days. Each issue starts a run, which costs money beyond the cap of the sweep.

A person decides about every other finding. The page of the finding has **Create issue** and **Dismiss**.

The run that fixes the defect gets the proven steps as a frozen criterion. The steps must fail on the old code and pass on the new code.

Issues of a sweep have the label `qa-sweep`. The first sweep of a product caps this label at L3 unless you already have a cap for it. So by default, a person merges the fix.

## What a sweep costs

A sweep starts no new session after it spent its cap. The default cap is 10 USD per sweep. The cost counts toward the monthly budget of the product. A spent budget or drain mode holds a sweep.

A sweep ends after 12 hours at the latest. The next one goes on with the areas that are left. When a run needs a sandbox and no other room is left, it takes one from the sweep.

## Related

- [Run a QA sweep](/guides/background/qa-sweep/)
- [Accounts for signed-in checks](/guides/configure/accounts/)
- [Limits of a QA sweep](/reference/limits/#qa-sweep)
