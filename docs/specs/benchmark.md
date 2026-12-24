# Benchmark

Amends `docs/factoree-sdd.md` §28, §42 and §59, `docs/specs/model-picker.md` (a model per trial), `docs/specs/cost-limits.md` (one more cap), `docs/specs/sandbox-provider-spillover.md` (one more kind of background work) and `docs/specs/results-page.md` (trials are left out). Replaces GitHub issue 137.

## What it does
An operator compares implementer models on past runs of a product. Factoree gives each model the frozen contracts of a past run at its original base commit, and lets it write the change again. Factoree judges every change with the checks that the original run passed. A page shows, for each model and each past run, how many tries passed, with repairs, cost and time. Nothing reaches Linear or GitHub.

## Decisions

### Compare
- A configuration is a role with a runner, a model and an effort. The role is `implementer`. — A weaker validator or reviewer lets more through, so a pass cannot judge those roles.
- Each result stores how it was judged. The value is `stored_checks`. — Another role needs another measure later.
- A benchmark has 2 to 4 configurations, and the first is the current one of the product. — Each past run passed its checks once, so its own result is no fair baseline.
- A trial is one try of one configuration at one past run. The operator sets 1 to 5 trials per pair, default 3. — The same model can pass once and fail the next time.
- The validator of a trial runs the stored checks and starts no session, except for the one selector re-check. — Every model meets the same checks.
- The reviewer, the verify commands and the repair budget are the ones of the product. — Only the implementer differs.

### Past runs
- A past run qualifies when it is the first run of its work item, changed one repository, has stored passing checks, and its base commit still exists. — A follow-up starts from the work of another run, and a change set needs all its repositories.
- Factoree reads each context item again. An item with a stored hash must match it, and an item with no hash must name a commit. — Only then is the input the original one.
- A run where a person answered a question or sent a message does not qualify. — Factoree stores no text of a person.
- Factoree counts the messages of a person on each run from this release on. An older run shows "messages not recorded" and can qualify. — An older run leaves no trace of a message that nobody asked for.
- A trial gets the stored decisions of Factoree and the skill versions of the original run. — They are part of the original input.
- Factoree proposes up to 10 qualifying runs of the last 60 days, with and without repairs. The operator changes the list, and the page names the reason for each refused run. — A person who picks from nothing picks the easy runs.

### Keep the fix out
- Factoree prepares one sandbox snapshot per past run at its base commit, from a repository with that commit only. Each trial forks from it, and Factoree deletes it when the benchmark ends. A provider with no snapshots starts each trial cold. — A normal warm snapshot can hold the later history and build output of the fix.
- A trial never saves or replaces a warm snapshot of the product. — An old commit would slow down every real run.
- The agent of a trial has no web search and no web fetch, and reaches no GitHub host. — Agents find a published fix when they can.

### No effect outside
- A trial is a run with a benchmark mark, and it ends after the review. It posts nothing to Linear, pushes nothing, sends no skill proposal, and starts no recovery run, draft or early review. — It is an experiment and not a delivery.
- The Runs list, the results, the retro, the self retro, the test review and the factory floor numbers leave trials out. The floor shows a running benchmark on the line of its product. — Trials must not change the real numbers, and work that costs money is visible.

### Cost and priority
- The page shows the estimated cost before the start, from the implementer and reviewer sessions of the past runs. — The operator sees the price first.
- A benchmark needs a cost cap. At the cap no trial starts, and the open cells read "not run". — A partial result is still useful.
- The cost counts toward the monthly budget of the product, and a spent budget starts no trial. — The money is real.
- A trial is background work and takes no run slot. It starts only when the sandbox provider has room for a full run beside it, and a run takes its sandbox when no other room is left. — Real work never waits.
- A trial that loses its sandbox starts again, at most twice. After that, and after a fault of the sandbox or the model provider, its cell reads "not run". — A fault outside the model is not a failure of the model.
- The page says when no sandbox provider of the install has enough room for a trial. — Such a benchmark never starts.
- One benchmark runs per product at a time, and the operator can stop it. — Two would compete for the same room.

### Page
- The matrix shows each past run against each configuration as "2 of 3", with repairs, cost and time. A cell opens its trials, each with its patch, failed checks and transcript. — A total alone hides which run a model fails.
- The page shows no single percentage, no winner and no advice, and it changes no setting. — The operator decides from the numbers.
- Trial patches and transcripts leave the store after the retro data retention. The numbers stay. — They can hold text of the product.

## Out
- Comparing refiners, validators or reviewers, and comparing prompts.
- Runs that never passed their checks. A benchmark shows whether a cheaper model does as well, not whether a stronger one saves a failed run.
- Scores from a model, a fixed public set of tasks, and comparison between installs.
- A schedule. A person starts each benchmark.

## How I know it works
- A benchmark of 5 past runs with 2 models and 3 trials shows 30 trials, each passed, failed or not run, with repairs, cost and time.
- The Linear team and the repository show nothing new after it.
- `git log --all` in the sandbox of a trial shows one commit.
- A past run whose ticket text changed is refused, and the page names the item.
- A run where a person answered a question is refused with that reason.
- With the cap reached, the open cells read "not run" and the finished ones keep their numbers.
- A real run that starts during a benchmark gets its sandbox without a wait for a trial.
- The Runs list and the results show the same numbers before and after a benchmark.
- The first real run after a benchmark starts from the same warm snapshot as before.
