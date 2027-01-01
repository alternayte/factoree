import { isBackgroundRunId } from "~/domain/runs/background-run.js";
import { designRecordOf } from "~/domain/openspec/spec-change.js";
import type { ContextContractStore } from "~/domain/context/context-contract-store.js";
import type { FactoreeDecision } from "~/domain/runs/factoree-decision.js";
import type { OpenSpecChange } from "~/domain/openspec/spec-change.js";
import { flippedAssertions, flipReason, planEntrySha256Of, type FlippedAssertion } from "~/domain/validation/flip.js";
import type { RegistryMappingSource } from "~/domain/products/registry-mappings.js";
import type { ValidationResultStore } from "~/domain/validation/validation-result-store.js";
import type { AccountConfig, ProbeConfig, ServicesConfig } from "~/domain/runs/project-runtime-config.js";
import type { EgressFacts } from "~/domain/runs/egress.js";
import { listFakes, type FakeService } from "~/domain/runs/services.js";
import { planTargetRulesOf, previewPortOf, type SetCheckFacts } from "~/domain/runs/set-check.js";
import { runSetUserValidation } from "~/domain/validation/set-validation.js";
import type { PlanTargetRules } from "~/domain/validation/validation-plan.js";
import { createHash } from "node:crypto";
import { Context } from "@temporalio/activity";
import type { Logger } from "~/telemetry/logger.js";
import { metrics } from "~/telemetry/metrics.js";
import type { RunRepository } from "~/domain/runs/run-repository.js";
import type { ValidationContractStore, ValidationPlanStore } from "~/domain/validation/validation-contract-store.js";
import type { ValidationCriterion } from "~/domain/validation/validation-contract-builder.js";
import { buildValidationContract } from "~/domain/validation/validation-contract-builder.js";
import { validateValidationContract, type OnBase } from "~/domain/validation/validation-contract.js";

/** docs/specs/proof-without-a-page.md. The base run facts of a frozen contract. */
const baseFactsOf = (
  assertions: ReadonlyArray<{ id: string; onBase?: OnBase; testPath?: string; decisions?: string[] }>,
): { testPaths: string[]; onBase: Record<string, OnBase>; decisions?: Record<string, string[]> } => ({
  testPaths: [...new Set(assertions.flatMap((assertion) => (assertion.testPath === undefined ? [] : [assertion.testPath])))],
  onBase: Object.fromEntries(assertions.flatMap((assertion) => (assertion.onBase === undefined ? [] : [[assertion.id, assertion.onBase]]))),
  ...(assertions.some((assertion) => (assertion.decisions ?? []).length > 0)
    ? { decisions: Object.fromEntries(assertions.flatMap((assertion) => ((assertion.decisions ?? []).length === 0 ? [] : [[assertion.id, assertion.decisions ?? []]]))) }
    : {}),
});
import type { ValidationContract } from "~/domain/validation/validation-contract.js";
import type { CommandResult, Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";
import {
  type AgentRunResult,
  type AgentRunner,
  type AgentRunnerRegistry,
  type AgentSessionRef,
  AgentWaitAbortedError,
} from "~/domain/runs/agent-runner.js";
import {
  agentSessionKey,
  describeSilenceLimit,
  planCorrectionSessionKey,
  selectorRecheckDirectoryName,
  selectorRecheckSessionKey,
  validatorPlanName,
  type AgentSessionStore,
} from "~/domain/runs/agent-session.js";
import {
  hangOf,
  providerUnreachableOf,
  recordAgentSession,
  recordSessionRetries,
  type AgentHang,
  type AgentProviderUnreachable,
} from "./agent-session-recording.js";
import { runAgentActivity, sessionDeadlineOf, type AgentSessionSteps } from "./agent-session-steps.js";
import { UnknownAgentRunnerError } from "~/domain/runs/agent-runner.js";
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";
import { readSandboxPeak, reportSandboxFault, SandboxFaultError, type SandboxFaultSink } from "~/domain/runs/sandbox-fault.js";
import type { AgentExecutionRepository } from "~/domain/runs/agent-execution.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import type { Redactor } from "~/telemetry/redaction.js";
import type { BrowserDriver } from "~/domain/validation/browser-driver.js";
import type { HttpValidationFetch } from "~/domain/validation/http-validation.js";
import { exposePreview, startPreview, stopPreview, type PreviewHandle, type ReadinessProbe } from "~/domain/runs/preview.js";
import type { PreviewConfig } from "~/domain/runs/project-runtime-config.js";
import type { BrowserLimits } from "~/domain/validation/browser-limits.js";
import { buildActionPolicy } from "~/domain/policy/action-policy.js";
import { registerProjectSecrets } from "~/domain/products/redaction-loader.js";
import {
  buildPlanCorrection,
  buildSelectorRecheck,
  buildUserValidatorInput,
} from "~/domain/validation/user-validator-input.js";
import { withFrozenChecks } from "~/domain/validation/frozen-check.js";
import { copiedOutputReasons, parseValidationPlan, ValidationPlanInvalidError } from "~/domain/validation/validation-plan.js";
import { runUserValidation, type SelectorRecheck, type SelectorRecheckRequest } from "~/domain/validation/user-validator.js";
import type { ForYourEyeCriterion } from "~/domain/validation/for-your-eye.js";
import type { AssertionResult } from "~/domain/validation/validation-result.js";
import type { EvidencePersistence } from "~/activities/evidence.activities.js";
import { attachRunnerEnvironment } from "~/domain/products/runner-credentials.js";
import { recordStage, timeStage, type RunStageStore } from "~/domain/runs/run-stage.js";
import { recordRunEvent, type RunEventRecorder } from "~/domain/diagnostics/run-event.js";

export interface BuildValidationContractActivityInput {
  runId: string;
  tenantId: string;
  productId: string;
  workItem: string;
  goal: string;
  acceptanceCriteria: ValidationCriterion[];
  humanAssertions: string[];
  /** docs/specs/openspec.md. The gated OpenSpec changes of the refiner. Absent when the run writes none. */
  openSpec?: OpenSpecChange[];
  /**
   * docs/specs/openspec-design-record.md. The decisions Factoree took before the contract froze. The
   * design record of each OpenSpec change reads them. Absent when the run writes no OpenSpec change.
   */
  decisions?: FactoreeDecision[];
}

export interface BuildValidationContractActivityOutput {
  /** `needs_input` means SDD section 9 item 5 is not met, and implementation must not start. */
  status: "ready" | "needs_input";
  /** The frozen contract hash, or null when nothing froze. */
  sha256: string | null;
  document: string;
  assertionCount: number;
  /** AT-10. The moment the contract froze, so a test can compare it with the Implementer start. */
  frozenAt: string | null;
  question: { id: string; question: string } | null;
  /** The line Factoree posts to Linear. */
  summary: string;
  /**
   * The frozen assertions no automated check can answer (`manual` and `code_review`). An L3 Run
   * cannot pass with one, so the workflow stops before implementation instead of after it.
   */
  manualAssertionIds: string[];
  /**
   * docs/specs/run-recovery.md. The frozen assertions a browser checks. Absent in a history
   * recorded before the field existed.
   */
  browserAssertionIds?: string[];
  /**
   * docs/specs/proof-without-a-page.md. The frozen test paths the base sprite takes from the patch,
   * and the refiner's base prediction of each assertion that has one. Absent in an older history.
   */
  testPaths?: string[];
  onBase?: Record<string, OnBase>;
  /** docs/specs/sayso-integration.md, DI-21.679. The human decisions that each assertion cites. Absent when none does. */
  decisions?: Record<string, string[]>;
  /** docs/specs/openspec.md. The frozen OpenSpec changes, which each check sprite capture renders. Absent when none froze. */
  openSpec?: OpenSpecChange[];
}

/**
 * The dependencies `userValidate` alone needs. They are grouped apart from
 * `ValidationActivityDependencies` because `buildValidationContract` needs none of them, and a
 * caller that wires only that activity must not have to supply the rest.
 */
export interface UserValidationActivityDependencies {
  sandbox: Sandbox;
  runners: AgentRunnerRegistry;
  executions: AgentExecutionRepository;
  /** docs/specs/agent-session-usage-and-hangs.md. One row per agent session. */
  sessions: AgentSessionStore;
  /** docs/specs/run-speed.md. The stage rows of each run. */
  stages?: RunStageStore | undefined;
  secrets: SecretStore;
  redactor: Redactor;
  browser: BrowserDriver;
  fetchImpl: HttpValidationFetch;
  probe: ReadinessProbe;
  evidencePersistence: EvidencePersistence;
  /** docs/specs/registry-mapping.md. The registry mappings of each product. Absent means none. */
  registryMappings?: RegistryMappingSource | undefined;
}

export interface ValidationActivityDependencies {
  /** docs/specs/run-diagnostics.md. The writer of run events, absent in a test that records none. */
  events?: RunEventRecorder | undefined;
  contracts: ValidationContractStore;
  runs: RunRepository;
  logger: Logger;
  /** Present whenever this activity set also serves `userValidate`. SDD section 63. */
  userValidation?: UserValidationActivityDependencies;
  /** docs/specs/pr-review-merge-and-deploy.md, D1. The passing plans and the contract adoption. */
  plans?: ValidationPlanStore | undefined;
  /** docs/specs/check-faults.md. The results of earlier attempts, and the one FAIL-to-UNSTABLE change. */
  results?: Pick<ValidationResultStore, "listForRun" | "markUnstable"> | undefined;
  /** docs/specs/sandbox-memory-and-size.md. Starts the setup run after a sandbox fault. */
  onSandboxFault?: SandboxFaultSink | undefined;
  /** docs/specs/openspec-design-record.md. The frozen context items the design record lists. */
  contextContracts?: Pick<ContextContractStore, "findByRun"> | undefined;
}

export interface UserValidateActivityInput {
  runId: string;
  tenantId: string;
  productId: string;
  runnerName: string;
  spriteId: string;
  adapter: string;
  workspacePath: string;
  primaryPath: string;
  goal: string;
  preview: PreviewConfig | null;
  timeoutMs: number;
  /** docs/specs/agent-reattach.md. The absolute Run deadline. Absent in an older history. */
  deadline?: number;
  /** The user validation pass. The first pass is 1, and a repair raises it. */
  attempt: number;
  /**
   * docs/specs/agent-session-usage-and-hangs.md. True for the one fresh session that follows a
   * hung one in the same pass. It writes its own plan file and its own rows.
   */
  afterHang?: boolean;
  /**
   * docs/specs/provider-unreachable.md. 1 or 2 for the fresh session that follows an unreachable
   * provider. It writes its own files and its own rows, as the session after a hang does.
   */
  unreachableRetry?: number;
  /** docs/specs/repository-setup-and-services.md. The accounts of the config. Absent in an old history. */
  accounts?: AccountConfig[];
  /** Issue #44, DI-21.68. The browser check limits of the config. Absent in an old history. */
  browserLimits?: BrowserLimits;
  /** docs/specs/repository-setup-and-services.md. The compose stack. Absent in an old history. */
  services?: ServicesConfig | null;
  /**
   * docs/specs/work-item-images-and-links.md. One line per image file of the sandbox. Absent in a
   * history recorded before the images existed.
   */
  imageFiles?: string[];
  /**
   * docs/specs/egress-honesty-and-issue-status.md. The effective allow list of the check sprite and
   * the hosts only the bootstrap reached. Absent in a history recorded before it existed.
   */
  egress?: EgressFacts | null;
  /**
   * docs/specs/by-eye-criteria-and-selector-recheck.md. The criteria a person judges by eye. The
   * pass captures one screenshot of each route. Absent in a history recorded before they existed.
   */
  forYourEye?: ForYourEyeCriterion[];
  /**
   * docs/specs/pr-review-merge-and-deploy.md, D1. True for the check of a bring-current run: the pass
   * replays the stored passing plan of the run, and no validator session writes one.
   */
  replay?: boolean;
  /**
   * docs/specs/change-sets.md, DI-21.146. The set check facts of the check sprite of a change set.
   * Each plan entry then names its target, and each group runs in turn. Absent for one target.
   */
  setCheck?: SetCheckFacts;
  /** DI-21.149. The cited provider-to-consumer edges of the run. Absent for one target. */
  edges?: Array<{ provider: string; consumer: string }>;
  /** DI-21.149. The targets whose patch changes a file. Absent for one target. */
  changedTargets?: string[];
  /** GitHub issue 93, DI-21.192. The proven verify commands. Absent in an old history. */
  verifyCommands?: Array<{ name: string; run: string }>;
  /**
   * docs/specs/pr-proof.md. True in a PR proof: no verify command ran before, each failed check runs
   * once more, and the plan is stored also when a check failed, because no repair follows.
   */
  proof?: boolean;
  /** docs/specs/proof-without-a-page.md. The probes of the config. Absent in an old history and when none. */
  probes?: ProbeConfig[];
}

export interface UserValidateActivityOutput {
  passed: boolean;
  /** docs/specs/change-sets.md, DI-21.154. A change set names the target of each result. */
  results: Array<{ assertionId: string; result: AssertionResult; reason: string; target?: string }>;
  /** DI-21.154. The consumers of a change set that failed the in-between check. */
  inBetweenFailedConsumers?: string[];
  /** True when at least one assertion is FAIL. Only then can a repair help. */
  hasFailure: boolean;
  /** True when at least one assertion is MANUAL_REQUIRED. */
  hasManual: boolean;
  /** True when at least one assertion is BLOCKED. */
  hasBlocked: boolean;
  /** docs/specs/unattended-runs.md, DI-21.522. True when the configuration blocked an assertion, so a new run is blocked too. */
  blockedByConfiguration?: boolean;
  /**
   * docs/specs/run-recovery.md. True when at least one assertion is UNSTABLE. Absent in a history
   * recorded before the result existed.
   */
  hasUnstable?: boolean;
  /**
   * docs/specs/check-faults.md, GitHub issue 49. The FAIL assertions whose unchanged check passed in
   * an earlier attempt. The workflow makes them UNSTABLE when the reviewer reports no blocking
   * finding. Absent when there are none.
   */
  flipped?: FlippedAssertion[];
  summary: string;
  /** The failing assertions, formatted for `ImplementActivityInput.repairFindings`. */
  failures: string[];
  /** AT-17. The runner session identifier of this validator pass. */
  sessionId: string;
  /**
   * SDD section 47. The exposed preview base URL of this pass, or null when the pass started no
   * preview. The Proof Pack names it. It is reachable only while the sandbox lives.
   */
  previewUrl: string | null;
  /**
   * docs/specs/agent-session-usage-and-hangs.md. Set when the validator session wrote no output
   * for the silence limit. The pass then ran no check and recorded no result.
   */
  hang: AgentHang;
  /** docs/specs/provider-unreachable.md. Set when the session could not reach the model provider. */
  providerUnreachable?: AgentProviderUnreachable;
  /**
   * docs/specs/repository-setup-and-services.md. The fakes of the stack the pass ran against.
   * docs/specs/change-sets.md: each names its target, and a fake a wired provider replaced is absent.
   */
  fakes?: Array<FakeService & { target?: string }>;
  /** docs/specs/change-sets.md, DI-21.148. One "Needs your attention" line per pair that ran alone. */
  setCheckNotes?: string[];
}

const QUESTION_ID = "VAL-Q-1";

const QUESTION =
  "What observable behavior proves this work is done? Factoree needs at least one assertion a " +
  "person or a machine can check, for example a page state, an HTTP response, or a command exit " +
  "code. Factoree must not invent product behavior, so it cannot state this itself.";

const summaryOf = (assertions: number): string =>
  `Factoree froze the Validation Contract with ${assertions} ` +
  `${assertions === 1 ? "assertion" : "assertions"}.`;

/** SDD section 36 and DI-7.5. The methods whose result is always `MANUAL_REQUIRED`. */
const manualIdsOf = (assertions: ReadonlyArray<{ id: string; method: string }>): string[] =>
  assertions
    .filter((assertion) => assertion.method === "manual" || assertion.method === "code_review")
    .map((assertion) => assertion.id);

/** docs/specs/run-recovery.md. The assertions a browser checks, so a follow-up run sees a dropped one. */
const browserIdsOf = (assertions: ReadonlyArray<{ id: string; method: string }>): string[] =>
  assertions.filter((assertion) => assertion.method === "browser").map((assertion) => assertion.id);

/** A file name part made of an assertion identifier. */
const fileSafe = (value: string): string => value.replace(/[^A-Za-z0-9._-]+/g, "-");

/**
 * DI-21.44. `Sandbox.writeFile` writes text, so the bytes travel as base64 to a file beside the
 * target, and the sandbox decodes them.
 */
const writeBinaryFile = async (sandbox: Sandbox, ref: SandboxRef, path: string, bytes: Uint8Array): Promise<void> => {
  await sandbox.writeFile(ref, `${path}.base64`, Buffer.from(bytes).toString("base64"));
  const decoded = await sandbox.exec(ref, {
    file: "sh",
    args: ["-c", 'base64 -d < "$0.base64" > "$0" && rm -f -- "$0.base64"', path],
    cwd: "/",
  });
  if (decoded.exitCode !== 0) throw new Error(`exit code ${decoded.exitCode}, ${decoded.stderr.trim()}`);
};

/** The reasons the plan rules reject one plan text for, or null when the plan is valid. */
const planRejectionOf = (
  planText: string,
  contract: ValidationContract,
  accounts: readonly string[],
  rules?: PlanTargetRules,
  verifyCommands: ReadonlyArray<{ name: string; run: string }> = [],
  probes: readonly string[] = [],
): string[] | null => {
  try {
    parseValidationPlan(planText, contract, accounts, rules, verifyCommands, probes);
    return null;
  } catch (error) {
    if (error instanceof ValidationPlanInvalidError) return error.reasons;
    throw error;
  }
};

/** DI-21.688. The reasons to ask once for a sharper plan, when the plan rules accept it. */
const copiedOutputOf = (
  planText: string,
  contract: ValidationContract,
  accounts: readonly string[],
  rules?: PlanTargetRules,
  verifyCommands: ReadonlyArray<{ name: string; run: string }> = [],
  probes: readonly string[] = [],
): string[] | null => {
  const reasons = copiedOutputReasons(parseValidationPlan(planText, contract, accounts, rules, verifyCommands, probes), contract);
  return reasons.length === 0 ? null : reasons;
};

/** SDD section 63 names this file. */
export const createValidationActivities = (dependencies: ValidationActivityDependencies) => ({
  /**
   * docs/specs/check-faults.md, GitHub issue 49. The workflow found that every failure of this
   * attempt is a flip and the reviewer passed the change: the FAIL rows become UNSTABLE, and each
   * one gets a run event. A retry changes nothing more.
   */
  async markFlippedUnstable(input: { tenantId: string; runId: string; attempt: number; flipped: FlippedAssertion[] }): Promise<void> {
    if (dependencies.results === undefined || input.flipped.length === 0) return;
    await dependencies.results.markUnstable(
      input.tenantId,
      input.runId,
      input.attempt,
      input.flipped.map((flip) => ({ assertionKey: flip.assertionId, reason: flipReason(flip, input.attempt) })),
    );
    for (const flip of input.flipped) {
      await recordRunEvent(dependencies.events, {
        tenantId: input.tenantId,
        subject: { runId: input.runId },
        stage: "USER_VALIDATING",
        attempt: input.attempt,
        role: "validator",
        kind: "check_unstable",
        message: `${flip.assertionId} passed in attempt ${String(flip.passedAttempt)} and failed in attempt ${String(input.attempt)} with the same check, while the reviewer passed the change, so it counts as unstable and starts no repair.`,
        detail: { assertionKey: flip.assertionId, reason: flipReason(flip, input.attempt) },
        idempotencyKey: `run:${input.runId}:validate:${String(input.attempt)}:flip:${flip.assertionId}`,
      });
    }
  },

  /**
   * docs/specs/pr-review-merge-and-deploy.md, slice 4, D1, DI-21.116. A bring-current run checks the
   * frozen contract of the verified head: it freezes the same contract, with its passing plan, as its
   * own, so the replay and the evidence rows belong to it. A retry returns the stored copy.
   */
  async adoptValidationContract(input: {
    tenantId: string;
    runId: string;
    fromRunId: string;
  }): Promise<{ sha256: string; goal: string; hasPlan: boolean; automatedAssertions: number; testPaths?: string[]; onBase?: Record<string, OnBase> } | null> {
    if (dependencies.plans === undefined) throw new Error("adoptValidationContract requires ValidationActivityDependencies.plans");
    const adopted = await dependencies.plans.adopt(input.tenantId, input.fromRunId, input.runId);
    if (adopted === null) return null;
    await dependencies.runs.setValidationContractVersion(input.tenantId, input.runId, adopted.contract.sha256);
    return {
      sha256: adopted.contract.sha256,
      goal: adopted.contract.goal,
      hasPlan: adopted.hasPlan,
      automatedAssertions: adopted.contract.assertions.filter((assertion) => assertion.method !== "manual" && assertion.method !== "code_review").length,
      // docs/specs/check-file-policy.md. The frozen test paths name test files too. Absent in an older history.
      testPaths: baseFactsOf(adopted.contract.assertions).testPaths,
      onBase: baseFactsOf(adopted.contract.assertions).onBase,
    };
  },

  async buildValidationContract(
    input: BuildValidationContractActivityInput,
  ): Promise<BuildValidationContractActivityOutput> {
    const started = Date.now();
    const labels = { tenant_id: input.tenantId, product_id: input.productId };

    try {
      // SDD section 25. A frozen contract is the contract of this Run. A retry, and any later
      // call, must return that contract and must never rebuild it. See DI-6.7.
      const existing = await dependencies.contracts.findByRun(input.tenantId, input.runId);
      if (existing !== null) {
        // A repeat write here repairs a Run row that an interrupted earlier attempt left without
        // the hash: the contract froze, but the process stopped, or a retry ran, before the
        // hash reached the Run. The write is idempotent, so a repeat call is safe.
        await dependencies.runs.setValidationContractVersion(
          input.tenantId,
          input.runId,
          existing.sha256,
        );
        dependencies.logger.info("validation contract already frozen", {
          tenant_id: input.tenantId,
          product_id: input.productId,
          run_id: input.runId,
          step: "build_validation_contract",
          status: "ready",
        });
        return {
          status: "ready",
          sha256: existing.sha256,
          document: existing.document,
          assertionCount: existing.assertions.length,
          frozenAt: existing.createdAt.toISOString(),
          question: null,
          summary: summaryOf(existing.assertions.length),
          manualAssertionIds: manualIdsOf(existing.assertions),
          browserAssertionIds: browserIdsOf(existing.assertions),
          ...baseFactsOf(existing.assertions),
          ...(existing.openSpec === undefined ? {} : { openSpec: existing.openSpec }),
        };
      }

      let built = buildValidationContract({
        runId: input.runId,
        workItem: input.workItem,
        goal: input.goal,
        acceptanceCriteria: input.acceptanceCriteria,
        humanAssertions: input.humanAssertions,
        ...(input.openSpec === undefined ? {} : { openSpec: input.openSpec }),
      });

      // docs/specs/openspec-design-record.md. Only a contract that freezes gets a design record. It
      // reads only what froze before the contract, and each repository lists its own context items.
      if (built.contract.assertions.length > 0 && input.openSpec !== undefined && input.openSpec.length > 0) {
        if (dependencies.contextContracts === undefined) throw new Error("buildValidationContract with OpenSpec changes requires ValidationActivityDependencies.contextContracts");
        const context = await dependencies.contextContracts.findByRun(input.tenantId, input.runId);
        const openSpec = input.openSpec.map((change) => {
          const design = designRecordOf({
            goal: input.goal,
            contextItems: (context?.items ?? [])
              .filter((item) => item.reference.repository?.toLowerCase() === change.repository.toLowerCase())
              .map((item) => ({ authority: item.authority, repository: item.reference.repository, path: item.reference.path, sha: item.reference.sha, ref: item.reference.ref })),
            decisions: input.decisions ?? [],
          });
          return design === null ? change : { ...change, design };
        });
        built = buildValidationContract({
          runId: input.runId,
          workItem: input.workItem,
          goal: input.goal,
          acceptanceCriteria: input.acceptanceCriteria,
          humanAssertions: input.humanAssertions,
          openSpec,
        });
      }

      // SDD section 9 item 5. No observable success assertion exists, so the readiness gate
      // fails and nothing freezes. See DI-6.3.
      if (built.contract.assertions.length === 0) {
        dependencies.logger.info("validation contract needs input", {
          tenant_id: input.tenantId,
          product_id: input.productId,
          run_id: input.runId,
          step: "build_validation_contract",
          status: "needs_input",
        });
        return {
          status: "needs_input",
          sha256: null,
          document: built.document,
          assertionCount: 0,
          frozenAt: null,
          question: { id: QUESTION_ID, question: QUESTION },
          manualAssertionIds: [],
          browserAssertionIds: [],
          summary:
            "Factoree cannot define success for this Work Item. It needs one observable " +
            "assertion before it can start implementation.",
        };
      }

      // SDD section 9 item 9. Only a valid contract freezes. A defect in the builder must fail
      // the activity here, not reach the store.
      validateValidationContract(built.contract);

      const stored = await dependencies.contracts.save({
        tenantId: input.tenantId,
        runId: input.runId,
        contract: built.contract,
        sha256: built.sha256,
        document: built.document,
      });

      await dependencies.runs.setValidationContractVersion(
        input.tenantId,
        input.runId,
        stored.sha256,
      );

      dependencies.logger.info("validation contract frozen", {
        tenant_id: input.tenantId,
        product_id: input.productId,
        run_id: input.runId,
        step: "build_validation_contract",
        status: "ready",
        assertion_count: stored.assertions.length,
        validation_contract_version: stored.sha256,
      });

      return {
        status: "ready",
        sha256: stored.sha256,
        document: stored.document,
        assertionCount: stored.assertions.length,
        frozenAt: stored.createdAt.toISOString(),
        question: null,
        summary: summaryOf(stored.assertions.length),
        manualAssertionIds: manualIdsOf(stored.assertions),
        browserAssertionIds: browserIdsOf(stored.assertions),
        ...baseFactsOf(stored.assertions),
        ...(stored.openSpec === undefined ? {} : { openSpec: stored.openSpec }),
      };
    } finally {
      metrics.validationContractDuration.observe(labels, (Date.now() - started) / 1000);
    }
  },

  /**
   * SDD section 36. Runs a fresh User Validator session against the frozen Validation Contract,
   * then persists every result and every evidence artefact. The activity input carries the
   * goal, the frozen contract, the repository path, the plan path, and the preview URL, and it
   * carries no Implementer transcript, no Implementer summary, and no Reviewer finding. No
   * field of `UserValidateActivityInput` could hold one, which is the strongest form of that
   * guarantee.
   */
  async userValidate(input: UserValidateActivityInput): Promise<UserValidateActivityOutput> {
    const uv = dependencies.userValidation;
    if (uv === undefined) {
      throw new Error("userValidate requires ValidationActivityDependencies.userValidation, and none was supplied.");
    }
    // docs/specs/agent-reattach.md. A worker shutdown leaves the process to the next attempt.
    return await runAgentActivity(
      { sessions: uv.sessions, sandbox: uv.sandbox, logger: dependencies.logger, events: dependencies.events },
      {
        tenantId: input.tenantId,
        runId: input.runId,
        role: "validator",
        attempt: input.attempt,
        runner: input.runnerName,
        stage: "USER_VALIDATING",
        label: "validator",
        ref: { id: input.spriteId, adapter: input.adapter, workspacePath: input.workspacePath },
      },
      (steps) => userValidateOf(dependencies)(input, steps),
    );
  },
});

/**
 * docs/specs/agent-reattach.md. One attempt of `userValidate`. `runAgentActivity` decides what a
 * worker shutdown and a retry mean, and its steps heartbeat for the whole activity: the preview build
 * and the browser run after the validator session, and a Next.js build outlasted the heartbeat
 * timeout on the FAC-41 run. A reattach runs the checks again and only the sessions after the one an
 * earlier attempt left running.
 */
const userValidateOf = (dependencies: ValidationActivityDependencies) =>
  async (input: UserValidateActivityInput, steps: AgentSessionSteps): Promise<UserValidateActivityOutput> => {
    const started = Date.now();
    const labels = { tenant_id: input.tenantId, product_id: input.productId };
    // DI-14.41. The preview build that runs beside the validator session, until the pass owns it.
    let earlyPreview: Promise<PreviewHandle> | undefined;
    // docs/specs/run-speed.md. The write of the preview build stage row, which ends with the build.
    let previewStage: Promise<void> | undefined;
    const uv = dependencies.userValidation;

    try {
      if (uv === undefined) {
        throw new Error(
          "userValidate requires ValidationActivityDependencies.userValidation, and none was " +
            "supplied.",
        );
      }

      // Step 1. SDD section 60: every Project secret reaches the redactor before any output is
      // captured.
      await registerProjectSecrets(
        uv.redactor,
        uv.secrets,
        input.tenantId,
        input.productId,
        dependencies.logger,
      );

      // Step 2. A Run with no frozen contract cannot reach this activity.
      const storedContract = await dependencies.contracts.findByRun(input.tenantId, input.runId);
      if (storedContract === null) {
        throw new Error(
          `No frozen Validation Contract exists for run "${input.runId}". User validation ` +
            "must not start before the contract freezes.",
        );
      }

      // Step 3. DI-7.14: the validator role denies `writePrimaryWorktree`. The
      // `role` control is not a Project override; SDD section 29 permits exactly one, staging
      // read, and this is the role of the session instead.
      const actionPolicy = buildActionPolicy({ role: "validator" });

      const ref = { id: input.spriteId, adapter: input.adapter, workspacePath: input.workspacePath };
      // SDD section 30. The runner credential is attached again here, because the attachment lives
      // in the worker process that made it, and another worker can run this activity.
      // docs/specs/registry-mapping.md, DI-21.387. The mappings the run froze at its first read.
      const registryMappings = (await uv.registryMappings?.forRun(input.tenantId, input.productId, input.runId)) ?? [];
      await attachRunnerEnvironment(
        uv.sandbox,
        ref,
        uv.secrets,
        input.tenantId,
        input.productId,
        registryMappings,
      );
      const validationDirectory = `${input.workspacePath}/validation`;

      // Step 4. The scratch directory the validator session works from. It is never the
      // primary worktree.
      await uv.sandbox.exec(ref, {
        file: "mkdir",
        args: ["-p", validationDirectory],
      });

      // Step 5. The prompt needs only the exposed base URL, and an address does not need a
      // running server. `sandbox.exposeService` is the SDD section 37 step 3 call: it computes
      // the URL a client outside the sandbox uses for an already configured port, without
      // starting or touching the preview process. The build starts before the validator session
      // (DI-14.41), and `runUserValidation` owns it from the pass on and stops it in its own
      // `finally`, at this same URL, because `exposeService` is a pure address computation over
      // one fixed port.
      // docs/specs/by-eye-criteria-and-selector-recheck.md. A for-your-eye screenshot needs it too.
      const forYourEye = input.forYourEye ?? [];
      const needsPreview =
        forYourEye.length > 0 ||
        storedContract.assertions.some((assertion) => assertion.method === "browser" || assertion.method === "http");
      // docs/specs/change-sets.md, DI-21.147. A change set names each target's own preview instead.
      const setCheck = input.setCheck;
      const planRules = setCheck === undefined ? undefined : planTargetRulesOf(setCheck);
      // GitHub issue 93, DI-21.192. A replayed plan passed once and keeps the rules it passed under.
      const verifyCommands =
        setCheck !== undefined || input.replay === true
          ? []
          : (input.verifyCommands ?? []).map((command) => ({ name: command.name, run: command.run }));
      let previewBaseUrl: string | null = null;
      if (setCheck === undefined && needsPreview && input.preview !== null && input.preview.enabled) {
        const port = Number(new URL(input.preview.readyUrl).port);
        if (Number.isFinite(port) && port !== 0 && !Number.isNaN(port)) {
          try {
            const service = await exposePreview(uv.sandbox, ref, port);
            previewBaseUrl = service.url;
          } catch {
            // The prompt states that no preview exists. `runUserValidation` makes its own
            // attempt below and blocks each affected assertion with its own honest reason,
            // for example the Fly sandbox adapter's recorded Phase 2 limitation.
            previewBaseUrl = null;
          }
        }
      }

      // The Project test secrets marked for injection. Same rule as the Implementer, SDD
      // section 30.
      const descriptors = await uv.secrets.list(input.tenantId, input.productId);
      const projectTestSecrets: Record<string, string> = {};
      for (const descriptor of descriptors) {
        // A credential of another kind reaches its carrier by its own path, never this map.
        if (descriptor.kind !== "test" || !descriptor.injectIntoImplementer) continue;
        const value = await uv.secrets.get(input.tenantId, input.productId, descriptor.name);
        if (value !== null) projectTestSecrets[descriptor.name] = value;
      }

      // docs/specs/repository-setup-and-services.md. The validator learns the accounts and the
      // fakes, and the proof pack names the fakes.
      const accountNames = (input.accounts ?? []).map((account) => account.name);
      // docs/specs/proof-without-a-page.md. A change set names no probe (DI-21.336).
      const probes = setCheck === undefined ? (input.probes ?? []) : [];
      const probeNames = probes.map((probe) => probe.name);
      const services = input.services ?? null;
      const fakes = setCheck !== undefined || services === null ? [] : await listFakes(uv.sandbox, ref, input.primaryPath, services);
      // DI-21.147. Each target of a change set, with its preview, its accounts, its fakes and its providers.
      const targetLines =
        setCheck === undefined
          ? undefined
          : await Promise.all(
              setCheck.targets.map(async (target) => {
                const port = previewPortOf(target.preview);
                let url: string | null = null;
                if (port !== null) {
                  try {
                    url = (await exposePreview(uv.sandbox, ref, port)).url;
                  } catch {
                    url = null;
                  }
                }
                const wired = setCheck.pairs.filter((pair) => pair.consumer === target.repository);
                return {
                  repository: target.repository,
                  path: target.path,
                  previewBaseUrl: url,
                  accounts: target.accounts.map((account) => account.name),
                  fakes: target.fakes
                    .filter((fake) => !wired.some((pair) => pair.fake === fake.service))
                    .map((fake) => `${fake.name}, answered by the compose service "${fake.service}"`),
                  providers: wired.map((pair) => {
                    const fake = target.fakes.find((candidate) => candidate.service === pair.fake);
                    return `${fake?.name ?? pair.fake} is answered by the patched ${pair.provider}, in place of the fake "${pair.fake}"`;
                  }),
                };
              }),
            );
      const promptPath = setCheck === undefined ? input.primaryPath : `${input.workspacePath}/targets`;

      const unreachableRetry = input.unreachableRetry ?? 0;
      const afterHang = input.afterHang === true || unreachableRetry > 0;
      // docs/specs/run-diagnostics.md. Only a hang writes `retry_started` here, not a retry after an outage.
      await recordSessionRetries(dependencies.events, { tenantId: input.tenantId, runId: input.runId, role: "validator", attempt: input.attempt, stage: "USER_VALIDATING", afterHang: input.afterHang === true, unreachableRetry });
      // A hung session can leave a partial plan, and the fresh session must never read it.
      const planBase = validatorPlanName(afterHang, unreachableRetry);
      const planPath = `${validationDirectory}/${planBase}.json`;
      const validatorInput = buildUserValidatorInput({
        goal: input.goal,
        validationContract: storedContract.document,
        primaryRepositoryPath: promptPath,
        planPath,
        previewBaseUrl,
        actionPolicy,
        projectTestSecrets,
        accounts: accountNames,
        fakes,
        imageFiles: input.imageFiles ?? [],
        egress: input.egress ?? null,
        ...(targetLines === undefined ? {} : { targets: targetLines, setServer: planRules?.setServer ?? null }),
        verifyCommands,
        ...(input.proof === true ? { verifyNotRun: true } : {}),
        probes,
        registryMappings,
      });

      // Step 6. The fresh validator session. It never receives the Implementer transcript, the
      // Implementer summary, or a Reviewer finding, because this activity never receives them
      // either.
      // SDD section 49. An unregistered validator runner is a fault in the Product settings,
      // not a fault in the infrastructure. `RunConfigurationError` routes the Run to
      // `FAILED_CONFIGURATION`, so an operator can repair the name.
      let runner: AgentRunner;
      try {
        runner = uv.runners.get(input.runnerName);
      } catch (error) {
        if (!(error instanceof UnknownAgentRunnerError)) throw error;
        throw new RunConfigurationError(
          `The Product selects the validator runner "${input.runnerName}", which is not registered. ` +
            `Registered runners: ${uv.runners.names().join(", ")}. Repair the validator runner on the product page.`,
        );
      }
      const context = Context.current();
      // docs/specs/agent-reattach.md. Every session of the pass is one step. A stop cancels the live
      // process of the step through `steps`.
      const invocation = {
        runId: input.runId,
        tenantId: input.tenantId,
        role: "validator" as const,
        sandbox: uv.sandbox,
        ref,
        workingDirectory: validationDirectory,
        // The session reads its model and its provider timeouts from the repository.
        repositoryPath: input.primaryPath,
        actionPolicy,
        deadline: sessionDeadlineOf(input),
      };
      const passKey = agentSessionKey(input.runId, "validator", input.attempt, afterHang, unreachableRetry);
      const cliSessionOf = (result: AgentRunResult): string | null =>
        result.session.sessionId === result.session.processId ? null : result.session.sessionId;

      // DI-14.41. The contract already says whether a preview is needed, so its build starts now
      // and runs while the validator writes its plan. The rejection is observed at once, so a
      // failed build is never an unhandled rejection, and the pass reads the same promise later.
      if (setCheck === undefined && needsPreview && input.preview !== null && input.preview.enabled) {
        const building = startPreview({
          sandbox: uv.sandbox,
          ref,
          workingDirectory: input.primaryPath,
          preview: input.preview,
          environment: projectTestSecrets,
          probe: uv.probe,
          redactor: uv.redactor,
        });
        building.catch(() => undefined);
        earlyPreview = building;
        const previewStarted = new Date();
        const recordPreview = (): Promise<void> =>
          recordStage(uv.stages, dependencies.logger, {
            tenantId: input.tenantId,
            runId: input.runId,
            stage: "preview_build",
            attempt: input.attempt,
            sandboxId: input.spriteId,
            startedAt: previewStarted,
            endedAt: new Date(),
          });
        previewStage = building.then(recordPreview, recordPreview);
      }

      // The duration of each part reaches the log, so a slow validation names its slow part.
      const sessionStarted = Date.now();
      // docs/specs/pr-review-merge-and-deploy.md, D1, DI-21.116. A replay runs the stored passing plan
      // of the run with no validator session. Only a selector re-check starts one fresh session.
      const replay = input.replay === true;
      let invocations: AgentRunResult[] = [];
      let planResult: CommandResult = { exitCode: 1, stdout: "", stderr: "", timedOut: false, durationMs: 0 };
      let passSessionId = "replay";
      let replayText: string | null = null;
      if (replay) {
        const stored = dependencies.plans === undefined ? null : await dependencies.plans.passingPlan(input.tenantId, input.runId);
        replayText = stored === null ? null : JSON.stringify(stored);
      } else {
        const sessionResult: AgentRunResult = await steps.step("pass", { key: passKey, continues: null }, (control) =>
          runner.run({
            ...invocation,
            ...control,
            prompt: validatorInput.prompt,
            promptVersion: validatorInput.promptVersion,
            environment: validatorInput.environment,
          }),
        );

        // Step 7. One AgentExecution row per validator pass.
        await uv.executions.record({
          tenantId: input.tenantId,
          runId: input.runId,
          role: "validator",
          runner: runner.name,
          model: null,
          sessionRef: sessionResult.session.sessionId,
          promptVersion: validatorInput.promptVersion,
          durationMs: sessionResult.durationMs,
          finalResult: {
            completed: sessionResult.completed,
            exitCode: sessionResult.exitCode,
            cancelled: sessionResult.cancelled,
            summary: sessionResult.summary,
          },
          idempotencyKey: passKey,
        });
        invocations = [sessionResult];
        passSessionId = sessionResult.session.sessionId;

        // Step 8. A missing or unreadable plan gives `planText = null`.
        planResult = await uv.sandbox.exec(ref, { file: "cat", args: [planPath] });

        // A session that answers without writing its plan blocks every automated assertion, and
        // the Run then proves nothing although the change may be correct. A measured session wrote
        // the file on one pass and not on the next, from the same prompt. One reminder costs a few
        // seconds and recovers the pass, so the session is asked once more before the Run gives up.
        // A hung session gets no reminder. The workflow starts one fresh session instead.
        const passSession = cliSessionOf(sessionResult);
        if (planResult.exitCode !== 0 && sessionResult.outcome !== "hung" && providerUnreachableOf(invocations) === null && passSession !== null && !steps.stopRequested) {
          dependencies.logger.warn("the validator wrote no plan, asking once more", {
            tenant_id: input.tenantId,
            product_id: input.productId,
            run_id: input.runId,
            step: "user_validate",
          });
          const reminder = await steps.step("reminder", { key: passKey, continues: passSession }, (control) =>
            runner.resume({
              ...invocation,
              ...control,
              environment: validatorInput.environment,
              cliSessionId: passSession,
              prompt:
                `You wrote no Validation Plan. Write the plan now, as one JSON document, to ${planPath}. ` +
                "Write the file and nothing else. Do not answer with the plan in a message.",
            }),
          );
          invocations.push(reminder);
          planResult = await uv.sandbox.exec(ref, { file: "cat", args: [planPath] });
        }

        await recordAgentSession(
          { sessions: uv.sessions, logger: dependencies.logger, stages: uv.stages, events: dependencies.events },
          {
            tenantId: input.tenantId,
            productId: input.productId,
            runId: input.runId,
            role: "validator",
            attempt: input.attempt,
            runner: runner.name,
            idempotencyKey: passKey,
            sandboxId: input.spriteId,
            egress: { sandbox: uv.sandbox, ref, allowList: input.egress?.allowed ?? null },
          },
          invocations,
        );

        // docs/specs/provider-unreachable.md. A session that could not reach the model provider
        // proves nothing either, so the pass runs no check. The workflow retries it.
        const providerUnreachable = providerUnreachableOf(invocations);
        if (providerUnreachable !== null) {
          return {
            passed: false,
            results: [],
            hasFailure: false,
            hasManual: false,
            hasBlocked: false,
            summary: "The User Validator session could not reach the model provider.",
            failures: [],
            sessionId: passSessionId,
            previewUrl: null,
            hang: null,
            providerUnreachable,
          };
        }
        // docs/specs/agent-session-usage-and-hangs.md. A hung session proves nothing, so the pass
        // runs no check and records no result. The `finally` below stops the early preview.
        const hang = hangOf(invocations);
        if (hang !== null) {
          return {
            passed: false,
            results: [],
            hasFailure: false,
            hasManual: false,
            hasBlocked: false,
            summary: `The User Validator session wrote no output for ${describeSilenceLimit(hang.silenceLimitMs)}, so Factoree stopped it.`,
            failures: [],
            sessionId: passSessionId,
            previewUrl: null,
            hang,
          };
        }
      }

      /**
       * DI-15.23 and docs/specs/by-eye-criteria-and-selector-recheck.md. One bounded round: the live
       * CLI session resumes with the message. When it cannot resume, and wrote nothing, one fresh
       * session gets the normal prompt and then the same message.
       */
      const askOnce = async (round: {
        /** The step name of the round's resume. Its fresh session adds "-fresh". */
        name: string;
        /** The live CLI session. A runner that never learned a CLI session identifier names it by its process, and that cannot be resumed. */
        last: AgentSessionRef;
        message: { prompt: string; promptVersion: string };
        /** The plan path the normal prompt of a fresh session names. */
        freshPlanPath: string;
        key: string;
        read: () => Promise<CommandResult>;
        into: AgentRunResult[];
        freshLog: string;
        logFields: Record<string, unknown>;
      }): Promise<CommandResult> => {
        let resumed: AgentRunResult | null = null;
        const last = round.last.sessionId === round.last.processId ? null : round.last.sessionId;
        if (last !== null) {
          // docs/specs/agent-reattach.md, DI-15.24. The CLI keeps its session in the sandbox, so any worker resumes it.
          resumed = await steps.step(round.name, { key: round.key, continues: last }, (control) =>
            runner.resume({ ...invocation, ...control, environment: validatorInput.environment, cliSessionId: last, prompt: round.message.prompt }),
          );
          round.into.push(resumed);
        }
        let read = await round.read();
        // docs/specs/provider-unreachable.md. A resume that could not reach the model provider
        // leaves the fallback too, as a hung one does: a fresh session would meet the same outage
        // and be thrown away by the retry. The caller reads the outage from `into` and returns it.
        const resumeFailed =
          resumed === null ||
          (!resumed.completed && !resumed.cancelled && resumed.outcome !== "hung" && resumed.outcome !== "unreachable");
        if (resumeFailed && read.exitCode !== 0 && !steps.stopRequested) {
          dependencies.logger.warn(round.freshLog, { ...round.logFields, resumed: resumed !== null });
          await recordRunEvent(dependencies.events, {
            tenantId: input.tenantId,
            subject: { runId: input.runId },
            stage: "USER_VALIDATING",
            attempt: input.attempt,
            role: "validator",
            kind: "retry_started",
            message: "The validator session could not be resumed, so Factoree started one fresh validator session.",
            detail: { what: "validator session", reason: round.freshLog },
            idempotencyKey: `${round.key}:fresh`,
          });
          const freshInput = buildUserValidatorInput({
            goal: input.goal,
            validationContract: storedContract.document,
            primaryRepositoryPath: promptPath,
            planPath: round.freshPlanPath,
            previewBaseUrl,
            actionPolicy,
            projectTestSecrets,
            accounts: accountNames,
            fakes,
            imageFiles: input.imageFiles ?? [],
            egress: input.egress ?? null,
            ...(targetLines === undefined ? {} : { targets: targetLines, setServer: planRules?.setServer ?? null }),
            verifyCommands,
            ...(input.proof === true ? { verifyNotRun: true } : {}),
            probes,
            registryMappings,
          });
          const promptVersion = `${freshInput.promptVersion}+${round.message.promptVersion}`;
          const fresh = await steps.step(`${round.name}-fresh`, { key: round.key, continues: null }, (control) =>
            runner.run({
              ...invocation,
              ...control,
              prompt: `${freshInput.prompt}\n\n${round.message.prompt}`,
              promptVersion,
              environment: freshInput.environment,
            }),
          );
          round.into.push(fresh);
          await uv.executions.record({
            tenantId: input.tenantId,
            runId: input.runId,
            role: "validator",
            runner: runner.name,
            model: null,
            sessionRef: fresh.session.sessionId,
            promptVersion,
            durationMs: fresh.durationMs,
            finalResult: {
              completed: fresh.completed,
              exitCode: fresh.exitCode,
              cancelled: fresh.cancelled,
              summary: fresh.summary,
            },
            idempotencyKey: round.key,
          });
          read = await round.read();
        }
        return read;
      };

      // `ValidationContract.version` stays the literal `1` of SDD section 24, so the stored row's
      // numeric `version` column must be dropped here rather than passed through.
      const frozenContract: ValidationContract = {
        version: 1,
        runId: storedContract.runId,
        workItem: storedContract.workItem,
        goal: storedContract.goal,
        assertions: storedContract.assertions,
      };

      // docs/specs/qa-sweep.md, DI-21.615. A stored plan passed with its frozen checks, and can hold a
      // corrected selector, so a replay takes it as it is.
      const planOf = (result: CommandResult): string | null => (result.exitCode === 0 ? withFrozenChecks(result.stdout, frozenContract, planRules) : null);
      let planText = replay ? replayText : planOf(planResult);
      let rejectedPlanReason: string | undefined;
      // The live CLI session of the pass, which a later round resumes.
      // A replay has no live session, so a selector re-check starts one fresh session.
      let liveSession: AgentSessionRef = invocations.at(-1)?.session ?? { sessionId: "replay", processId: "replay", runner: runner.name };

      // DI-15.23, amending SDD section 36. A plan the rules reject proves nothing, although the
      // change may be correct (FAC-63). Factoree asks the validator once for a corrected plan, with
      // the exact reasons, inside this pass. The frozen contract and the plan rules stay as they
      // are, and the repair budget is not touched. A stop gets no correction round.
      const refused = planText === null ? null : planRejectionOf(planText, frozenContract, accountNames, planRules, verifyCommands, probeNames);
      // DI-21.688. A plan that the rules accept stays usable, whatever its correction brings.
      const usablePlan = refused === null ? planText : null;
      const firstRejection = refused ?? (usablePlan === null ? null : copiedOutputOf(usablePlan, frozenContract, accountNames, planRules, verifyCommands, probeNames));
      const stopped = steps.stopRequested || invocations.some((result) => result.cancelled);
      // A replayed plan passed once, so it gets no correction round: a rejection blocks the pass.
      if (firstRejection !== null && !stopped && !replay) {
        const reasons = firstRejection.map((reason) => uv.redactor.redactText(reason));
        rejectedPlanReason = reasons.join(" ");
        const logFields = {
          tenant_id: input.tenantId,
          product_id: input.productId,
          run_id: input.runId,
          step: "user_validate",
          attempt: input.attempt,
        };
        dependencies.logger.warn("validation plan rejected; asking the validator to correct it", {
          ...logFields,
          reasons,
        });
        await recordRunEvent(dependencies.events, {
          tenantId: input.tenantId,
          subject: { runId: input.runId },
          stage: "USER_VALIDATING",
          attempt: input.attempt,
          role: "validator",
          kind: "plan_rejected",
          message: `Factoree rejected the validation plan and asked the validator to correct it: ${reasons.join(" ")}`,
          detail: { problems: reasons, round: "first" },
          idempotencyKey: `run:${input.runId}:validate:${String(input.attempt)}:${afterHang ? "after-hang:" : ""}plan-rejected`,
        });

        // A new file, so a session that writes nothing cannot leave the rejected plan in place.
        const correctedPlanPath = `${validationDirectory}/${planBase}-corrected.json`;
        const correction = buildPlanCorrection({
          reasons,
          assertions: storedContract.assertions,
          planPath: correctedPlanPath,
        });
        const correctionKey = planCorrectionSessionKey(input.runId, input.attempt, afterHang, unreachableRetry);
        const readCorrectedPlan = () => uv.sandbox.exec(ref, { file: "cat", args: [correctedPlanPath] });

        const correctionInvocations: AgentRunResult[] = [];
        const correctedResult = await askOnce({
            name: "correction",
            last: invocations.at(-1)!.session,
            message: correction,
            freshPlanPath: correctedPlanPath,
            key: correctionKey,
            read: readCorrectedPlan,
            into: correctionInvocations,
            freshLog: "the validator session cannot be resumed; starting one fresh session to correct the plan",
            logFields,
          });

        await recordAgentSession(
          { sessions: uv.sessions, logger: dependencies.logger, stages: uv.stages, events: dependencies.events },
          {
            tenantId: input.tenantId,
            productId: input.productId,
            runId: input.runId,
            role: "validator",
            attempt: input.attempt,
            runner: runner.name,
            idempotencyKey: correctionKey,
            sandboxId: input.spriteId,
            egress: { sandbox: uv.sandbox, ref, allowList: input.egress?.allowed ?? null },
          },
          correctionInvocations,
        );

        // docs/specs/provider-unreachable.md. An outage while the validator corrects its plan is
        // not a rejected plan. It passes up as a provider failure, so the workflow retries the
        // pass instead of reading it as "wrote no corrected plan" and starting a repair.
        const correctionUnreachable = providerUnreachableOf(correctionInvocations);
        if (correctionUnreachable !== null) {
          return {
            passed: false,
            results: [],
            hasFailure: false,
            hasManual: false,
            hasBlocked: false,
            summary: "The User Validator session could not reach the model provider while it corrected its plan.",
            failures: [],
            sessionId: passSessionId,
            previewUrl: null,
            hang: null,
            providerUnreachable: correctionUnreachable,
          };
        }

        const correctionHang = hangOf(correctionInvocations);
        if (correctionHang !== null) {
          return {
            passed: false,
            results: [],
            hasFailure: false,
            hasManual: false,
            hasBlocked: false,
            summary: `The User Validator session wrote no output for ${describeSilenceLimit(correctionHang.silenceLimitMs)} while it corrected its plan, so Factoree stopped it.`,
            failures: [],
            sessionId: passSessionId,
            previewUrl: null,
            hang: correctionHang,
          };
        }

        planText = planOf(correctedResult);
        const secondRejection = planText === null ? null : planRejectionOf(planText, frozenContract, accountNames, planRules, verifyCommands, probeNames);
        liveSession = correctionInvocations.at(-1)?.session ?? liveSession;
        if (planText === null || secondRejection !== null) {
          const problems = secondRejection === null ? ["The validator wrote no corrected Validation Plan."] : secondRejection;
          await recordRunEvent(dependencies.events, {
            tenantId: input.tenantId,
            subject: { runId: input.runId },
            stage: "USER_VALIDATING",
            attempt: input.attempt,
            role: "validator",
            kind: "plan_rejected",
            message: `Factoree rejected the corrected validation plan: ${problems.join(" ")}`,
            detail: { problems, round: "correction" },
            idempotencyKey: `run:${input.runId}:validate:${String(input.attempt)}:${afterHang ? "after-hang:" : ""}corrected-plan-rejected`,
          });
          dependencies.logger.warn("the corrected validation plan was rejected", {
            ...logFields,
            reasons:
              secondRejection === null
                ? ["The validator wrote no corrected Validation Plan."]
                : secondRejection.map((reason) => uv.redactor.redactText(reason)),
          });
          if (usablePlan !== null) {
            planText = usablePlan;
            rejectedPlanReason = undefined;
          }
        } else {
          dependencies.logger.info("the corrected validation plan was accepted", logFields);
        }
      }

      // docs/specs/by-eye-criteria-and-selector-recheck.md. The one selector re-check round of the
      // pass. The validator gets the failed step, the error, the final screenshot and the page
      // HTML in this sandbox, and writes the corrected entries. The domain checks and runs them.
      // docs/specs/provider-unreachable.md. An outage during the one selector re-check is not a
      // rejected answer. The closure records it here; the pass reads it after validation runs and
      // returns a provider failure, instead of letting the stood-down failure start a repair.
      let recheckUnreachable: AgentProviderUnreachable = null;
      const selectorRecheck: SelectorRecheck = async (requests) => {
        const recheckDirectory = `${validationDirectory}/${selectorRecheckDirectoryName(afterHang, unreachableRetry)}`;
        const logFields = { tenant_id: input.tenantId, product_id: input.productId, run_id: input.runId, step: "user_validate", attempt: input.attempt };
        await uv.sandbox.exec(ref, { file: "mkdir", args: ["-p", recheckDirectory] });
        await recordRunEvent(dependencies.events, {
          tenantId: input.tenantId,
          subject: { runId: input.runId },
          stage: "USER_VALIDATING",
          attempt: input.attempt,
          role: "validator",
          kind: "selector_recheck",
          message: `Browser checks failed only on their selectors, so the validator may correct the selectors of ${requests.map((request) => request.assertionId).join(", ")} once.`,
          detail: { assertionKeys: requests.map((request) => request.assertionId) },
          idempotencyKey: `run:${input.runId}:validate:${String(input.attempt)}:${afterHang ? "after-hang:" : ""}selector-recheck`,
        });
        const failures = [];
        for (const request of requests) {
          const base = `${recheckDirectory}/${fileSafe(request.assertionId)}`;
          let screenshotPath: string | null = null;
          if (request.screenshot !== null) {
            try {
              await writeBinaryFile(uv.sandbox, ref, `${base}-final.png`, request.screenshot);
              screenshotPath = `${base}-final.png`;
            } catch (error) {
              dependencies.logger.warn("the final screenshot did not reach the sandbox for the selector re-check", {
                ...logFields,
                assertion_id: request.assertionId,
                error: String(error),
              });
            }
          }
          let htmlPath: string | null = null;
          if (request.pageHtml !== null) {
            await uv.sandbox.writeFile(ref, `${base}.html`, request.pageHtml);
            htmlPath = `${base}.html`;
          }
          failures.push({
            assertionId: request.assertionId,
            entry: JSON.stringify(request.entry),
            step: `step ${String(request.failure.index + 1)}, ${request.failure.action} \`${request.failure.selector}\``,
            error: request.error,
            screenshotPath,
            htmlPath,
          });
        }
        // DI-21.273. The step name and the answer file carry a hash of what the re-check asks. An
        // attempt after a worker stop runs the browser checks again, and when other selectors fail,
        // the answer of the earlier attempt must not replay or be read for them.
        const asked = selectorRecheckHashOf(requests);
        const answerPath = `${recheckDirectory}/corrected-entries-${asked}.json`;
        const recheck = buildSelectorRecheck({ failures, answerPath });
        const recheckKey = selectorRecheckSessionKey(input.runId, input.attempt, afterHang, unreachableRetry);
        const recheckInvocations: AgentRunResult[] = [];
        const read = await askOnce({
            name: `selector-recheck-${asked}`,
            last: liveSession,
            message: recheck,
            freshPlanPath: planPath,
            key: recheckKey,
            read: () => uv.sandbox.exec(ref, { file: "cat", args: [answerPath] }),
            into: recheckInvocations,
            freshLog: "the validator session cannot be resumed; starting one fresh session for the selector re-check",
            logFields,
          });
        await recordAgentSession(
          { sessions: uv.sessions, logger: dependencies.logger, stages: uv.stages, events: dependencies.events },
          {
            tenantId: input.tenantId,
            productId: input.productId,
            runId: input.runId,
            role: "validator",
            attempt: input.attempt,
            runner: runner.name,
            idempotencyKey: recheckKey,
            sandboxId: input.spriteId,
            egress: { sandbox: uv.sandbox, ref, allowList: input.egress?.allowed ?? null },
          },
          recheckInvocations,
        );
        const recheckProviderUnreachable = providerUnreachableOf(recheckInvocations);
        if (recheckProviderUnreachable !== null) {
          recheckUnreachable = recheckProviderUnreachable;
          return { text: null, problem: "the validator could not reach the model provider during the selector re-check" };
        }
        const recheckHang = hangOf(recheckInvocations);
        if (recheckHang !== null) {
          return { text: null, problem: `the validator session wrote no output for ${describeSilenceLimit(recheckHang.silenceLimitMs)}` };
        }
        return read.exitCode === 0
          ? { text: read.stdout, problem: null }
          : { text: null, problem: "the validator wrote no corrected entries" };
      };

      // Step 9. Executes the plan against the frozen contract.
      const sessionMs = Date.now() - sessionStarted;
      const executionStarted = Date.now();
      // From here the pass owns the early preview, and it stops the preview on every path.
      const handedOver = earlyPreview;
      earlyPreview = undefined;
      const userValidationDependencies = {
        sandbox: uv.sandbox,
        browser: uv.browser,
        fetchImpl: uv.fetchImpl,
        probe: uv.probe,
        redactor: uv.redactor,
        logger: dependencies.logger,
        registryMappings,
      };
      // docs/specs/sandbox-memory-and-size.md. A check the kernel killed out of memory, or that hit a
      // full disk, ends the run with no repair and starts a setup run of the repository.
      const sandboxFaultOf = async (error: unknown): Promise<never> => {
        if (!(error instanceof SandboxFaultError)) throw error;
        const message = await reportSandboxFault({
          recorder: dependencies.events,
          sink: dependencies.onSandboxFault,
          tenantId: input.tenantId,
          productId: input.productId,
          repositoryFullName: null,
          subject: { runId: input.runId },
          stage: "VALIDATING",
          attempt: input.attempt,
          ...error.check,
          fault: error.fault,
          peak: await readSandboxPeak(uv.sandbox, ref),
          idempotencyKey: `run:${input.runId}:validate:${input.attempt}:sandbox-fault`,
        });
        throw new RunConfigurationError(message);
      };
      // docs/specs/change-sets.md, slice 6. A change set runs each group in turn, then the in-between check.
      const setOutcome =
        setCheck === undefined
          ? null
          : await timeStage(
              uv.stages,
              dependencies.logger,
              { tenantId: input.tenantId, runId: input.runId, stage: "browser_assertions", attempt: input.attempt, sandboxId: input.spriteId },
              () =>
                runSetUserValidation(userValidationDependencies, {
                  runId: input.runId,
                  tenantId: input.tenantId,
                  ref,
                  targetsPath: promptPath,
                  contract: frozenContract,
                  planText,
                  ...(rejectedPlanReason === undefined ? {} : { rejectedPlanReason }),
                  environment: projectTestSecrets,
                  timeoutMs: input.timeoutMs,
                  signal: context.cancellationSignal,
                  forYourEye,
                  selectorRecheck,
                  facts: setCheck,
                  edges: input.edges ?? [],
                  changed: input.changedTargets ?? setCheck.targets.map((target) => target.repository),
                }),
            ).catch(sandboxFaultOf);
      const outcome = setOutcome ?? await timeStage(
        uv.stages,
        dependencies.logger,
        { tenantId: input.tenantId, runId: input.runId, stage: "browser_assertions", attempt: input.attempt, sandboxId: input.spriteId },
        () =>
          runUserValidation(
            {
              sandbox: uv.sandbox,
              browser: uv.browser,
              fetchImpl: uv.fetchImpl,
              probe: uv.probe,
              redactor: uv.redactor,
              logger: dependencies.logger,
            },
            {
              runId: input.runId,
              tenantId: input.tenantId,
              ref,
              primaryPath: input.primaryPath,
              contract: frozenContract,
              preview: input.preview,
              planText,
              environment: projectTestSecrets,
              timeoutMs: input.timeoutMs,
              ...(handedOver === undefined ? {} : { earlyPreview: handedOver }),
              ...(rejectedPlanReason === undefined ? {} : { rejectedPlanReason }),
              accounts: input.accounts ?? [],
              ...(input.browserLimits === undefined ? {} : { browserLimits: input.browserLimits }),
              // Issue #44, DI-21.71. A stop reaches the check loop and the browser, so the
              // activity ends as cancelled within seconds instead of after its checks.
              signal: context.cancellationSignal,
              forYourEye,
              selectorRecheck,
              verifyCommands,
              probes,
              ...(input.proof === true ? { rerunFailed: true } : {}),
            },
          ),
      ).catch(sandboxFaultOf);
      // docs/specs/agent-reattach.md. Checks that a worker shutdown stopped prove nothing, so none is
      // persisted: the next attempt runs them again.
      if (context.cancellationSignal.aborted && !steps.stopRequested) throw new AgentWaitAbortedError("checks");

      // docs/specs/provider-unreachable.md. The selector re-check could not reach the provider, so
      // the stood-down failure is not evidence. The pass reports the outage and persists no bogus
      // outcome, so the workflow retries it instead of starting a repair.
      if (recheckUnreachable !== null) {
        return {
          passed: false,
          results: [],
          hasFailure: false,
          hasManual: false,
          hasBlocked: false,
          summary: "The User Validator session could not reach the model provider during the selector re-check.",
          failures: [],
          sessionId: passSessionId,
          previewUrl: previewBaseUrl,
          hang: null,
          providerUnreachable: recheckUnreachable,
        };
      }

      // docs/specs/check-faults.md. The hash of each entry that ran, so a later attempt can tell an
      // unchanged check. A change set reports no single plan, and its rows hold no hash.
      const ranPlan = "plan" in outcome ? outcome.plan : undefined;
      const entryHashes = new Map((ranPlan?.entries ?? []).map((entry) => [entry.assertionId, planEntrySha256Of(entry)]));
      // Only a browser or an http check flips across attempts (docs/specs/check-faults.md, Out).
      const flipHashes = new Map(
        (ranPlan?.entries ?? []).filter((entry) => entry.kind === "browser" || entry.kind === "http").map((entry) => [entry.assertionId, entryHashes.get(entry.assertionId)!]),
      );
      const flipped =
        dependencies.results === undefined || input.attempt <= 1 || !outcome.outcomes.some((candidate) => candidate.result === "FAIL")
          ? []
          : flippedAssertions(outcome.outcomes, flipHashes, await dependencies.results.listForRun(input.tenantId, input.runId), input.attempt);

      // Step 10. Persists every outcome, keyed on the row identifier of the matching stored
      // assertion, never on the contract-level identifier.
      const rowIdByAssertionId = new Map(
        storedContract.assertions.map((assertion) => [assertion.id, assertion.rowId]),
      );
      for (const assertionOutcome of outcome.outcomes) {
        const validationAssertionId = rowIdByAssertionId.get(assertionOutcome.assertionId);
        if (validationAssertionId === undefined) {
          throw new Error(
            `The outcome names assertion "${assertionOutcome.assertionId}", which the frozen ` +
              "contract does not contain.",
          );
        }
        await uv.evidencePersistence.persistAssertionOutcome({
          tenantId: input.tenantId,
          runId: input.runId,
          validationAssertionId,
          outcome: assertionOutcome,
          attempt: input.attempt,
          planEntrySha256: entryHashes.get(assertionOutcome.assertionId) ?? null,
        });
      }

      // docs/specs/by-eye-criteria-and-selector-recheck.md. Each capture of this attempt, captured or
      // not, so the Proof Pack shows the last attempt.
      for (const capture of outcome.forYourEye ?? []) {
        await uv.evidencePersistence.persistForYourEye({
          tenantId: input.tenantId,
          runId: input.runId,
          capture,
          attempt: input.attempt,
        });
      }

      // docs/specs/pr-review-merge-and-deploy.md, D1, DI-21.116. The plan of a pass that passed is
      // stored for the run, so a bring-current check replays it with no agent.
      if ((outcome.passed || input.proof === true) && outcome.plan !== undefined && dependencies.plans !== undefined) {
        await dependencies.plans.savePassingPlan(input.tenantId, input.runId, outcome.plan);
      }

      dependencies.logger.info("user validation finished", {
        tenant_id: input.tenantId,
        product_id: input.productId,
        run_id: input.runId,
        step: "user_validate",
        passed: outcome.passed,
        validator_session_ms: sessionMs,
        execution_ms: Date.now() - executionStarted,
        total_ms: Date.now() - started,
      });
      for (const assertionOutcome of outcome.outcomes.filter((candidate) => candidate.result === "UNSTABLE")) {
        await recordRunEvent(dependencies.events, {
          tenantId: input.tenantId,
          subject: { runId: input.runId },
          stage: "USER_VALIDATING",
          attempt: input.attempt,
          role: "validator",
          kind: "check_unstable",
          message: `${assertionOutcome.assertionId} gave a different result when Factoree ran it again, so it counts as unstable and starts no repair.`,
          detail: { assertionKey: assertionOutcome.assertionId, reason: assertionOutcome.reason },
          idempotencyKey: `run:${input.runId}:validate:${String(input.attempt)}:${afterHang ? "after-hang:" : ""}unstable:${assertionOutcome.assertionId}`,
        });
      }

      return {
        passed: outcome.passed,
        results: outcome.outcomes.map((assertionOutcome) => ({
          assertionId: assertionOutcome.assertionId,
          result: assertionOutcome.result,
          reason: assertionOutcome.reason,
          ...(setOutcome?.servedBy[assertionOutcome.assertionId] === undefined ? {} : { target: setOutcome.servedBy[assertionOutcome.assertionId] }),
        })),
        ...(setOutcome === null || setOutcome.inBetweenFailedConsumers.length === 0 ? {} : { inBetweenFailedConsumers: setOutcome.inBetweenFailedConsumers }),
        // DI-21.149. A failed in-between check is a failure a repair can fix.
        hasFailure:
          outcome.outcomes.some((assertionOutcome) => assertionOutcome.result === "FAIL") || (setOutcome?.inBetweenFailures.length ?? 0) > 0,
        hasManual: outcome.outcomes.some(
          (assertionOutcome) => assertionOutcome.result === "MANUAL_REQUIRED",
        ),
        hasBlocked: outcome.outcomes.some((assertionOutcome) => assertionOutcome.result === "BLOCKED"),
        ...(outcome.outcomes.some((assertionOutcome) => assertionOutcome.configurationFault === true) ? { blockedByConfiguration: true } : {}),
        hasUnstable: outcome.outcomes.some((assertionOutcome) => assertionOutcome.result === "UNSTABLE"),
        ...(flipped.length === 0 ? {} : { flipped }),
        summary: outcome.summary,
        failures: outcome.failures,
        sessionId: passSessionId,
        previewUrl: previewBaseUrl,
        hang: null,
        fakes: setOutcome?.fakes ?? fakes,
        ...(setOutcome === null || setOutcome.notes.length === 0 ? {} : { setCheckNotes: setOutcome.notes }),
      };
    } finally {
      await previewStage;
      // A failure before the pass leaves the early preview with nobody to stop it.
      const orphan = earlyPreview;
      if (orphan !== undefined && uv !== undefined) {
        await orphan
          .then((handle) => stopPreview(uv.sandbox, { id: input.spriteId, adapter: input.adapter, workspacePath: input.workspacePath }, handle))
          .catch(() => undefined);
      }
      if (!isBackgroundRunId(input.runId)) metrics.validationDuration.observe(labels, (Date.now() - started) / 1000);
    }
  };

/**
 * DI-21.273. The first 16 hex characters of the SHA-256 of the failed assertions of one selector
 * re-check, with the step, action and selector each failed on. The error text and the page are left
 * out: they change between two runs of the same failure.
 */
export const selectorRecheckHashOf = (requests: ReadonlyArray<SelectorRecheckRequest>): string =>
  createHash("sha256")
    .update(JSON.stringify(requests.map((request) => [request.assertionId, request.failure.index, request.failure.action, request.failure.selector])))
    .digest("hex")
    .slice(0, 16);
