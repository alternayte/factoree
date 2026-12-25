---
title: Metrics
description: "Every Prometheus metric of the worker and the API, with its type, labels and buckets."
generated: true
editUrl: false
sidebar:
  order: 11
---

Both processes serve metrics in the Prometheus text format.

| Process | Path | Authentication |
|---|---|---|
| Worker | `/metrics` on `FACTOREE_WORKER_PORT` | None. Do not expose the port. |
| API | `/metrics` on `FACTOREE_PORT` | An API key as a bearer token, or a signed-in session. |

Scrape the worker for the runs. A counter starts again when its process starts, and a series with labels first appears with its first event. `factoree_active_runs` reads the database at each scrape.

## Counters and gauges

| Metric | Type | Labels | Recorded by | Meaning |
|---|---|---|---|---|
| `factoree_runs_started_total` | counter | `tenant_id`, `product_id` | Worker | Runs started. |
| `factoree_runs_ready_total` | counter | `tenant_id`, `product_id` | Worker | Runs that reached READY_FOR_HUMAN. |
| `factoree_runs_reported_total` | counter | `tenant_id`, `product_id` | Worker | L0 and L1 Runs that posted their report and ended REPORTED. |
| `factoree_runs_answered_total` | counter | `tenant_id`, `product_id` | Worker | PR follow-up Runs that answered every human decision and ended ANSWERED. |
| `factoree_runs_draft_published_total` | counter | `tenant_id`, `product_id` | Worker | Failed Runs whose last patch Factoree published as a draft pull request (DRAFT_PUBLISHED). |
| `factoree_runs_failed_total` | counter | `tenant_id`, `product_id`, `reason`, `category` | Worker | Runs that reached a failure state. |
| `factoree_runs_cancelled_total` | counter | `tenant_id`, `product_id` | Worker and API | Runs that were cancelled. |
| `factoree_active_runs` | gauge | `tenant_id`, `product_id` | Worker | Runs that are not in a terminal state. |
| `factoree_sandboxes_created_total` | counter | `tenant_id`, `product_id`, `adapter` | Worker | Sandboxes created. |
| `factoree_sandboxes_destroyed_total` | counter | `adapter`, `reason` | Worker | Sandboxes destroyed. |
| `factoree_human_interventions_total` | counter | `tenant_id`, `product_id` | API | Human interventions such as elicitation answers and stop requests. |
| `factoree_context_conflicts_total` | counter | `tenant_id`, `product_id`, `resolution` | Worker | Context conflicts recorded on a Context Contract. |
| `factoree_webhook_redeliveries_total` | counter | `event`, `result` | Worker | GitHub App webhook redeliveries that the worker requested, by event and result. |
| `factoree_repairs_total` | counter | `tenant_id`, `product_id`, `reason` | Worker | Repair attempts started. |

`product_id` is empty on `factoree_human_interventions_total`.

## Histograms

| Metric | Labels | Buckets in seconds | Recorded by | Meaning |
|---|---|---|---|---|
| `factoree_run_duration_seconds` | `tenant_id`, `product_id` | 30, 60, 300, 900, 1800, 3600, 5400 | Worker | Run duration in seconds. |
| `factoree_implementation_duration_seconds` | `tenant_id`, `product_id`, `runner` | 10, 30, 60, 300, 900, 1800, 3600 | Worker | Implementer duration in seconds. |
| `factoree_verification_duration_seconds` | `tenant_id`, `product_id` | 5, 15, 60, 180, 600, 1800 | Worker | Deterministic verification duration in seconds. |
| `factoree_refinement_duration_seconds` | `tenant_id`, `product_id` | 0.01, 0.1, 1, 5, 30 | Worker | Refinement duration in seconds. |
| `factoree_context_resolution_duration_seconds` | `tenant_id`, `product_id` | 1, 5, 15, 60, 300, 900 | Worker | Context resolution duration in seconds. |
| `factoree_validation_contract_duration_seconds` | `tenant_id`, `product_id` | 0.01, 0.1, 1, 5, 30 | Worker | Validation Contract build and freeze duration in seconds. |
| `factoree_validation_duration_seconds` | `tenant_id`, `product_id` | 0.1, 1, 5, 30, 120, 600 | Worker | User validation duration in seconds. |
| `factoree_review_duration_seconds` | `tenant_id`, `product_id` | 0.1, 1, 5, 30, 120, 600 | Worker | Independent review duration in seconds. |
| `factoree_publish_duration_seconds` | `tenant_id`, `product_id` | 0.1, 1, 5, 30, 120, 600 | Worker | Publication duration in seconds. |

## Node.js process metrics

Both processes also serve the default metrics of the Node.js client for Prometheus.

| Metric | Type |
|---|---|
| `nodejs_active_handles` | gauge |
| `nodejs_active_handles_total` | gauge |
| `nodejs_active_requests` | gauge |
| `nodejs_active_requests_total` | gauge |
| `nodejs_active_resources` | gauge |
| `nodejs_active_resources_total` | gauge |
| `nodejs_eventloop_lag_max_seconds` | gauge |
| `nodejs_eventloop_lag_mean_seconds` | gauge |
| `nodejs_eventloop_lag_min_seconds` | gauge |
| `nodejs_eventloop_lag_p50_seconds` | gauge |
| `nodejs_eventloop_lag_p90_seconds` | gauge |
| `nodejs_eventloop_lag_p99_seconds` | gauge |
| `nodejs_eventloop_lag_seconds` | gauge |
| `nodejs_eventloop_lag_stddev_seconds` | gauge |
| `nodejs_external_memory_bytes` | gauge |
| `nodejs_gc_duration_seconds` | histogram |
| `nodejs_heap_size_total_bytes` | gauge |
| `nodejs_heap_size_used_bytes` | gauge |
| `nodejs_heap_space_size_available_bytes` | gauge |
| `nodejs_heap_space_size_total_bytes` | gauge |
| `nodejs_heap_space_size_used_bytes` | gauge |
| `nodejs_version_info` | gauge |
| `process_cpu_seconds_total` | counter |
| `process_cpu_system_seconds_total` | counter |
| `process_cpu_user_seconds_total` | counter |
| `process_heap_bytes` | gauge |
| `process_max_fds` | gauge |
| `process_open_fds` | gauge |
| `process_resident_memory_bytes` | gauge |
| `process_start_time_seconds` | gauge |
| `process_virtual_memory_bytes` | gauge |
