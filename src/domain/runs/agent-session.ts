/**
 * docs/specs/agent-session-usage-and-hangs.md, amending SDD sections 33, 47 and 62. Factoree
 * records the model cost of each agent session. The cost is a metric, never evidence, so a
 * missing record never fails a Run.
 *
 * The workflow imports this file by a relative path, so it imports no SDK and no Node module.
 */

import type { RunCost } from "./cost-limits.js";

/** The roles of SDD section 33 and docs/specs/refiner-agent.md. */
/** docs/specs/repository-setup-and-services.md adds `setup`, the agent of a setup run. */
export type AgentSessionRole = "implementer" | "validator" | "reviewer" | "refiner" | "setup" | "retro" | BackgroundSessionRole;

/** docs/specs/error-watch.md and docs/specs/qa-sweep.md. The roles that work in no run and record their sessions themselves. */
export type BackgroundSessionRole = "investigator" | "mapper" | "explorer" | "refuter";

/**
 * How one session ended. `hung` means it wrote no output for the silence limit, and Factoree
 * stopped it. `unreachable` means the session could not reach the model provider, an
 * infrastructure fault (docs/specs/provider-unreachable.md). `worker_stopped` means a worker shutdown
 * stopped the session and Temporal ran it again (GitHub issue 143, DI-21.241); release 0.27.0 writes it
 * no more, and older rows keep it. `failed` covers every other session that did not finish, a human
 * stop included. `running` means the process of the session started and its end is not recorded yet
 * (docs/specs/agent-reattach.md). `cost_cap` means the runner's own spend limit stopped the session:
 * what remained of the run's cost cap ran out (docs/specs/cost-limits.md).
 */
export const AGENT_SESSION_OUTCOMES = ["finished", "hung", "failed", "unreachable", "worker_stopped", "running", "cost_cap"] as const;
export type AgentSessionOutcome = (typeof AGENT_SESSION_OUTCOMES)[number];

/**
 * The usage of one session, as the agent CLI recorded it. A field the CLI does not report is
 * null, never zero, so a total never reads an unknown value as free. DI-14.43.
 */
export interface AgentSessionUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  costUsd: number | null;
  /** The number of model calls, one per assistant message. */
  turns: number | null;
  /** The longest single model call. It shows whether one slow call made the session slow. */
  longestTurnMs: number | null;
  /**
   * docs/specs/run-speed.md. The time the session spent waiting on the model, and the time it
   * spent in tool calls. Absent in a record made before they existed.
   */
  modelMs?: number | null;
  toolMs?: number | null;
}

export interface RecordAgentSessionInput {
  tenantId: string;
  runId: string;
  role: AgentSessionRole;
  /** The Implementer attempt the session belongs to. The refiner always runs in attempt 1. */
  attempt: number;
  runner: string;
  /** The session identifier the CLI gave, or null when the CLI never named one. */
  cliSessionId: string | null;
  model: string | null;
  effort: string | null;
  /** Null when the CLI left no usage record. The row is still written. */
  usage: AgentSessionUsage | null;
  durationMs: number;
  outcome: Exclude<AgentSessionOutcome, "running">;
  /** One key per session, so a Temporal retry of the activity upserts the same row. */
  idempotencyKey: string;
  /** docs/specs/agent-reattach.md. The last process of the session, and the sandbox it ran in. */
  processId?: string | null;
  sandboxId?: string | null;
}

/**
 * docs/specs/agent-reattach.md. The row of a session whose process just started. A later process of
 * the same session updates `processId`.
 */
export interface StartAgentSessionInput {
  tenantId: string;
  runId: string;
  role: AgentSessionRole;
  attempt: number;
  runner: string;
  idempotencyKey: string;
  processId: string;
  sandboxId: string;
  /** DI-21.272. When the process started. A later process of the session replaces it. */
  processStartedAt: Date;
}

export interface AgentSessionRecord extends Omit<RecordAgentSessionInput, "durationMs" | "outcome" | "processId" | "sandboxId"> {
  id: string;
  /** Null while the session runs. */
  durationMs: number | null;
  outcome: AgentSessionOutcome;
  processId: string | null;
  sandboxId: string | null;
  createdAt: Date;
}

/** docs/specs/agent-reattach.md. A session whose process started and whose end is not recorded. */
export interface RunningAgentSession {
  idempotencyKey: string;
  processId: string;
  sandboxId: string | null;
  /** DI-21.272. When the process started, or null for a row of an older release. */
  processStartedAt: Date | null;
  createdAt: Date;
}

/** The `AgentSession` table. One row per agent session. */
export interface AgentSessionStore {
  /**
   * Writes the final row of a session. A `running` row of the same key takes the outcome, the
   * usage and the duration. A row that already ended stays as it is, so a retry writes nothing new.
   */
  record(input: RecordAgentSessionInput): Promise<AgentSessionRecord>;
  /**
   * docs/specs/agent-reattach.md. Writes the row as `running` with the process id, or sets the
   * process id of the running row of the same key. A row that already ended stays as it is.
   */
  start(input: StartAgentSessionInput): Promise<void>;
  /** docs/specs/agent-reattach.md. The running row of one key, or null. */
  findRunning(tenantId: string, idempotencyKey: string): Promise<RunningAgentSession | null>;
  /**
   * docs/specs/agent-reattach.md. The newest running row of one role and attempt of a run, or null.
   * The workflow cancels its process when the activity failed for good.
   */
  newestRunning(tenantId: string, runId: string, role: AgentSessionRole, attempt: number): Promise<RunningAgentSession | null>;
  /**
   * docs/specs/agent-reattach.md. Ends every running row of a run that names the process as
   * `failed`, with the time since the row was written. Factoree cancelled that process.
   */
  closeRunning(tenantId: string, runId: string, processId: string): Promise<void>;
  listForRun(tenantId: string, runId: string): Promise<AgentSessionRecord[]>;
  /**
   * docs/specs/cost-limits.md. The cost cap of the run's product, read now, and the cost its session
   * rows recorded. A row with no cost counts as 0. `excludeKeys` leaves out the rows of sessions
   * whose cost the caller counts itself.
   */
  runCost(tenantId: string, runId: string, excludeKeys?: readonly string[]): Promise<RunCost>;
}

/**
 * Issue 6. The newest agent sessions of one Product, newest first. The product page shows which
 * model and effort each role really ran with, because an empty product model means the runner
 * chose. DI-15.16.
 */
export interface ProductAgentSessionReader {
  listRecentForProduct(tenantId: string, productId: string, limit: number): Promise<AgentSessionRecord[]>;
}

const USAGE_FIELDS = [
  "inputTokens",
  "outputTokens",
  "reasoningTokens",
  "cacheReadTokens",
  "cacheWriteTokens",
  "costUsd",
  "turns",
  "modelMs",
  "toolMs",
] as const satisfies ReadonlyArray<keyof AgentSessionUsage>;

/** Adds two known values. An unknown value on both sides stays unknown. */
const plus = (left: number | null, right: number | null): number | null =>
  left === null && right === null ? null : (left ?? 0) + (right ?? 0);

const larger = (left: number | null, right: number | null): number | null =>
  left === null ? right : right === null ? left : Math.max(left, right);

/**
 * The usage of one session that ran in several CLI invocations, for example a refiner that Factoree
 * reminded once. Each invocation reports only its own model calls, so the sum is exact. A part
 * with no record makes the whole unknown, because a partial sum understates the cost. DI-14.43.
 */
export const combineUsage = (parts: ReadonlyArray<AgentSessionUsage | null>): AgentSessionUsage | null => {
  if (parts.length === 0 || parts.some((part) => part === null)) return null;
  const known = parts as AgentSessionUsage[];
  const total: AgentSessionUsage = {
    inputTokens: null,
    outputTokens: null,
    reasoningTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    costUsd: null,
    turns: null,
    longestTurnMs: null,
    modelMs: null,
    toolMs: null,
  };
  for (const part of known) {
    for (const field of USAGE_FIELDS) total[field] = plus(total[field] ?? null, part[field] ?? null);
    total.longestTurnMs = larger(total.longestTurnMs, part.longestTurnMs);
  }
  return total;
};

/** The total tokens of one usage record: input, output, reasoning and both cache counts. */
export const totalTokens = (usage: AgentSessionUsage): number =>
  (usage.inputTokens ?? 0) +
  (usage.outputTokens ?? 0) +
  (usage.reasoningTokens ?? 0) +
  (usage.cacheReadTokens ?? 0) +
  (usage.cacheWriteTokens ?? 0);

/** The totals of one role, for `proof-pack.json`. */
export interface AgentRoleTotals {
  role: AgentSessionRole;
  sessions: number;
  hung: number;
  /** docs/specs/provider-unreachable.md. The sessions that could not reach the model provider. */
  unreachable: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  /** The sum of the session durations. */
  modelTimeMs: number;
  /** The sessions that left no usage record. Their cost is not in `costUsd`. */
  sessionsWithoutUsage: number;
}

export interface AgentUsageTotals {
  roles: AgentRoleTotals[];
  costUsd: number;
  tokens: number;
  modelTimeMs: number;
  sessionsWithoutUsage: number;
}

const ROLE_ORDER: AgentSessionRole[] = ["setup", "refiner", "implementer", "validator", "reviewer"];

/**
 * The totals per role and for the whole Run, from the stored rows. A running row has no duration
 * and no usage yet, so it counts in no total (docs/specs/agent-reattach.md).
 */
export const summarizeAgentSessions = (
  rows: ReadonlyArray<Pick<AgentSessionRecord, "role" | "outcome" | "durationMs" | "usage">>,
): AgentUsageTotals => {
  const roles: AgentRoleTotals[] = [];
  for (const role of ROLE_ORDER) {
    const own = rows.filter((row) => row.role === role && row.outcome !== "running");
    if (own.length === 0) continue;
    const totals: AgentRoleTotals = {
      role,
      sessions: own.length,
      hung: own.filter((row) => row.outcome === "hung").length,
      unreachable: own.filter((row) => row.outcome === "unreachable").length,
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0,
      modelTimeMs: 0,
      sessionsWithoutUsage: 0,
    };
    for (const row of own) {
      totals.modelTimeMs += row.durationMs ?? 0;
      const usage = row.usage;
      if (usage === null) {
        totals.sessionsWithoutUsage += 1;
        continue;
      }
      totals.inputTokens += usage.inputTokens ?? 0;
      totals.outputTokens += usage.outputTokens ?? 0;
      totals.reasoningTokens += usage.reasoningTokens ?? 0;
      totals.cacheReadTokens += usage.cacheReadTokens ?? 0;
      totals.cacheWriteTokens += usage.cacheWriteTokens ?? 0;
      totals.costUsd += usage.costUsd ?? 0;
    }
    roles.push(totals);
  }
  return {
    roles,
    costUsd: roles.reduce((sum, role) => sum + role.costUsd, 0),
    tokens: roles.reduce(
      (sum, role) =>
        sum + role.inputTokens + role.outputTokens + role.reasoningTokens + role.cacheReadTokens + role.cacheWriteTokens,
      0,
    ),
    modelTimeMs: roles.reduce((sum, role) => sum + role.modelTimeMs, 0),
    sessionsWithoutUsage: roles.reduce((sum, role) => sum + role.sessionsWithoutUsage, 0),
  };
};

/** The silence limit as a human reads it: whole minutes when it is a whole number of minutes. */
export const describeSilenceLimit = (silenceLimitMs: number): string => {
  const minutes = silenceLimitMs / 60_000;
  if (Number.isInteger(minutes) && minutes > 0) return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  const seconds = Math.max(1, Math.round(silenceLimitMs / 1_000));
  return `${seconds} ${seconds === 1 ? "second" : "seconds"}`;
};

/** The role as the failure message names it. */
export const describeAgentRole = (role: AgentSessionRole): string =>
  role === "validator"
    ? "User Validator"
    : role === "implementer"
      ? "Implementer"
      : role === "reviewer"
        ? "Reviewer"
        : role === "setup"
          ? "setup agent"
          : role === "investigator" || role === "mapper" || role === "explorer" || role === "refuter"
            ? role
            : "refiner";

/**
 * The idempotency key of one session. The first session of a step keeps the key the
 * AgentExecution row always had. The fresh session after a hang adds a suffix, so it writes its
 * own row instead of colliding with the hung one. DI-14.44.
 */
export const agentSessionKey = (
  runId: string,
  role: AgentSessionRole,
  attempt: number | null,
  afterHang: boolean,
  /** docs/specs/provider-unreachable.md. 0 for the first session, 1 or 2 after an unreachable provider. */
  unreachableRetry = 0,
): string =>
  `run:${runId}:${role}${attempt === null ? "" : `:${attempt}`}${afterHang ? ":after-hang" : ""}${
    unreachableRetry > 0 ? `:unreachable-${unreachableRetry}` : ""
  }`;

/** docs/specs/missing-facts.md. Marks the refiner session that reads `answers` answers. The first session has none. */
const answersSuffix = (answers: number): string => (answers > 0 ? `:answers-${answers}` : "");

/** The key of a refiner session. */
export const refinerSessionKey = (runId: string, afterHang: boolean, unreachableRetry = 0, answers = 0): string =>
  `${agentSessionKey(runId, "refiner", null, afterHang, unreachableRetry)}${answersSuffix(answers)}`;

const PLAN_CORRECTION_SUFFIX = ":plan-correction";

/**
 * DI-15.23. The key of the one session that corrects a rejected Validation Plan. It keeps the
 * attempt of its pass and adds a marker, so it writes its own row beside the first session.
 */
export const planCorrectionSessionKey = (runId: string, attempt: number, afterHang: boolean, unreachableRetry = 0): string =>
  `${agentSessionKey(runId, "validator", attempt, afterHang, unreachableRetry)}${PLAN_CORRECTION_SUFFIX}`;

/**
 * docs/specs/by-eye-criteria-and-selector-recheck.md. The key of the one selector re-check round of
 * a pass. It writes its own row beside the first session, as the plan correction does.
 */
export const selectorRecheckSessionKey = (runId: string, attempt: number, afterHang: boolean, unreachableRetry = 0): string =>
  `${agentSessionKey(runId, "validator", attempt, afterHang, unreachableRetry)}:selector-recheck`;

/**
 * Issue #39, DI-21.66. The key of the one fresh refiner session that corrects an over-limit
 * proposal when the first session cannot be resumed. It writes its own row beside the first.
 */
export const refinerLimitCorrectionSessionKey = (runId: string, afterHang: boolean, unreachableRetry = 0, answers = 0): string =>
  `${refinerSessionKey(runId, afterHang, unreachableRetry, answers)}:limit-correction`;

/**
 * docs/specs/provider-unreachable.md. The key of the one finding triage session of a PR follow-up
 * run. It carries the hang marker and the retry number of its own session, as the reviewer's does.
 */
export const triageSessionKey = (runId: string, afterHang: boolean, unreachableRetry = 0): string =>
  `${agentSessionKey(runId, "reviewer", null, afterHang, unreachableRetry)}:triage`;

/**
 * docs/specs/provider-unreachable.md. The file and directory names a session writes in its sandbox.
 * Each takes the `afterHang` the activity derived (`input.afterHang || unreachableRetry > 0`) and the
 * retry number, and adds the same `-unreachable-N` suffix as the session key. Two sessions of one
 * step never share a name, and retry 0 keeps the legacy name.
 */
const unreachableSuffix = (unreachableRetry: number): string => (unreachableRetry > 0 ? `-unreachable-${unreachableRetry}` : "");

/** The refiner proposal file, without its extension. A fresh session never reads a partial proposal. */
export const refinerProposalName = (afterHang: boolean, unreachableRetry = 0, answers = 0): string =>
  `${afterHang ? "proposal-after-hang" : "proposal"}${unreachableSuffix(unreachableRetry)}${answers > 0 ? `-answers-${answers}` : ""}`;

/** The Validation Plan file of a validator session, without its extension. */
export const validatorPlanName = (afterHang: boolean, unreachableRetry = 0): string =>
  `${afterHang ? "plan-after-hang" : "plan"}${unreachableSuffix(unreachableRetry)}`;

/** The directory of one selector re-check round. */
export const selectorRecheckDirectoryName = (afterHang: boolean, unreachableRetry = 0): string =>
  `${afterHang ? "selector-recheck-after-hang" : "selector-recheck"}${unreachableSuffix(unreachableRetry)}`;

/** The report file of one reviewer session. */
export const reviewerReportName = (attempt: number, afterHang: boolean, unreachableRetry = 0): string =>
  `report-${attempt}${afterHang ? "-after-hang" : ""}${unreachableSuffix(unreachableRetry)}.json`;

/** The report file of one finding triage session. */
export const triageReportName = (afterHang: boolean, unreachableRetry = 0): string =>
  `report${afterHang ? "-after-hang" : ""}${unreachableSuffix(unreachableRetry)}.json`;

/** True for the row of a plan correction session. The Proof Pack reads it. */
export const isPlanCorrectionSession = (row: Pick<RecordAgentSessionInput, "role" | "idempotencyKey">): boolean =>
  row.role === "validator" && row.idempotencyKey.endsWith(PLAN_CORRECTION_SUFFIX);
