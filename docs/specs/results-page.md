# Results page

Amends `docs/factoree-sdd.md` §3 goal 17, §59 and §62. Issue #136.

## What it does
A Results page per workspace shows what the factory delivered over the last 7, 30 or 90 days, for all products or one. It shows throughput, the merge rate, the time from delegation to pull request, quality, cost per merged pull request, the cost of work that did not merge, and human touches per run. Each number opens the list of runs or pull requests behind it. `GET /admin/results` returns the same numbers.

## Decisions
- Factoree computes each number with SQL over existing tables when the page loads — no event pipeline, no second store, and a number can never disagree with the Runs page.
- One query per number returns its rows, and the number is an aggregate of those rows. The Runs list and a new Pull requests list take the same `metric`, `productId`, `from` and `to` filter and show those rows — a number that cannot be checked is a claim.
- The period is the last 7, 30 or 90 days up to now, with weekly buckets in UTC that start on Monday — enough to see a release or a model change.
- A rate over fewer than 5 items shows the count and no rate, in the total and in each bucket — a rate over three pull requests misleads.
- A work item is the Linear issue of a run, or its agent session when the run has no issue — follow-up runs and PR follow-up runs share it.
- A counted run is a run that ended in the period, except a bring-current run with no agent session — an update that runs no agent is no work.
- Every member of the workspace reads the page, as for the Runs pages. A member of another workspace gets 403, as on every other admin route, and a product of another workspace gets 404 — cost is already on each run page.

### Throughput
- Work items delegated: work items whose first run was created in the period.
- Runs by end state: counted runs grouped by status.
- Pull requests opened, merged and closed unmerged: `pull_request` rows by `created_at`, and by `closed_at` with `state` `merged` or `closed`.
- **Merge rate**: merged ÷ (merged + closed unmerged), over pull requests closed in the period — the one number that shows whether humans accept the work.

### Time
- Delegation to pull request, median and p90: from the first run of the work item to the creation of each pull request opened in the period — the time the requester waits.
- That time splits into factory time and three waits, shown apart: human time (status `WAITING_FOR_INPUT` or `BLOCKED_TARGET` in `run_status_change`, and the gap between the end of one run and the start of the next), slot time (`waited_ms`), and blocker or release time (`WAITING_FOR_BLOCKERS` or `WAITING_FOR_UPDATE`) — the factory's time and the humans' time are different problems.
- Pull request open to merge, median: `closed_at − created_at` of the pull requests merged in the period.

### Quality
- First-pass rate and repairs per run, over counted runs, with the definitions of `retroMetricsOf` — one definition serves the retro page and this page.
- Failed runs by `failure_category`.
- PR follow-up runs per pull request: counted runs with a PR follow-up workflow id and at least one agent session, over the pull requests closed in the period.
- Failed-deploy share: merged pull requests in the period with a `pull_request_deploy` row in state `failure`, over the merged pull requests in the period. It stands in for a revert rate.

### Cost
- Cost per run: the `cost_usd` sum of the agent sessions of counted runs, over counted runs.
- Cost per merged pull request counts every agent session of every run of the work item, failed runs, follow-up runs and PR follow-up runs included, up to the merge. A session that an earlier merge of the same work item counted does not count again. The sum over the pull requests merged in the period is divided by their number — the real cost of one merged change.
- "Spent on work that did not merge" is the session cost of work items that ended in the period with no merged pull request. A work item ends when no run of it is live and none of its pull requests is open, at the latest of those moments — this is the waste, and the number to drive down.
- A session with no `cost_usd` adds nothing, and the page shows "N sessions reported no cost" under the cost numbers — a missing cost must not read as zero.
- Setup runs and retros are not in any cost here — they serve the product, not one work item.

### Human touches
- A human touch is one of these records:
  - a `run_status_change` from `WAITING_FOR_INPUT` or `BLOCKED_TARGET` to a status that is not terminal (an answer);
  - a run with `follow_up_reply` set (the reply that started a follow-up run);
  - a run with `stop_requested_at` set (a stop);
  - a run with `draft_requested_at` set (a draft request);
  - a `pull_request_event` of a Factoree pull request: `linear_reply`, a `review` with state `changes_requested` from a `User`, or a `comment` or `review_comment` with `mentions` true from a `User`.
- A touch is a record a human made, so a mention from a user without write access counts — the human spent the time whether or not Factoree acted.
- A merge, an approval, a plain comment and an entry of `Run.decisions` are no touch. A merge is the outcome that the merge rate measures, and a decision is a proposal Factoree took with no human.
- Human touches per run: the touches recorded in the period, over the counted runs — both counts are fixed once the period ends, so a past period never changes.

### API and page
- `GET /admin/results` takes `linearWorkspaceId`, `productId` and `days` (7, 30 or 90) and returns each number, its count, its weekly buckets and its list filter. It is in the OpenAPI document — a team can chart the numbers elsewhere.
- The Results page sits in the app navigation beside Runs. Each number is a link to the Runs list or the Pull requests list with its filter.
- No estimate of hours or money saved — Factoree does not know what a human would have cost, and a guess is not evidence.

## Out
- A revert rate. The failed-deploy share stands in.
- Scores from an LLM judge.
- Numbers per person.
- Comparison between installs.
- Alerts. The Prometheus metrics serve them.
- A replacement for the factory floor or the retro page.

## How I know it works
- A product with 3 merged and 1 closed-unmerged pull request in 30 days shows 4 and no merge rate. With 6 merged and 2 closed unmerged, it shows 75%.
- Clicking that merge rate opens the Pull requests list with those 8 pull requests.
- A work item with one failed run, one follow-up run and a merged pull request shows the session cost of both runs in "cost per merged pull request".
- A run that ended READY_FOR_HUMAN and whose pull request closed unmerged counts under closed unmerged, and its cost under "spent on work that did not merge".
- A run that asked one question, got an answer and then got a "request changes" review counts 2 human touches.
- A run that waited 2 hours for an answer shows those 2 hours as human time, not as factory time.
- A member of another workspace gets 403 for this workspace's results.
- Integration tests on seeded rows give each number of `GET /admin/results`, and the count of each list equals its number.
- `just verify` passes.
