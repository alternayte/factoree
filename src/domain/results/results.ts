import { isFirstPass, repairsPerRunOf } from "~/domain/retro/retro-export.js";

/**
 * docs/specs/results-page.md. What the factory delivered over the last 7, 30 or 90 days. The
 * persistence layer runs one SQL query per number and returns its rows. This module turns rows
 * into numbers, so each number is an aggregate of the rows its list shows, and a list filter names
 * those rows again.
 */

export const RESULT_PERIOD_DAYS = [7, 30, 90] as const;
export type ResultPeriodDays = (typeof RESULT_PERIOD_DAYS)[number];

/** docs/specs/results-page.md. A rate over fewer items shows the count and no rate. */
export const MIN_RATE_ITEMS = 5;

const DAY_MS = 24 * 60 * 60_000;

/** A half-open time range [from, to). */
export interface TimeWindow {
  from: Date;
  to: Date;
}

/** The last `days` days up to `now`. */
export const periodOf = (days: ResultPeriodDays, now: Date): TimeWindow => ({
  from: new Date(now.getTime() - days * DAY_MS),
  to: now,
});

/**
 * docs/specs/results-page.md. Weekly buckets in UTC that start on Monday. The first and the last
 * bucket are cut at the edges of the period, so the buckets cover the period and nothing else.
 */
export const weeksOf = (window: TimeWindow): TimeWindow[] => {
  const start = new Date(window.from);
  const day = start.getUTCDay();
  const monday = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()) - ((day + 6) % 7) * DAY_MS;
  const weeks: TimeWindow[] = [];
  for (let edge = monday; edge < window.to.getTime(); edge += 7 * DAY_MS) {
    const from = Math.max(edge, window.from.getTime());
    const to = Math.min(edge + 7 * DAY_MS, window.to.getTime());
    if (to > from) weeks.push({ from: new Date(from), to: new Date(to) });
  }
  return weeks;
};

const inWindow = (at: Date, window: TimeWindow): boolean => at.getTime() >= window.from.getTime() && at.getTime() < window.to.getTime();

/**
 * The run lists of the Results page. Each names a set of runs in a time window:
 * - delegated: the first run of each work item created in the window.
 * - counted: each counted run that ended in the window.
 * - failed: each counted run with a failure category.
 * - pr_follow_up: each counted PR follow-up run.
 * - recovery: each counted recovery run that started. recovery_succeeded: those that ended done.
 * - unmerged_work: each run of each work item that ended in the window with no merged pull request.
 * - touched: each run with a human touch recorded in the window.
 */
export const RUN_METRICS = ["delegated", "counted", "failed", "pr_follow_up", "recovery", "recovery_succeeded", "unmerged_work", "touched"] as const;
export type RunMetric = (typeof RUN_METRICS)[number];

/**
 * The pull request lists: opened in the window, opened in the window with every earlier run of
 * its work item ended (DI-21.358), merged in the window, closed unmerged in the window, and closed
 * (merged or not) in the window.
 */
export const PULL_REQUEST_METRICS = ["opened", "opened_settled", "merged", "closed_unmerged", "closed"] as const;
export type PullRequestMetric = (typeof PULL_REQUEST_METRICS)[number];

/** The filter of the list behind a number. The list returns exactly the rows the number counts. */
export type ResultListFilter =
  | { list: "runs"; metric: RunMetric; productId: string | null; from: Date; to: Date; status?: string; failureCategory?: string }
  | { list: "pullRequests"; metric: PullRequestMetric; productId: string | null; from: Date; to: Date };

// The rows that the queries return.

/** A counted run: it ended in the window, and it is not a bring-current run with no agent session. */
export interface CountedRunRow {
  id: string;
  status: string;
  failureCategory: string | null;
  repairCount: number;
  completedAt: Date;
  prFollowUp: boolean;
  /** docs/specs/unattended-runs.md. True for a recovery run that started. */
  recovery: boolean;
  /** The sum of the reported session costs. A session with no cost adds nothing. */
  costUsd: number;
  /** The ids of the sessions of the run that reported no cost. */
  sessionsWithoutCost: string[];
}

/** docs/specs/unattended-runs.md. A recovery run succeeded when it delivered: a pull request, or an L0 or L1 report. */
const recoverySucceeded = (run: CountedRunRow): boolean => run.recovery && (run.status === "READY_FOR_HUMAN" || run.status === "REPORTED");

/** The first run of one work item. */
export interface DelegatedRow {
  runId: string;
  workItem: string;
  createdAt: Date;
}

/** A pull request opened or closed in the window. */
export interface PullRequestRow {
  id: string;
  state: string;
  createdAt: Date;
  closedAt: Date | null;
  /** True when a `pull_request_deploy` row of it is in state failure. */
  failedDeploy: boolean;
  /** DI-21.358. True when every run of its work item created before it has ended. */
  settled: boolean;
}

/** The time from delegation to one pull request, split into factory time and three waits. */
export interface DelegationTime {
  totalMs: number;
  factoryMs: number;
  humanMs: number;
  slotMs: number;
  blockerMs: number;
  /**
   * DI-21.358. True when every run of the work item created before the pull request has ended.
   * A live run writes its `waited_ms` only when it ends, so only a settled pull request is in the
   * split into factory time and the waits.
   */
  settled: boolean;
}

export interface DelegationRow {
  pullRequestId: string;
  createdAt: Date;
  time: DelegationTime;
}

/** One merged pull request and the session cost of its work item up to the merge. */
export interface MergedCostRow {
  pullRequestId: string;
  closedAt: Date;
  costUsd: number;
  sessionsWithoutCost: string[];
}

/** One run of a work item that ended in the window with no merged pull request. */
export interface UnmergedRunRow {
  runId: string;
  workItem: string;
  endedAt: Date;
  costUsd: number;
  sessionsWithoutCost: string[];
}

export const HUMAN_TOUCH_KINDS = ["answer", "follow_up_reply", "stop", "draft_request", "linear_reply", "changes_requested", "mention"] as const;
export type HumanTouchKind = (typeof HUMAN_TOUCH_KINDS)[number];

/** One human touch: the record a human made, the run it belongs to and when. */
export interface TouchRow {
  runId: string;
  at: Date;
  kind: HumanTouchKind;
}

// The time split of one pull request.

/** Statuses where the run waits for a human answer. */
const HUMAN_STATUSES = new Set(["WAITING_FOR_INPUT", "BLOCKED_TARGET"]);
/**
 * Statuses where the run waits for a blocker or a release. DI-21.349: the wait for the monthly
 * budget is a hold of the same kind, so it counts here and not as factory time. DI-21.510: so is the
 * wait of a recovery run.
 */
const HOLD_STATUSES = new Set(["WAITING_FOR_BLOCKERS", "WAITING_FOR_UPDATE", "WAITING_FOR_BUDGET", "WAITING_FOR_RECOVERY"]);

export interface TimedRun {
  createdAt: Date;
  completedAt: Date | null;
  waitedMs: number;
  /** The status changes of the run in order: the status it entered and when. */
  changes: Array<{ status: string; at: Date }>;
}

/**
 * docs/specs/results-page.md. From the first run of the work item to the creation of the pull
 * request. Human time is the time in WAITING_FOR_INPUT or BLOCKED_TARGET and each gap where no run
 * of the work item was live. Slot time is the `waited_ms` of each run created before the pull
 * request, less the human time of that run, which `waited_ms` holds too (DI-21.515). Blocker or
 * release time is the time in a hold status. Factory time is the rest.
 */
export const delegationTimeOf = (pullRequestCreatedAt: Date, runs: readonly TimedRun[]): DelegationTime => {
  const end = pullRequestCreatedAt.getTime();
  const before = runs.filter((run) => run.createdAt.getTime() < end);
  const settled = before.every((run) => run.completedAt !== null);
  if (before.length === 0) return { totalMs: 0, factoryMs: 0, humanMs: 0, slotMs: 0, blockerMs: 0, settled };
  const start = Math.min(...before.map((run) => run.createdAt.getTime()));
  const totalMs = Math.max(0, end - start);
  // Runs of one work item can wait at the same time, so each kind of wait is one union of
  // intervals across the runs, counted once (DI-21.359).
  const human: Interval[] = [];
  const hold: Interval[] = [];
  let slotWaitedMs = 0;
  for (const run of before) {
    const own: Interval[] = [];
    const runEnd = run.completedAt?.getTime() ?? end;
    run.changes.forEach((change, index) => {
      const interval = { from: change.at.getTime(), to: run.changes[index + 1]?.at.getTime() ?? runEnd };
      if (HUMAN_STATUSES.has(change.status)) own.push(interval);
      else if (HOLD_STATUSES.has(change.status)) hold.push(interval);
    });
    human.push(...own);
    // A run from before docs/specs/unattended-runs.md wrote a `waited_ms` with no human time in it, so
    // it is smaller than that time. The status changes of a question take a moment more than its wait.
    const askedMs = unionMs(own, run.createdAt.getTime(), runEnd);
    const holdsHumanTime = run.waitedMs + own.length * STATUS_CHANGE_MARGIN_MS >= askedMs;
    slotWaitedMs += holdsHumanTime ? Math.max(0, run.waitedMs - askedMs) : run.waitedMs;
  }
  // The gaps where no run of the work item was live: the end of one run to the start of the next.
  const lives = before
    .map((run) => ({ from: run.createdAt.getTime(), to: run.completedAt?.getTime() ?? Number.POSITIVE_INFINITY }))
    .sort((a, b) => a.from - b.from);
  let covered = start;
  for (const life of lives) {
    if (life.from > covered) human.push({ from: covered, to: life.from });
    covered = Math.max(covered, life.to);
  }
  if (covered < end) human.push({ from: covered, to: end });
  const humanMs = Math.min(unionMs(human, start, end), totalMs);
  const blockerMs = Math.min(unionMs(hold, start, end), totalMs - humanMs);
  const slotMs = Math.min(slotWaitedMs, totalMs - humanMs - blockerMs);
  return { totalMs, factoryMs: totalMs - humanMs - blockerMs - slotMs, humanMs, slotMs, blockerMs, settled };
};

/** The most time the two status changes around one question add to its wait. */
const STATUS_CHANGE_MARGIN_MS = 60_000;

interface Interval {
  from: number;
  to: number;
}

/** The length of the union of the intervals, cut to [start, end). */
export const unionMs = (intervals: readonly Interval[], start: number, end: number): number => {
  const cut = intervals
    .map((interval) => ({ from: Math.max(interval.from, start), to: Math.min(interval.to, end) }))
    .filter((interval) => interval.to > interval.from)
    .sort((a, b) => a.from - b.from);
  let total = 0;
  let reach = Number.NEGATIVE_INFINITY;
  for (const interval of cut) {
    if (interval.to <= reach) continue;
    total += interval.to - Math.max(interval.from, reach);
    reach = interval.to;
  }
  return total;
};

// Aggregates.

export const median = (values: readonly number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/** The nearest-rank percentile: the smallest value with at least p of the values at or under it. */
export const percentile = (values: readonly number[], p: number): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;
};

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
const mean = (values: readonly number[]): number | null => (values.length === 0 ? null : sum(values) / values.length);
/** A share of items, or null under MIN_RATE_ITEMS items. */
const rate = (part: number, whole: number): number | null => (whole < MIN_RATE_ITEMS ? null : part / whole);
/** A quotient that is not a share, shown at any count above zero. */
const ratio = (part: number, whole: number): number | null => (whole === 0 ? null : part / whole);

/**
 * One number: its value, the count of the rows of its list, and the same for each week. The
 * value is null where the rows give none, such as a rate over fewer than MIN_RATE_ITEMS items.
 */
export interface ResultNumber {
  value: number | null;
  count: number;
  list: ResultListFilter;
  weeks: Array<{ from: Date; to: Date; value: number | null; count: number; list: ResultListFilter }>;
}

/** A number with a part per key, such as runs by end state. */
export interface ResultBreakdown {
  key: string;
  number: ResultNumber;
}

export interface ResultsRows {
  counted: CountedRunRow[];
  delegated: DelegatedRow[];
  pullRequests: PullRequestRow[];
  delegation: DelegationRow[];
  mergedCosts: MergedCostRow[];
  unmerged: UnmergedRunRow[];
  touches: TouchRow[];
}

export interface Results {
  window: TimeWindow;
  weeks: TimeWindow[];
  productId: string | null;
  throughput: {
    workItemsDelegated: ResultNumber;
    runsEnded: ResultNumber;
    runsByEndState: ResultBreakdown[];
    pullRequestsOpened: ResultNumber;
    pullRequestsMerged: ResultNumber;
    pullRequestsClosedUnmerged: ResultNumber;
    mergeRate: ResultNumber;
  };
  time: {
    delegationToPullRequestMedianMs: ResultNumber;
    delegationToPullRequestP90Ms: ResultNumber;
    factoryMs: ResultNumber;
    humanMs: ResultNumber;
    slotMs: ResultNumber;
    blockerMs: ResultNumber;
    openToMergeMedianMs: ResultNumber;
  };
  quality: {
    firstPassRate: ResultNumber;
    repairsPerRun: ResultNumber;
    failedRuns: ResultNumber;
    failedRunsByCategory: ResultBreakdown[];
    prFollowUpRuns: ResultNumber;
    prFollowUpRunsPerPullRequest: ResultNumber;
    recoveryRuns: ResultNumber;
    recoveryRunsSucceeded: ResultNumber;
    failedDeployShare: ResultNumber;
  };
  cost: {
    costPerRunUsd: ResultNumber;
    costPerMergedPullRequestUsd: ResultNumber;
    spentOnUnmergedWorkUsd: ResultNumber;
    /** The sessions under the cost numbers that reported no cost. A missing cost is not zero. */
    sessionsWithoutCost: number;
  };
  humanTouches: {
    touches: ResultNumber;
    touchesPerRun: ResultNumber;
  };
}

/**
 * One series of rows with its time, its list and its aggregate. `of` turns the rows of the whole
 * period or of one week into the value and the count of the list.
 */
const numberOf = <Row>(
  rows: readonly Row[],
  timeOf: (row: Row) => Date,
  weeks: readonly TimeWindow[],
  window: TimeWindow,
  list: (window: TimeWindow) => ResultListFilter,
  of: (rows: readonly Row[], window: TimeWindow) => { value: number | null; count: number },
): ResultNumber => ({
  ...of(rows, window),
  list: list(window),
  weeks: weeks.map((week) => ({
    from: week.from,
    to: week.to,
    ...of(
      rows.filter((row) => inWindow(timeOf(row), week)),
      week,
    ),
    list: list(week),
  })),
});

export const resultsOf = (input: { window: TimeWindow; productId: string | null; rows: ResultsRows }): Results => {
  const { window, productId, rows } = input;
  const weeks = weeksOf(window);
  const runs =
    (metric: RunMetric, extra: { status?: string; failureCategory?: string } = {}) =>
    (at: TimeWindow): ResultListFilter => ({ list: "runs", metric, productId, from: at.from, to: at.to, ...extra });
  const pulls =
    (metric: PullRequestMetric) =>
    (at: TimeWindow): ResultListFilter => ({ list: "pullRequests", metric, productId, from: at.from, to: at.to });
  const counting = <Row>(rows: readonly Row[]) => ({ value: rows.length, count: rows.length });

  const counted = rows.counted;
  const countedAt = (row: CountedRunRow) => row.completedAt;
  const countedNumber = (of: (rows: readonly CountedRunRow[]) => { value: number | null; count: number }, list = runs("counted")) =>
    numberOf(counted, countedAt, weeks, window, list, of);

  const opened = rows.pullRequests.filter((row) => inWindow(row.createdAt, window));
  const closedAt = (row: PullRequestRow) => row.closedAt ?? row.createdAt;
  const closed = rows.pullRequests.filter((row) => row.closedAt !== null && (row.state === "merged" || row.state === "closed") && inWindow(row.closedAt, window));
  const merged = closed.filter((row) => row.state === "merged");
  const closedUnmerged = closed.filter((row) => row.state === "closed");
  const openedAt = (row: PullRequestRow) => row.createdAt;

  const statuses = [...new Set(counted.map((row) => row.status))].sort();
  const categories = [...new Set(counted.flatMap((row) => (row.failureCategory === null ? [] : [row.failureCategory])))].sort();
  const failed = counted.filter((row) => row.failureCategory !== null);
  const prFollowUps = counted.filter((row) => row.prFollowUp);
  const recoveries = counted.filter((row) => row.recovery);

  // Two sets in one quotient: each is bucketed by its own time, so a past week never changes.
  const followUpsPerPull = (week: TimeWindow) => {
    const part = prFollowUps.filter((row) => inWindow(row.completedAt, week)).length;
    const whole = closed.filter((row) => inWindow(closedAt(row), week)).length;
    return { value: ratio(part, whole), count: whole };
  };
  const touchesPerRun = (week: TimeWindow) => {
    const part = rows.touches.filter((row) => inWindow(row.at, week)).length;
    const whole = counted.filter((row) => inWindow(row.completedAt, week)).length;
    return { value: ratio(part, whole), count: whole };
  };
  const touchedRuns = (touches: readonly TouchRow[]) => ({ value: touches.length, count: new Set(touches.map((row) => row.runId)).size });

  const delegationNumber = (pick: (rows: readonly DelegationRow[]) => number | null) =>
    numberOf(rows.delegation, (row) => row.createdAt, weeks, window, pulls("opened"), (part) => ({ value: pick(part), count: part.length }));
  // DI-21.358. The split counts only settled pull requests, so a past week keeps its values.
  const settled = rows.delegation.filter((row) => row.time.settled);
  const splitNumber = (pick: (rows: readonly DelegationRow[]) => number | null) =>
    numberOf(settled, (row) => row.createdAt, weeks, window, pulls("opened_settled"), (part) => ({ value: pick(part), count: part.length }));

  const sessionsWithoutCost = new Set([
    ...counted.flatMap((row) => row.sessionsWithoutCost),
    ...rows.mergedCosts.flatMap((row) => row.sessionsWithoutCost),
    ...rows.unmerged.flatMap((row) => row.sessionsWithoutCost),
  ]).size;

  return {
    window,
    weeks,
    productId,
    throughput: {
      workItemsDelegated: numberOf(rows.delegated, (row) => row.createdAt, weeks, window, runs("delegated"), counting),
      runsEnded: countedNumber(counting),
      runsByEndState: statuses.map((status) => ({
        key: status,
        number: numberOf(
          counted.filter((row) => row.status === status),
          countedAt,
          weeks,
          window,
          runs("counted", { status }),
          counting,
        ),
      })),
      pullRequestsOpened: numberOf(opened, openedAt, weeks, window, pulls("opened"), counting),
      pullRequestsMerged: numberOf(merged, closedAt, weeks, window, pulls("merged"), counting),
      pullRequestsClosedUnmerged: numberOf(closedUnmerged, closedAt, weeks, window, pulls("closed_unmerged"), counting),
      mergeRate: numberOf(closed, closedAt, weeks, window, pulls("closed"), (part) => ({
        value: rate(part.filter((row) => row.state === "merged").length, part.length),
        count: part.length,
      })),
    },
    time: {
      delegationToPullRequestMedianMs: delegationNumber((part) => median(part.map((row) => row.time.totalMs))),
      delegationToPullRequestP90Ms: delegationNumber((part) => percentile(part.map((row) => row.time.totalMs), 0.9)),
      factoryMs: splitNumber((part) => mean(part.map((row) => row.time.factoryMs))),
      humanMs: splitNumber((part) => mean(part.map((row) => row.time.humanMs))),
      slotMs: splitNumber((part) => mean(part.map((row) => row.time.slotMs))),
      blockerMs: splitNumber((part) => mean(part.map((row) => row.time.blockerMs))),
      openToMergeMedianMs: numberOf(merged, closedAt, weeks, window, pulls("merged"), (part) => ({
        value: median(part.map((row) => closedAt(row).getTime() - row.createdAt.getTime())),
        count: part.length,
      })),
    },
    quality: {
      firstPassRate: countedNumber((part) => ({ value: rate(part.filter(isFirstPass).length, part.length), count: part.length })),
      repairsPerRun: countedNumber((part) => ({ value: repairsPerRunOf(part), count: part.length })),
      failedRuns: numberOf(failed, countedAt, weeks, window, runs("failed"), counting),
      failedRunsByCategory: categories.map((category) => ({
        key: category,
        number: numberOf(
          failed.filter((row) => row.failureCategory === category),
          countedAt,
          weeks,
          window,
          runs("failed", { failureCategory: category }),
          counting,
        ),
      })),
      prFollowUpRuns: numberOf(prFollowUps, countedAt, weeks, window, runs("pr_follow_up"), counting),
      prFollowUpRunsPerPullRequest: {
        ...followUpsPerPull(window),
        list: pulls("closed")(window),
        weeks: weeks.map((week) => ({ from: week.from, to: week.to, ...followUpsPerPull(week), list: pulls("closed")(week) })),
      },
      recoveryRuns: numberOf(recoveries, countedAt, weeks, window, runs("recovery"), counting),
      recoveryRunsSucceeded: numberOf(recoveries.filter(recoverySucceeded), countedAt, weeks, window, runs("recovery_succeeded"), counting),
      failedDeployShare: numberOf(merged, closedAt, weeks, window, pulls("merged"), (part) => ({
        value: rate(part.filter((row) => row.failedDeploy).length, part.length),
        count: part.length,
      })),
    },
    cost: {
      costPerRunUsd: countedNumber((part) => ({ value: ratio(sum(part.map((row) => row.costUsd)), part.length), count: part.length })),
      costPerMergedPullRequestUsd: numberOf(rows.mergedCosts, (row) => row.closedAt, weeks, window, pulls("merged"), (part) => ({
        value: ratio(sum(part.map((row) => row.costUsd)), part.length),
        count: part.length,
      })),
      spentOnUnmergedWorkUsd: numberOf(rows.unmerged, (row) => row.endedAt, weeks, window, runs("unmerged_work"), (part) => ({
        value: sum(part.map((row) => row.costUsd)),
        count: part.length,
      })),
      sessionsWithoutCost,
    },
    humanTouches: {
      touches: numberOf(rows.touches, (row) => row.at, weeks, window, runs("touched"), touchedRuns),
      touchesPerRun: {
        ...touchesPerRun(window),
        list: runs("counted")(window),
        weeks: weeks.map((week) => ({ from: week.from, to: week.to, ...touchesPerRun(week), list: runs("counted")(week) })),
      },
    },
  };
};

/** The run ids of one run list, from the rows of its query. */
export const runIdsOf = (metric: RunMetric, rows: Pick<ResultsRows, "counted" | "delegated" | "unmerged" | "touches">): string[] => {
  switch (metric) {
    case "delegated":
      return rows.delegated.map((row) => row.runId);
    case "counted":
      return rows.counted.map((row) => row.id);
    case "failed":
      return rows.counted.filter((row) => row.failureCategory !== null).map((row) => row.id);
    case "pr_follow_up":
      return rows.counted.filter((row) => row.prFollowUp).map((row) => row.id);
    case "recovery":
      return rows.counted.filter((row) => row.recovery).map((row) => row.id);
    case "recovery_succeeded":
      return rows.counted.filter(recoverySucceeded).map((row) => row.id);
    case "unmerged_work":
      return rows.unmerged.map((row) => row.runId);
    case "touched":
      return [...new Set(rows.touches.map((row) => row.runId))];
  }
};

/** The pull request ids of one pull request list, from the rows of its query. */
export const pullRequestIdsOf = (metric: PullRequestMetric, rows: readonly PullRequestRow[], window: TimeWindow): string[] => {
  const closedIn = (row: PullRequestRow) => row.closedAt !== null && inWindow(row.closedAt, window);
  switch (metric) {
    case "opened":
      return rows.filter((row) => inWindow(row.createdAt, window)).map((row) => row.id);
    case "opened_settled":
      return rows.filter((row) => row.settled && inWindow(row.createdAt, window)).map((row) => row.id);
    case "merged":
      return rows.filter((row) => row.state === "merged" && closedIn(row)).map((row) => row.id);
    case "closed_unmerged":
      return rows.filter((row) => row.state === "closed" && closedIn(row)).map((row) => row.id);
    case "closed":
      return rows.filter((row) => (row.state === "merged" || row.state === "closed") && closedIn(row)).map((row) => row.id);
  }
};
