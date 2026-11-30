# Worker health and metrics

Amends SDD §10 (Observability), §62 and §67 (Reliability and observability), `docs/specs/release-0-1-0.md` (the chart and the compose file), and closes the metrics part of handover H-12.

## What it does
The worker serves `/healthz`, `/readyz` and `/metrics` on its own port, so the process that records the run metrics also serves them. Kubernetes restarts a worker that lost Temporal, and the compose file marks an unhealthy worker. `factoree_active_runs` comes from the run table at scrape time, so it survives a restart and a second replica. Factoree states Prometheus as its metrics format, and the quickstart names the two scrape targets and three starter alerts.

## Decisions
- The worker listens on `FACTOREE_WORKER_PORT`, default 3001, on all interfaces, with `node:http` and no framework. — The worker has no HTTP stack, and three fixed routes need none.
- The worker's `/metrics` has no auth. The chart adds the port to the worker container only, and to no Service or ingress. The compose file publishes no worker port. — A scrape config needs no secret, and the labels are tenant and product ids, not names or content.
- The API keeps its `/metrics` behind the admin guard. — The API port is public through the ingress.
- A background check in the worker calls Temporal `GetSystemInfo` through the worker's client connection every 15 seconds, with a 5-second deadline. — The Temporal worker state can stay `RUNNING` while its polls fail.
- `/healthz` on the worker answers 200 while the Temporal worker state is `RUNNING` and the last good Temporal check is at most 60 seconds old. Otherwise it answers 503. — A worker that cannot poll does no work, and only a liveness failure restarts a pod with no Service.
- `/readyz` on the worker answers 200 when `/healthz` does and PostgreSQL answers `SELECT 1`. Otherwise it answers 503. — A rolling upgrade waits for a new worker that can poll and write.
- PostgreSQL is not part of the worker liveness. — A database outage must not restart every worker at once, and Temporal retries the activities.
- The chart adds to the worker a readiness probe on `/readyz` (period 10 s, threshold 3) and a liveness probe on `/healthz` (period 20 s, threshold 3). — Parity with the API, and a lost poller restarts in about a minute.
- The compose `api` and `worker` services get a healthcheck with `node -e` and `fetch` on `/healthz`. — The issue's claim of parity is wrong: the compose `api` has no healthcheck either, and the image has no curl.
- `factoree_active_runs` is a gauge with a `collect` function that counts the runs whose status is not in `TERMINAL_RUN_STATUSES` (`src/domain/runs/run-status.ts`) per tenant and product. The `inc` and `dec` calls in `src/activities/run.activities.ts` go. — A gauge of stored state must come from the store.
- Only the worker serves `factoree_active_runs`. Each worker replica reports the full count, and the docs read it with `max`. — Any replica answers alone, and no replica needs to lead.
- The counters and histograms stay in process memory per pod. — Prometheus sums counters across pods and handles a reset.
- Both processes keep the one registry of `src/telemetry/metrics.ts`. A labelled metric that a process never writes has no sample. — The API then claims no run number it cannot hold, with no second registry.
- The quickstart lists which target holds which metric: the API holds `factoree_human_interventions_total` and the API share of `factoree_runs_cancelled_total`, and the worker holds the rest. — An operator scrapes both targets and knows why.
- The chart gets `worker.metrics.port` and `worker.metrics.podMonitor.enabled`, default false. The `PodMonitor` scrapes the worker port. — An install without the Prometheus operator still renders.
- Factoree keeps `prom-client`. SDD §10 reads "Prometheus metrics with `prom-client`" in place of OpenTelemetry and OTLP export. SDD §62 adds the two scrape targets. The SDD §67 line reads "Required Prometheus metrics are served". — Every install can scrape it, and OTLP adds no number an operator lacks.
- `docs/quickstart.md` gives three starter alerts: failed runs per failure category, no run ended in 6 hours while `factoree_active_runs` is above 0, and the worker not ready for 5 minutes. — An operator learns of a failure at night from an alert, not from a user.

## Out
- OpenTelemetry, traces and OTLP export.
- Log shipping.
- A bundled Prometheus or Grafana.
- Outcome numbers for humans. The results page covers them.
- Auth on the worker port.

## How I know it works
- `curl <worker>:3001/metrics` after one FAC run shows `factoree_runs_started_total` and `factoree_run_duration_seconds` with that product's labels.
- `curl -H 'authorization: Bearer <key>' <api>/metrics` shows no sample of `factoree_runs_started_total`.
- Restart the worker during a run. `factoree_active_runs` still shows 1 for that product, and shows 0 after the run ends.
- Stop the Temporal server. The worker `/healthz` and `/readyz` answer 503 within a minute, and `kubectl get pod` shows a restart of the worker.
- Stop PostgreSQL. The worker `/readyz` answers 503, and `/healthz` answers 200.
- `docker compose ps` shows `api` and `worker` as healthy.
- `kubectl get svc -o yaml` names no port 3001.
- `just chart` passes, and `helm template` renders with and without `--set worker.metrics.podMonitor.enabled=true`.
- `just verify` passes.
