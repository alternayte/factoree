---
title: Model benchmarks
description: "How Factoree compares implementer models on your own past runs, what counts as a pass, and what the result does not tell you."
since: 0.48.0
specs: [benchmark]
sidebar:
  order: 7
---

A [benchmark](/reference/glossary/) answers one question: which model and effort should implement the work of this product? It gives 2 to 4 configurations the same past runs of your product, and judges each result with the checks that the past run passed.

A benchmark never starts by itself. A workspace admin chooses the runs, the configurations and a cost cap, and starts it.

```mermaid
flowchart TD
    accTitle: How a benchmark judges configurations
    A["Past runs that ended with a pull request"] --> B["Admin picks runs, configurations and a cost cap"]
    B --> C["Trial: one configuration, one past run"]
    C --> D["Implementer starts from the old base commit"]
    D --> E["Verify commands and stored checks"]
    E --> F["Fresh reviewer"]
    F --> G["Passed, failed or not run"]
    G --> H["Matrix of passes, cost and time"]
```

## Which past runs qualify

Factoree checks the newest 60 runs of the last 60 days that ended as `READY_FOR_HUMAN`. It refuses a run when the comparison would not be fair, and says why. For example, it refuses a run when:

- a person answered a question or sent a message during the run
- the issue text or its comments changed after the run
- it was not the first run of its issue
- it changed more than one repository
- it stored no base commit, no context contract or no passing checks
- the repository no longer holds the base commit.

Factoree proposes up to 10 runs, with and without repairs. You can choose 1 to 20.

## What a trial is

A [trial](/reference/glossary/) is one try of one configuration at one past run. It starts from the same base commit, the same frozen context and the same frozen criteria as the past run. No refiner runs, so each configuration gets the same task.

A trial can repair its change, as a run does. It publishes no pull request and writes nothing in Linear. The implementer has no web tools and reaches no GitHub host, so it cannot read the merged solution.

By default, each configuration tries each run 3 times. One try says little, because a model can give a different result each time.

## What judges a trial

The [stored checks](/reference/glossary/) of the past run judge every trial of that run. No agent chooses new checks. When a browser check fails only because an element has a new selector, an agent may correct the selector. A fresh reviewer then reads the change.

| Result | Meaning |
|---|---|
| Passed | The change passed the checks and the review. |
| Failed | The implementation, a check or the review failed, the patch was empty or held a secret, or the trial reached its time or cost limit. |
| Not run | A fault that is not the work of the model stopped the trial, such as a fault of the sandbox, the provider or the configuration. Or the benchmark ended first. |

A trial that did not run says nothing about the configuration, so it is not a failure.

## What the result does not say

Factoree names no winner. It shows the passes, the mean repairs, the cost and the time, and you decide.

- The past runs all passed with the configuration of their day. Harder issues that failed then are not in the comparison.
- Stored checks can be too narrow. A change can solve the issue in another way and fail a check that expects the old way.
- A benchmark compares implementers only. It says nothing about the refiner, the validator or the reviewer.

Factoree changes no setting after a benchmark. You change the model on the product page.

## What it costs

The estimate is the past cost of the implementer and the reviewer, times the configurations, times the trials. The cost cap is required. At the cap no new trial starts, and the trials that run finish, so the total can pass the cap. The cost counts toward the monthly budget of the product.

At most 3 trials run at the same time, and one benchmark runs per product. A trial starts only when a full run still has room beside it. When a run needs its sandbox, the run takes it, and the trial starts again later. After the third time, the trial is **Not run**.

## Related

- [Benchmark models](/guides/background/benchmark/)
- [Models and runners](/guides/connect/models-and-runners/)
- [Limits of a benchmark](/reference/limits/#benchmark-preview)
