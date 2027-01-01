---
title: Glossary
description: "The words that Factoree uses in its UI, its messages and these pages, in alphabetical order."
generated: true
editUrl: false
sidebar:
  order: 13
---

### Account

A named sign-in identity in the config that the seed creates and Factoree signs in once per check sprite.

### Action policy

The permissions of an agent session, by role and by product.

### App change

A change to the app code that a setup part needs and the setup agent may not make, named in the setup report.

### App-change issue

A Linear issue that Factoree creates and delegates from one app change of a merged setup, or from all of them.

### Area

One part of one repository that one explorer tests, with its routes and source paths.

### Autonomy level

L0 to L4, the workflow automation level of a run.

### Base picture

A screenshot of the old version, taken in the base run. It is never proof of the change.

### Base run

The run of the validation plan of the last passed attempt, once, in a base sprite with no agent, to see whether each check depends on the change.

### Base sprite

A check sprite built from the base SHA plus only the test paths that a test criterion names.

### Benchmark

A comparison of 2 to 4 implementer configurations on past runs of one product, judged by the stored checks.

### Blocker

A Linear issue that blocks a work item through a "blocks" relation, open while its state type is neither completed nor canceled.

### Bootstrap key

The SHA-256 of the bootstrap command, the warm command and the effective bootstrap allow list. It keys a warm snapshot.

### Build-ahead

The workflow that builds a new warm snapshot when the bootstrap key changes, before any run needs it.

### Caught crash

An error that the app catches itself and answers with an error page, so the browser reports no uncaught error.

### Cause trailer

The Factoree-Cause git trailer on a commit that Factoree pushes, which names the finding, check, human or base that the commit answers.

### Change set

A run whose targets are two or more repositories of one product, published as linked pull requests.

### Check file policy

The product setting that decides what a change to a check-defining file or a weakened test does: hold, draft or allow.

### Check sprite

A new sprite per attempt, built from the base SHA plus the captured patch, where verification, user validation and review run.

### Consumer

Provider and consumer: in a change set, the target whose interface changes, and the target that calls it, linked by a cited edge.

### Contested finding

A Sayso finding that the implementer answers with a reason and code lines instead of a repair, and that Sayso then withdraws or keeps.

### Context conflict

Two context items that disagree. Authority resolves it, or a human answers.

### Context contract

The frozen set of context items, each with source, version, authority and reason.

### Context gateway

The Factoree MCP server that a refiner session calls for search_context and read_context over the product's external context sources, with a token for that session, which records each call.

### Context suggestion

An upfront keyword hit from an external context source that the refiner prompt lists, and that freezes only when the refiner reads and selects it.

### Crate

One run on the factory floor.

### Derived host

A host that Factoree reads from a repository's committed registry config, lockfiles, git dependencies and CI workflows before setup starts.

### Design record

The design.md that Factoree renders from frozen data into an OpenSpec change, under the spec-driven section names.

### Determined proposal

A proposal backed by a rule or a cited source that a reviewer can check. Factoree takes it without asking.

### Diagnosis

The end reason of a failed run or setup and the run event that caused it.

### Drain mode

The install-wide pause that holds each new agent run as WAITING_FOR_UPDATE while the open runs finish, before a release that open runs cannot replay.

### Early review

A Sayso review of a captured patch before its pull request opens.

### Ecosystem host list

The fixed list of package and toolchain hosts in Factoree's code that a setup sandbox can reach.

### Error source

A product's read-only connection to New Relic, Sentry or Datadog, which only error watch reads.

### Error watch

The scheduled workflow per product that reads production errors, finds the cause and creates the issue.

### Evidence store

Where Factoree puts new evidence: Linear, the object store or the filesystem, chosen in Install settings.

### Explorer

The fresh agent role that uses one area of the running product without its source code.

### Factoree product

The product of an install that owns the repository its running build came from.

### Factoree schema

The OpenSpec schema in openspec/schemas/factoree/ that Factoree owns, with proposal.md and spec deltas only.

### Factory floor

The live and replay isometric view of one workspace.

### Failed-run draft

The draft pull request Factoree publishes from the last patch of a failed run on human request, never marked ready by Factoree.

### Fake

A compose service in .factoree/compose.yaml, labelled factoree.fake, that answers for an external API.

### Fault check

The proof that the remaining tests still catch each small fault put into the code that the candidate tests cover.

### Finding triage

The fresh reviewer session that keeps only review app findings with a concrete defect, a rule and evidence, and answers each dropped finding on the PR.

### Follow-up run

A new run that a human reply starts in the agent session of a failed run. It refines again with the reply as a decision, with a new work sprite and repair budget.

### Held slot

A live sandbox slot that a run reserves on its sandbox provider at start, for its peak of three sandboxes.

### Host credential

A product credential for one private host, a registry login, a header, or GitHub git access to listed repositories, that the sandbox provider adds to requests outside the guest.

### Host hint

A host name in a failed output tail that is not on the effective allow list, a guess and never evidence.

### Human decision

A "request changes" review, a mention of Factoree from a user with write access, or an agent-session reply while the PR is open. It skips triage and has no limit.

### Human touch

One human correction of a run: a follow-up reply, a request-changes review, a mention, a failed-run draft request or a manual "Needs your attention" item.

### Hung session

An agent session that writes no output for the silence limit. Factoree stops it and tries once more.

### Idea finding

A retro finding that proposes a product change from analytics, created in Linear but never delegated by Factoree.

### Implementer

Implementer, user validator, reviewer: the three agent roles. The validator and the reviewer always start fresh.

### Implied criterion

A criterion no ticket sentence states, but one cited sentence directly implies. It freezes with an implied-by source.

### In-between check

The check of each consumer at its base against the provider patches, the state between the two merges.

### Install

One Factoree deployment, with its database, API and worker. It holds one or more tenants.

### Install settings

The settings for the whole install, stored in the database, such as the GitHub App, the sandbox provider and the git author.

### Investigator

The fresh agent role that reads the code at the deployed commit and names the root cause of one error.

### Kept transcript

The redacted, gzipped full output and tool inputs of one agent session, stored only when the product turns it on.

### Kiln template

The Kiln build of the sandbox image at one sandbox size, named by the image digest and the size. A warm snapshot belongs to one Kiln template.

### Lead check

The one check that the proof pack shows with pictures.

### Line

The part of the factory floor for one product, from intake to the deploy gate.

### Mapper

The fresh agent role that reads the code and lists the areas of a repository.

### Memory budget

The memory a sandbox provider may give its live sandboxes in total, against which a run holds 3 times its size.

### Missing fact

A value that the ticket needs and only a person has, which Factoree asks for in Linear.

### New criterion

A criterion that adds behaviour no ticket sentence implies. Factoree drops it and lists it under Not built.

### Not proven

The label of a criterion whose base result differs from the result the contract froze.

### Object store

The install's one S3-compatible bucket, set in Install settings, that holds kept transcripts and S3 evidence.

### Open link

The unguessable, non-expiring /artifacts/&lt;id>/&lt;token> URL of a screenshot or video that opens with no sign-in.

### Original tests run

The run of the base version of edited test files against the new code.

### Outside failure

A failed CI check that no change of the repository repairs, proven by a quote from its output.

### Outward scrub

The removal of install data from any self retro text that leaves the tenants it came from.

### PR follow-up run

A follow-up run that targets an existing PR branch, started by review app findings, a failed CI check, a human decision on the PR or in Linear, or a base conflict, that pushes a new verified commit or answers.

### PR proof

The background workflow that proves the criteria of the linked issue on a pull request that Factoree did not open.

### PR workflow

The workflow that publication starts per published PR, which takes the review, check, conflict, merge and deploy events after the run ends.

### PR yard

The part of a line that holds open pull requests that wait for a review or a merge.

### Preview proxy

The root-owned proxy in the sandbox, behind the exposed port, that makes a preview see each request as localhost:&lt;port>.

### Probe

A named read-only command in .factoree/config.yaml that a plan entry polls to look at service state, proven by the setup run.

### Product

The business unit. It owns secrets, context sources, autonomy, risk caps and policy. One Linear team maps to one product.

### Product goal

The optional markdown text per product that tells the retro agent what the product must achieve and what to improve first. Only the retro agent, the mapper and the explorer read it.

### Proof pack

The final delivery record posted to Linear.

### Protected core

The paths a self pull request may not change: the verifier, its permissions, the outward scrub and the self retro's own check.

### Provider

Provider and consumer: in a change set, the target whose interface changes, and the target that calls it, linked by a cited edge.

### Pull request preview

The live copy of the published commit that the repository CI hosts. It is a link for humans and never evidence.

### QA sweep

The scheduled workflow per product in which agents use the running product and Factoree repeats what they find.

### Recovery run

The one new run that Factoree starts by itself after a fault outside the ticket, the configuration and the change.

### Redirect host

An exact host that a credential host sends a download to. It joins the egress of every phase with no key.

### Refiner

The fresh agent role that proposes criteria and checks as data before the contracts freeze.

### Refuter

The fresh agent role that reads the code and tries to disprove a finding.

### Registry mapping

A product setting that points a private package source the sandbox cannot reach to a reachable target, applied in every sandbox and mapped back at patch capture, never committed.

### Repair

An implementer attempt after a failed check. One budget covers the run.

### Repository

One GitHub repository of a product. It registers itself through its .factoree/config.yaml, found by the GitHub App.

### Reproduction

A check that Factoree itself ran and saw fail with the same error class.

### Retro

One pass of the retro agent, run as its own workflow outside any run.

### Retro agent

The fresh agent role that reads the ended runs of a tenant's products on a schedule and proposes findings.

### Retro finding

One proposed improvement that targets one product and cites its runs, and that becomes a Linear issue only when a human creates it.

### Retro gateway

The Factoree MCP server that a retro session calls for web_search, fetch_page and the ticked tools, with a token for that session.

### Review app

A GitHub App, other than Factoree, that submitted a review on a Factoree pull request. Its check on the head is its verdict, and its unresolved threads and annotations are its findings.

### Reviewer

Implementer, user validator, reviewer: the three agent roles. The validator and the reviewer always start fresh.

### Risk cap

The highest autonomy level that a Linear label allows in a product.

### Run

One Factoree execution for one work item. It is one Temporal workflow.

### Run event

One recorded fault or Factoree decision of a run or a setup run, with its stage, attempt, kind and typed detail.

### Run target

A repository that a run changes, with its base SHA, patch hash and pull request.

### Sandbox fault

A Factoree check that the kernel killed out of memory, or that hit a full disk, proven by the kernel log. It spends no repair and starts a setup run.

### Sandbox image

The OCI image, with the toolchain and the root-owned runner CLIs, pinned by digest.

### Sandbox provider

One entry in the install settings, a Kiln host, an E2B account or a Sprites account, with its own live sandbox limit, size and priority.

### Sandbox URL

The base URL at which a sandbox reaches the API, for the context gateway and the retro gateway. It defaults to the public URL.

### Selector re-check

One validator round, after a browser entry fails only on its selector, that may change only that entry's selectors before Factoree runs it again.

### Self finding

A proposed change to Factoree itself, of kind defect, behaviour or diet, with a failure class, cited runs and lines, a prediction and a fingerprint.

### Self retro

One install-level pass that reads the shared tenants' runs and Factoree's own source at the running commit, and proposes self findings.

### Self-check

The implementer's own browser checks in the work sprite. Its output never reaches the proof pack.

### Session pulse

The throttled record of a running session's tool kind and last output time.

### Set check

The check sprite pass that verifies every target of a change set together, with each wired pair and the in-between check.

### Set snapshot

A warm snapshot that holds every target of one set, keyed by the sorted list of repository and bootstrap key.

### Settle

The wait until no review app check on the head is pending and no new review has arrived for the quiet window.

### Setup agent

The fresh agent role in a setup run. It writes .factoree/\*\* only.

### Setup history

The page per repository that lists every setup run with its time, cost and report.

### Setup input key

The SHA-256 of the default-branch head SHA and the rendered setup prompt. A setup whose key matches the newest unchanged setup skips its session.

### Setup report

The result of a setup run per part, proven or failed with its reason, and each denied or observed host.

### Setup run

The background workflow that writes, proves and proposes the .factoree/config.yaml of one repository as a pull request.

### Setup token

The one-time token the API logs on first start. Only it opens /setup.

### Signal result

The redacted output of one signal source query in one retro, which a finding cites by id.

### Signal source

A product's MCP server for production errors or analytics, with the queries that the operator set, which Factoree runs before a retro.

### Silence limit

The time with no new process output after which a session is hung.

### Skill proposal

A draft skill the implementer writes in a run, sent to a person for review and never applied by Factoree.

### Skill registry

An external service that holds reviewed, versioned skills and resolves a set to pinned versions. Skael is one.

### Skill resolution

The pinned list of skill names, versions and digests that one run uses, named by its resolution id.

### Skipped setup

A setup that ends unchanged with no agent session, because its setup input key matches. It copies the report of the setup it matched.

### Spec delta

The requirements that one run adds, modifies or removes per OpenSpec capability, proposed by the refiner and frozen with the validation contract.

### Spillover

A run that starts on a lower-priority sandbox provider because every better one is full.

### State check

The one Factoree check run on each head of a Factoree pull request, which shows what Factoree does now, why and what comes next, and never fails.

### Stored checks

The validation plan that a past run passed, which judges every trial of that run.

### Tenant

One Linear workspace.

### Test review

The background workflow that measures the tests of one repository and proposes speed-ups and removals.

### Ticked tool

A signal source tool that the operator allows the retro agent to call live through the retro gateway.

### Trial

One try of one configuration at one past run in a benchmark.

### Unstable assertion

An assertion whose re-run in the same check sprite gives a different result. It is neither passed nor failed and starts no repair.

### Upstream report

A pre-filled issue form on the upstream repository for one self finding, scrubbed, and submitted by an install admin.

### User validator

Implementer, user validator, reviewer: the three agent roles. The validator and the reviewer always start fresh.

### Validation contract

The frozen, hashed assertions that define success, built before implementation.

### Verified patch

The staged diff against the base SHA whose SHA-256 publication must reproduce.

### Visual evidence

The screenshots, video and trace that Factoree captures from a browser assertion in the check sprite.

### Warm command

The optional repository command that runs only when Factoree takes a warm snapshot.

### Warm proof

The last setup proof step, which restores a snapshot of the proof sandbox and runs the bootstrap and the services again as a work sprite does.

### Warm snapshot

The Kiln snapshot of one repository, taken after the clone and the bootstrap and before any agent runs. A run and its check sprites fork from it.

### Web result

One stored search result or fetched page of a retro session, with an id, that a finding cites.

### Wired pair

A provider and a consumer whose consumer fake names the provider repository, so they run together in the check sprite.

### Work item

A Linear issue delegated to Factoree.

### Work sprite

The sprite where the implementer runs for the whole run.
