---
title: Test reviews
description: "How Factoree measures a slow test suite, checks each proposed speed-up or removal, and what a fault check proves."
since: 0.44.0
specs: [test-review]
sidebar:
  order: 8
---

A [test review](/reference/glossary/) measures the tests of one repository and proposes changes that make them faster. An agent proposes. Factoree runs each proposal and keeps only those whose numbers hold. A person decides about each one that is left.

A test review changes nothing in the repository.

```mermaid
flowchart TD
    accTitle: How a test review checks a proposal
    A["Factoree runs the tests 3 times"] --> B["Agent proposes at most 8 changes"]
    B --> C["Speed-up"]
    B --> D["Removal"]
    C --> E{"Same tests, 10 percent faster?"}
    D --> K{"Tests run product code?"}
    K -->|no| H
    K -->|yes| F{"Faster, and no coverage lost?"}
    F -->|yes| G{"Other tests catch 20 faults?"}
    E -->|yes| H["Stands: a person decides"]
    G -->|yes| H
    E -->|no| I["Dropped, with the reason"]
    F -->|no| I
    G -->|no| I
```

## What starts one

A workspace admin starts a test review on the product page. A [retro](/concepts/beyond/retro/) starts one by itself only when **Automatic test reviews** is on for the product. The switch is off by default. The retro then takes a repository whose `test` command had a median time over 5 minutes, across at least 5 runs in the last 30 days. It starts none when the repository had a review in the last 30 days.

A review that you start needs no command with this name. When the configuration names no test report, the agent finds a command that writes one.

## The measurement comes first

Factoree runs the tests 3 times with no change. Each run starts from the same state with no cached results. If one of them fails, the review ends: times from a failing suite prove nothing.

The page then shows the wall time, the number of tests, the slowest tests, and the time that no test explains, such as the start of the test runner.

## Speed-ups

A speed-up makes the same tests run faster. It stands only when:

- the tests pass 3 times with the change
- the same tests run, by name and by number
- the median time is at least 10 percent lower.

## Removals

A removal deletes tests that other tests already cover. It is the riskier kind, so it has more checks. It stands only when:

- it changes test files only
- the median time is at least 10 percent lower
- no line of the product code loses its coverage
- it passes the [fault check](/reference/glossary/).

A removal whose tests run no product code needs only the first rule and one passing run with the change. Factoree reads that from the coverage reports, so the repository needs a coverage command and the agent must name a command that runs only those tests. Without them, every rule applies.

Line coverage alone is not enough. A test can run a line and check nothing about it. When Factoree cannot compare the coverage, the proposal says so and gives the reason.

## The fault check

Factoree puts one small fault at a time into the code that the removed tests cover. A fault changes a comparison, a condition, a statement or a constant. It then runs the remaining tests.

The remaining tests must catch 20 faults, with at least one in each covered file. When only the removed tests catch a fault, Factoree drops the removal and names the fault. A fault that no test catches does not count. Factoree tries at most 100 faults. Tests that run no line of the product code need no fault check.

A fault check lowers the risk of a removal. It does not end it. Read the list of removed tests before you accept a removal.

## What a person decides

Each proposal that stands is a finding. **Create issue** creates a Linear issue and delegates it, with the checked patch as a reference. A normal run then makes the change with its own checks. The [check file policy](/guides/configure/check-file-policy/) of the product applies to a run that removes tests.

## What it costs

A test review usually costs one or two agent sessions. The second one happens when the agent must find the command of the test report. A session that hangs, or that loses its sandbox to a run, can start once more. The measurements cost no model tokens. The cost counts toward the monthly budget of the product.

A review uses at most 3 sandboxes and ends after 4 hours. A proposal that Factoree could not finish checking is "not checked" and becomes no finding. When a run needs a sandbox and no other room is left, it takes one from the review.

## Related

- [Review your tests](/guides/background/test-review/)
- [Write config.yaml](/guides/configure/write-config-yaml/)
- [Limits of a test review](/reference/limits/#test-review-preview)
