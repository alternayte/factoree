# Webhook recovery

Amends SDD §26 and §62, `docs/specs/pr-review-merge-and-deploy.md` (the PR workflow takes its events only from webhooks), `docs/specs/worker-health-and-metrics.md` (one more worker metric), DI-21.100 and DI-21.121.

## What it does
Factoree asks GitHub every 15 minutes which App webhook deliveries failed, and has GitHub send each one again through the normal route. Each open PR workflow also reads its pull request from GitHub every 6 hours, so a lost merge, close or new head ends or moves the workflow even after GitHub's 3-day redelivery window. Install settings show "Webhook health" for GitHub and for Linear: the last accepted delivery, the failures, the redeliveries and a webhook secret mismatch. Factoree only detects a Linear outage and does not reconcile it.

## Decisions
- A Temporal Schedule `github-redelivery` runs every 15 minutes with overlap `SKIP`. The worker creates or updates it at boot. With no GitHub App in the install settings, its activity does nothing. — GitHub's own recovery path needs no new event format.
- The activity reads `GET /app/hook/deliveries` with the App JWT, newest first, 100 per page, until it reaches the stored mark of the last pass or a delivery older than 3 days. Each list entry carries the GUID, event, action, status code, time and redelivery flag, so no call per delivery is needed. — The endpoint has no time filter, so the mark is the newest delivery time read.
- A pass reads at most 20 pages. A pass that stops at that limit moves the mark, writes a warning, and Webhook health shows "Deliveries not read". — A burst must not hold the schedule, and an unread gap must be visible.
- The activity groups the entries by GUID. It redelivers a GUID with `POST /app/hook/deliveries/{id}/attempts` when no entry of that GUID has a 2xx status, the GUID is less than 3 days old, and Factoree sent fewer than 3 redeliveries of it. — GitHub refuses older deliveries, and a delivery that Factoree always rejects must not loop.
- A `webhook_redelivery` row per GUID holds the event, the attempts, the last status and the last attempt time. — The attempt limit and Webhook health both need it across passes.
- A redelivery enters the normal route with the same `X-GitHub-Delivery` GUID. The route keys its work by `github:<guid>` and `pull_request_event` is unique by pull request and delivery (DI-21.100), so a handled event is not handled twice. — Redelivery needs no new route.
- A delivery that Factoree answers with a status other than 2xx holds no processed marker. A test per GitHub event kind of `src/http/webhooks/github.routes.ts` proves it, and the build fixes each route the test finds. `PullRequestCloseHandler` and `DelegationService` already remove their marker on failure. — Otherwise the redelivery is dropped as a duplicate.
- The route writes the time of the last accepted delivery per source (`github`, `linear`) at most once a minute, and the time of the last 401 per source. — Webhook health needs the facts, and a write per delivery is waste.
- A source is in the secret mismatch state when its last 401 is newer than its last accepted delivery. The redelivery pass sends nothing while GitHub is in that state. — The same secret gives the same 401, and a re-install of the App is the likely cause.
- The PR workflow, behind `patched("pr-reread")`, waits for an event at most 6 hours while the pull request is open and not settling. On the timeout it runs an activity that reads the pull request state, merged flag, merge time, merge commit and head SHA. — A merge blocks the deploy window and each consumer of a change set, so it needs a floor with no time limit.
- A re-read that finds the pull request closed or merged queues a `closed` event with the delivery id `reread:<pullRequestId>:closed`. A re-read that finds a new head queues a `synchronized` event with `reread:<pullRequestId>:synchronize:<sha>`. A re-read that finds no change queues nothing. — The fixed key lets `pull_request_event` drop a second re-read of the same fact.
- The deploy window of a merge found by a re-read starts at GitHub's `merged_at`. — The window measures time from the merge, not from the re-read (DI-21.121).
- Behind the same patch, a `closed` event on a record that is already closed or merged takes the event and starts nothing. — A late real delivery after a re-read must not close the record twice or restart the deploy window.
- The re-read does not rebuild review, check, comment, push, deployment or installation events. — Redelivery restores those in full, and a re-read cannot.
- Webhook health in Install settings shows per source: the last accepted delivery, the secret mismatch state, and for GitHub the failed deliveries of the last 24 hours and each redelivery with its result. — An operator sees a broken tunnel before a human asks where the pull request went.
- For Linear, Webhook health shows the last accepted delivery and warns when Linear reports the webhook of the Linear app as disabled. The worker reads that state from the Linear API once an hour per tenant. If the Linear API gives no state for the app webhook, the warning shows when no Linear delivery arrived for 24 hours. — Linear retries for about 7 hours and may disable the webhook, and detection needs no reconcile.
- Each redelivery pass writes one worker log line with the deliveries read, failed, redelivered and skipped. The worker metric `factoree_webhook_redeliveries_total` counts redeliveries by event and result. — An operator alerts on it from the worker scrape target.

## Out
- Reconciling Linear agent sessions that got no answer.
- A queue or a relay service in front of the API.
- Several API replicas.
- Polling GitHub in place of webhooks.
- Rebuilding review or check events from the re-read.

## How I know it works
- Stop the API. Merge a Factoree pull request. Start the API. Within 15 minutes the PR workflow ends as merged, the Linear issue moves, and Webhook health lists one redelivery with a 2xx result.
- Stop the API. Submit a "request changes" review. Start the API. A PR follow-up run starts within 15 minutes.
- Redeliver a handled delivery by hand in the GitHub UI. Nothing starts, and `pull_request_event` gains no row.
- Set a wrong webhook secret. Webhook health shows the secret mismatch state for GitHub, and `webhook_redelivery` shows no new attempt.
- A pull request merged 4 days ago with its event lost ends as merged after the next re-read, and its deploy window starts at `merged_at`.
- A route test per GitHub event kind answers 500 from a failing dependency and leaves no `ProcessedWebhook` row and no `pull_request_event` row.
- Turn off the Linear webhook. Webhook health warns for Linear.
- `curl <worker>:3001/metrics` shows `factoree_webhook_redeliveries_total`.
- `just verify` passes, and the replay test of `pr.workflow.ts` passes on a history from 0.25.0.
