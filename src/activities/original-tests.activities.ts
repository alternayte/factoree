import { Context } from "@temporalio/activity";
import type { RegistryMapping, RegistryMappingSource } from "~/domain/products/registry-mappings.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import type { Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";
import type { ServicesConfig, TestReportConfig, VerificationCommand } from "~/domain/runs/project-runtime-config.js";
import type { ValidationContractStore } from "~/domain/validation/validation-contract-store.js";
import type { Logger } from "~/telemetry/logger.js";
import type { Redactor } from "~/telemetry/redaction.js";
import { registerProjectSecrets } from "~/domain/products/redaction-loader.js";
import { attachRunnerEnvironment } from "~/domain/products/runner-credentials.js";
import { rewriteRegistrySources } from "~/domain/publishing/registry-rewrite.js";
import { TRUSTED_ENVIRONMENT, trustedGit } from "~/domain/publishing/trusted-git.js";
import { guardAgainstForbiddenMaterial } from "~/domain/runs/implementer-input.js";
import { timeStage, type RunStageStore } from "~/domain/runs/run-stage.js";
import { pauseServices, startServices } from "~/domain/runs/services.js";
import { runVerification, type VerificationCheckResult } from "~/domain/runs/verification.js";
import { DELETED_TESTS_REASON, missingTests, testPathsIn, type TestFileChange, type WeakenedTests } from "~/domain/validation/original-tests.js";
import { readTestFileChanges } from "~/domain/validation/read-test-file-changes.js";
import { parseTestReport, type TestReport } from "~/domain/validation/test-report.js";
import { testSecretsOf } from "./base-run.activities.js";

/** docs/specs/check-file-policy.md. What the original tests run needs. */
export interface OriginalTestsActivityDependencies {
  contracts: ValidationContractStore;
  sandbox: Sandbox;
  redactor: Redactor;
  secrets: SecretStore;
  /** docs/specs/registry-mapping.md. The registry mappings of each product. Absent means none. */
  registryMappings?: RegistryMappingSource | undefined;
  logger: Logger;
  stages?: RunStageStore | undefined;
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
  }
  for (const part of chunks(files.put)) {
    await run(`git checkout of the test files at ${from}`, trustedGit(dependencies.sandbox, ref, ["--literal-pathspecs", "-C", path, "checkout", "-f", from, "--", ...part]));
  }
};

/** Puts the base version of each changed test file back. The new path of a renamed file goes. */
const putOriginals = (dependencies: OriginalTestsActivityDependencies, ref: SandboxRef, target: OriginalTestsTarget, changes: readonly TestFileChange[]) =>
  putFiles(dependencies, ref, target.path, target.baseSha, {
    put: changes.map((change) => change.path),
    remove: changes.flatMap((change) => (change.renamedTo === undefined ? [] : [change.renamedTo])),
  });

/** Puts the version of the patch back, from the tree Factoree captured. */
const putPatch = (dependencies: OriginalTestsActivityDependencies, ref: SandboxRef, target: OriginalTestsTarget, changes: readonly TestFileChange[]) =>
  putFiles(dependencies, ref, target.path, target.treeSha, {
    put: changes.flatMap((change) => (change.change === "deleted" ? [] : [change.renamedTo ?? change.path])),
    remove: changes.flatMap((change) => (change.change === "deleted" || change.renamedTo !== undefined ? [change.path] : [])),
  });

const failureReason = (name: string, check: VerificationCheckResult): string =>
  check.timedOut
    ? `the original test files do not pass on this change: the verify command ${name} ran out of time`
    : `the original test files do not pass on this change: the verify command ${name} failed with exit code ${String(check.exitCode)}`;

export const createOriginalTestsActivities = (dependencies: OriginalTestsActivityDependencies) => {
  /** The marks of one target whose patch edits or deletes a test file. */
  const checkTarget = async (
    ref: SandboxRef,
    target: OriginalTestsTarget,
    changes: readonly TestFileChange[],
    context: { environment: Record<string, string>; mappings: readonly RegistryMapping[]; deadline: number; log: Record<string, unknown> },
  ): Promise<WeakenedTests[]> => {
    const named = (path: string): string => (target.repository === null ? path : `${target.repository}/${path}`);
    const files = changes.map((change) => named(change.path));
    const deleted = changes.filter((change) => change.change === "deleted").map((change) => named(change.path));
    const weakened: WeakenedTests[] = deleted.length === 0 ? [] : [{ files: deleted, reason: DELETED_TESTS_REASON, output: null }];

    const nameOf = (command: VerificationCommand): string =>
      target.repository !== null && command.name.startsWith(`${target.repository}: `) ? command.name.slice(target.repository.length + 2) : command.name;
    const testCommand = target.commands.find((command) => nameOf(command) === TEST_COMMAND);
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
      return check;
    };

    const report = target.testReport;
    const reportPath = report === null ? null : `${target.path}/${report.report}`;
    // A report left from an earlier command must not pass for this one.
    const dropReport = async (): Promise<void> => {
      if (reportPath !== null) await dependencies.sandbox.exec(ref, { file: "rm", args: ["-f", "--", reportPath] });
    };
    const readReport = async (): Promise<TestReport | null> => {
      if (reportPath === null) return null;
      const read = await dependencies.sandbox.exec(ref, { file: "cat", args: [reportPath] });
      return read.exitCode === 0 ? parseTestReport(read.stdout) : null;
    };
    const mapSources = () => rewriteRegistrySources(dependencies.sandbox, ref, target.path, context.mappings, "forward");

    await putOriginals(dependencies, ref, target, changes);
    await mapSources();
    await dropReport();
    for (const command of testCommand === undefined ? target.commands : [testCommand]) {
      const check = await run(command);
      if (!check.passed) {
        return [...weakened, { files, reason: failureReason(nameOf(command), check), output: check.log === null ? null : check.log.slice(-OUTPUT_LIMIT) }];
      }
    }

    // docs/specs/check-file-policy.md. The original files pass, so only a missing test can still weaken them.
    const reportCommand: VerificationCommand | undefined =
      report === null
        ? undefined
        : report.run === null
          ? testCommand
          : { name: "test report", run: report.run, workingDirectory: target.path, env: target.environment };
    if (report === null || reportCommand === undefined) return weakened;
    if (report.run !== null) {
      await dropReport();
      await run(reportCommand);
    }
    const original = await readReport();
    let patch: TestReport | null = null;
    if (original !== null) {
      await putPatch(dependencies, ref, target, changes);
      await mapSources();
      await dropReport();
      await run(reportCommand);
      patch = await readReport();
    }
    if (original === null || patch === null) {
      dependencies.logger.warn("a test report was not readable, so the original tests run compared no tests", {
        ...context.log,
        repository: target.repository,
        report: report.report,
        side: original === null ? "original" : "patch",
      });
      return weakened;
    }
    const missing = missingTests(original, patch, changes);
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
    const work: Array<{ target: OriginalTestsTarget; changes: TestFileChange[] }> = [];
    for (const target of input.targets) {
      const changes = await readTestFileChanges(dependencies, {
        ref,
        path: target.path,
        baseSha: target.baseSha,
        tree: target.treeSha,
        testPaths: target.repository === null ? testPaths : testPathsIn(testPaths, target.repository),
      });
      if (changes.length > 0) work.push({ target, changes });
    }
    if (work.length === 0) return { weakened: [] };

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
        for (const { target, changes } of work) {
          // DI-21.146. Each target of a change set runs with its own stack alone.
          if (target.services !== null) await startServices(dependencies.sandbox, ref, target.path, target.services);
          try {
            found.push(...(await checkTarget(ref, target, changes, { environment, mappings, deadline, log })));
          } finally {
            if (target.services !== null) await pauseServices(dependencies.sandbox, ref, target.path, target.services);
          }
        }
        return found;
      },
    );
    dependencies.logger.info("original tests run finished", { ...log, files: work.reduce((total, item) => total + item.changes.length, 0), weakened: weakened.length });
    return { weakened };
  };

  return {
    /**
     * docs/specs/check-file-policy.md. Runs the base version of each test file that the patch edits or
     * deletes against the new code, in the reviewer's check sprite of the attempt, after its session.
     * That sprite is no source of publication, and the reviewer guard has read its worktree already.
     * It runs the verify command named `test`, or every verify command when none has that name. With
     * `verify.testReport`, a second run with the files of the patch shows which tests are gone. A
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
