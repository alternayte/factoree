---
title: Retro and self retro
description: "How Factoree reads its ended runs, proposes improvements with cited evidence, and why no proposal becomes work without a person."
since: 0.23.0
specs: [retro-agent]
sidebar:
  order: 4
---

A [retro](/reference/glossary/) reads the ended runs of your products and proposes improvements. Each proposal is a [finding](/reference/glossary/) that cites its evidence. Factoree creates no issue from a finding until a workspace admin clicks a button.

```mermaid
flowchart TD
    accTitle: From ended runs to an issue
    A["Ended runs"] --> D["Retro agent, one session per product"]
    B["Signal results"] --> D
    C["Web research"] --> D
    D --> E{"Factoree checks each citation"}
    E -->|"not in the input"| F["Dropped, with the reason"]
    E -->|"in the input"| G["Finding waits for a person"]
    G --> H["Create issue"]
    G --> I["Dismiss"]
    H --> J["A run makes the change"]
```

## What a retro reads

A retro covers the runs that ended since the last successful retro. The first one covers the last 7 days. One session reads at most the 200 newest runs of one product. It gets:

- the runs, their results and their events
- the kept transcripts, when the product keeps them
- the [signal results](/reference/glossary/): the output of production error and analytics queries that Factoree ran before the session
- the product goal, which tells the agent what to improve first.

Two sources are optional and live. With **Web research**, the agent can search the web and read pages. With a [ticked tool](/reference/glossary/), it can call a signal source. Both go through Factoree, which stores each result with an id. The session itself reaches only its model provider and Factoree, plus the allowed hosts of the product when it runs on opencode.

Factoree measures the numbers of each product itself: the first-pass rate, the repairs per run, the hung sessions and the cost per run. The agent does not report them.

## Why you can check a finding

| Kind | What it proposes | What it must cite |
|---|---|---|
| Factory | A change that makes the runs better | A run |
| Error | A fix of a production error | A result of an error signal source |
| Idea | A change to the product | An analytics result or a web result |
| Test | A faster test suite. Only a [test review](/concepts/beyond/test-reviews/) writes it. | The measurements of that review |

Factoree drops a finding that cites something outside the input of the session, or that names another product. It lists each dropped finding with its reason under **Events**. One session can propose at most 20 findings. A finding with the same title as an open one is marked "already proposed", and you decide about the first one.

When [error watch](/concepts/beyond/error-watch/) covers a product, a retro proposes no error findings for it.

A citation proves that the source exists. It does not prove that the conclusion is right. That is your decision.

## What a person decides

- **Create issue** creates a Linear issue in the team of the product and delegates it to Factoree. A run then makes the change, with all its normal checks.
- **Create issue, not delegated** is the button of an idea finding. A person decides later if someone builds it.
- **Dismiss** closes the finding.

A retro usually costs one agent session per product in scope. A product with no ended run, no signal result and no live tool gets no session, so it costs nothing. The [guide](/guides/background/retro/) shows how to limit the cost.

A retro starts test reviews by itself when a product has **Automatic test reviews** on. That switch is off by default.

## Self retro

A self retro looks at Factoree, not at your product. It reads the shared runs of the install and the source code of the running build. It proposes [self findings](/reference/glossary/): defects, changes of behaviour, and parts that Factoree can drop.

It differs from a retro in these ways:

| | Retro | Self retro |
|---|---|---|
| Scope | One workspace | The install |
| Who controls it | A workspace admin | An install admin |
| Runs that it reads | The products in scope | Only workspaces that turned on **Share runs with the self retro** |
| Sessions | One per product | One |
| Who pays | The credential and the budget of the product | A credential of the install |

Sharing is off by default. With no shared run, no session starts.

Each self finding must cite a run, a line of the running source, a known class of failure, and a prediction. The prediction names a number, a direction and an amount. When you created the issue from the finding and its change is merged and released, Factoree measures that number again, after 20 runs or 14 days. The page then shows if the prediction held. If it did not, Factoree proposes to revert the change. Factoree does not measure a finding that you reported upstream. With fewer than 20 runs before or after the release, the page shows "too few runs" instead.

An install admin sees the full text of each self finding, except secrets. Before the text goes into a Linear issue or a report, Factoree replaces names, ids, URLs and copied sentences with `[removed]`. You can report a finding to the Factoree project: Factoree opens a filled GitHub issue form in your browser. It sends nothing itself, and you submit the form with your own GitHub account.

An install that owns the source repository of its build can create an issue instead. Runs from such an issue are limited to L2, so they open a draft pull request and a person merges it.

## Related

- [Run a retro](/guides/background/retro/)
- [Run a self retro](/guides/background/self-retro/)
- [Connect signal and error sources](/guides/connect/signal-and-error-sources/)
