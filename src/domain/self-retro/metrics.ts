import { compareReleases } from "~/domain/runs/upgrade-check.js";
import { isFirstPass } from "~/domain/retro/retro-export.js";
import { failureClassOf, type FailureClassEvidence } from "./failure-classes.js";
import type { Prediction, PredictionMetric } from "./self-finding.js";

/**
 * docs/specs/self-retro.md. The numbers of the self retro: human touches per run, first-pass rate,
 * repairs, hung sessions and cost per run, overall, per release and per prompt version. The same
 * numbers check a prediction after a release.
 */
export interface MetricRun {
  id: string;
  status: string;
  repairCount: number;
  hungSessions: number;
  /** Null when no session of the run reported a cost. */
  costUsd: number | null;
  humanTouches: number;
  factoreeVersion: string | null;
  /** DI-21.445. The build commit of the run, and when it ended. */
  factoreeCommit: string | null;
  endedAt: string | null;
  /** The prompt version of each agent execution of the run, such as `refiner@16`. */
  promptVersions: readonly string[];
  evidence: FailureClassEvidence;
}

export interface SelfMetrics {
  runs: number;
  /** 0 to 1, or null with no run. */
  firstPassRate: number | null;
  repairsPerRun: number | null;
  hungSessionsPerRun: number | null;
  costPerRun: number | null;
  humanTouchesPerRun: number | null;
}

export interface GroupedSelfMetrics {
  overall: SelfMetrics;
  byRelease: Array<SelfMetrics & { release: string | null }>;
  byPromptVersion: Array<SelfMetrics & { promptVersion: string }>;
}

const mean = (values: readonly number[], count: number): number | null => (count === 0 ? null : values.reduce((sum, value) => sum + value, 0) / count);

export const metricsOf = (runs: readonly MetricRun[]): SelfMetrics => {
  const costs = runs.flatMap((run) => (run.costUsd === null ? [] : [run.costUsd]));
  return {
    runs: runs.length,
    firstPassRate: runs.length === 0 ? null : runs.filter(isFirstPass).length / runs.length,
    repairsPerRun: mean(runs.map((run) => run.repairCount), runs.length),
    hungSessionsPerRun: mean(runs.map((run) => run.hungSessions), runs.length),
    costPerRun: costs.length === 0 ? null : mean(costs, runs.length),
    humanTouchesPerRun: mean(runs.map((run) => run.humanTouches), runs.length),
  };
};

export const groupedMetricsOf = (runs: readonly MetricRun[]): GroupedSelfMetrics => {
  const releases = new Map<string | null, MetricRun[]>();
  const prompts = new Map<string, MetricRun[]>();
  for (const run of runs) {
    releases.set(run.factoreeVersion, [...(releases.get(run.factoreeVersion) ?? []), run]);
    for (const version of new Set(run.promptVersions)) prompts.set(version, [...(prompts.get(version) ?? []), run]);
  }
  return {
    overall: metricsOf(runs),
    byRelease: [...releases.entries()]
      .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : compareReleases(a, b) || a.localeCompare(b)))
      .map(([release, group]) => ({ release, ...metricsOf(group) })),
    byPromptVersion: [...prompts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([promptVersion, group]) => ({ promptVersion, ...metricsOf(group) })),
  };
};

/** The value of one prediction metric over some runs. A rate is in percentage points. Null with no run. */
export const metricValueOf = (metric: PredictionMetric, failureClass: string, runs: readonly MetricRun[]): number | null => {
  if (runs.length === 0) return null;
  const metrics = metricsOf(runs);
  switch (metric) {
    case "first_pass_rate":
      return metrics.firstPassRate === null ? null : metrics.firstPassRate * 100;
    case "repairs_per_run":
      return metrics.repairsPerRun;
    case "hung_sessions_per_run":
      return metrics.hungSessionsPerRun;
    case "cost_per_run":
      return metrics.costPerRun;
    case "human_touches_per_run":
      return metrics.humanTouchesPerRun;
    case "failure_class_rate": {
      const entry = failureClassOf(failureClass);
      if (entry === null) return null;
      return (runs.filter((run) => entry.match(run.evidence)).length / runs.length) * 100;
    }
  }
};

/** A release that held a merged self pull request is checked after this many runs in scope, or this long. */
export const PREDICTION_MIN_RUNS = 20;
export const PREDICTION_WAIT_MS = 14 * 24 * 60 * 60_000;

export type PredictionState = "held" | "not_held" | "too_few_runs";

export interface PredictionCheck {
  state: PredictionState;
  metric: PredictionMetric;
  release: string;
  before: number | null;
  after: number | null;
  beforeRuns: number;
  afterRuns: number;
}

/** True when the run ran on the release or a later one. */
export const ranOnOrAfter = (version: string | null, release: string): boolean => version !== null && compareReleases(version, release) >= 0;

/**
 * docs/specs/self-retro.md. Null while the release has served fewer than PREDICTION_MIN_RUNS runs
 * and less than PREDICTION_WAIT_MS. Then `held` when the metric moved by the amount in the predicted
 * direction, `not held` when it did not, and `too few runs` when either side has fewer runs than
 * PREDICTION_MIN_RUNS.
 */
export const checkPrediction = (input: {
  prediction: Prediction;
  failureClass: string;
  release: string;
  releaseAt: Date;
  now: Date;
  before: readonly MetricRun[];
  after: readonly MetricRun[];
}): PredictionCheck | null => {
  const ready = input.after.length >= PREDICTION_MIN_RUNS || input.now.getTime() - input.releaseAt.getTime() >= PREDICTION_WAIT_MS;
  if (!ready) return null;
  const before = metricValueOf(input.prediction.metric, input.failureClass, input.before);
  const after = metricValueOf(input.prediction.metric, input.failureClass, input.after);
  const base = { metric: input.prediction.metric, release: input.release, before, after, beforeRuns: input.before.length, afterRuns: input.after.length };
  if (input.before.length < PREDICTION_MIN_RUNS || input.after.length < PREDICTION_MIN_RUNS || before === null || after === null) return { ...base, state: "too_few_runs" };
  const moved = input.prediction.direction === "up" ? after - before : before - after;
  return { ...base, state: moved >= input.prediction.amount ? "held" : "not_held" };
};

/**
 * docs/specs/self-retro.md, DI-21.445. The first release that held a merged self pull request: the
 * oldest release among the runs whose build commit holds the merge commit, and when the first such
 * run ended. `commits` is the first-parent commit list of the running build, newest first: a commit
 * of the list holds the merge commit when it stands at or before it. Null while no run holds it.
 */
export const firstReleaseHolding = (commits: readonly string[], mergeCommit: string, runs: readonly MetricRun[]): { release: string; at: Date } | null => {
  const index = new Map(commits.map((commit, at) => [commit, at]));
  const merge = index.get(mergeCommit);
  if (merge === undefined) return null;
  const holding = runs.filter((run) => {
    const at = run.factoreeCommit === null ? undefined : index.get(run.factoreeCommit);
    return run.factoreeVersion !== null && at !== undefined && at <= merge;
  });
  const release = holding.map((run) => run.factoreeVersion!).sort(compareReleases)[0];
  if (release === undefined) return null;
  const ended = holding.filter((run) => run.factoreeVersion === release && run.endedAt !== null).map((run) => run.endedAt!).sort()[0];
  return { release, at: ended === undefined ? new Date() : new Date(ended) };
};

/** The least runs on newer releases a window needs before Factoree says a class is not seen. */
export const NOT_SEEN_MIN_RUNS = 3;

/**
 * docs/specs/self-retro.md, DI-21.446. What the runs of a window say about a finding's failure class:
 * `seen` when a run on a release newer than the finding's matches it, the oldest of those newer
 * releases when at least NOT_SEEN_MIN_RUNS of them ran and none matches ("Not seen since"), and
 * `unknown` when the window holds too few such runs or the class matches no run by definition (a
 * diet class).
 */
export const notSeenSinceOf = (failureClass: string, foundOn: string, runs: readonly MetricRun[]): "seen" | "unknown" | { since: string } => {
  const entry = failureClassOf(failureClass);
  if (entry === null || entry.kinds.every((kind) => kind === "diet")) return "unknown";
  const newer = runs.filter((run) => run.factoreeVersion !== null && compareReleases(run.factoreeVersion, foundOn) > 0);
  if (newer.some((run) => entry.match(run.evidence))) return "seen";
  if (newer.length < NOT_SEEN_MIN_RUNS) return "unknown";
  return { since: newer.map((run) => run.factoreeVersion!).sort(compareReleases)[0]! };
};
