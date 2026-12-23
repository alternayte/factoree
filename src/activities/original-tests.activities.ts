import { Context } from "@temporalio/activity";
import type { RegistryMapping, RegistryMappingSource } from "~/domain/products/registry-mappings.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import type { Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";
import type { ServicesConfig, TestReportConfig, VerificationCommand } from "~/domain/runs/project-runtime-config.js";
import type { ValidationContractStore } from "~/domain/validation/validation-contract-store.js";
import type { Logger } from "~/telemetry/logger.js";
import type { Redactor } from "~/telemetry/redaction.js";
import type { RunEventRecorder } from "~/domain/diagnostics/run-event.js";
import { registerProjectSecrets } from "~/domain/products/redaction-loader.js";
import { attachRunnerEnvironment } from "~/domain/products/runner-credentials.js";
import { rewriteRegistrySources } from "~/domain/publishing/registry-rewrite.js";
import { TRUSTED_ENVIRONMENT, trustedGit } from "~/domain/publishing/trusted-git.js";
import { guardAgainstForbiddenMaterial } from "~/domain/runs/implementer-input.js";
import { readSandboxFile, tooLargeLine } from "~/domain/runs/read-sandbox-file.js";
import { timeStage, type RunStageStore } from "~/domain/runs/run-stage.js";
import { pauseServices, startServices } from "~/domain/runs/services.js";
import { readSandboxFault, readSandboxPeak, reportSandboxFault, type SandboxFaultSink } from "~/domain/runs/sandbox-fault.js";
import { runVerification, type VerificationCheckResult } from "~/domain/runs/verification.js";
import { DELETED_TESTS_REASON, missingTests, oldOutputsOf, REVIEWED_REMOVAL_REASON, stemOf, testPathsIn, type TestFileChanges, type TestRemovalLookup, type WeakenedTests } from "~/domain/validation/original-tests.js";
import { readTestFileChanges } from "~/domain/validation/read-test-file-changes.js";
import { parseTestReport, type TestReport } from "~/domain/validation/test-report.js";
import { testSecretsOf } from "./base-run.activities.js";

/** docs/specs/check-file-policy.md. What the original tests run needs. */
export interface OriginalTestsActivityDependencies {
  contracts: ValidationContractStore;
  testRemovals: TestRemovalLookup;
  sandbox: Sandbox;
  redactor: Redactor;
  secrets: SecretStore;
  /** docs/specs/registry-mapping.md. The registry mappings of each product. Absent means none. */
  registryMappings?: RegistryMappingSource | undefined;
  logger: Logger;
  stages?: RunStageStore | undefined;
  /** docs/specs/run-diagnostics.md. A sandbox fault writes a run event. */
  events?: RunEventRecorder | undefined;
  /** docs/specs/sandbox-memory-and-size.md. Starts the setup run after a sandbox fault. */
  onSandboxFault?: SandboxFaultSink | undefined;
}

/** One target of the check sprite, with what its own config says about its tests. */
export interface OriginalTestsTarget {
  /** The `owner/repo` name in a change set, or null for a run with one target. */
  repository: string | null;
  path: string;
  baseSha: string;
  /** The tree of the base plus the patch, as Factoree captured it before any project code ran. */
  treeSha: string;
  commands: VerificationCommand[];
  testReport: TestReportConfig | null;
  /** The environment of a command in the target. Empty for a run with one target. */
  environment: Record<string, string>;
  /** The stack to start for this target alone. Null for one target, whose stack runs already. */
  services: ServicesConfig | null;
}

export interface RunOriginalTestsInput {
  tenantId: string;
  runId: string;
  productId: string;
  spriteId: string;
  adapter: string;
  workspacePath: string;
  attempt: number;
  timeoutMs: number;
  targets: OriginalTestsTarget[];
}

export interface RunOriginalTestsOutput {
  /** Why the patch weakens test files. Empty when it weakens none. */
  weakened: WeakenedTests[];
}

/** The most characters of output one mark carries into the workflow history and the proof pack. */
const OUTPUT_LIMIT = 3_000;
const MISSING_TESTS_SHOWN = 30;
/** One git command takes this many paths at most, so a large change never passes the argument limit. */
const PATHS_PER_COMMAND = 200;

const TEST_COMMAND = "test";

const chunks = (paths: readonly string[]): string[][] => {
  const parts: string[][] = [];
  for (let index = 0; index < paths.length; index += PATHS_PER_COMMAND) parts.push(paths.slice(index, index + PATHS_PER_COMMAND));
  return parts;
};

/** Puts the named files at a commit or a tree into the worktree, and removes the others. */
const putFiles = async (
  dependencies: OriginalTestsActivityDependencies,
  ref: SandboxRef,
  path: string,
  from: string,
  files: { put: readonly string[]; remove: readonly string[] },
): Promise<void> => {
  const run = async (what: string, result: Promise<{ exitCode: number; stderr: string }>): Promise<void> => {
    const { exitCode, stderr } = await result;
    if (exitCode !== 0) throw new Error(`${what} failed with exit code ${String(exitCode)}: ${dependencies.redactor.redactText(stderr.trim())}`);
  };
  const removed = files.remove.filter((file) => !files.put.includes(file));
  for (const part of chunks(removed)) {
    await run("the removal of a test file", dependencies.sandbox.exec(ref, { file: "/bin/rm", args: ["-f", "--", ...part.map((file) => `${path}/${file}`)], env: TRUSTED_ENVIRONMENT, isolated: true }));
    // The index follows, or a verify command that reads git, such as `git diff --exit-code`, sees a deletion.
    await run("git rm of a test file", trustedGit(dependencies.sandbox, ref, ["--literal-pathspecs", "-C", path, "rm", "-q", "-f", "--cached", "--ignore-unmatch", "--", ...part]));
  }
  for (const part of chunks(files.put)) {
    await run(`git checkout of the test files at ${from}`, trustedGit(dependencies.sandbox, ref, ["--literal-pathspecs", "-C", path, "checkout", "-f", from, "--", ...part]));
  }
};

/**
 * Puts the base version of each changed test file back. The new path of a renamed file goes, and so
 * does each test file the patch adds: it can need a helper that has its base version now.
 */
const putOriginals = (dependencies: OriginalTestsActivityDependencies, ref: SandboxRef, target: OriginalTestsTarget, { changes, added }: TestFileChanges) =>
  putFiles(dependencies, ref, target.path, target.baseSha, {
    put: changes.map((change) => change.path),
    remove: [...changes.flatMap((change) => (change.renamedTo === undefined ? [] : [change.renamedTo])), ...added],
  });

/** Puts the version of the patch back, from the tree Factoree captured. */
const putPatch = (dependencies: OriginalTestsActivityDependencies, ref: SandboxRef, target: OriginalTestsTarget, { changes, added }: TestFileChanges) =>
  putFiles(dependencies, ref, target.path, target.treeSha, {
    put: [...changes.flatMap((change) => (change.change === "deleted" ? [] : [change.renamedTo ?? change.path])), ...added],
    remove: changes.flatMap((change) => (change.change === "deleted" || change.renamedTo !== undefined ? [change.path] : [])),
  });

/** Its time tells which files the original run wrote. It is in the git directory, so no command sees it as a change. */
const startMarker = (path: string): string => `${path}/.git/factoree-original-tests`;

/**
 * DI-21.569. Removes what the original run built from the old path of a renamed test file. A build
 * such as `tsc` keeps the output of a source that is gone, and it would still run the original tests.
 */
const dropOldOutputs = async (dependencies: OriginalTestsActivityDependencies, ref: SandboxRef, target: OriginalTestsTarget, { changes }: TestFileChanges): Promise<void> => {
  const renamed = changes.flatMap((change) => (change.renamedTo === undefined ? [] : [change.path]));
  if (renamed.length === 0) return;
  const read = async (what: string, result: Promise<{ exitCode: number; stdout: string; stderr: string }>): Promise<string[]> => {
    const { exitCode, stdout, stderr } = await result;
    if (exitCode !== 0) throw new Error(`${what} failed with exit code ${String(exitCode)}: ${dependencies.redactor.redactText(stderr.trim())}`);
    return stdout.split("\0").filter((path) => path !== "");
  };
  const tracked = await read("git ls-files", trustedGit(dependencies.sandbox, ref, ["-C", target.path, "ls-files", "-z"]));
  for (const part of chunks([...new Set(renamed.map(stemOf))])) {
    const names = part.flatMap((stem, index) => [...(index === 0 ? [] : ["-o"]), "-name", `${stem.replace(/[\\*?[\]]/g, "\\$&")}.*`]);
    const written = await read(
      "the search for old build output",
      dependencies.sandbox.exec(ref, {
        file: "find",
        args: [target.path, "-name", ".git", "-prune", "-o", "-type", "f", "-newer", startMarker(target.path), "(", ...names, ")", "-print0"],
        env: TRUSTED_ENVIRONMENT,
        isolated: true,
      }),
    );
    const old = oldOutputsOf(written.map((file) => file.slice(target.path.length + 1)), renamed, tracked);
    for (const files of chunks(old)) {
      await read("the removal of old build output", dependencies.sandbox.exec(ref, { file: "/bin/rm", args: ["-f", "--", ...files.map((file) => `${target.path}/${file}`)], env: TRUSTED_ENVIRONMENT, isolated: true }));
    }
  }
};

/** The exit codes of a command that a signal stopped: an abort, a kill, a segmentation fault and a stop. */
const SIGNAL_EXITS = new Set([134, 137, 139, 143]);

/** What the check of each target needs from the activity. */
interface CheckContext {
  input: RunOriginalTestsInput;
  environment: Record<string, string>;
  mappings: readonly RegistryMapping[];
  deadline: number;
  log: Record<string, unknown>;
}

/** The name of a file of the target in a mark. */
const nameIn = (target: OriginalTestsTarget, path: string): string => (target.repository === null ? path : `${target.repository}/${path}`);

export const createOriginalTestsActivities = (dependencies: OriginalTestsActivityDependencies) => {
  /** Why a command did not run to its end, so its result says nothing about a test. Null when it did. */
  const cutShort = async (ref: SandboxRef, context: CheckContext, repository: string | null, name: string, check: VerificationCheckResult): Promise<string | null> => {
    if (check.passed) return null;
    if (check.timedOut) return `${name} ran out of time`;
    const { fault } = await readSandboxFault(dependencies.sandbox, ref, { exitCode: check.exitCode, stoppedByFactoree: false, output: check.log ?? "" });
    if (fault !== null) {
      const { tenantId, productId, runId, attempt } = context.input;
      await reportSandboxFault({
        recorder: dependencies.events,
        sink: dependencies.onSandboxFault,
        tenantId,
        productId,
        repositoryFullName: repository,
        subject: { runId },
        stage: "REVIEWING",
        attempt,
        step: "original_tests",
        checkName: name,
        command: check.command,
        exitCode: check.exitCode,
        log: check.log,
        fault,
        peak: await readSandboxPeak(dependencies.sandbox, ref),
        idempotencyKey: `run:${runId}:original_tests:${String(attempt)}:${check.name}:event`,
      });
    }
    if (fault?.kind === "sandbox_out_of_memory") return `the kernel stopped ${name} out of memory: it killed ${fault.killed.join(", ")}`;
    if (fault?.kind === "sandbox_disk_full") return `${name} hit a full disk`;
    return SIGNAL_EXITS.has(check.exitCode) ? `${name} was stopped with exit code ${String(check.exitCode)}` : null;
  };

  /** The marks of one target whose patch edits or deletes a test file. */
  const checkTarget = async (
    ref: SandboxRef,
    target: OriginalTestsTarget,
    testFiles: TestFileChanges,
    context: CheckContext,
  ): Promise<WeakenedTests[]> => {
    const { changes } = testFiles;
    const files = changes.map((change) => nameIn(target, change.path));
    const deleted = changes.filter((change) => change.change === "deleted").map((change) => nameIn(target, change.path));
    const weakened: WeakenedTests[] = deleted.length === 0 ? [] : [{ files: deleted, reason: DELETED_TESTS_REASON, output: null }];
    const mark = (reason: string, check: VerificationCheckResult | null): WeakenedTests => ({ files, reason, output: check?.log == null ? null : check.log.slice(-OUTPUT_LIMIT) });

    const nameOf = (command: VerificationCommand): string =>
      target.repository !== null && command.name.startsWith(`${target.repository}: `) ? command.name.slice(target.repository.length + 2) : command.name;
    const testIndex = target.commands.findIndex((command) => nameOf(command) === TEST_COMMAND);
    const testCommand = target.commands[testIndex];
    // DI-21.569. A test can need the output of a command before it, such as a build.
    const before = target.commands.slice(0, Math.max(0, testIndex));
    const run = async (command: VerificationCommand): Promise<VerificationCheckResult> => {
      // The run stopped it, for example after a failed user validation. The next step has no use.
      if (Context.current().cancellationSignal.aborted) throw new Error("the original tests run was cancelled");
      const outcome = await runVerification({
        sandbox: dependencies.sandbox,
        ref,
        workingDirectory: target.path,
        commands: [command],
        environment: context.environment,
        timeoutMs: Math.max(1, context.deadline - Date.now()),
        redactor: dependencies.redactor,
      });
      const check = outcome.checks[0];
      if (check === undefined) throw new Error(`the verify command ${command.name} gave no result`);
      // The sandbox call itself failed, so no command ran. The activity retry runs it again.
      if (check.exitCode === -1 && !check.timedOut) throw new Error(`the sandbox did not run the verify command ${command.name}: ${check.log?.trim() ?? "no cause was given"}`);
      return check;
    };

    const report = target.testReport;
    const reportPath = report === null ? null : `${target.path}/${report.report}`;
    // A report left from an earlier command must not pass for this one.
    const dropReport = async (): Promise<void> => {
      if (reportPath !== null) await dependencies.sandbox.exec(ref, { file: "rm", args: ["-f", "--", reportPath] });
    };
    const readReport = async (): Promise<{ report: TestReport | null; problem: string }> => {
      const unreadable = "left no report that Factoree can read";
      if (reportPath === null || report === null) return { report: null, problem: unreadable };
      const file = await readSandboxFile(dependencies.sandbox, ref, reportPath);
      if (file.kind === "too_large") return { report: null, problem: `left a report that Factoree does not read: ${tooLargeLine(report.report, file.bytes)}` };
      return { report: file.kind === "text" ? parseTestReport(file.text) : null, problem: unreadable };
    };
    const mapSources = () => rewriteRegistrySources(dependencies.sandbox, ref, target.path, context.mappings, "forward");
    const reportCommand: VerificationCommand | undefined =
      report === null
        ? undefined
        : report.run === null
          ? testCommand
          : { name: "test report", run: report.run, workingDirectory: target.path, env: target.environment };
    const reportName = report?.run === null ? `the verify command ${TEST_COMMAND}` : "the test report command";

    /** The mark of the original files, or null when they pass, with their report when there is one. */
    const runOriginals = async (): Promise<{ mark: WeakenedTests | null; report: TestReport | null }> => {
      await putOriginals(dependencies, ref, target, testFiles);
      await mapSources();
      const { exitCode } = await dependencies.sandbox.exec(ref, { file: "touch", args: [startMarker(target.path)], env: TRUSTED_ENVIRONMENT, isolated: true });
      if (exitCode !== 0) throw new Error(`the start of the original tests run was not recorded: exit code ${String(exitCode)}`);
      for (const command of testCommand === undefined ? target.commands : [...before, testCommand]) {
        await dropReport();
        const check = await run(command);
        if (check.passed) continue;
        const name = `the verify command ${nameOf(command)}`;
        const cut = await cutShort(ref, context, target.repository, name, check);
        const reason =
          cut === null
            ? `the original test files do not pass on this change: ${name} failed with exit code ${String(check.exitCode)}`
            : `the original test files did not run to the end on this change: ${cut}`;
        return { mark: mark(reason, check), report: null };
      }
      // docs/specs/check-file-policy.md. The original files pass, so only a missing test can still weaken them.
      if (report === null || reportCommand === undefined) return { mark: null, report: null };
      if (report.run !== null) {
        await dropReport();
        const check = await run(reportCommand);
        const cut = await cutShort(ref, context, target.repository, reportName, check);
        if (cut !== null) return { mark: mark(`the original test files did not run to the end on this change: ${cut}`, check), report: null };
      }
      const { report: original, problem } = await readReport();
      if (original === null) {
        dependencies.logger.warn("a test report was not readable, so the original tests run compared no tests", {
          ...context.log,
          repository: target.repository,
          report: report.report,
          reason: problem,
        });
      }
      return { mark: null, report: original };
    };

    const { mark: originalMark, report: original } = await runOriginals();
    try {
      // The next target of a change set can read this checkout, so the patch comes back in each case.
      await putPatch(dependencies, ref, target, testFiles);
      await mapSources();
    } catch (error) {
      if (originalMark === null) throw error;
      dependencies.logger.warn("the test files of the patch were not put back", { ...context.log, repository: target.repository, error: String(error) });
    }
    if (originalMark !== null) return [...weakened, originalMark];
    if (original === null || reportCommand === undefined) return weakened;

    // DI-21.569. The output of these commands still holds the original tests, so it is built again.
    if (before.length > 0) await dropOldOutputs(dependencies, ref, target, testFiles);
    for (const command of before) {
      const check = await run(command);
      if (check.passed) continue;
      const name = `the verify command ${nameOf(command)}`;
      const cut = await cutShort(ref, context, target.repository, name, check);
      return [
        ...weakened,
        mark(`Factoree could not compare the tests of this change with the original ones: ${cut ?? `${name} failed with exit code ${String(check.exitCode)}`}`, check),
      ];
    }
    await dropReport();
    const check = await run(reportCommand);
    const cut = await cutShort(ref, context, target.repository, reportName, check);
    const { report: patch, problem } = cut === null ? await readReport() : { report: null, problem: "" };
    if (patch === null) {
      return [...weakened, mark(`Factoree could not compare the tests of this change with the original ones: ${cut ?? `${reportName} ${problem}`}`, check)];
    }
    const missing = missingTests(original, patch, testFiles);
    if (missing.length === 0) return weakened;
    const more = missing.length - MISSING_TESTS_SHOWN;
    return [
      ...weakened,
      {
        files,
        reason: `${String(missing.length)} ${missing.length === 1 ? "test that runs" : "tests that run"} from the original test files ${missing.length === 1 ? "does" : "do"} not run in this change`,
        output: dependencies.redactor
          .redactText([...missing.slice(0, MISSING_TESTS_SHOWN), ...(more > 0 ? [`and ${String(more)} more`] : [])].join("\n"))
          .slice(0, OUTPUT_LIMIT),
      },
    ];
  };

  const runTests = async (input: RunOriginalTestsInput): Promise<RunOriginalTestsOutput> => {
    await registerProjectSecrets(dependencies.redactor, dependencies.secrets, input.tenantId, input.productId, dependencies.logger);
    const deadline = Date.now() + input.timeoutMs;
    const ref: SandboxRef = { id: input.spriteId, adapter: input.adapter, workspacePath: input.workspacePath };
    const contract = await dependencies.contracts.findByRun(input.tenantId, input.runId);
    const testPaths = (contract?.assertions ?? []).flatMap((assertion) => (assertion.testPath === undefined ? [] : [assertion.testPath]));
    const work: Array<{ target: OriginalTestsTarget; testFiles: TestFileChanges }> = [];
    for (const target of input.targets) {
      const testFiles = await readTestFileChanges(dependencies, {
        ref,
        path: target.path,
        baseSha: target.baseSha,
        tree: target.treeSha,
        testPaths: target.repository === null ? testPaths : testPathsIn(testPaths, target.repository),
      });
      if (testFiles.changes.length > 0) work.push({ target, testFiles });
    }
    if (work.length === 0) return { weakened: [] };
    // DI-21.568. Read before the tests run, so a failed read costs no test time on the retry.
    const removal = await dependencies.testRemovals.isTestRemoval(input.tenantId, input.runId);

    const mappings = (await dependencies.registryMappings?.forRun(input.tenantId, input.productId, input.runId)) ?? [];
    await attachRunnerEnvironment(dependencies.sandbox, ref, dependencies.secrets, input.tenantId, input.productId, mappings);
    const environment = await testSecretsOf(dependencies.secrets, input.tenantId, input.productId);
    guardAgainstForbiddenMaterial(environment);
    const log = { tenant_id: input.tenantId, run_id: input.runId, attempt: input.attempt, step: "original_tests" };

    const weakened = await timeStage(
      dependencies.stages,
      dependencies.logger,
      { tenantId: input.tenantId, runId: input.runId, stage: "original_tests", attempt: input.attempt, sandboxId: input.spriteId },
      async () => {
        const found: WeakenedTests[] = [];
        for (const { target, testFiles } of work) {
          // DI-21.146. Each target of a change set runs with its own stack alone.
          if (target.services !== null) await startServices(dependencies.sandbox, ref, target.path, target.services);
          try {
            const marks = await checkTarget(ref, target, testFiles, { input, environment, mappings, deadline, log });
            found.push(...marks);
            // A removal takes tests away on purpose, and without `verify.testReport` no comparison shows it.
            const marked = new Set(marks.flatMap((item) => item.files));
            const unmarked = testFiles.changes.map((change) => nameIn(target, change.path)).filter((file) => !marked.has(file));
            if (removal && unmarked.length > 0) found.push({ files: unmarked, reason: REVIEWED_REMOVAL_REASON, output: null });
          } finally {
            if (target.services !== null) await pauseServices(dependencies.sandbox, ref, target.path, target.services);
          }
        }
        return found;
      },
    );
    dependencies.logger.info("original tests run finished", { ...log, files: work.reduce((total, item) => total + item.testFiles.changes.length, 0), weakened: weakened.length });
    return { weakened };
  };

  return {
    /**
     * docs/specs/check-file-policy.md. Runs the base version of each test file that the patch edits or
     * deletes against the new code, in the reviewer's check sprite of the attempt, after its session.
     * That sprite is no source of publication, and the reviewer guard has read its worktree already.
     * It runs the verify commands up to the one named `test`, or every verify command when none has
     * that name. With `verify.testReport`, a second run with the files of the patch shows which tests are gone. In a
     * run of a removal that a test review found, each edited or deleted test file gets a mark (DI-21.568). A
     * patch that edits and deletes no test file of the base runs nothing and writes no stage row.
     */
    async runOriginalTests(input: RunOriginalTestsInput): Promise<RunOriginalTestsOutput> {
      try {
        return await runTests(input);
      } catch (error) {
        // SDD section 58. A start of the services can put project output in an error, and the message
        // goes to the workflow history and the proof pack.
        if (error instanceof Error) {
          error.message = dependencies.redactor.redactText(error.message);
          if (error.stack !== undefined) error.stack = dependencies.redactor.redactText(error.stack);
        }
        throw error;
      }
    },
  };
};

export type OriginalTestsActivities = ReturnType<typeof createOriginalTestsActivities>;
