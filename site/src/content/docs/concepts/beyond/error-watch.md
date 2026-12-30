---
title: Error watch
description: "How Factoree chooses a production error, finds and proves its cause, creates the issue, and measures the fix after the deploy."
since: 0.46.0
specs: [error-watch]
sidebar:
  order: 5
---

Error watch reads the production errors of a product from Sentry, New Relic or Datadog. For the errors that matter, it finds the root cause and creates a Linear issue. When Factoree itself reproduced the error, it delegates the issue, and a run fixes it.

Error watch is on for each active product that has an enabled [error source](/reference/glossary/). It works by itself, every 15 minutes.

```mermaid
flowchart TD
    accTitle: From a production error to a measured fix
    A["Read the errors"] --> B{"Enough events, returning or spiking?"}
    B -->|no| C["Counted only"]
    B -->|yes| D["Investigator reads the deployed code"]
    D --> E{"Cause with cited lines?"}
    E -->|no| F["Inconclusive: a person decides"]
    E -->|yes| G["Factoree runs the reproduction twice"]
    G -->|"fails both times"| H["Issue, delegated"]
    G -->|"no proof"| I["Issue, not delegated"]
    H --> J["Fix of a Factoree run deployed"]
    I -->|"a person delegates it"| J
    J --> K["Compare the error 24 hours before and after"]
```

## Which errors it chooses

| Case | Rule |
|---|---|
| New or known error | At least 10 events in 14 days. You can change this number. |
| Returning error | It had no event for 14 days, or it goes on after its issue is done. It needs the same number of events. |
| Spiking error | At least 50 events in an hour, and at least 10 times the hourly mean of the 7 days before. |

New, returning and spiking errors come first. Then the error with more users comes first, and then the one with more events. An error with an open issue gets no second one. An error that a person dismissed is not chosen again.

Factoree must know the repository of the error. It uses the repository link in the tool, then your service rules, then the file paths of the stack trace. When none of them gives one repository, the error waits for you to choose.

## How it finds the cause

The [investigator](/reference/glossary/) is a fresh agent. It reads the code at the deployed commit. When the tool does not name that commit, it reads the head of the default branch. It reaches only the model provider.

The text of an error comes from outside, so it can hold anything. Factoree removes secrets and hidden text from it, and gives it to the agent as data, not as instructions.

The agent must name a cause and cite lines of code. Factoree reads each cited line itself. When no cited line exists, the result is **Inconclusive** and Factoree creates no issue.

## How it proves the cause

The agent can propose a [reproduction](/reference/glossary/). Its own result does not count. Factoree runs the reproduction twice, in a fresh sandbox with no secrets, at the head of the default branch.

| Result | What Factoree does |
|---|---|
| Both runs fail with the same error class | Creates the issue and delegates it. A run starts by itself. |
| It fails at the deployed commit and passes at the head | Marks the error **Fixed on the default branch**. It creates no issue. |
| Anything else | Creates the issue and does not delegate it. A person decides. |

The issue has the label `production-error`. When you add the first error source, Factoree caps this label at L3 unless you already have a cap for it. So by default, a person merges the fix. You can change the cap in [Autonomy and risk caps](/guides/configure/autonomy-and-risk-caps/).

## How it measures the fix

Factoree measures only a fix from its own run. It does not measure a fix that a person made without Factoree.

It waits until every merged pull request of the issue is deployed to an environment of the source. It then waits 24 hours and compares the events of the 24 hours before and after the deploy.

| Result | Rule | What follows |
|---|---|---|
| Stopped | At most 10 percent of the events are left. | Nothing |
| Continues | More than 10 percent are left. | Factoree reopens the issue and starts one follow-up run. A person must act after a second **Continues**. |
| Not enough data | Fewer than 5 events before the deploy. | Nothing |
| Not checked | No deploy in 14 days. | Nothing |

Factoree writes the result as a comment on the Linear issue.

## What limits it

One investigation runs at a time per product, with one agent session of at most 45 minutes. When a run takes the sandbox, the session starts once more. By default, error watch creates at most 5 issues per product and day, and starts no investigation after it spent 10 USD that day. A spent monthly budget or [drain mode](/reference/glossary/) also holds it. The error then shows the reason. A run that needs the sandbox of an investigation takes it.

The daily limit does not include the runs that fix the errors. Each delegated issue costs a normal run.

## Related

- [Watch production errors](/guides/background/error-watch/)
- [Connect signal and error sources](/guides/connect/signal-and-error-sources/)
- [Limits of error watch](/reference/limits/#error-watch-preview)
