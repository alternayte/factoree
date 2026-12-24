import { ApplicationFailure, CancelledFailure, Context } from "@temporalio/activity";
import type { Logger } from "~/telemetry/logger.js";
import {
  AgentWaitAbortedError,
  type AgentAttachment,
  type AgentProcessHandle,
  type AgentInvocationControl,
  type AgentRunResult,
} from "~/domain/runs/agent-runner.js";
import { capabilitiesOfRef, type Sandbox, type SandboxRef } from "~/domain/runs/sandbox.js";
import { combineUsage, type AgentSessionRole, type BackgroundSessionRole, type AgentSessionStore } from "~/domain/runs/agent-session.js";
import { recordRunEvent, type RunEventRecorder } from "~/domain/diagnostics/run-event.js";
import { RUN_CONFIGURATION_ERROR_TYPE } from "~/domain/runs/run-configuration-error.js";
import { COST_CAP_REACHED_TYPE, remainingCapUsd } from "~/domain/runs/cost-limits.js";

/**
 * docs/specs/agent-reattach.md. The failure type of an agent activity attempt that stopped waiting
 * on its process because the worker stopped or Temporal took the attempt away. It is retryable: the
 * next attempt, on any worker, reattaches to the process, which keeps running.
 */
export const AGENT_REATTACH_ERROR_TYPE = "AgentReattach";

/** docs/specs/agent-reattach.md. A reattach on a provider whose processes die with the worker. */
export const AGENT_REATTACH_UNSUPPORTED_TYPE = "AgentReattachUnsupported";

/** The interval between two heartbeats of an agent activity. A cancel reaches it only through one. */
const HEARTBEAT_INTERVAL_MS = 30_000;

/** DI-21.299. The smallest remainder a session starts with: one cent, the smallest `--max-budget-usd`. */
const MIN_SPEND_LIMIT_USD = 0.01;

/** The time one cancel of the live process gets before the activity gives up on it. */
const CANCEL_TIMEOUT_MS = 30_000;

/** One ended invocation, as the heartbeat keeps it. The tool inputs are kept apart, and only the ones the step names. */
type StepResult = Omit<AgentRunResult, "toolInputs">;

/** docs/specs/agent-reattach.md. One step of the activity that ended, so a reattach does not run it again. */
interface StepMemo {
  step: string;
  key: string;
  result: StepResult;
  /** The model calls of its CLI session reported so far, for a later resume of the same session. */
  counted: string[];
  /**
   * DI-21.271. The tool inputs the step chose to keep, such as the ones that load a skill. A
   * replayed result carries them, so the work after the step reads what the session did.
   */
  toolInputs?: string[];
}

/** What one step keeps of its result beyond the result itself. */
export interface StepOptions {
  /**
   * DI-21.271. Picks the tool inputs a replay of the step must still return. The heartbeat holds
   * them, so a step keeps only the few it needs: all of them can exceed the heartbeat size.
   */
  keepToolInputs?: (toolInputs: ReadonlyArray<string>) => string[];
}

/**
 * docs/specs/agent-reattach.md. The heartbeat details of an agent activity. The Temporal server keeps
 * them, and the next attempt reads them. They never hold the environment or the prompt.
 *
 * `processId`, `startedAt`, `cliSessionId`, `counted` and `step` name the process of the current
 * step. DI-21.262 adds `marker` (for the CPU samples), `index` and `key` (the step's place and its
 * session row), `done` (the steps that ended, so the activity runs only the steps after the
 * reattached one) and `facts` (what the activity read before its first step, such as the worktree
 * fingerprint a session must not change). DI-21.362 adds `abandoned`: the processes of an earlier
 * attempt that an attempt cancelled and whose running rows no attempt has ended yet. A heartbeat of
 * a worker before 0.31.1 has no such field.
 */
export interface AgentSessionHeartbeat {
  processId: string | null;
  startedAt: number | null;
  cliSessionId: string | null;
  counted: string[];
  step: string | null;
  marker: string | null;
  index: number;
  key: string | null;
  done: StepMemo[];
  facts: Record<string, string>;
  abandoned?: string[];
}

const isHeartbeat = (value: unknown): value is AgentSessionHeartbeat =>
  typeof value === "object" && value !== null && Array.isArray((value as Partial<AgentSessionHeartbeat>).done) && typeof (value as Partial<AgentSessionHeartbeat>).index === "number";

export interface AgentSessionStepsDependencies {
  sessions: AgentSessionStore;
  sandbox: Sandbox;
  logger: Logger;
  events?: RunEventRecorder | undefined;
}

export interface AgentSessionSubject {
  tenantId: string;
  runId: string;
  role: Exclude<AgentSessionRole, "retro" | "setup" | BackgroundSessionRole>;
  /** The Implementer attempt the sessions belong to. Triage uses 0. */
  attempt: number;
  runner: string;
  /** The run status the sessions run in, for the run events. */
  stage: string;
  /** The session as a message names it, such as "refiner" or "triage". */
  label: string;
  ref: SandboxRef;
}

/** How a cancel of the activity reads: a human stop, or an attempt that another attempt takes over. */
type CancelKind = "stop" | "reattach";

const currentContext = (): Context | null => {
  try {
    return Context.current();
  } catch {
    return null;
  }
};

/**
 * docs/specs/agent-reattach.md. Only a requested cancel is a stop. A worker shutdown, a timeout, an
 * activity the server no longer knows, a pause or a reset leave the process to another attempt.
 */
const cancelKindOf = (context: Context): CancelKind | null => {
  if (!context.cancellationSignal.aborted) return null;
  const details = context.cancellationDetails;
  if (details !== undefined) return details.cancelRequested ? "stop" : "reattach";
  const reason: unknown = context.cancellationSignal.reason;
  return reason instanceof CancelledFailure && reason.message === "CANCELLED" ? "stop" : "reattach";
};

/** The absolute Run deadline of an activity: the input value, or the schedule time plus the budget of an older history. */
export const sessionDeadlineOf = (input: { deadline?: number; timeoutMs: number }): number => {
  if (input.deadline !== undefined) return input.deadline;
  const context = currentContext();
  const scheduled = context?.info.scheduledTimestampMs;
  return (scheduled ?? Date.now()) + input.timeoutMs;
};

/**
 * docs/specs/agent-reattach.md. The steps of one agent activity attempt: each agent invocation, its
 * `AgentSession` row, its heartbeat and its cancel. A step that an earlier attempt ended returns its
 * recorded result. The step whose process an earlier attempt left running waits on that process.
 * Every later step starts its process. The activity code calls the steps in the same order on every
 * attempt, and reads the files the earlier steps left in the sandbox.
 */
export class AgentSessionSteps {
  /** True once a stop cancelled the process of this attempt. */
  cancelledSession = false;
  private readonly heartbeat: AgentSessionHeartbeat;
  private prior: AgentSessionHeartbeat | null;
  private next = 0;
  private current: (AgentProcessHandle & { step: string; key: string; cliSessionId: string | null; counted: Set<string> }) | null = null;
  private readonly countedBySession = new Map<string, Set<string>>();
  private readonly abort = new AbortController();
  private stopped = false;
  private timer: NodeJS.Timeout | null = null;
  private readonly onCancel = (): void => this.cancelled();
  /** The process ids this attempt waited on or knows from the heartbeat, so a running row of another process reads as new. */
  private readonly known = new Set<string>();
  /**
   * DI-21.270, DI-21.362. The processes of an earlier attempt that this attempt or an earlier one
   * cancelled. Their running rows end when an attempt ends, and the heartbeat carries them across a
   * worker shutdown, so no later attempt takes one over.
   */
  private readonly abandoned: string[] = [];
  /**
   * docs/specs/cost-limits.md. True once a session of this activity ended `cost_cap`: its runner's
   * own spend limit stopped it. No later step of the activity starts a process.
   */
  costCapped = false;
  /** docs/specs/cost-limits.md. The session keys and the cost of the steps of this activity, ended or replayed. */
  private readonly ownKeys = new Set<string>();
  private ownCostUsd = 0;
  private readonly resultsByKey = new Map<string, AgentRunResult[]>();
  /** DI-21.299. True when the activity ended at the cap before a process started, not inside a session. */
  private cappedBeforeStart = false;

  private constructor(
    private readonly dependencies: AgentSessionStepsDependencies,
    private readonly subject: AgentSessionSubject,
    private readonly context: Context | null,
  ) {
    const details: unknown = context?.info.heartbeatDetails;
    this.prior = isHeartbeat(details) ? details : null;
    // DI-21.268. The heartbeat starts as the earlier attempt left it. A beat of this attempt before
    // its steps reach the earlier process must still name the ended steps and that process, so an
    // attempt after a second stop neither runs an ended step again nor loses the process.
    const prior = this.prior;
    this.heartbeat =
      prior === null
        ? { processId: null, startedAt: null, cliSessionId: null, counted: [], step: null, marker: null, index: 0, key: null, done: [], facts: {} }
        : {
            processId: prior.processId,
            startedAt: prior.startedAt,
            cliSessionId: prior.cliSessionId,
            counted: [...prior.counted],
            step: prior.step,
            marker: prior.marker,
            index: prior.index,
            key: prior.key,
            done: [...prior.done],
            facts: { ...prior.facts },
          };
    // A heartbeat of a worker before 0.31.1 has no list, so the check stays lenient.
    const priorAbandoned: unknown = prior?.abandoned;
    for (const processId of Array.isArray(priorAbandoned) ? (priorAbandoned as unknown[]) : []) {
      if (typeof processId !== "string" || this.abandoned.includes(processId)) continue;
      this.abandoned.push(processId);
      this.known.add(processId);
    }
    if (this.abandoned.length > 0) this.heartbeat.abandoned = [...this.abandoned];
    for (const memo of this.prior?.done ?? []) {
      this.known.add(memo.result.session.processId);
      const cli = memo.result.session.sessionId;
      if (cli !== memo.result.session.processId) this.countedBySession.set(cli, new Set(memo.counted));
    }
    if (this.prior?.processId !== null && this.prior?.processId !== undefined) this.known.add(this.prior.processId);
  }

  /** Opens the steps of the current attempt. Outside an activity, as in a unit test, nothing heartbeats. */
  static open(dependencies: AgentSessionStepsDependencies, subject: AgentSessionSubject): AgentSessionSteps {
    const context = currentContext();
    const steps = new AgentSessionSteps(dependencies, subject, context);
    if (context !== null) {
      steps.beat();
      steps.timer = setInterval(() => steps.beat(), HEARTBEAT_INTERVAL_MS);
      if (context.cancellationSignal.aborted) steps.cancelled();
      else context.cancellationSignal.addEventListener("abort", steps.onCancel, { once: true });
    }
    return steps;
  }

  /** The Temporal attempt of this activity, 1 outside an activity. */
  get activityAttempt(): number {
    return this.context?.info.attempt ?? 1;
  }

  /** True once a human stop reached the activity. */
  get stopRequested(): boolean {
    return this.stopped;
  }

  /**
   * A fact the activity reads before its first step, such as the worktree fingerprint. An attempt
   * after the first reads the value the first attempt recorded, so a session that changed the
   * worktree before the worker stopped is still caught.
   */
  async fact(name: string, read: () => Promise<string>): Promise<string> {
    const held = this.heartbeat.facts[name];
    if (held !== undefined) return held;
    const value = await read();
    this.heartbeat.facts[name] = value;
    this.beat();
    return value;
  }

  /** The model calls a resume of this CLI session must not count again. */
  countedFor(cliSessionId: string | null): Set<string> {
    if (cliSessionId === null) return new Set<string>();
    let counted = this.countedBySession.get(cliSessionId);
    if (counted === undefined) {
      counted = new Set<string>();
      this.countedBySession.set(cliSessionId, counted);
    }
    return counted;
  }

  /**
   * Runs one step. `key` is the idempotency key of the `AgentSession` row of the step's session,
   * `continues` the CLI session a resume continues, and `launch` calls the runner with the control
   * this layer hands it.
   */
  async step(
    name: string,
    session: { key: string; continues: string | null },
    launch: (control: AgentInvocationControl) => Promise<AgentRunResult>,
    options: StepOptions = {},
  ): Promise<AgentRunResult> {
    const index = this.next;
    this.next += 1;
    const prior = this.prior;
    const memo = prior?.done[index];
    this.ownKeys.add(session.key);
    if (memo !== undefined) {
      if (memo.step === name && memo.key === session.key) {
        // The heartbeat holds the memo already, at the same index, and the constructor knows its
        // process and its counted calls.
        this.counts(session.key, { ...memo.result, toolInputs: [] });
        return { ...memo.result, toolInputs: [...(memo.toolInputs ?? [])] };
      }
      await this.diverged(index, name);
    }
    // docs/specs/cost-limits.md. The money ran out in an earlier step, which the activity caught: no
    // later step starts a process.
    if (this.costCapped) throw this.capFailure();
    let attach: AgentAttachment | undefined;
    let cliSessionId = session.continues;
    let counted = this.countedFor(session.continues);
    if (this.prior !== null && this.prior.index === index && this.prior.processId !== null && this.prior.step !== null) {
      if (this.prior.step === name && this.prior.key === session.key) {
        cliSessionId = this.prior.cliSessionId ?? session.continues;
        attach = { processId: this.prior.processId, startedAt: this.prior.startedAt ?? Date.now(), marker: this.prior.marker ?? "", cliSessionId };
        counted = new Set(this.prior.counted);
        if (cliSessionId !== null) this.countedBySession.set(cliSessionId, counted);
      } else {
        await this.diverged(index, name);
      }
    }
    if (attach === undefined && this.activityAttempt > 1) {
      // The heartbeat of the newest start can lag the start by the heartbeat throttle. The running
      // row is written before or right after each start, so a process this attempt does not know
      // yet is the one to take over.
      const running = await this.dependencies.sessions.findRunning(this.subject.tenantId, session.key);
      if (running !== null && !this.known.has(running.processId)) {
        // DI-21.272. The row of a session that ran more than one process names the start of the
        // last one. Its creation time is the start of the first, which an earlier step counted.
        attach = { processId: running.processId, startedAt: (running.processStartedAt ?? running.createdAt).getTime(), marker: "", cliSessionId };
      }
    }
    if (attach !== undefined) {
      await this.reattaching(name, attach.processId);
      // The earlier attempt's process is now this step's: `finish` must not cancel it.
      this.prior = null;
      this.known.add(attach.processId);
      this.current = { processId: attach.processId, startedAt: attach.startedAt, marker: attach.marker, step: name, key: session.key, cliSessionId, counted };
      this.publish(index);
      // A stop that came between the attempts ends the process this step takes over.
      if (this.stopped) {
        this.cancelledSession = true;
        await this.cancelCurrent();
      }
    }
    // docs/specs/cost-limits.md. A process this step starts gets what is left of the run's cost cap.
    // A process it takes over keeps the limit it started with.
    const maxBudgetUsd = attach === undefined ? await this.remainingBudget() : undefined;
    // DI-21.299. Less than a cent left: a CLI spend limit stops only after a whole model call, so no
    // process starts. The rows of the earlier steps are written, and the activity ends at the cap.
    if (maxBudgetUsd !== undefined && maxBudgetUsd < MIN_SPEND_LIMIT_USD) {
      this.costCapped = true;
      this.cappedBeforeStart = true;
      await this.recordOwnRows();
      throw this.capFailure();
    }
    const result = await launch({
      ...(attach === undefined ? {} : { attach }),
      ...(maxBudgetUsd === undefined ? {} : { maxBudgetUsd }),
      counted,
      signal: this.abort.signal,
      cancelled: () => this.stopped,
      onProcess: async (process) => {
        if (attach !== undefined) await this.restarted(name, attach.processId, process.processId);
        await this.dependencies.sessions.start({
          tenantId: this.subject.tenantId,
          runId: this.subject.runId,
          role: this.subject.role,
          attempt: this.subject.attempt,
          runner: this.subject.runner,
          idempotencyKey: session.key,
          processId: process.processId,
          sandboxId: this.subject.ref.id,
          processStartedAt: new Date(process.startedAt),
        });
        this.known.add(process.processId);
        this.current = { ...process, step: name, key: session.key, cliSessionId, counted };
        this.publish(index);
        // A stop that came before the process existed: the runner cancels the process once it
        // runs, because `cancelled` answers true.
        if (this.stopped) this.cancelledSession = true;
      },
      onCliSessionId: (id) => {
        if (this.current === null) return;
        this.current.cliSessionId = id;
        this.countedBySession.set(id, this.current.counted);
        this.publish(index);
      },
    });
    const cli = result.session.sessionId === result.session.processId ? null : result.session.sessionId;
    if (cli !== null) this.countedBySession.set(cli, counted);
    this.counts(session.key, result);
    const kept = options.keepToolInputs?.(result.toolInputs ?? []) ?? [];
    this.remember(index, { step: name, key: session.key, result: stepResultOf(result), counted: [...counted], ...(kept.length === 0 ? {} : { toolInputs: kept }) });
    this.current = null;
    this.publish(this.next);
    if (this.costCapped) {
      // docs/specs/cost-limits.md, DI-21.299. The money ran out: the row of every session of this
      // activity is written here, with every invocation of its key, because the activity code that
      // writes the rest at its end does not run. No reminder or correction spends more.
      await this.recordOwnRows();
      throw this.capFailure();
    }
    return result;
  }

  /** docs/specs/cost-limits.md. Counts the cost of one step, and notes a step the cap stopped. */
  private counts(key: string, result: AgentRunResult): void {
    this.ownCostUsd += result.usage?.costUsd ?? 0;
    this.resultsByKey.set(key, [...(this.resultsByKey.get(key) ?? []), result]);
    if (result.outcome === "cost_cap") this.costCapped = true;
  }

  /** docs/specs/cost-limits.md. The failure that ends the activity once its runner's spend limit stopped a session. */
  capFailure(): ApplicationFailure {
    return ApplicationFailure.nonRetryable(
      this.cappedBeforeStart
        ? `Less than a cent of the run's cost cap was left before a ${this.subject.label} session, so Factoree started none.`
        : `The ${this.subject.label} session reached what was left of the run's cost cap.`,
      COST_CAP_REACHED_TYPE,
      { role: this.subject.role, attempt: this.subject.attempt, inSession: !this.cappedBeforeStart },
    );
  }

  /**
   * DI-21.299. Writes the row of every session key of this activity, each from every invocation of
   * its key. A row the activity already ended stays as it is, so nothing counts twice.
   */
  private async recordOwnRows(): Promise<void> {
    for (const [key, results] of this.resultsByKey) await this.recordRow(key, results);
  }

  /** Writes the row of one session from its invocations. A failed write is logged. */
  private async recordRow(key: string, results: readonly AgentRunResult[]): Promise<void> {
    const first = results[0];
    if (first === undefined) return;
    const cli = first.session.sessionId === first.session.processId ? null : first.session.sessionId;
    const outcome = results.some((result) => result.outcome === "cost_cap")
      ? "cost_cap"
      : results.some((result) => result.outcome === "hung")
        ? "hung"
        : (results.at(-1)?.outcome ?? first.outcome);
    try {
      await this.dependencies.sessions.record({
        tenantId: this.subject.tenantId,
        runId: this.subject.runId,
        role: this.subject.role,
        attempt: this.subject.attempt,
        runner: this.subject.runner,
        cliSessionId: cli,
        model: results.find((result) => result.model !== null)?.model ?? null,
        effort: first.effort,
        usage: combineUsage(results.map((result) => result.usage)),
        durationMs: results.reduce((sum, result) => sum + result.durationMs, 0),
        outcome,
        idempotencyKey: key,
        processId: results.at(-1)?.session.processId ?? null,
        sandboxId: this.subject.ref.id,
      });
    } catch (error) {
      this.dependencies.logger.error(`the ${this.subject.label} session row was not written after the cost cap`, {
        tenant_id: this.subject.tenantId,
        run_id: this.subject.runId,
        error: String(error),
      });
    }
  }

  /**
   * docs/specs/cost-limits.md. What is left of the run's cost cap, or undefined with no cap. The rows
   * of this activity's sessions are left out of the stored spend, because the steps count their
   * own cost: a row is written after its session, and some only when the activity ends. A failed
   * read gives no limit; the check before the next session still holds the cap.
   */
  private async remainingBudget(): Promise<number | undefined> {
    try {
      const cost = await this.dependencies.sessions.runCost(this.subject.tenantId, this.subject.runId, [...this.ownKeys]);
      return cost.capUsd === null ? undefined : remainingCapUsd(cost.capUsd, cost.spentUsd + this.ownCostUsd);
    } catch (error) {
      this.dependencies.logger.warn(`the run spend was not read before the ${this.subject.label} session; it starts with no spend limit`, {
        tenant_id: this.subject.tenantId,
        run_id: this.subject.runId,
        error: String(error),
      });
      return undefined;
    }
  }

  /**
   * docs/specs/agent-reattach.md. Ends the attempt that returns. A process an earlier attempt left
   * that this attempt never reached is cancelled, so no agent of the activity outlives it.
   */
  async finish(): Promise<void> {
    const prior = this.prior;
    this.prior = null;
    if (prior !== null && prior.processId !== null) await this.abandon(prior.processId);
    await this.closeAbandoned();
  }

  /**
   * DI-21.270. Ends the running rows of the processes this attempt cancelled for an earlier attempt.
   * A later step that reused the key has its own process on the row by now, so only a row that
   * still names a cancelled process ends, as `failed`. A failed write is logged.
   */
  async closeAbandoned(): Promise<void> {
    const closing = this.abandoned.splice(0);
    if (closing.length === 0) return;
    delete this.heartbeat.abandoned;
    for (const processId of closing) {
      try {
        await this.dependencies.sessions.closeRunning(this.subject.tenantId, this.subject.runId, processId);
      } catch (error) {
        this.dependencies.logger.error(`the running ${this.subject.label} session row of a cancelled process was not closed`, {
          tenant_id: this.subject.tenantId,
          run_id: this.subject.runId,
          process_id: processId,
          error: String(error),
        });
      }
    }
  }

  /** Stops the heartbeat and the cancel listener. */
  close(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.context?.cancellationSignal.removeEventListener("abort", this.onCancel);
  }

  /** Cancels the live process of this attempt, if any. A failed cancel is logged. */
  async cancelCurrent(): Promise<void> {
    const current = this.current;
    if (current === null) return;
    await this.cancelProcess(current.processId);
  }

  /** Cancels a process of an earlier attempt. Once the cancel reached it, its running row ends with the attempt. */
  private async abandon(processId: string): Promise<void> {
    if (!(await this.cancelProcess(processId)) || this.abandoned.includes(processId)) return;
    this.abandoned.push(processId);
    this.known.add(processId);
    // DI-21.362. The next attempt after a worker shutdown ends the row and never takes the process over.
    this.heartbeat.abandoned = [...this.abandoned];
    this.beat();
  }

  /** True when the sandbox took the cancel. */
  private async cancelProcess(processId: string): Promise<boolean> {
    try {
      await Promise.race([
        this.dependencies.sandbox.cancelProcess(this.subject.ref, { id: processId }),
        new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("the sandbox did not answer the cancel")), CANCEL_TIMEOUT_MS).unref()),
      ]);
      return true;
    } catch (error) {
      this.dependencies.logger.error(`the cancellation of the ${this.subject.label} process failed`, {
        tenant_id: this.subject.tenantId,
        run_id: this.subject.runId,
        process_id: processId,
        error: String(error),
      });
      return false;
    }
  }

  /** The activity was cancelled. A stop ends the process; any other cancel leaves it to the next attempt. */
  private cancelled(): void {
    if (this.context === null) return;
    if (cancelKindOf(this.context) === "stop") {
      this.stopped = true;
      if (this.current !== null) {
        this.cancelledSession = true;
        void this.cancelCurrent();
      }
      return;
    }
    this.abort.abort();
  }

  /** A step of this attempt ended. Its memo replaces whatever an earlier attempt held at its index and after. */
  private remember(index: number, memo: StepMemo): void {
    this.heartbeat.done.splice(index, Infinity, memo);
    this.known.add(memo.result.session.processId);
  }

  /** The control flow took another step than the earlier attempt. Its process is cancelled, and the rest runs fresh. */
  private async diverged(index: number, name: string): Promise<void> {
    const prior = this.prior;
    this.prior = null;
    this.dependencies.logger.warn(`the ${this.subject.label} activity took another step than its earlier attempt`, {
      tenant_id: this.subject.tenantId,
      run_id: this.subject.runId,
      step: name,
      index,
    });
    if (prior !== null && prior.processId !== null && prior.index >= index) await this.abandon(prior.processId);
    // The ended steps from this index on belong to another control flow, and the heartbeat must no
    // longer name the cancelled process.
    this.heartbeat.done.splice(index);
    this.publish(index);
  }

  /** The run event of a reattach, once per attempt and process. A provider whose processes die with the worker cannot reattach. */
  private async reattaching(name: string, processId: string): Promise<void> {
    if ((await capabilitiesOfRef(this.dependencies.sandbox, this.subject.ref)).processesOutliveWorker !== true) {
      throw ApplicationFailure.nonRetryable(
        `The worker stopped during the ${this.subject.label} session, and the sandbox provider ${this.subject.ref.adapter} keeps its processes in the worker, so Factoree cannot take the session over.`,
        AGENT_REATTACH_UNSUPPORTED_TYPE,
      );
    }
    this.dependencies.logger.warn(`the ${this.subject.label} activity reattaches to the process an earlier attempt started`, {
      tenant_id: this.subject.tenantId,
      run_id: this.subject.runId,
      step: name,
      process_id: processId,
      activity_attempt: this.activityAttempt,
    });
    await recordRunEvent(this.dependencies.events, {
      tenantId: this.subject.tenantId,
      subject: { runId: this.subject.runId },
      stage: this.subject.stage,
      attempt: this.subject.attempt,
      role: this.subject.role,
      kind: "agent_reattached",
      message: `The worker stopped during the ${this.subject.label} session, so Factoree took over its running process ${processId} in attempt ${String(this.activityAttempt)}.`,
      detail: { what: `${this.subject.label} session`, processId, activityAttempt: this.activityAttempt },
      idempotencyKey: `run:${this.subject.runId}:reattach:${this.subject.role}:${String(this.subject.attempt)}:${processId}:${String(this.activityAttempt)}`,
    });
  }

  /** The process a reattach named was gone, so the runner started it again. */
  private async restarted(name: string, gone: string, started: string): Promise<void> {
    await recordRunEvent(this.dependencies.events, {
      tenantId: this.subject.tenantId,
      subject: { runId: this.subject.runId },
      stage: this.subject.stage,
      attempt: this.subject.attempt,
      role: this.subject.role,
      kind: "retry_started",
      message: `The sandbox no longer held the ${this.subject.label} process ${gone} after the worker stopped, so Factoree started the ${name} step again as ${started}.`,
      detail: { what: `${this.subject.label} session`, reason: "the process was gone after the worker stopped" },
      idempotencyKey: `run:${this.subject.runId}:restart:${this.subject.role}:${String(this.subject.attempt)}:${gone}:${String(this.activityAttempt)}`,
    });
  }

  private publish(index: number): void {
    const current = this.current;
    this.heartbeat.index = index;
    this.heartbeat.step = current?.step ?? null;
    this.heartbeat.key = current?.key ?? null;
    this.heartbeat.processId = current?.processId ?? null;
    this.heartbeat.startedAt = current?.startedAt ?? null;
    this.heartbeat.marker = current?.marker ?? null;
    this.heartbeat.cliSessionId = current?.cliSessionId ?? null;
    this.heartbeat.counted = current === null ? [] : [...current.counted];
    this.beat();
  }

  private beat(): void {
    if (this.context === null) return;
    // Without a current process, the counted calls are those `publish` set, or the earlier attempt's.
    if (this.current !== null) this.heartbeat.counted = [...this.current.counted];
    this.context.heartbeat(this.heartbeat);
  }
}

const stepResultOf = (result: AgentRunResult): StepResult => {
  const { toolInputs, ...rest } = result;
  void toolInputs;
  return rest;
};

/**
 * docs/specs/agent-reattach.md, superseding the worker-stop path of DI-21.241. Runs one attempt of an
 * agent activity. A worker shutdown, a timeout or any cancel that is not a stop leaves the process
 * running and throws the retryable `AgentReattach`, so the next attempt takes it over. A stop keeps
 * its path. Every other error cancels the live process and fails once: a failed session is already a
 * result (SDD section 49).
 */
export const runAgentActivity = async <T>(
  dependencies: AgentSessionStepsDependencies,
  subject: AgentSessionSubject,
  work: (steps: AgentSessionSteps) => Promise<T>,
): Promise<T> => {
  const steps = AgentSessionSteps.open(dependencies, subject);
  const context = currentContext();
  try {
    const output = await work(steps);
    await steps.finish();
    // docs/specs/cost-limits.md. A session that its runner's spend limit stopped ends the run as
    // COST_CAP_REACHED with no repair, even when the activity code caught the step's failure.
    if (steps.costCapped) throw steps.capFailure();
    return output;
  } catch (error) {
    if (error instanceof ApplicationFailure && error.type === AGENT_REATTACH_ERROR_TYPE) throw error;
    if (error instanceof ApplicationFailure && error.type === AGENT_REATTACH_UNSUPPORTED_TYPE) {
      // DI-21.371. The failure is not retryable, so no later attempt ends the rows of the processes this attempt cancelled.
      await steps.closeAbandoned();
      throw error;
    }
    // docs/specs/cost-limits.md. Whatever the activity code made of the capped step, the run reads the cap.
    if (steps.costCapped) {
      await steps.finish();
      throw steps.capFailure();
    }
    if (context !== null && (error instanceof AgentWaitAbortedError || cancelKindOf(context) === "reattach")) {
      dependencies.logger.warn(`the ${subject.label} activity stopped waiting; the next attempt takes its process over`, {
        tenant_id: subject.tenantId,
        run_id: subject.runId,
        role: subject.role,
        activity_attempt: context.info.attempt,
      });
      // DI-21.362. The heartbeat keeps the cancelled processes of earlier attempts, and the next attempt ends their rows.
      throw ApplicationFailure.retryable(`The worker stopped during the ${subject.label} session, and its process keeps running.`, AGENT_REATTACH_ERROR_TYPE);
    }
    if (error instanceof CancelledFailure || (error instanceof Error && error.name === "AbortError")) {
      // DI-21.362. A stop ends the rows of the processes it cancelled for earlier attempts.
      await steps.closeAbandoned();
      throw error;
    }
    // A failed attempt leaves no agent behind.
    await steps.cancelCurrent();
    await steps.closeAbandoned();
    if (context === null) throw error;
    // The retry policy already names a configuration fault as not retryable.
    if (error instanceof Error && error.name === RUN_CONFIGURATION_ERROR_TYPE) throw error;
    throw ApplicationFailure.fromError(error, { nonRetryable: true });
  } finally {
    steps.close();
  }
};
