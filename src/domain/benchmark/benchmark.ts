import type { AgentRunnerName } from "~/domain/products/agent-settings.js";
import type { RunFailureReason, RunStatus } from "~/domain/runs/run-status.js";

/**
 * docs/specs/benchmark.md. A benchmark: its limits, its records and its rules. A workflow imports this
 * file by a relative path, so it imports no Node module and no SDK.
 */

export const MIN_CONFIGURATIONS = 2;
export const MAX_CONFIGURATIONS = 4;
export const MAX_TRIALS_PER_PAIR = 5;
export const DEFAULT_TRIALS_PER_PAIR = 3;
export const MAX_PAST_RUNS = 20;
/** Factoree proposes at most this many past runs, from the runs of this many days. */
export const PROPOSED_PAST_RUNS = 10;
export const PAST_RUN_DAYS = 60;
/** The newest runs of the window that Factoree checks. */
export const CHECKED_PAST_RUNS = 60;
/** At most this many trials run at once. */
export const BENCHMARK_LANES = 3;
/** A trial starts once, and again at most twice after a run took its sandbox. */
export const TRIAL_STARTS = 3;

const RUN_ID = "benchmark:";

/** The run id of one start of a trial. Its prefix marks the run in every place that knows only the id. */
export const benchmarkRunId = (uuid: string): string => `${RUN_ID}${uuid}`;
export const isBenchmarkRunId = (runId: string): boolean => runId.startsWith(RUN_ID);

export const benchmarkWorkflowId = (benchmarkId: string): string => `benchmark-${benchmarkId}`;
export const benchmarkTrialWorkflowId = (runId: string): string => `benchmark-trial-${runId.slice(RUN_ID.length)}`;
export const benchmarkCheckWorkflowId = (productId: string): string => `benchmark-check-${productId}`;

/** One implementer configuration. A null model or effort is the default of the CLI. */
export interface BenchmarkConfiguration {
  runner: AgentRunnerName;
  model: string | null;
  effort: string | null;
}

export type BenchmarkStatus = "running" | "finished" | "stopped" | "failed";
export type TrialStatus = "open" | "running" | "passed" | "failed" | "not_run";

/** What Factoree found when it read the input of a past run again. */
export type PastRunCheck =
  | { runId: string; qualifies: true; messagesRecorded: boolean }
  | { runId: string; qualifies: false; reason: string };

/** The state of the check of the past runs of one product. */
export interface PastRunChecks {
  checks: PastRunCheck[];
  done: boolean;
}

/**
 * The past runs that Factoree proposes: the newest ones that qualify, in turn one with repairs and one
 * without, so the list holds hard and easy work. `runs` is newest first.
 */
export const proposePastRuns = (runs: ReadonlyArray<{ runId: string; repairs: number }>): string[] => {
  const repaired = runs.filter((run) => run.repairs > 0);
  const clean = runs.filter((run) => run.repairs === 0);
  const chosen: string[] = [];
  for (let index = 0; index < runs.length && chosen.length < PROPOSED_PAST_RUNS; index += 1) {
    for (const run of [repaired[index], clean[index]]) {
      if (run !== undefined && chosen.length < PROPOSED_PAST_RUNS) chosen.push(run.runId);
    }
  }
  return chosen;
};

/** Trials of the first number go before those of the second, so a benchmark that ends early compares every pair. */
export const trialOrder = (
  left: { number: number; configuration: number; position: number },
  right: { number: number; configuration: number; position: number },
): number => left.number - right.number || left.position - right.position || left.configuration - right.configuration;

/** The estimated cost of a benchmark, or null when no past run recorded a cost. A run with none counts as the mean of the others. */
export const estimateUsd = (pastRunCosts: ReadonlyArray<number | null>, configurations: number, trialsPerPair: number): number | null => {
  const known = pastRunCosts.filter((cost): cost is number => cost !== null);
  if (known.length === 0) return null;
  const mean = known.reduce((sum, cost) => sum + cost, 0) / known.length;
  return pastRunCosts.reduce<number>((sum, cost) => sum + (cost ?? mean), 0) * configurations * trialsPerPair;
};

export const CAP_REASON = "The benchmark reached its cost cap.";
export const BUDGET_REASON = "The product spent its monthly budget.";
export const TAKEN_REASON = `A run took the sandbox of this trial ${String(TRIAL_STARTS)} times.`;
export const stoppedReason = (by: string): string => `${by} stopped the benchmark.`;

/**
 * True when the cost cap permits one more trial. The running trials count with what they are expected to
 * cost, so three trials that run together do not all pass a cap that one of them reaches.
 */
export const capPermits = (capUsd: number, spentUsd: number, runningEstimateUsd: number): "start" | "wait" | "reached" =>
  spentUsd >= capUsd ? "reached" : spentUsd + runningEstimateUsd >= capUsd ? "wait" : "start";

/** How one start of a trial ended, as its run records it. */
export interface TrialEnd {
  status: RunStatus;
  failureReason: RunFailureReason | null;
  failureMessage: string | null;
  /** The role of the newest session that hung, or null when none did. */
  hungRole: string | null;
}

/** The ends that say something about the change that the model wrote, or about what the model did. */
const MODEL_FAILURES: ReadonlySet<RunFailureReason> = new Set<RunFailureReason>([
  "IMPLEMENTATION_FAILED",
  "VERIFICATION_FAILED",
  "VALIDATION_FAILED",
  "REVIEW_BLOCKING_FINDINGS",
  "SECRET_IN_PATCH",
  "EMPTY_PATCH",
  "RUN_TIMEOUT",
  "COST_CAP_REACHED",
]);

/**
 * The result of a trial. A fault of the sandbox, the model provider or the configuration is no failure of
 * the model, so the trial then did not run. A session that hung is one of the model only when it was the
 * implementer's.
 */
export const trialResult = (end: TrialEnd): { status: "passed" | "failed" | "not_run"; reason: string | null } => {
  if (end.status === "READY_FOR_HUMAN") return { status: "passed", reason: null };
  const reason = end.failureMessage ?? `The trial ended ${end.failureReason ?? end.status}.`;
  if (end.failureReason === null) return { status: "not_run", reason };
  const ofModel = MODEL_FAILURES.has(end.failureReason) || (end.failureReason === "AGENT_HUNG" && end.hungRole === "implementer");
  return { status: ofModel ? "failed" : "not_run", reason };
};
