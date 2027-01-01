import { Context } from "@temporalio/activity";
import type { RegistryMappingSource } from "~/domain/products/registry-mappings.js";
import type { Logger } from "~/telemetry/logger.js";
import type { Redactor } from "~/telemetry/redaction.js";
import type { Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import { registerProjectSecrets } from "~/domain/products/redaction-loader.js";
import type { AccountConfig, PreviewConfig, ProbeConfig, ServicesConfig } from "~/domain/runs/project-runtime-config.js";
import type { BrowserLimits } from "~/domain/validation/browser-limits.js";
import type { BrowserDriver } from "~/domain/validation/browser-driver.js";
import type { HttpValidationFetch } from "~/domain/validation/http-validation.js";
import { startPreview, stopPreview, PreviewStartError, type PreviewHandle, type ReadinessProbe } from "~/domain/runs/preview.js";
import { runUserValidation } from "~/domain/validation/user-validator.js";
import { SandboxFaultError } from "~/domain/runs/sandbox-fault.js";
import { readSandboxFile, tooLargeLine } from "~/domain/runs/read-sandbox-file.js";
import { runVerification } from "~/domain/runs/verification.js";
import { restoreTree, stagedTreeOf, withFilesAtHead } from "~/domain/publishing/worktree-files.js";
import type { ValidationContract, ValidationAssertion } from "~/domain/validation/validation-contract.js";
import type { ValidationContractStore, ValidationPlanStore, StoredValidationContract } from "~/domain/validation/validation-contract-store.js";
import {
  checkNotProvenRewrite,
  planKindForMethod,
  type ValidationPlan,
  type ValidationPlanEntry,
} from "~/domain/validation/validation-plan.js";
import {
  baseOutcomeOf,
  BASE_OUTCOME_WORDS,
  BUILD_COMMAND_NAME,
  otherTestFiles,
  readsBaseTestFiles,
  runsWithoutTestFiles,
  type BaseOutcome,
  type BaseOutcomeRecord,
  type BaseOutcomeStore,
} from "~/domain/validation/base-run.js";
import type { AssertionOutcome, AssertionResult } from "~/domain/validation/validation-result.js";
import { recordStage, type RunStageStore } from "~/domain/runs/run-stage.js";
import { recordRunEvent, type RunEventRecorder } from "~/domain/diagnostics/run-event.js";
import type { EvidencePersistence } from "~/activities/evidence.activities.js";
import type { AgentExecutionRepository } from "~/domain/runs/agent-execution.js";
import { agentSessionKey, type AgentSessionStore } from "~/domain/runs/agent-session.js";
import { UnknownAgentRunnerError, type AgentRunnerRegistry, type AgentRunResult, type AgentRunner } from "~/domain/runs/agent-runner.js";
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";
import { buildActionPolicy } from "~/domain/policy/action-policy.js";
import { attachRunnerEnvironment } from "~/domain/products/runner-credentials.js";
import { buildNotProvenRound, buildUserValidatorInput } from "~/domain/validation/user-validator-input.js";
import type { EgressFacts } from "~/domain/runs/egress.js";
import { hangOf, providerUnreachableOf, recordAgentSession } from "./agent-session-recording.js";
import { runAgentActivity, sessionDeadlineOf } from "./agent-session-steps.js";
import type { RunRepository } from "~/domain/runs/run-repository.js";
import { repositorySlugOfUrl } from "~/domain/products/repository-url.js";
import { addedLinesOfPatch, coverageLine, parseCoverageReport, summarizeCoverage, type CoverageSummary } from "~/domain/validation/coverage.js";
import type { CoverageConfig } from "~/domain/runs/project-runtime-config.js";

/** docs/specs/proof-without-a-page.md. What the base run, the Not proven round and the coverage step need. */
export interface BaseRunActivityDependencies {
  /** docs/specs/registry-mapping.md. The registry mappings of each product. Absent means none. */
  registryMappings?: RegistryMappingSource | undefined;
  contracts: ValidationContractStore;
  plans: ValidationPlanStore;
  baseOutcomes: BaseOutcomeStore;
  runs: RunRepository;
  sandbox: Sandbox;
  browser: BrowserDriver;
  fetchImpl: HttpValidationFetch;
  probe: ReadinessProbe;
  redactor: Redactor;
  secrets: SecretStore;
  logger: Logger;
  stages?: RunStageStore | undefined;
  events?: RunEventRecorder | undefined;
  runners: AgentRunnerRegistry;
  executions: AgentExecutionRepository;
  sessions: AgentSessionStore;
  evidencePersistence: EvidencePersistence;
}

/** The sandbox a step of the base run reads, with what its config says. */
export interface BaseSprite {
  spriteId: string;
  adapter: string;
  workspacePath: string;
  primaryPath: string;
  preview: PreviewConfig | null;
  accounts: AccountConfig[];
  browserLimits?: BrowserLimits;
  services?: ServicesConfig | null;
  verifyCommands: Array<{ name: string; run: string }>;
}

/** The base outcome of one check, as the workflow reads it. */
export interface BaseCheckResult {
  assertionId: string;
  outcome: BaseOutcome;
  reason: string;
  buildNotChecked: boolean;
}

export interface RunBaseChecksInput {
  tenantId: string;
  runId: string;
  productId: string;
  sprite: BaseSprite;
  /** The probes of the check sprite's config: one measuring tool reads both sides. */
  probes: ProbeConfig[];
  /** The attempt whose passing plan runs. */
  attempt: number;
  /** 1 for the base run, 2 for the base sprite of the Not proven round. */
  round: number;
  timeoutMs: number;
  /** The files of the patch that the base sprite holds. Absent in an older history. */
  testFiles?: string[];
  /** DI-21.696. True when the patch changes only the files in `testFiles`. Absent in an older history. */
  patchHasOnlyTestFiles?: boolean;
  /** Round 2: the rewritten entries, with their result on the change. Round 1 reads the stored passing plan. */
  rewritten?: Array<{ entry: ValidationPlanEntry; change: { result: AssertionResult; reason: string } }>;
}

export interface RunBaseChecksOutput {
  /** False when the base sprite could not run the plan: each check then reads `base did not run`. */
  ran: boolean;
  reason: string | null;
  results: BaseCheckResult[];
}

const refOf = (sprite: { spriteId: string; adapter: string; workspacePath: string }): SandboxRef => ({
  id: sprite.spriteId,
  adapter: sprite.adapter,
  workspacePath: sprite.workspacePath,
});

const frozenOf = (stored: StoredValidationContract, assertions: ValidationAssertion[]): ValidationContract => ({
  version: 1,
  runId: stored.runId,
  workItem: stored.workItem,
  goal: stored.goal,
  assertions,
});

/** The Project test secrets marked for injection, as a check sprite's checks receive them. SDD section 30. */
export const testSecretsOf = async (secrets: SecretStore, tenantId: string, productId: string): Promise<Record<string, string>> => {
  const environment: Record<string, string> = {};
  for (const descriptor of await secrets.list(tenantId, productId)) {
    if (descriptor.kind !== "test" || !descriptor.injectIntoImplementer) continue;
    const value = await secrets.get(tenantId, productId, descriptor.name);
    if (value !== null) environment[descriptor.name] = value;
  }
  return environment;
};

/** True when an entry needs the running app: an http or a browser entry, or a probe, whose state the app writes (DI-21.736). */
const entryNeedsPreview = (entry: ValidationPlanEntry): boolean => entry.kind !== "command";

/** The redacted base evidence of one outcome: its result, its reason and the metadata of each artefact. */
const evidenceOf = (outcome: AssertionOutcome): Record<string, unknown> => ({
  result: outcome.result,
  reason: outcome.reason,
  artifacts: outcome.artifacts.map((artifact) => ({ kind: artifact.kind, source: artifact.source, metadata: artifact.metadata })),
});

/** A base check result as the workflow reads it, without its stored evidence. */
const withoutEvidence = (result: BaseCheckResult & { evidence: Record<string, unknown> }): BaseCheckResult => ({
  assertionId: result.assertionId,
  outcome: result.outcome,
  reason: result.reason,
  buildNotChecked: result.buildNotChecked,
});

/** The most changed files that the message of a rejected round names. */
const CHANGED_FILES_SHOWN = 10;

const isPlan = (value: unknown): value is ValidationPlan =>
  typeof value === "object" && value !== null && Array.isArray((value as { entries?: unknown }).entries);

export const createBaseRunActivities = (dependencies: BaseRunActivityDependencies) => {
  /** The stored passing plan of the run, or null when no pass of it passed. */
  const passingPlanOf = async (tenantId: string, runId: string): Promise<ValidationPlan | null> => {
    const stored = await dependencies.plans.passingPlan(tenantId, runId);
    return isPlan(stored) ? stored : null;
  };

  return {
    /**
     * docs/specs/proof-without-a-page.md. Runs the validation plan of the last passed attempt, as
     * stored, in the base sprite, with no agent and no model call. The preview starts first: one
     * that does not start gives `base did not run` for every check, so a broken base never looks
     * like a failing check. The repository's `build` command runs before the checks, as it does in the
     * check sprite: a check can need its output, and it tells a compile error from a failed assertion.
     * Each result is stored once.
     */
    async runBaseChecks(input: RunBaseChecksInput): Promise<RunBaseChecksOutput> {
      await registerProjectSecrets(dependencies.redactor, dependencies.secrets, input.tenantId, input.productId, dependencies.logger);
      const stored = await dependencies.contracts.findByRun(input.tenantId, input.runId);
      if (stored === null) throw new Error(`No frozen Validation Contract exists for run "${input.runId}".`);
      const plan: ValidationPlan | null =
        input.rewritten === undefined
          ? await passingPlanOf(input.tenantId, input.runId)
          : { version: 1, entries: input.rewritten.map((item) => item.entry) };
      const rowIds = new Map(stored.assertions.map((assertion) => [assertion.id, assertion.rowId]));
      const changeOf = new Map((input.rewritten ?? []).map((item) => [item.entry.assertionId, item.change]));
      const save = async (results: Array<BaseCheckResult & { evidence: Record<string, unknown> }>): Promise<void> => {
        const rows: BaseOutcomeRecord[] = results.flatMap((result) => {
          const validationAssertionId = rowIds.get(result.assertionId);
          if (validationAssertionId === undefined) return [];
          const change = changeOf.get(result.assertionId);
          return [
            {
              assertionKey: result.assertionId,
              validationAssertionId,
              attempt: input.attempt,
              round: input.round,
              outcome: result.outcome,
              buildNotChecked: result.buildNotChecked,
              reason: result.reason,
              evidence: change === undefined ? result.evidence : { ...result.evidence, change },
            },
          ];
        });
        await dependencies.baseOutcomes.save(input.tenantId, input.runId, rows);
      };
      if (plan === null || plan.entries.length === 0) {
        return { ran: false, reason: "the run holds no passing Validation Plan", results: [] };
      }
      const ids = new Set(plan.entries.map((entry) => entry.assertionId));
      const assertions = stored.assertions.filter((assertion) => ids.has(assertion.id) && planKindForMethod(assertion.method) !== null);
      const didNotRun = async (reason: string): Promise<RunBaseChecksOutput> => {
        const results = assertions.map((assertion) => ({
          assertionId: assertion.id,
          outcome: "base_did_not_run" as const,
          reason,
          buildNotChecked: false,
          evidence: { reason },
        }));
        await save(results);
        return { ran: false, reason, results: results.map(withoutEvidence) };
      };

      const ref = refOf(input.sprite);
      const environment = await testSecretsOf(dependencies.secrets, input.tenantId, input.productId);
      const context = Context.current();
      const build = input.sprite.verifyCommands.find((command) => command.name === BUILD_COMMAND_NAME);
      const runBuild = async () =>
        build === undefined
          ? undefined
          : (
              await runVerification({
                sandbox: dependencies.sandbox,
                ref,
                workingDirectory: input.sprite.primaryPath,
                commands: [{ name: build.name, run: build.run }],
                environment,
                timeoutMs: input.timeoutMs,
                redactor: dependencies.redactor,
              })
            ).checks[0];
      let handle: PreviewHandle | null = null;
      try {
        const preview = input.sprite.preview;
        // DI-21.729. A check such as `dotnet test --no-build` runs what the build wrote.
        let built: Awaited<ReturnType<typeof runBuild>>;
        try {
          built = await runBuild();
        } catch (error) {
          if (!(error instanceof SandboxFaultError)) throw error;
          return await didNotRun(`the base sprite stopped on a sandbox fault: ${dependencies.redactor.redactText(error.message)}`);
        }
        if (plan.entries.some(entryNeedsPreview) && preview !== null && preview.enabled) {
          try {
            handle = await startPreview({
              sandbox: dependencies.sandbox,
              ref,
              workingDirectory: input.sprite.primaryPath,
              preview,
              environment,
              probe: dependencies.probe,
              redactor: dependencies.redactor,
            });
          } catch (error) {
            if (!(error instanceof PreviewStartError)) throw error;
            return await didNotRun(`the preview of the base sprite did not start: ${dependencies.redactor.redactText(error.message)}`);
          }
        }
        const validate = (checked: ValidationAssertion[]) =>
          runUserValidation(
            {
              sandbox: dependencies.sandbox,
              browser: dependencies.browser,
              fetchImpl: dependencies.fetchImpl,
              probe: dependencies.probe,
              redactor: dependencies.redactor,
              logger: dependencies.logger,
            },
            {
              runId: input.runId,
              tenantId: input.tenantId,
              ref,
              primaryPath: input.sprite.primaryPath,
              contract: frozenOf(stored, checked),
              preview,
              planText: JSON.stringify({ ...plan, entries: plan.entries.filter((entry) => checked.some((assertion) => assertion.id === entry.assertionId)) }),
              environment,
              timeoutMs: input.timeoutMs,
              ...(handle === null ? {} : { sharedPreview: handle }),
              accounts: input.sprite.accounts,
              ...(input.sprite.browserLimits === undefined ? {} : { browserLimits: input.sprite.browserLimits }),
              signal: context.cancellationSignal,
              probes: input.probes,
            },
          );
        let outcome;
        try {
          outcome = await validate(assertions);
        } catch (error) {
          // A sandbox fault in the base sprite proves nothing about either side.
          if (!(error instanceof SandboxFaultError)) throw error;
          return await didNotRun(`the base sprite stopped on a sandbox fault: ${dependencies.redactor.redactText(error.message)}`);
        }
        const failedTests = outcome.outcomes.some((result) => result.result === "FAIL" && result.method === "test");
        const buildFailed = built === undefined ? null : !built.passed;
        const buildEvidence = !failedTests || built === undefined ? null : { command: built.command, exitCode: built.exitCode, log: built.log };
        // DI-21.345. A test check whose frozen test file is not in the base sprite proves nothing there.
        const absentTests = new Set<string>();
        for (const assertion of assertions) {
          // DI-21.615. Factoree writes a frozen test file itself, so the patch need not hold it.
          if (assertion.method !== "test" || assertion.testPath === undefined || assertion.check !== undefined) continue;
          const present = await dependencies.sandbox.exec(ref, { file: "test", args: ["-e", `${input.sprite.primaryPath}/${assertion.testPath}`] });
          if (present.exitCode !== 0) absentTests.add(assertion.id);
        }
        // DI-21.693. The new test files stop the build of the old code, so a check that must pass there
        // shows only that. It runs again without them.
        const testFiles = input.testFiles ?? [];
        const failedIds = new Set(outcome.outcomes.filter((result) => result.result === "FAIL").map((result) => result.assertionId));
        const rerun = assertions.filter((assertion) => failedIds.has(assertion.id) && !absentTests.has(assertion.id) && runsWithoutTestFiles(assertion, testFiles));
        // DI-21.696. A patch of test files only makes the base sprite equal to the change, so a command
        // that must fail on base reads the base version of those files.
        const passedIds = new Set(outcome.outcomes.filter((result) => result.result === "PASS").map((result) => result.assertionId));
        const reread = input.patchHasOnlyTestFiles === true ? assertions.filter((assertion) => passedIds.has(assertion.id) && readsBaseTestFiles(assertion)) : [];
        const aside = [...(buildFailed === true ? rerun : []), ...reread];
        const alone = new Map<string, { outcome: AssertionOutcome; setAside: string[] }>();
        const runWithout = async (files: string[], checks: ValidationAssertion[]): Promise<void> => {
          if (files.length === 0 || checks.length === 0) return;
          const registryMappings = await dependencies.registryMappings?.forRun(input.tenantId, input.productId, input.runId);
          const worktree = { ref, path: input.sprite.primaryPath };
          try {
            await withFilesAtHead({ sandbox: dependencies.sandbox, redactor: dependencies.redactor, registryMappings }, worktree, files, async () => {
              const present: ValidationAssertion[] = [];
              for (const assertion of checks) {
                if (assertion.testPath === undefined) {
                  present.push(assertion);
                  continue;
                }
                const read = await dependencies.sandbox.exec(ref, { file: "test", args: ["-e", `${input.sprite.primaryPath}/${assertion.testPath}`] });
                if (read.exitCode === 0) present.push(assertion);
              }
              if (present.length === 0) return;
              // The build output still holds the test files of the change, or nothing.
              await runBuild();
              for (const result of (await validate(present)).outcomes) alone.set(result.assertionId, { outcome: result, setAside: files });
            });
          } catch (error) {
            // A sandbox fault here proves nothing about the check, so its first result stands.
            if (!(error instanceof SandboxFaultError)) throw error;
          }
        };
        await runWithout(testFiles, aside);
        // DI-21.731. Another test file of the patch can fail the command of a check that must fail on
        // base. The check runs again with its own test file only, and a pass there is no proof.
        for (const assertion of assertions) {
          if (failedIds.has(assertion.id) && !absentTests.has(assertion.id)) await runWithout(otherTestFiles(assertion, testFiles), [assertion]);
        }
        const results = outcome.outcomes.map((first) => {
          const second = alone.get(first.assertionId);
          const again = second?.outcome;
          const ownFileOnly = second !== undefined && second.setAside.length < testFiles.length;
          // A check that failed there counts only with a pass, and a check that passed only with a fail.
          const result = again !== undefined && again.result === (first.result === "PASS" ? "FAIL" : "PASS") ? again : first;
          const absent = absentTests.has(result.assertionId);
          const kind = baseOutcomeOf(result.result, result.method, result.method === "test" ? buildFailed : null, !absent);
          const buildNotChecked = kind === "fails_on_base" && result.method === "test" && build === undefined;
          const reason = absent
            ? `The test path ${assertions.find((assertion) => assertion.id === result.assertionId)?.testPath ?? ""} is not in the base sprite, so the check cannot show on base that it depends on the change.`
            : kind === "did_not_build_on_base"
              ? `${result.reason} The verify command "${BUILD_COMMAND_NAME}" also failed on base, so the test did not build there.${again === undefined || ownFileOnly ? "" : ` It also did not pass there without the test files of the change: ${again.reason}`}`
              : kind === "base_did_not_run"
                ? `The check gave no result on base: ${result.reason}`
                : buildNotChecked
                  ? `${result.reason} The repository has no verify command named "${BUILD_COMMAND_NAME}", so the build was not checked.`
                  : result !== again
                    ? result.reason
                    : ownFileOnly
                      ? `The check failed on base only because of other test files of the change (${second.setAside.join(", ")}), so Factoree ran it again there with its own test file only. ${result.reason}`
                    : first.result === "PASS"
                      ? `The change changes only test files, so Factoree ran the check again on base with the base version of them. ${result.reason}`
                      : `The old code does not build with the test files of the change, so Factoree ran the check again on base without them. ${result.reason}`;
          return {
            assertionId: result.assertionId,
            outcome: kind,
            reason,
            buildNotChecked,
            evidence: {
              ...evidenceOf(result),
              ...(result.method === "test" && buildEvidence !== null ? { build: buildEvidence } : {}),
              ...(second === undefined || again === undefined ? {} : { setAside: second.setAside, ...(result === again ? { withTestFiles: evidenceOf(first) } : { withoutTestFiles: evidenceOf(again) }) }),
            },
          };
        });
        await save(results);
        // docs/specs/clear-visual-evidence.md. The pictures of the old version, for the before and after pair.
        for (const result of outcome.outcomes) {
          const validationAssertionId = rowIds.get(result.assertionId);
          if (validationAssertionId === undefined) continue;
          await dependencies.evidencePersistence.persistBasePictures({
            tenantId: input.tenantId,
            runId: input.runId,
            validationAssertionId,
            assertionId: result.assertionId,
            artifacts: result.artifacts,
            attempt: input.attempt,
            round: input.round,
          });
        }
        dependencies.logger.info("base checks finished", {
          tenant_id: input.tenantId,
          run_id: input.runId,
          attempt: input.attempt,
          round: input.round,
          outcomes: results.map((result) => `${result.assertionId}:${result.outcome}`).join(","),
          step: "base_run",
        });
        return { ran: true, reason: null, results: results.map(withoutEvidence) };
      } finally {
        if (handle !== null) await stopPreview(dependencies.sandbox, ref, handle).catch(() => undefined);
      }
    },

    /**
     * docs/specs/proof-without-a-page.md. Records the base run: its `base_run` stage row, its run
     * event, and, when the base sprite never ran the plan (its preparation failed, or the run
     * deadline stopped it), `base did not run` for each check. A retry writes nothing twice.
     */
    async recordBaseRun(input: {
      tenantId: string;
      runId: string;
      attempt: number;
      round: number;
      startedAt: string;
      endedAt: string;
      sandboxId: string | null;
      /** Null when the base checks ran and stored their own results. */
      didNotRun: { reason: string; assertionIds: string[] | null } | null;
    }): Promise<BaseCheckResult[]> {
      let results: BaseCheckResult[] = [];
      if (input.didNotRun !== null) {
        const reason = dependencies.redactor.redactText(input.didNotRun.reason);
        const stored = await dependencies.contracts.findByRun(input.tenantId, input.runId);
        const plan = input.didNotRun.assertionIds === null ? await passingPlanOf(input.tenantId, input.runId) : null;
        const ids = new Set(input.didNotRun.assertionIds ?? (plan?.entries ?? []).map((entry) => entry.assertionId));
        const assertions = (stored?.assertions ?? []).filter((assertion) => ids.has(assertion.id) && planKindForMethod(assertion.method) !== null);
        results = assertions.map((assertion) => ({ assertionId: assertion.id, outcome: "base_did_not_run", reason, buildNotChecked: false }));
        await dependencies.baseOutcomes.save(
          input.tenantId,
          input.runId,
          assertions.map((assertion) => ({
            assertionKey: assertion.id,
            validationAssertionId: assertion.rowId,
            attempt: input.attempt,
            round: input.round,
            outcome: "base_did_not_run",
            buildNotChecked: false,
            reason,
            evidence: { reason },
          })),
        );
      }
      await recordStage(dependencies.stages, dependencies.logger, {
        tenantId: input.tenantId,
        runId: input.runId,
        stage: "base_run",
        attempt: input.attempt,
        sandboxId: input.sandboxId,
        startedAt: new Date(input.startedAt),
        endedAt: new Date(input.endedAt),
      });
      await recordRunEvent(dependencies.events, {
        tenantId: input.tenantId,
        subject: { runId: input.runId },
        stage: "USER_VALIDATING",
        attempt: input.attempt,
        role: null,
        kind: "base_run",
        message:
          input.didNotRun === null
            ? `Factoree ran the checks of attempt ${String(input.attempt)} at the base commit${input.round > 1 ? " for the Not proven round" : ""}.`
            : `The base sprite did not run the checks, so each one reads "${BASE_OUTCOME_WORDS.base_did_not_run}": ${dependencies.redactor.redactText(input.didNotRun.reason)}`,
        detail: { ran: input.didNotRun === null, reason: input.didNotRun === null ? null : dependencies.redactor.redactText(input.didNotRun.reason), round: input.round },
        idempotencyKey: `run:${input.runId}:base-run:${String(input.attempt)}:${String(input.round)}`,
      });
      return results;
    },

    /**
     * docs/specs/proof-without-a-page.md. The one Not proven round of a run. A fresh validator
     * session in the validator's check sprite reads each Not proven entry with its statement, its
     * result on the change and on base, and writes the whole plan again. Factoree keeps only a plan
     * that rewrites Not proven entries alone, and runs each rewritten entry on the change. The round
     * spends no repair budget. A rewritten entry that fails on the change is a real failure.
     */
    async notProvenRound(input: {
      tenantId: string;
      runId: string;
      productId: string;
      runnerName: string;
      sprite: BaseSprite;
      goal: string;
      attempt: number;
      timeoutMs: number;
      deadline?: number;
      probes: ProbeConfig[];
      egress?: EgressFacts | null;
      notProven: Array<{ assertionId: string; onChange: string; onBase: string }>;
      /** docs/specs/pr-proof.md. True in a PR proof, as in `UserValidateActivityInput`. */
      proof?: boolean;
    }): Promise<
      | { kind: "rejected"; problem: string }
      | { kind: "ran"; results: Array<{ assertionId: string; result: AssertionResult; reason: string; entry: ValidationPlanEntry }>; failures: string[] }
    > {
      const ref = refOf(input.sprite);
      return await runAgentActivity(
        { sessions: dependencies.sessions, sandbox: dependencies.sandbox, logger: dependencies.logger, events: dependencies.events },
        { tenantId: input.tenantId, runId: input.runId, role: "validator", attempt: input.attempt, runner: input.runnerName, stage: "USER_VALIDATING", label: "validator", ref },
        async (steps) => {
          await registerProjectSecrets(dependencies.redactor, dependencies.secrets, input.tenantId, input.productId, dependencies.logger);
          const stored = await dependencies.contracts.findByRun(input.tenantId, input.runId);
          if (stored === null) throw new Error(`No frozen Validation Contract exists for run "${input.runId}".`);
          const plan = await passingPlanOf(input.tenantId, input.runId);
          const ids = input.notProven.map((item) => item.assertionId);
          // DI-21.692. Publication reads the patch from this check sprite, so the round leaves its files
          // as it found them. Null until a session can have changed one.
          let putBack: (() => Promise<string[]>) | null = null;
          const rejected = async (problem: string) => {
            if (putBack !== null) await putBack();
            const redacted = dependencies.redactor.redactText(problem);
            await recordRunEvent(dependencies.events, {
              tenantId: input.tenantId,
              subject: { runId: input.runId },
              stage: "USER_VALIDATING",
              attempt: input.attempt,
              role: "validator",
              kind: "not_proven_round",
              message: `The Not proven round gave no new check for ${ids.join(", ")}: ${redacted}`,
              detail: { assertionKeys: ids, result: "rejected" },
              idempotencyKey: `run:${input.runId}:not-proven:${String(input.attempt)}:rejected`,
            });
            return { kind: "rejected" as const, problem: redacted };
          };
          if (plan === null) return await rejected("the run holds no passing Validation Plan");
          // DI-21.615. A frozen check is the proof that the defect is gone, so no session rewrites it.
          const open = input.notProven.filter((item) => stored.assertions.find((assertion) => assertion.id === item.assertionId)?.check === undefined);
          if (open.length === 0) return await rejected("each of them is a check that Factoree froze before the run");
          const actionPolicy = buildActionPolicy({ role: "validator" });
          const registryMappings = await dependencies.registryMappings?.forRun(input.tenantId, input.productId, input.runId);
          await attachRunnerEnvironment(dependencies.sandbox, ref, dependencies.secrets, input.tenantId, input.productId, registryMappings);
          const directory = `${input.sprite.workspacePath}/validation`;
          await dependencies.sandbox.exec(ref, { file: "mkdir", args: ["-p", directory] });
          const planPath = `${directory}/not-proven-plan.json`;
          const environment = await testSecretsOf(dependencies.secrets, input.tenantId, input.productId);
          let runner: AgentRunner;
          try {
            runner = dependencies.runners.get(input.runnerName);
          } catch (error) {
            if (!(error instanceof UnknownAgentRunnerError)) throw error;
            throw new RunConfigurationError(`The Product selects the validator runner "${input.runnerName}", which is not registered. Repair the validator runner on the product page.`);
          }
          const base = buildUserValidatorInput({
            goal: input.goal,
            validationContract: stored.document,
            primaryRepositoryPath: input.sprite.primaryPath,
            planPath,
            previewBaseUrl: null,
            actionPolicy,
            projectTestSecrets: environment,
            accounts: input.sprite.accounts.map((account) => account.name),
            egress: input.egress ?? null,
            verifyCommands: input.sprite.verifyCommands,
            ...(input.proof === true ? { verifyNotRun: true } : {}),
            probes: input.probes,
          });
          const byId = new Map(stored.assertions.map((assertion) => [assertion.id, assertion]));
          const round = buildNotProvenRound({
            entries: open.map((item) => {
              const assertion = byId.get(item.assertionId);
              const entry = plan.entries.find((candidate) => candidate.assertionId === item.assertionId);
              const kind = assertion === undefined ? null : planKindForMethod(assertion.method);
              return {
                assertionId: item.assertionId,
                statement: assertion?.statement ?? "",
                method: assertion === undefined ? "unknown" : `${assertion.method}, so the entry is a "${kind ?? "none"}"${kind === "command" ? ' or a "probe"' : ""} check`,
                entry: JSON.stringify(entry ?? null),
                onChange: dependencies.redactor.redactText(item.onChange),
                onBase: dependencies.redactor.redactText(item.onBase),
              };
            }),
            plan: JSON.stringify(plan),
            planPath,
          });
          const files = { sandbox: dependencies.sandbox, redactor: dependencies.redactor, registryMappings };
          const worktree = { ref, path: input.sprite.primaryPath };
          const tree = await steps.fact("tree", () => stagedTreeOf(files, worktree));
          putBack = () => restoreTree(files, worktree, tree);
          const promptVersion = `${base.promptVersion}+${round.promptVersion}`;
          const key = `${agentSessionKey(input.runId, "validator", input.attempt, false, 0)}:not-proven`;
          await recordRunEvent(dependencies.events, {
            tenantId: input.tenantId,
            subject: { runId: input.runId },
            stage: "USER_VALIDATING",
            attempt: input.attempt,
            role: "validator",
            kind: "not_proven_round",
            message: `The checks of ${ids.join(", ")} gave a base result the refiner did not predict, so the validator may rewrite them once.`,
            detail: { assertionKeys: ids, result: "started" },
            idempotencyKey: `run:${input.runId}:not-proven:${String(input.attempt)}:started`,
          });
          const session: AgentRunResult = await steps.step("not-proven", { key, continues: null }, (control) =>
            runner.run({
              runId: input.runId,
              tenantId: input.tenantId,
              role: "validator",
              sandbox: dependencies.sandbox,
              ref,
              workingDirectory: directory,
              repositoryPath: input.sprite.primaryPath,
              actionPolicy,
              deadline: sessionDeadlineOf(input),
              ...control,
              prompt: `${base.prompt}\n\n${round.prompt}`,
              promptVersion,
              environment: base.environment,
            }),
          );
          await dependencies.executions.record({
            tenantId: input.tenantId,
            runId: input.runId,
            role: "validator",
            runner: runner.name,
            model: null,
            sessionRef: session.session.sessionId,
            promptVersion,
            durationMs: session.durationMs,
            finalResult: { completed: session.completed, exitCode: session.exitCode, cancelled: session.cancelled, summary: session.summary },
            idempotencyKey: key,
          });
          await recordAgentSession(
            { sessions: dependencies.sessions, logger: dependencies.logger, stages: dependencies.stages, events: dependencies.events },
            {
              tenantId: input.tenantId,
              productId: input.productId,
              runId: input.runId,
              role: "validator",
              attempt: input.attempt,
              runner: runner.name,
              idempotencyKey: key,
              sandboxId: input.sprite.spriteId,
              egress: { sandbox: dependencies.sandbox, ref, allowList: input.egress?.allowed ?? null },
            },
            [session],
          );
          if (providerUnreachableOf([session]) !== null) return await rejected("the validator could not reach the model provider");
          if (hangOf([session]) !== null) return await rejected("the validator session wrote no output for the silence limit");
          const read = await dependencies.sandbox.exec(ref, { file: "cat", args: [planPath] });
          if (read.exitCode !== 0) return await rejected("the validator wrote no plan");
          const frozen = frozenOf(stored, stored.assertions);
          const checked = checkNotProvenRewrite(plan, read.stdout, frozen, open.map((item) => item.assertionId), {
            accounts: input.sprite.accounts.map((account) => account.name),
            verifyCommands: input.sprite.verifyCommands,
            probes: input.probes.map((probe) => probe.name),
          });
          if ("problem" in checked) return await rejected(checked.problem);

          // Each rewritten entry runs on the change, in the validator's check sprite.
          const rewrittenIds = new Set(checked.rewritten.map((entry) => entry.assertionId));
          const outcome = await runUserValidation(
            {
              sandbox: dependencies.sandbox,
              browser: dependencies.browser,
              fetchImpl: dependencies.fetchImpl,
              probe: dependencies.probe,
              redactor: dependencies.redactor,
              logger: dependencies.logger,
            },
            {
              runId: input.runId,
              tenantId: input.tenantId,
              ref,
              primaryPath: input.sprite.primaryPath,
              contract: frozenOf(stored, stored.assertions.filter((assertion) => rewrittenIds.has(assertion.id))),
              preview: input.sprite.preview,
              planText: JSON.stringify({ version: 1, entries: checked.rewritten }),
              environment,
              timeoutMs: input.timeoutMs,
              accounts: input.sprite.accounts,
              ...(input.sprite.browserLimits === undefined ? {} : { browserLimits: input.sprite.browserLimits }),
              signal: Context.current().cancellationSignal,
              probes: input.probes,
              ...(input.proof === true ? { rerunFailed: true } : {}),
            },
          );
          for (const result of outcome.outcomes) {
            const validationAssertionId = byId.get(result.assertionId)?.rowId;
            if (validationAssertionId === undefined) continue;
            // The result row of the attempt stands. The rewritten entry's evidence joins it under its own source.
            await dependencies.evidencePersistence.persistAssertionOutcome({
              tenantId: input.tenantId,
              runId: input.runId,
              validationAssertionId,
              outcome: { ...result, artifacts: result.artifacts.map((artifact) => ({ ...artifact, source: `not-proven:${artifact.source}` })) },
              attempt: input.attempt,
              planEntrySha256: null,
            });
          }
          // DI-21.692. A check that changed a file of the change did not check the change.
          const changed = await putBack();
          if (changed.length > 0) {
            return await rejected(
              `the round changed ${changed.slice(0, CHANGED_FILES_SHOWN).join(", ")}${changed.length > CHANGED_FILES_SHOWN ? ` and ${String(changed.length - CHANGED_FILES_SHOWN)} more` : ""}, ` +
                "so its checks did not check the change. Factoree put each file back",
            );
          }
          // A plan whose rewritten entries all pass on the change is the passing plan of the run now.
          // A PR proof keeps it also with a failure, because its comment shows the steps of each check.
          if (input.proof === true || outcome.outcomes.every((result) => result.result === "PASS")) {
            await dependencies.plans.savePassingPlan(input.tenantId, input.runId, checked.plan);
          }
          const summary = outcome.outcomes.map((result) => `${result.assertionId} ${result.result}`).join(", ");
          await recordRunEvent(dependencies.events, {
            tenantId: input.tenantId,
            subject: { runId: input.runId },
            stage: "USER_VALIDATING",
            attempt: input.attempt,
            role: "validator",
            kind: "not_proven_round",
            message: `The validator rewrote ${checked.rewritten.map((entry) => entry.assertionId).join(", ")}. On the change: ${summary}.`,
            detail: { assertionKeys: ids, result: summary },
            idempotencyKey: `run:${input.runId}:not-proven:${String(input.attempt)}:ran`,
          });
          const entries = new Map(checked.rewritten.map((entry) => [entry.assertionId, entry]));
          return {
            kind: "ran" as const,
            results: outcome.outcomes.map((result) => ({
              assertionId: result.assertionId,
              result: result.result,
              reason: result.reason,
              entry: entries.get(result.assertionId)!,
            })),
            failures: outcome.outcomes.filter((result) => result.result === "FAIL").map((result) => `${result.assertionId} (FAIL): ${result.reason}`),
          };
        },
      );
    },

    /**
     * docs/specs/proof-without-a-page.md. Runs `verify.coverage` once in the validator's check sprite
     * of the last passed attempt, after publication captured the verified patch
     * there (DI-21.343), and reads the share of added lines the tests ran.
     * The number gates nothing: a command that fails or writes no report reads "coverage did not run".
     */
    async measureCoverage(input: {
      tenantId: string;
      runId: string;
      productId: string;
      spriteId: string;
      adapter: string;
      workspacePath: string;
      primaryPath: string;
      repositoryUrl: string;
      coverage: CoverageConfig;
      /** The attempt that passed, whose check sprite runs the command. */
      attempt: number;
      timeoutMs: number;
    }): Promise<{ summary: CoverageSummary; line: string }> {
      await registerProjectSecrets(dependencies.redactor, dependencies.secrets, input.tenantId, input.productId, dependencies.logger);
      const ref = refOf(input);
      const answer = (summary: CoverageSummary) => ({ summary, line: coverageLine(summary) });
      const reportPath = `${input.primaryPath}/${input.coverage.report}`;
      // A report left from an earlier step must not pass for this run.
      await dependencies.sandbox.exec(ref, { file: "rm", args: ["-f", "--", reportPath] });
      const environment = await testSecretsOf(dependencies.secrets, input.tenantId, input.productId);
      const verified = await runVerification({
        sandbox: dependencies.sandbox,
        ref,
        workingDirectory: input.primaryPath,
        commands: [{ name: "coverage", run: input.coverage.run }],
        environment,
        timeoutMs: input.timeoutMs,
        redactor: dependencies.redactor,
      });
      const check = verified.checks[0];
      await recordStage(dependencies.stages, dependencies.logger, {
        tenantId: input.tenantId,
        runId: input.runId,
        stage: "coverage",
        attempt: input.attempt,
        sandboxId: input.spriteId,
        startedAt: new Date(check?.startedAt ?? Date.now()),
        endedAt: new Date(check?.endedAt ?? Date.now()),
      });
      if (check === undefined || !check.passed) {
        return answer({ kind: "did_not_run", reason: check?.timedOut === true ? "the command ran out of time" : `the command exited with code ${String(check?.exitCode ?? "none")}` });
      }
      const file = await readSandboxFile(dependencies.sandbox, ref, reportPath);
      if (file.kind === "missing") return answer({ kind: "did_not_run", reason: `the command wrote no report at ${input.coverage.report}` });
      if (file.kind === "too_large") return answer({ kind: "did_not_run", reason: `the report ${tooLargeLine(input.coverage.report, file.bytes)}` });
      const report = parseCoverageReport(file.text);
      if (report === null) return answer({ kind: "unsupported" });
      const patchBase64 = await dependencies.runs.lastPatch(input.tenantId, input.runId, repositorySlugOfUrl(input.repositoryUrl));
      if (patchBase64 === null) return answer({ kind: "did_not_run", reason: "the run holds no patch of its last attempt" });
      return answer(summarizeCoverage(report, addedLinesOfPatch(Buffer.from(patchBase64, "base64").toString("utf8"))));
    },
  };
};

export type BaseRunActivities = ReturnType<typeof createBaseRunActivities>;
