import type { RunFailureReason, RunStatus } from "./run-status.js";
import type { AgentRunWorkflowInput } from "~/workflows/agent-run.workflow.js";
import type { WaitingRun } from "./blocker-wait.js";

/**
 * docs/specs/unattended-runs.md. A recovery run is the one new run that Factoree starts by itself
 * after a fault outside the ticket, the configuration and the change. It is a WAITING_FOR_RECOVERY
 * row with no workflow until it starts, so it holds no run slot and no sandbox.
 *
 * The workflow imports this file by a relative path, so it imports nothing at run time.
 */

/** The end reasons that a fault outside the ticket, the configuration and the change gives. */
export const RECOVERY_REASONS = [
  "INTERNAL_ERROR",
  "PROVIDER_UNREACHABLE",
  "REFINEMENT_UNAVAILABLE",
  "REVIEW_UNAVAILABLE",
  "VALIDATION_BLOCKED",
  "PUBLICATION_FAILED",
] as const satisfies readonly RunFailureReason[];

export const recoversFrom = (reason: RunFailureReason): boolean => (RECOVERY_REASONS as readonly string[]).includes(reason);

/** An unreachable model provider gets this time before the recovery run calls it again. */
export const RECOVERY_DELAY_MS = 10 * 60_000;

export const recoveryDelayMs = (reason: string): number => (reason === "PROVIDER_UNREACHABLE" ? RECOVERY_DELAY_MS : 0);

const oneLine = (text: string, limit = 300): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit)}…`;
};

/** The one line Linear gets in place of the failure post: the failure and the start of the recovery run. */
export const recoveryLine = (reason: RunFailureReason, message: string): string =>
  `${oneLine(message)} Factoree starts one recovery run ${recoveryDelayMs(reason) === 0 ? "now" : "in 10 minutes"}. You do not need to reply.`;

/** One run as the failure post of a failed recovery run names it. */
export interface NamedRun {
  id: string;
  failureReason: string | null;
  failureMessage: string | null;
  url: string | null;
}

/** The first lines of the failure post of a recovery run that failed too. The message of the recovery run follows them. */
export const bothRunsFailedLines = (first: NamedRun, second: NamedRun): string[] => {
  const line = (label: string, run: NamedRun): string => `- ${label} (${run.failureReason ?? "failed"}): ${run.url ?? run.id}`;
  return [
    "The run failed, and its recovery run failed too. Factoree starts no third run.",
    `${line("First run", first)} ${oneLine(first.failureMessage ?? "")}`.trimEnd(),
    line("Recovery run", second),
  ];
};

/**
 * What a failed run records about its recovery run. `planned`: a recovery run exists, and the failure
 * post is held back. `posted`: the recovery run could not start, and the failure post went out.
 * `closed`: a human reply took over, so no recovery run of the run starts any more.
 */
export type RecoveryState = "planned" | "posted" | "closed";

export type RecoveryPlan = { kind: "planned"; runId: string; workflowId: string } | { kind: "none"; reason: string };

/** A failed run whose recovery run cannot start, so its failure post must still go out. */
export interface HeldFailurePost {
  tenantId: string;
  runId: string;
  linearAgentSessionId: string;
  failureMessage: string;
}

export interface RecoveryRunStore {
  /**
   * Creates the recovery run of a failed run, or answers why it gets none. It locks the failed run,
   * and the row is unique per failed run, so a retry and a second worker answer the same row.
   */
  plan(input: { tenantId: string; failedRunId: string; startInput: AgentRunWorkflowInput; workflowId: string; dueAt: Date }): Promise<RecoveryPlan>;
  /** Each WAITING_FOR_RECOVERY run whose start time came, oldest first, or only the named one. */
  listDue(now: Date, runId?: string): Promise<WaitingRun[]>;
  /** Each failed run whose recovery run a stop cancelled before its start, or waits for the monthly budget. */
  listHeldFailurePosts(): Promise<HeldFailurePost[]>;
  /**
   * Runs the post of one held failure and marks it sent. It answers false when another sweep posts it
   * now, or when nothing holds it any more. The mark follows the post, so a failed post stays held.
   */
  sendHeldFailurePost(runId: string, post: () => Promise<void>): Promise<boolean>;
  /**
   * A human reply on the newest run of a session. A pending recovery run is cancelled, and no later
   * one starts. It answers the run the reply belongs to: the failed run while its recovery run never
   * started, else the newest run itself.
   */
  takeReply(tenantId: string, latestRunId: string, at: Date): Promise<{ id: string; status: RunStatus; temporalWorkflowId: string } | null>;
}
