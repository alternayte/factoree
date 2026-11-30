import { ApplicationFailure, CancelledFailure, Context, type Info } from "@temporalio/activity";
import type { Logger } from "~/telemetry/logger.js";
import type { AgentRunResult } from "~/domain/runs/agent-runner.js";
import type { Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";
import { combineUsage, type AgentSessionRole, type AgentSessionStore } from "~/domain/runs/agent-session.js";
import { recordRunEvent, type RunEventRecorder } from "~/domain/diagnostics/run-event.js";
import { RUN_CONFIGURATION_ERROR_TYPE } from "~/domain/runs/run-configuration-error.js";

/**
 * GitHub issue 143, DI-21.241. The failure type of a session activity that the worker's own shutdown
 * stopped. It is retryable, so Temporal runs the session again on another worker.
 */
export const AGENT_REATTACH_ERROR_TYPE = "AgentReattach";

/** GitHub issue 143. The failure type of a retry that found no clean stop before it. It is not retryable. */
export const AGENT_WORKER_LOST_ERROR_TYPE = "AgentWorkerLost";

const currentContext = (): Context | null => {
  try {
    return Context.current();
  } catch {
    return null;
  }
};

/**
 * GitHub issue 143. True when the worker's shutdown cancelled the current activity. The SDK sets
 * `workerShutdown` when the server names the cause, and cancels with the reason `WORKER_SHUTDOWN`
 * when the worker itself evicts the activity at the end of its grace time.
 */
export const stoppedByWorkerShutdown = (): boolean => {
  const context = currentContext();
  if (context === null || !context.cancellationSignal.aborted) return false;
  if (context.cancellationDetails?.workerShutdown === true) return true;
  const reason: unknown = context.cancellationSignal.reason;
  return reason instanceof CancelledFailure && reason.message === "WORKER_SHUTDOWN";
};

/** Thrown inside a session activity that the worker's shutdown stopped. It holds the invocations of the stopped attempt. */
export class WorkerShutdownStop extends Error {
  constructor(readonly invocations: readonly AgentRunResult[]) {
    super("the worker stopped during the agent session");
    this.name = "WorkerShutdownStop";
  }
}

/**
 * GitHub issue 143. Called after each runner call of a session activity, before any session row or
 * result. A session the shutdown killed proves nothing, so the activity must not read it as an agent
 * that wrote nothing.
 */
export const throwIfWorkerShutdown = (invocations: readonly AgentRunResult[]): void => {
  if (stoppedByWorkerShutdown()) throw new WorkerShutdownStop(invocations);
};

/**
 * GitHub issue 143. The key of a session row that a retry after a clean stop writes. The stopped
 * attempt may already have written rows under the plain key, and an upsert would then keep the old
 * row and drop the retry's own session. The prefix keeps the plain key as a suffix, so a reader that
 * matches the end of a key still matches.
 */
export const retryScopedKey = (key: string): string => {
  const attempt = currentContext()?.info.attempt ?? 1;
  return attempt > 1 ? `worker-retry-${String(attempt)}:${key}` : key;
};

/**
 * GitHub issue 143, DI-21.241. On a retry after a clean stop, removes the output files of the role
 * that the stopped session may have written, before the retry session starts. A file of a stopped
 * session is an agent claim of no session that finished, so the retry must never read it as its
 * own. A first attempt removes nothing. A failed removal throws, so a stale file never decides.
 */
export const removeStoppedSessionOutputs = async (sandbox: Sandbox, ref: SandboxRef, paths: readonly string[]): Promise<void> => {
  const attempt = currentContext()?.info.attempt ?? 1;
  if (attempt <= 1 || paths.length === 0) return;
  const removed = await sandbox.exec(ref, { file: "rm", args: ["-rf", "--", ...paths], cwd: "/" });
  if (removed.exitCode !== 0) {
    throw new Error(`Factoree could not remove the output of the stopped session before its retry: ${removed.stderr.trim()}`);
  }
};

/** The key of the row that marks one attempt as stopped by a clean worker shutdown. */
const stopMarkerKey = (info: Info, attempt: number): string =>
  `worker-stopped:${info.workflowExecution?.workflowId ?? "none"}:${info.workflowExecution?.runId ?? "none"}:${info.activityId}:${String(attempt)}`;

export interface SessionAttemptDependencies {
  sessions: AgentSessionStore;
  logger: Logger;
  events?: RunEventRecorder | undefined;
}

export interface SessionAttemptSubject {
  tenantId: string;
  runId: string;
  role: Exclude<AgentSessionRole, "retro" | "setup">;
  /** The Implementer attempt the session belongs to. */
  attempt: number;
  runner: string;
  /** The run status the session runs in, for the run event. */
  stage: string;
  /** The session as a message names it, such as "refiner" or "triage". */
  label: string;
}

/** The stopped attempt writes one row with outcome `worker_stopped`: the marker, and the cost of its killed session. */
const recordStop = async (
  dependencies: SessionAttemptDependencies,
  subject: SessionAttemptSubject,
  info: Info,
  invocations: readonly AgentRunResult[],
): Promise<void> => {
  const first = invocations[0];
  try {
    await dependencies.sessions.record({
      tenantId: subject.tenantId,
      runId: subject.runId,
      role: subject.role,
      attempt: subject.attempt,
      runner: subject.runner,
      cliSessionId: first === undefined || first.session.sessionId === first.session.processId ? null : first.session.sessionId,
      model: invocations.find((result) => result.model !== null)?.model ?? null,
      effort: first?.effort ?? null,
      usage: invocations.length === 0 ? null : combineUsage(invocations.map((result) => result.usage)),
      durationMs: invocations.reduce((sum, result) => sum + result.durationMs, 0),
      outcome: "worker_stopped",
      idempotencyKey: stopMarkerKey(info, info.attempt),
    });
  } catch (error) {
    // The retry then finds no marker and fails honestly, which is safe.
    dependencies.logger.error("the worker stop of the agent session was not recorded", {
      tenant_id: subject.tenantId,
      run_id: subject.runId,
      role: subject.role,
      error: String(error),
    });
  }
  dependencies.logger.warn("the worker stopped during the agent session; Temporal retries it", {
    tenant_id: subject.tenantId,
    run_id: subject.runId,
    role: subject.role,
    activity_attempt: info.attempt,
  });
};

/**
 * GitHub issue 143. An attempt after the first runs only when the attempt before it left the stop
 * marker. Without it the worker was lost (a crash or a heartbeat timeout), and its CLI may still run
 * in the sandbox, so a second session there is not safe.
 */
const guardRetry = async (dependencies: SessionAttemptDependencies, subject: SessionAttemptSubject, info: Info): Promise<void> => {
  const previous = stopMarkerKey(info, info.attempt - 1);
  const rows = await dependencies.sessions.listForRun(subject.tenantId, subject.runId);
  if (!rows.some((row) => row.idempotencyKey === previous)) {
    throw ApplicationFailure.nonRetryable(
      `The worker was lost during the ${subject.label} session, so Factoree could not continue it safely.`,
      AGENT_WORKER_LOST_ERROR_TYPE,
    );
  }
  await recordRunEvent(dependencies.events, {
    tenantId: subject.tenantId,
    subject: { runId: subject.runId },
    stage: subject.stage,
    attempt: subject.attempt,
    role: subject.role,
    kind: "retry_started",
    message: `The worker stopped during the ${subject.label} session; Factoree retried it.`,
    detail: { what: `${subject.label} session`, reason: "the worker stopped" },
    idempotencyKey: `${previous}:retried`,
  });
};

/**
 * GitHub issue 143, DI-21.241. Runs one session activity attempt. A worker shutdown records the
 * stop and throws the retryable `AgentReattach`. A human stop and a timeout keep their own path.
 * Every other error fails once, as before the session activities had a retry.
 */
export const runSessionAttempt = async <T>(
  dependencies: SessionAttemptDependencies,
  subject: SessionAttemptSubject,
  work: () => Promise<T>,
): Promise<T> => {
  const context = currentContext();
  if (context === null) return await work();
  const info = context.info;
  try {
    if (info.attempt > 1) await guardRetry(dependencies, subject, info);
    return await work();
  } catch (error) {
    if (error instanceof ApplicationFailure && (error.type === AGENT_WORKER_LOST_ERROR_TYPE || error.type === AGENT_REATTACH_ERROR_TYPE)) throw error;
    if (error instanceof WorkerShutdownStop || stoppedByWorkerShutdown()) {
      await recordStop(dependencies, subject, info, error instanceof WorkerShutdownStop ? error.invocations : []);
      throw ApplicationFailure.retryable(`The worker stopped during the ${subject.label} session.`, AGENT_REATTACH_ERROR_TYPE);
    }
    if (error instanceof CancelledFailure || (error instanceof Error && error.name === "AbortError")) throw error;
    // The retry policy already names a configuration fault as not retryable.
    if (error instanceof Error && error.name === RUN_CONFIGURATION_ERROR_TYPE) throw error;
    throw ApplicationFailure.fromError(error, { nonRetryable: true });
  }
};
