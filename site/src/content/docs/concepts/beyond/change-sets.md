---
title: Change sets
description: "How one run changes several repositories, checks them together, and tells you the safe order to merge the pull requests."
since: 0.13.0
specs: [change-sets]
sidebar:
  order: 3
---

A [change set](/reference/glossary/) is one run that changes two or more repositories of one product. It opens one pull request per changed repository and links them. All of them pass the checks together before Factoree pushes any of them.

The set has one work sandbox, one validation contract, one review, one proof pack and one repair budget. It uses one run slot and the same three sandbox slots as any run.

```mermaid
flowchart TD
    accTitle: How Factoree checks and publishes a change set
    A["Issue names two repositories"] --> B["Validation contract freezes the set"]
    B --> C["Implementer changes both"]
    C --> D["Verify each repository"]
    D --> E["Provider and consumer run together"]
    E --> F["Old consumer runs with the new provider"]
    F --> G["Review of the whole set"]
    G --> H["Check every push before the first one"]
    H --> I["Linked pull requests with a merge order"]
```

## How Factoree finds the set

1. The issue text names repositories, by full name or by a short name that no other repository of the product has. Every named repository is in the set.
2. When the text names none, Factoree takes every repository whose configuration declares the Linear project of the issue.
3. When the product has only one repository, that one is the target.
4. Otherwise Factoree asks in Linear. Your answer can name several repositories.

The refiner can add a repository when it cites the file and the line that prove the need. The set freezes with the validation contract. After that, no agent can add a repository.

## Provider and consumer

When one repository calls an interface of another, the first is the consumer and the second is the provider. Factoree records the link only with a file and a line in the consumer that show the call.

The check sandbox verifies every repository of the set. It does no [base run](/concepts/run/validate-and-review/#the-base-run). It adds two checks for a linked pair:

- **The wired pair.** The provider and the consumer run together. The preview of the provider answers in place of the [fake](/reference/glossary/) that the consumer normally uses. This needs a label on the fake: `factoree.fake.repository` with the full name of the provider repository.
- **The in-between check.** The consumer without its change runs its verify commands. When the pair runs together, it also runs against the changed provider. This is the state after you merge the provider and before you merge the consumer.

Factoree runs the repositories alone, and says why, when it cannot connect a pair. That happens when the provider has no enabled preview with a port, when Factoree cannot reach the port of the fake, or when two ports clash.

[Services and fakes](/guides/configure/services-and-fakes/) explains the label.

## Publication

Factoree checks every repository of the set before any push. Then it pushes and opens the pull requests, one after the other. A repository with no change gets no pull request.

If one publication fails for good, Factoree closes the pull requests that it opened, deletes their branches, and ends the run as `PUBLICATION_FAILED`. When a patch holds a secret, the reason is `SECRET_IN_PATCH`. A comment on each closed pull request names the repository that failed.

## The merge order

Each pull request names its siblings and the order: every provider before its consumers. The order is in the text because GitHub cannot merge two repositories at the same time.

| Links in the set | What the pull request says |
|---|---|
| A provider and its consumers | The order to merge |
| None | Any order is safe. |
| A cycle | No safe order exists. A person merges them together by hand. |

Each open consumer pull request also has the commit status `factoree/change-set`:

| Status | Meaning |
|---|---|
| `pending` | A provider is not merged. The text names it. |
| `success` | Every provider that opened a pull request is merged. |
| `failure` | A provider closed without a merge, or its head is a commit that Factoree did not check. |

A set with a cycle has no such status. The status informs you. Factoree does not block a merge.

At [L4](/concepts/system/autonomy-levels/), a consumer merges by itself only after all its providers merged. Factoree never merges a cycle by itself.

## After publication

A PR follow-up run on one pull request of a set works on the whole set. It takes the decisions of all open pull requests of the set. The limit of automatic follow-up runs counts per set.

Factoree cannot change a repository of the set that is already merged. A further change to it needs a new issue. A change set has no base run, and a failed one gets no recovery run and no draft. A reply starts a follow-up run as for any failed run.

## Related

- [Delegate work](/guides/work/delegate-work/)
- [Review, merge and deploy](/concepts/run/review-merge-deploy/)
- [Kinds of run](/concepts/beyond/run-kinds/)
