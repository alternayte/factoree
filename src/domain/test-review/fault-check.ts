import { applyFault, faultKeyOf, faultsOf, nextFaultOf, type Fault } from "./faults.js";
import { failedKnownTestsOf, testCountsOf, type TestCounts } from "./measurement.js";
import { CandidateTests, outcomeWords, runCommand, runTests, SourceFile, type TestRun, type TestSandbox } from "./sandbox-tests.js";
import { FAULTS_NEEDED, type FaultCheckState, type FaultResult } from "./test-review.js";

/** A check that tries this many faults and has too few caught ones ends. */
const MAX_TRIED_FAULTS = 5 * FAULTS_NEEDED;
/** The tests run once with no fault after this many judged faults, and at the end. */
const CONTROL_INTERVAL = 10;
const TIMEOUT_FACTOR = 3;
const TIMEOUT_MARGIN_MS = 60_000;

export interface FaultCheckInput {
  target: TestSandbox;
  /** The removal, as a patch. */
  patch: string;
  /** The tests the patch removes in full. None may appear in a run without the candidates. */
  removedIds: readonly string[];
  /** The covered lines of each product file, or null: then the candidates must catch each fault too. */
  covered: Record<string, number[]> | null;
  files: readonly string[];
  command: string;
  report: string;
  /** The verify command named `build`, or null. */
  build: string | null;
  /** Runs only the candidate tests. */
  candidateCommand: string;
  state: FaultCheckState;
  save: (state: FaultCheckState) => Promise<void>;
}

/**
 * docs/specs/test-review.md. Each covered file needs a caught fault, so a check that may try fewer faults
 * than there are files can never end well. The reason, or null when the check can start.
 */
export const tooManyFilesLine = (files: readonly string[]): string | null =>
  files.length <= MAX_TRIED_FAULTS
    ? null
    : `These tests cover ${String(files.length)} product files. Each one needs a caught fault, and a fault check tries at most ${String(MAX_TRIED_FAULTS)} faults. Remove fewer tests at once. The tests stay.`;

export type FaultCheckVerdict = { stands: true } | { stands: false; reason: string };

const describe = (fault: Pick<Fault, "file" | "line" | "before" | "after">): string => `${fault.file}:${String(fault.line)} (\`${fault.before}\` ${fault.after === "" ? "was removed" : `became \`${fault.after}\``})`;

const names = (tests: readonly string[]): string => tests.slice(0, 3).map((test) => `\`${test}\``).join(", ") + (tests.length > 3 ? ` and ${String(tests.length - 3)} more` : "");

/**
 * docs/specs/test-review.md, "Fault check". Puts one fault at a time into the code that the candidate
 * tests cover, and runs the tests without the candidates first. When they miss the fault, it runs the
 * same command with the candidates: a fault that only the candidates catch ends the check.
 */
export const checkFaults = async (input: FaultCheckInput): Promise<FaultCheckVerdict> => {
  const { target, state } = input;
  const candidates = await CandidateTests.open(target, input.patch);
  const sources = new Map<string, SourceFile>();
  const pool = new Map<string, Fault[]>();
  for (const file of input.files) {
    const source = await SourceFile.open(target, file);
    if (source === null) return { stands: false, reason: `Factoree could not read ${file}, which the candidate tests cover. The tests stay.` };
    sources.set(file, source);
    const lines = input.covered === null ? source.content.split("\n").map((_, index) => index + 1) : (input.covered[file] ?? []);
    pool.set(file, faultsOf(file, source.content, new Set(lines)));
  }
  const withoutFaults = [...pool.entries()].filter(([, faults]) => faults.length === 0).map(([file]) => file);
  if (withoutFaults.length > 0) {
    return { stands: false, reason: `The candidate tests cover ${withoutFaults.join(", ")}, where Factoree can put no fault, so no fault there was caught. The tests stay.` };
  }

  // The state with no fault. Each verdict below compares with it.
  const control = async (): Promise<{ run: TestRun; counts: TestCounts } | { problem: string }> => {
    await candidates.set(false);
    if (input.build !== null) {
      const built = await runCommand(target, input.build);
      if (!built.passed) return { problem: `the verify command \`build\` ${outcomeWords(built)} with no fault` };
    }
    const run = await runTests(target, input.command, input.report);
    if (!run.passed) return { problem: `the tests without the candidates failed with no fault: the command ${outcomeWords(run)}` };
    if (run.report === null) return { problem: `the tests ran without the candidates, but ${run.reportProblem ?? "Factoree read no test report"}` };
    const counts = testCountsOf(run.report);
    const stale = input.removedIds.filter((id) => (counts[id] ?? 0) > 0);
    if (stale.length > 0) return { problem: `the command still ran removed tests, such as ${names(stale)}` };
    return { run, counts };
  };
  const first = await control();
  if ("problem" in first) return { stands: false, reason: `The fault check could not start: ${first.problem}. The tests stay.` };
  await candidates.set(true);
  const all = await runTests(target, input.command, input.report);
  if (!all.passed || all.report === null) return { stands: false, reason: "The fault check could not start: the command failed with the candidate tests and no fault. The tests stay." };
  const allCounts = testCountsOf(all.report);
  const candidateRun = input.covered === null ? await runTests(target, input.candidateCommand, input.report) : null;
  const candidateCounts = candidateRun?.report == null || !candidateRun.passed ? {} : testCountsOf(candidateRun.report);
  const timeoutMs = Math.max(first.run.wallMs, all.wallMs) * TIMEOUT_FACTOR + TIMEOUT_MARGIN_MS;

  type Judgement = { kind: "caught" } | { kind: "missed"; count: keyof FaultCheckState["misses"] } | { kind: "needed"; tests: string[] };
  const judge = async (): Promise<Judgement> => {
    if (input.build !== null) {
      const built = await runCommand(target, input.build, timeoutMs);
      if (built.timedOut) return { kind: "missed", count: "unclear" };
      if (!built.passed) return { kind: "missed", count: "brokeBuild" };
    }
    if (input.covered === null) {
      await candidates.set(true);
      const alone = await runTests(target, input.candidateCommand, input.report, timeoutMs);
      if (alone.passed || failedKnownTestsOf(alone.report, candidateCounts).length === 0) return { kind: "missed", count: "notCovered" };
    }
    await candidates.set(false);
    const without = await runTests(target, input.command, input.report, timeoutMs);
    if (!without.passed) return failedKnownTestsOf(without.report, first.counts).length > 0 ? { kind: "caught" } : { kind: "missed", count: "unclear" };
    await candidates.set(true);
    const together = await runTests(target, input.command, input.report, timeoutMs);
    if (together.passed) return { kind: "missed", count: "uncaught" };
    const failed = failedKnownTestsOf(together.report, allCounts);
    return failed.length > 0 ? { kind: "needed", tests: failed } : { kind: "missed", count: "unclear" };
  };

  let judged = 0;
  for (;;) {
    const caughtPerFile = new Map<string, number>();
    for (const fault of state.caught) caughtPerFile.set(fault.file, (caughtPerFile.get(fault.file) ?? 0) + 1);
    const enough = state.caught.length >= FAULTS_NEEDED && input.files.every((file) => (caughtPerFile.get(file) ?? 0) > 0);
    const fault = enough || state.tried.length >= MAX_TRIED_FAULTS ? null : nextFaultOf(pool, new Set(state.tried), caughtPerFile, FAULTS_NEEDED);
    if (fault === null || (judged > 0 && judged % CONTROL_INTERVAL === 0)) {
      // Data or a file that a fault left behind would fail every later run.
      const after = await control();
      if ("problem" in after) return { stands: false, reason: `The fault check proves nothing: after ${String(state.tried.length)} faults, ${after.problem}. The tests stay.` };
    }
    if (fault === null) {
      if (enough) return { stands: true };
      const bare = input.files.filter((file) => (caughtPerFile.get(file) ?? 0) === 0);
      return {
        stands: false,
        reason:
          `The other tests caught ${String(state.caught.length)} of the ${String(FAULTS_NEEDED)} faults that a removal needs, after ${String(state.tried.length)} tried` +
          `${bare.length === 0 ? "" : `, and none in ${bare.join(", ")}`}. The tests stay.`,
      };
    }
    const source = sources.get(fault.file)!;
    const judgement = await source.with(applyFault(source.content, fault), judge);
    judged += 1;
    const { file, line, kind, before, after } = fault;
    if (judgement.kind === "needed") {
      return { stands: false, reason: `Without these tests, no test catches a fault at ${describe(fault)}. ${names(judgement.tests)} caught it.` };
    }
    if (judgement.kind === "caught") state.caught.push({ file, line, kind, before, after } satisfies FaultResult);
    else state.misses[judgement.count] += 1;
    state.tried.push(faultKeyOf(fault));
    await input.save(state);
  }
};
