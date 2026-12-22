import { trustedGit } from "~/domain/publishing/trusted-git.js";
import type { Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";
import { readSandboxFile, tooLargeLine, type SandboxFile } from "~/domain/runs/read-sandbox-file.js";
import { runVerification } from "~/domain/runs/verification.js";
import { parseCoverageReport, type CoverageReport } from "~/domain/validation/coverage.js";
import { parseTestReport, type TestReport } from "~/domain/validation/test-report.js";
import type { Redactor } from "~/telemetry/redaction.js";

/** docs/specs/test-review.md. The commands of a test review in one sandbox, and what each one proves. */

/** The longest that one command of a test review may run. */
export const TEST_COMMAND_TIMEOUT_MS = 30 * 60_000;

/**
 * DI-21.555. A result cache would answer a run without its tests. Each run starts from a fresh sandbox
 * at the same commit, and these variables and `go clean -testcache` turn the caches off that a
 * snapshot, or an earlier run in the same sandbox, can hold.
 */
const NO_RESULT_CACHE: Record<string, string> = {
  TURBO_FORCE: "true",
  NX_SKIP_NX_CACHE: "true",
  GRADLE_OPTS: "-Dorg.gradle.caching=false",
};
const CLEAR_GO_CACHE = "if command -v go >/dev/null 2>&1; then go clean -testcache; fi";

export interface TestSandbox {
  sandbox: Sandbox;
  ref: SandboxRef;
  /** The checkout of the repository. */
  path: string;
  /** The product test secrets that a check of a run gets. */
  environment: Record<string, string>;
  redactor: Redactor;
  /** False once another sandbox took the slot of this one. */
  stillHeld: () => Promise<boolean>;
}

/** The slot of the sandbox went to a run, so what a command answered there proves nothing. */
export class SandboxTakenError extends Error {
  constructor() {
    super("another sandbox needed the slot of this test review sandbox");
    this.name = "SandboxTakenError";
  }
}

export interface CommandOutcome {
  passed: boolean;
  timedOut: boolean;
  exitCode: number;
  wallMs: number;
  /** The redacted output of a command that did not pass. */
  log: string | null;
}

export interface TestRun extends CommandOutcome {
  /** Null when the command wrote no report that Factoree reads. */
  report: TestReport | null;
  /** Why there is no report, as in "the command wrote no test report at report.xml". */
  reportProblem: string | null;
}

export const runCommand = async (target: TestSandbox, command: string, timeoutMs = TEST_COMMAND_TIMEOUT_MS): Promise<CommandOutcome> => {
  const { checks } = await runVerification({
    sandbox: target.sandbox,
    ref: target.ref,
    workingDirectory: target.path,
    commands: [{ name: "test-review", run: command, env: NO_RESULT_CACHE }],
    environment: target.environment,
    timeoutMs,
    redactor: target.redactor,
  });
  const check = checks[0]!;
  if (!check.passed && !(await target.stillHeld())) throw new SandboxTakenError();
  // `runVerification` answers -1 when the sandbox ran no command. That says nothing about the tests.
  if (check.exitCode === -1 && !check.timedOut) throw new Error(`the test review sandbox did not run a command: ${(check.log ?? "").slice(-500)}`);
  return { passed: check.passed, timedOut: check.timedOut, exitCode: check.exitCode, wallMs: check.durationMs, log: check.log };
};

const readFile = async (target: TestSandbox, path: string): Promise<SandboxFile> => {
  const file = await readSandboxFile(target.sandbox, target.ref, `${target.path}/${path}`);
  if (file.kind === "missing" && !(await target.stillHeld())) throw new SandboxTakenError();
  return file;
};

/** The test report at `path`, or why Factoree has none. */
const readTestReport = async (target: TestSandbox, path: string): Promise<Pick<TestRun, "report" | "reportProblem">> => {
  const file = await readFile(target, path);
  if (file.kind === "missing") return { report: null, reportProblem: `the command wrote no test report at ${path}` };
  if (file.kind === "too_large") return { report: null, reportProblem: `the test report ${tooLargeLine(path, file.bytes)}` };
  const report = parseTestReport(file.text);
  return { report, reportProblem: report === null ? `the test report ${path} is not JUnit XML, TRX or \`go test -json\`` : null };
};

const prepareRun = async (target: TestSandbox, reports: readonly string[]): Promise<void> => {
  await runCommand(target, CLEAR_GO_CACHE);
  // A report of an earlier run must not pass for this one.
  await target.sandbox.exec(target.ref, { file: "rm", args: ["-f", "--", ...reports.map((report) => `${target.path}/${report}`)], cwd: "/", isolated: true });
};

/** Runs a test command and reads the test report that it writes. */
export const runTests = async (target: TestSandbox, command: string, report: string, timeoutMs?: number): Promise<TestRun> => {
  await prepareRun(target, [report]);
  const outcome = await runCommand(target, command, timeoutMs);
  return { ...outcome, ...(await readTestReport(target, report)) };
};

/** Runs a command that writes a test report and a coverage report. */
export const runTestsWithCoverage = async (target: TestSandbox, command: string, reports: { tests: string; coverage: string | null }): Promise<TestRun & { coverage: CoverageReport | null }> => {
  await prepareRun(target, [reports.tests, ...(reports.coverage === null ? [] : [reports.coverage])]);
  const outcome = await runCommand(target, command);
  const tests = await readTestReport(target, reports.tests);
  const coverage = reports.coverage === null ? null : await readFile(target, reports.coverage);
  return { ...outcome, ...tests, coverage: coverage?.kind === "text" ? parseCoverageReport(coverage.text) : null };
};

/** The coverage of the whole suite, or why there is none. */
export const runCoverage = async (target: TestSandbox, config: { run: string; report: string }): Promise<{ report: CoverageReport } | { problem: string }> => {
  await prepareRun(target, [config.report]);
  const outcome = await runCommand(target, config.run);
  if (!outcome.passed) return { problem: `the coverage command ${outcomeWords(outcome)}` };
  const file = await readFile(target, config.report);
  if (file.kind === "missing") return { problem: `the coverage command wrote no report at ${config.report}` };
  if (file.kind === "too_large") return { problem: `the coverage report ${tooLargeLine(config.report, file.bytes)}` };
  const report = parseCoverageReport(file.text);
  return report === null ? { problem: `${config.report} is not lcov, Cobertura XML, a Go coverprofile or JaCoCo XML` } : { report };
};

export const outcomeWords = (outcome: Pick<CommandOutcome, "timedOut" | "exitCode">): string => (outcome.timedOut ? "ran out of time" : `exited with code ${String(outcome.exitCode)}`);

const git = async (target: TestSandbox, args: string[]): Promise<string> => {
  const result = await trustedGit(target.sandbox, target.ref, ["-C", target.path, ...args]);
  if (result.exitCode !== 0) {
    if (!(await target.stillHeld())) throw new SandboxTakenError();
    throw new Error(`git ${args[0] ?? ""} failed in the test review sandbox: ${target.redactor.redactText(result.stderr.trim()).slice(0, 500)}`);
  }
  return result.stdout;
};

/** Every file of the commit, symbolic links and submodules left out. */
export const repositoryFilesOf = async (target: TestSandbox): Promise<string[]> =>
  (await git(target, ["ls-tree", "-r", "-z", "HEAD"]))
    .split("\0")
    .flatMap((record) => {
      const match = /^(\d+) blob [0-9a-f]+\t(.+)$/s.exec(record);
      return match === null || match[1] === "120000" ? [] : [match[2]!];
    });

/** The candidate tests of a removal, in the worktree or taken out by the patch. */
export class CandidateTests {
  private present = true;

  private constructor(
    private readonly target: TestSandbox,
    private readonly patchPath: string,
  ) {}

  static async open(target: TestSandbox, patch: string): Promise<CandidateTests> {
    const patchPath = `${target.ref.workspacePath}/removal.patch`;
    await target.sandbox.writeFile(target.ref, patchPath, patch);
    return new CandidateTests(target, patchPath);
  }

  async set(present: boolean): Promise<void> {
    if (present === this.present) return;
    await git(this.target, ["apply", "--binary", "--whitespace=nowarn", ...(present ? ["-R"] : []), "--", this.patchPath]);
    this.present = present;
  }
}

/** One source file with a fault in it, and the way back to its exact bytes. */
export class SourceFile {
  private constructor(
    private readonly target: TestSandbox,
    readonly path: string,
    readonly content: string,
  ) {}

  /** Null when the file does not read as text that Factoree can write back. */
  static async open(target: TestSandbox, path: string): Promise<SourceFile | null> {
    const file = await readFile(target, path);
    return file.kind === "text" ? new SourceFile(target, path, file.text) : null;
  }

  private async shell(script: string): Promise<void> {
    const { ref, sandbox } = this.target;
    const result = await sandbox.exec(ref, {
      file: "/bin/sh",
      args: ["-c", script, `${this.target.path}/${this.path}`, `${ref.workspacePath}/fault.original`, `${ref.workspacePath}/fault.changed`],
      cwd: "/",
      isolated: true,
    });
    if (result.exitCode === 0) return;
    if (!(await this.target.stillHeld())) throw new SandboxTakenError();
    throw new Error(`the source file ${this.path} did not change in the test review sandbox: ${this.target.redactor.redactText(result.stderr.trim()).slice(0, 300)}`);
  }

  /**
   * Runs `work` with `changed` as the content, then restores the file and compares it byte for byte.
   * The writes go into the file itself, so it keeps its mode, and its new time makes a build read it.
   */
  async with<T>(changed: string, work: () => Promise<T>): Promise<T> {
    await this.target.sandbox.writeFile(this.target.ref, `${this.target.ref.workspacePath}/fault.changed`, changed);
    await this.shell('cat -- "$0" > "$1" && cat -- "$2" > "$0"');
    let answer: T;
    try {
      answer = await work();
    } catch (error) {
      await this.shell('cat -- "$1" > "$0"').catch(() => undefined);
      throw error;
    }
    await this.shell('cat -- "$1" > "$0" && cmp -s -- "$0" "$1"');
    return answer;
  }
}
