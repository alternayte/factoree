import type { TestReport } from "~/domain/validation/test-report.js";

/** docs/specs/test-review.md. The numbers of a test review. Pure: no I/O. */

/** How many times Factoree runs the tests for one time, before a change and with it. */
export const MEASURED_RUNS = 3;
/** A speed-up and a removal must make the median at least this much lower. */
export const MIN_SAVING = 0.1;
/** The tests the review page lists. */
const SLOWEST_TESTS = 25;

export const medianOf = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/** How often each test id ran. Two rows of one data-driven test can share an id, so ids are counted. */
export type TestCounts = Record<string, number>;

/** A skipped test did not run, so it counts nowhere: a patch that skips a test loses it. */
export const testCountsOf = (report: TestReport): TestCounts => {
  const counts = new Map<string, number>();
  for (const test of report.tests) if (test.status !== "skipped") counts.set(test.id, (counts.get(test.id) ?? 0) + 1);
  return Object.fromEntries(counts);
};

export const totalOf = (counts: TestCounts): number => Object.values(counts).reduce((sum, count) => sum + count, 0);

/** The tests before a change, over the measured runs. A name that differs from run to run is no fixed test. */
export interface BaselineTests {
  /** The ids that ran equally often in every run. */
  fixed: TestCounts;
  /** The ids that did not, such as a name with a time or a random value in it. */
  changing: string[];
}

export const baselineTestsOf = (runs: readonly TestCounts[]): BaselineTests => {
  const ids = new Set(runs.flatMap((run) => Object.keys(run)));
  const fixed = new Map<string, number>();
  const changing: string[] = [];
  for (const id of ids) {
    const counts = runs.map((run) => run[id] ?? 0);
    if (counts.every((count) => count === counts[0])) fixed.set(id, counts[0]!);
    else changing.push(id);
  }
  return { fixed: Object.fromEntries(fixed), changing: changing.sort() };
};

export interface TestDifference {
  /** The fixed tests that ran less often, once per missing run. */
  missing: string[];
  /** The tests that did not run before, once per extra run. */
  added: string[];
}

export const differenceOf = (before: BaselineTests, after: TestCounts): TestDifference => {
  const missing: string[] = [];
  const added: string[] = [];
  for (const [id, count] of Object.entries(before.fixed)) for (let n = after[id] ?? 0; n < count; n += 1) missing.push(id);
  // With changing names, a new name can be an old test.
  if (before.changing.length === 0) {
    for (const [id, count] of Object.entries(after)) for (let n = before.fixed[id] ?? 0; n < count; n += 1) added.push(id);
  }
  return { missing: missing.sort(), added: added.sort() };
};

export interface SlowTest {
  id: string;
  durationMs: number;
}

export interface TestTimes {
  slowest: SlowTest[];
  /** The sum of the times of the tests. Parallel tests can take more than the wall time together. */
  testsMs: number;
  /** The wall time that no test explains, such as shared setup. Zero when the tests take more than the wall time. */
  unexplainedMs: number;
  /** The tests whose time the report does not name. */
  untimed: number;
}

export const testTimesOf = (report: TestReport, wallMs: number): TestTimes => {
  const times = new Map<string, number>();
  let untimed = 0;
  for (const test of report.tests) {
    if (test.status === "skipped") continue;
    if (test.durationMs === null) untimed += 1;
    else times.set(test.id, (times.get(test.id) ?? 0) + test.durationMs);
  }
  const testsMs = [...times.values()].reduce((sum, time) => sum + time, 0);
  return {
    slowest: [...times.entries()]
      .map(([id, durationMs]) => ({ id, durationMs }))
      .sort((a, b) => b.durationMs - a.durationMs || (a.id < b.id ? -1 : 1))
      .slice(0, SLOWEST_TESTS),
    testsMs,
    unexplainedMs: Math.max(0, wallMs - testsMs),
    untimed,
  };
};

/** The highest median that still counts as a saving. */
export const savingLimitOf = (beforeMs: readonly number[]): number => medianOf(beforeMs) * (1 - MIN_SAVING);

export const savesEnough = (beforeMs: readonly number[], afterMs: readonly number[]): boolean =>
  afterMs.length >= MEASURED_RUNS && medianOf(afterMs) <= savingLimitOf(beforeMs);

/** True once so many runs are over the limit that the median cannot come under it, so no more runs are needed. */
export const cannotSaveEnough = (beforeMs: readonly number[], afterMs: readonly number[]): boolean =>
  afterMs.filter((time) => time > savingLimitOf(beforeMs)).length > Math.floor(MEASURED_RUNS / 2);

/** The change of the median in percent, negative for a faster run. */
export const changePercentOf = (beforeMs: readonly number[], afterMs: readonly number[]): number => {
  const before = medianOf(beforeMs);
  return before === 0 ? 0 : Math.round(((medianOf(afterMs) - before) / before) * 100);
};

/**
 * docs/specs/test-review.md, "Fault check". True when the run failed because a test that passes with no
 * fault failed. A build error, a crash with no report and a timeout prove nothing about a test.
 */
export const failedKnownTestsOf = (report: TestReport | null, knownPassing: TestCounts): string[] =>
  report === null ? [] : [...new Set(report.tests.filter((test) => test.status === "failed" && (knownPassing[test.id] ?? 0) > 0).map((test) => test.id))].sort();
