# Agent reattach

Amends SDD §33, §49, §50 and AT-35, `docs/specs/agent-session-usage-and-hangs.md` (the resume fallback), DI-12.3, DI-14.46, DI-14.47, DI-15.24 and DI-21.241, and `docs/build/handover.md` H-5, H-6, H-9 and R-10. Closes GitHub issues #12 and #13.

## What it does
An agent session keeps its process when the worker that started it crashes or shuts down. The next attempt of the agent activity, on any worker, finds the running process, waits on it and reports its result. A stop, a hang resume and the cancel of an orphan work on any worker, because they read the sandbox and the database, not worker memory. A worker restart during the implementer, the user validator, the reviewer, the refiner or finding triage gives the same run end as no restart, with one agent process. This holds on Kiln, E2B and Sprites, where the process lives in the sandbox.

## Decisions
- `CliAgentRunner` keeps no session map. `sessions`, `activeByRun`, `processesByRun`, `activeSession` and `releaseRun` go, and `completeRun` releases nothing. — Each activity already rebuilds the environment, and a map on one worker is wrong on every other (H-6, H-9).
- `cancel` takes the sandbox ref and the process id, and calls `sandbox.cancelProcess`. The activity `cancelImplementer` becomes `cancelAgentProcess({ sandboxRef, processId })` for every role. `LiveSessionNotFoundError` goes. — A cancel on worker B must stop the process that worker A started (SDD §50).
- An activity cancels its own live session through the process id it holds in a local variable, not through a runner lookup. — The lookup was the only reader of `activeByRun`, and DI-14.47 then needs no map.
- `resume` takes the sandbox ref, the CLI session id, the working directory, the repository path, the environment and the role settings, rebuilt from the activity input. A fresh session replaces a resume only when the CLI never named its session. — The CLI keeps its session files in the sandbox, so a resume on another worker continues the same session (DI-14.46, DI-15.24).
- `AgentSession` gains `processId`, `sandboxId` and the outcome `running`. `durationMs` becomes nullable. A migration makes the change. — An operator and the workflow must find a live process after a failure that left no result.
- The activity writes its `AgentSession` row as `running` with the process id right after `startProcess`, before the first heartbeat. Each later process of the same activity, such as a correction resume, updates `processId`. The end of the activity upserts the outcome and the duration as today. A failed start write cancels the process before the activity throws. — Every attempt that can leave a process then leaves a row that names it.
- Readers that sum durations or count outcomes skip a `running` row. — A running session has no duration yet.
- The activity heartbeats `{ processId, startedAt, cliSessionId, counted, step }` right after the start write, then every 30 seconds. It adds `cliSessionId` once the parser reads it. `step` names the session of the activity, such as `pass`, `reminder` or `correction`. The details never hold the environment or the prompt. — The Temporal server stores the details, and a reattach needs only these fields.
- When `activityInfo().heartbeatDetails` is present, the activity skips `startProcess` for that step and waits on the named process. The silence clock and the CPU samples start again at now. A process that already exited gives its result at once. — The process is the session, and a second start would run a second agent.
- After a reattach, the earlier steps of the same activity count from their `AgentSession` row and from the files they left in the sandbox. Only the steps after the reattached one run. — A validator or refiner activity runs more than one session, and an earlier one must not run again.
- The workflow passes an absolute run deadline to each agent activity. The activity waits until that deadline, not for `timeoutMs` from its own start. — A retry must not get a second full budget (SDD §50).
- `buildSessionActivities` retries with `maximumAttempts: 3`, `initialInterval: 5 seconds` and `RunConfigurationError` non-retryable. — A failed session is already a result, so a retry covers only a lost worker (SDD §49).
- The pinned `@temporalio/activity` 1.22.0 exports `cancellationDetails()` with `workerShutdown`, `timedOut` and `cancelRequested`, and a shutdown cancel carries the reason `WORKER_SHUTDOWN`. — The activity can tell a stop from a shutdown without a custom signal.
- The activity cancels the process only when `cancelRequested` is true. On `workerShutdown`, `timedOut` or `notFound`, it stops waiting, leaves the process, and throws `ApplicationFailure.retryable` of type `AgentReattach`. — Only a stop ends a session. Any other cancel means another attempt takes it over.
- This replaces the worker-stop path of DI-21.241 (release 0.25.2). The kill of the CLI on a shutdown, the `worker_stopped` row, the refusal of a retry with no `worker_stopped` row before it, the `worker-retry-<attempt>:` keys and the removal of the role's output files before a retry go. The retry policy and the non-retryable wrap of every other error stay. — A retry that removed the files or refused to run would undo the reattach.
- `shutdownGraceTime` stays at 8 seconds in `src/bin/worker.ts`. — An agent activity lasts up to the run budget, so it takes the reattach path and does not wait to drain.
- When the last attempt fails, or a stop cancels the activity between attempts, the workflow reads the newest `running` row of that activity and calls `cancelAgentProcess` with its process id. — One lookup covers a timeout and every other failure, and no agent outlives its run.
- A reattach records one run event of kind `agent_reattached` with the process id and the attempt. — The run page shows why one session spans two attempts.
- The output parser accepts output read again from offset 0 and output with no session-id event. — A new Kiln worker reads from offset 0, and an overflowed Kiln buffer reports `stdout_lost`.
- On E2B and Sprites, the activity chooses the process id, writes it to the row, then calls `startProcess` with it. A reattach to an id whose process directory does not exist starts the process. — Both adapters already choose the id on the worker, so a crash before the start makes no second agent.
- The local provider fails a reattach with a non-retryable error. — Its process lives in worker memory and dies with the worker.

## Out
- A caller-chosen process id on Kiln. `POST /v1/sandboxes/{id}/processes` takes only `cmd`, `cwd` and `env`, and a Kiln issue tracks it. Until it lands, a Kiln crash between `startProcess` and the row write can start a second agent.
- A PostgreSQL store of session state beyond the `AgentSession` row.
- Cloud runners, whose agent runs outside Factoree's sandboxes.
- Drain mode and its release rule.

## How I know it works
- A workflow test with two workers and a fake sandbox outside the worker process: a stop on worker B ends the process that worker A started.
- In the same setup, a hang resume on worker B continues the CLI session that worker A started, with the same CLI session id.
- Workflow tests kill the worker during the implementer, the user validator and the reviewer. Each run reaches the same end state as without the kill, with one agent process, one pull request and one proof pack.
- A SIGTERM to the worker during the implementer does not fail the run. The run page shows one `agent_reattached` event.
- During a live implementer, `SELECT outcome, process_id FROM agent_session WHERE run_id = '<id>'` shows `running` and the process id. After the session it shows the outcome and the duration.
- A worker that dies three times in one implementer fails the run, and no agent process of that run stays live in its Kiln or E2B sandbox.
- On Kiln and on E2B, a live run whose worker restarts during the implementer reaches READY_FOR_HUMAN.
