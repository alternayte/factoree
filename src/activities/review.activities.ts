import { isBackgroundRunId } from "~/domain/runs/background-run.js";
import type { Logger } from "~/telemetry/logger.js";
import type { RegistryMappingSource } from "~/domain/products/registry-mappings.js";
import { metrics } from "~/telemetry/metrics.js";
import type { ValidationContractStore } from "~/domain/validation/validation-contract-store.js";
import type { ValidationContract } from "~/domain/validation/validation-contract.js";
import type { Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";
import type { AgentRunResult, AgentRunner, AgentRunnerRegistry } from "~/domain/runs/agent-runner.js";
import {
  agentSessionKey,
  describeSilenceLimit,
  reviewerReportName,
  triageReportName,
  triageSessionKey,
  type AgentSessionStore,
} from "~/domain/runs/agent-session.js";
import {
  hangOf,
  killedSession,
  providerUnreachableOf,
  recordAgentSession,
  recordSessionRetries,
  type AgentHang,
  type AgentProviderUnreachable,
} from "./agent-session-recording.js";
import { runAgentActivity, sessionDeadlineOf, type AgentSessionSteps } from "./agent-session-steps.js";
import { UnknownAgentRunnerError } from "~/domain/runs/agent-runner.js";
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";
import type { AgentExecutionRepository } from "~/domain/runs/agent-execution.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import type { Redactor } from "~/telemetry/redaction.js";
import { buildActionPolicy, type ActionPolicy } from "~/domain/policy/action-policy.js";
import { registerProjectSecrets } from "~/domain/products/redaction-loader.js";
import { buildReviewerInput } from "~/domain/review/reviewer-input.js";
import {
  captureSetDiff,
  captureSourceDiff,
  setFingerprintOf,
  worktreeFingerprint,
  worktreeGitStateFingerprint,
  type DiffTarget,
} from "~/domain/review/source-diff.js";
import {
  guideOfChangedFiles,
  parseReviewReport,
  ReviewReportInvalidError,
  type ReviewFinding,
  type ReviewGuideEntry,
  type ReviewTestEdit,
  testEditsOf,
} from "~/domain/review/review-report.js";
import { decideReview, failureLine } from "~/domain/review/blocking.js";
import { testPathsIn } from "~/domain/validation/original-tests.js";
import { readTestFileChanges } from "~/domain/validation/read-test-file-changes.js";
import type { ReviewFindingStore } from "~/domain/review/review-finding-store.js";
import { attachRunnerEnvironment } from "~/domain/products/runner-credentials.js";
import type { RunStageStore } from "~/domain/runs/run-stage.js";
import type { PrReviewFinding, TriagedFinding } from "~/domain/pull-requests/pr-follow-up.js";
import { decideTriage, parseTriageReport, TRIAGE_REPORT_SCHEMA_TEXT, TriageReportInvalidError } from "~/domain/review/triage-report.js";
import { renderTriagePrompt, TRIAGE_PROMPT_VERSION } from "~/prompts/triage.js";
import { recordRunEvent, type RunEventRecorder } from "~/domain/diagnostics/run-event.js";

/**
 * SDD section 40. The Reviewer runs in a fresh session, against the goal, the frozen Validation
 * Contract, the Context Contract, the constraints, the source diff, the deterministic
 * verification result, and the user-validation evidence. No field of this interface can hold an
 * Implementer transcript or an Implementer summary. An absent field is the guarantee, and this
 * interface adds none.
 */
/** docs/specs/self-retro.md, DI-21.443. Every file under src/prompts/ of a worktree, by its path. */
const FILE_MARK = "\n@@factoree-prompt-file ";
const readPromptFiles = async (sandbox: Sandbox, ref: SandboxRef, worktree: string): Promise<Map<string, string>> => {
  const result = await sandbox.exec(ref, {
    file: "sh",
    args: ["-c", 'cd "$1" && for f in src/prompts/*.ts; do [ -f "$f" ] && printf "\n@@factoree-prompt-file %s\n" "$f" && cat "$f"; done; true', "sh", worktree],
    cwd: "/",
  });
  const files = new Map<string, string>();
  for (const part of result.stdout.split(FILE_MARK).slice(1)) {
    const newline = part.indexOf("\n");
    if (newline > 0) files.set(part.slice(0, newline).trim(), part.slice(newline + 1));
  }
  return files;
};

export interface ReviewActivityInput {
  runId: string;
  tenantId: string;
  productId: string;
  runnerName: string;
  spriteId: string;
  adapter: string;
  workspacePath: string;
  primaryPath: string;
  baseSha: string;
  /**
   * docs/specs/change-sets.md. Every target of a change set, at its base SHA, in this check sprite.
   * The reviewer reads the diff of each one. Absent for a run with one target.
   */
  targets?: DiffTarget[];
  goal: string;
  contextContract: string | null;
  constraints: string[];
  /** docs/specs/requirements-without-a-check.md. The criteria that no check proves. Absent when there is none. */
  requirements?: string[];
  verificationSummary: string;
  /**
   * docs/specs/run-speed.md. The reviewer no longer reads it. A Run that began before that change
   * still sends it on its serial path, and the prompt ignores it.
   */
  validationEvidence?: string[];
  repositoryInstructions: string;
  timeoutMs: number;
  /** docs/specs/agent-reattach.md. The absolute Run deadline. Absent in an older history. */
  deadline?: number;
  /** The review pass this attempt belongs to. The first pass is 1. SDD section 42. */
  attempt: number;
  /** docs/specs/self-retro.md. True for a `self-improvement` work item: the prompt adds the veto rules. */
  selfImprovement?: boolean;
  /**
   * docs/specs/agent-session-usage-and-hangs.md. True for the one fresh session that follows a
   * hung one in the same pass. It writes its own report file and its own rows.
   */
  afterHang?: boolean;
  /** DI-21.689. True for the one fresh session that follows a killed one. It writes its own files and rows too. */
  afterKill?: boolean;
  /**
   * docs/specs/provider-unreachable.md. 1 or 2 for the fresh session that follows an unreachable
   * provider. It writes its own files and its own rows, as the session after a hang does.
   */
  unreachableRetry?: number;
  /**
   * docs/specs/work-item-images-and-links.md. One line per image file of the sandbox. Absent in a
   * history recorded before the images existed.
   */
  imageFiles?: string[];
}

export interface ReviewActivityOutput {
  /** Factoree's own decision, from `decideReview`. It never comes from the agent verdict. */
  passed: boolean;
  verdict: "pass" | "fail";
  findingCount: number;
  blockingCount: number;
  summary: string;
  /**
   * docs/specs/proof-pack-and-visual-evidence.md. The Reviewer's description of the change,
   * redacted. Empty when the report was not usable.
   */
  changeDescription: string;
  /**
   * docs/specs/pr-body-for-humans.md, DI-21.219. The reviewer's reading guide, redacted, with each
   * entry whose path is not a changed file dropped. Absent in a history from before it existed.
   */
  whereToLook?: ReviewGuideEntry[];
  /**
   * docs/specs/commit-format.md. The breaking changes the reviewer cited, redacted, each in a changed
   * file. Absent in a history from before it existed, and when the report was not usable.
   */
  breaking?: ReviewGuideEntry[];
  failures: string[];
  sessionId: string;
  /** False when the report is absent or fails to parse. DI-8.7 owns this path. */
  reportUsable: boolean;
  reportProblem: string | null;
  /** Every path the change touched, relative to the primary worktree. */
  changedFiles: string[];
  /**
   * docs/specs/check-file-policy.md. The test files of the base that the change edits or deletes, as
   * `<owner/repo>/<path>` in a change set. A usable review names them, and the original tests run
   * starts from them. Absent in a history from before it existed, and when the change has none.
   */
  testFiles?: string[];
  /** docs/specs/check-file-policy.md. The criterion each edit of a test file serves, as the reviewer says. Absent with `testFiles`. */
  testEdits?: ReviewTestEdit[];
  /**
   * The git tree object of the primary worktree, taken after the Reviewer session returned. It
   * is the identity of the content the independent review examined. The publication compares it
   * with the tree it captures. An empty value means this review produced no fingerprint.
   */
  worktreeSha: string;
  /**
   * docs/specs/agent-session-usage-and-hangs.md. Set when the Reviewer session wrote no output
   * for the silence limit. The report is then unusable.
   */
  hang: AgentHang;
  /** docs/specs/provider-unreachable.md. Set when the session could not reach the model provider. */
  providerUnreachable?: AgentProviderUnreachable;
  /** DI-21.689. True when the session was killed, and not by Factoree. Absent otherwise. */
  killed?: boolean;
}

/**
 * docs/specs/pr-review-merge-and-deploy.md. The triage of the PR reviewer's findings: a fresh
 * reviewer session in a check sprite of the pull request head. It receives the findings, the change
 * and the repository rules, and no implementer transcript.
 */
export interface TriageActivityInput {
  runId: string;
  tenantId: string;
  productId: string;
  runnerName: string;
  spriteId: string;
  adapter: string;
  workspacePath: string;
  primaryPath: string;
  baseSha: string;
  pullRequestUrl: string;
  reviewerName: string;
  findings: PrReviewFinding[];
  repositoryInstructions: string;
  timeoutMs: number;
  /** docs/specs/agent-reattach.md. The absolute Run deadline. Absent in an older history. */
  deadline?: number;
  afterHang?: boolean;
  /** DI-21.689. True for the one fresh session that follows a killed one. It writes its own files and rows too. */
  afterKill?: boolean;
  /**
   * docs/specs/provider-unreachable.md. 1 or 2 for the fresh session that follows an unreachable
   * provider. It writes its own files and its own rows, as the session after a hang does.
   */
  unreachableRetry?: number;
}

export interface TriageActivityOutput {
  /** Factoree's decision on each finding, in the order of the input. Empty when the report is not usable. */
  decisions: TriagedFinding[];
  reportUsable: boolean;
  reportProblem: string | null;
  hang: AgentHang;
  /** docs/specs/provider-unreachable.md. Set when the session could not reach the model provider. */
  providerUnreachable?: AgentProviderUnreachable;
  /** DI-21.689. True when the session was killed, and not by Factoree. Absent otherwise. */
  killed?: boolean;
}

export interface ReviewActivityDependencies {
  /** docs/specs/registry-mapping.md. The registry mappings of each product. Absent means none. */
  registryMappings?: RegistryMappingSource | undefined;
  /** docs/specs/run-diagnostics.md. The writer of run events, absent in a test that records none. */
  events?: RunEventRecorder | undefined;
  sandbox: Sandbox;
  runners: AgentRunnerRegistry;
  executions: AgentExecutionRepository;
  /** docs/specs/agent-session-usage-and-hangs.md. One row per agent session. */
  sessions: AgentSessionStore;
  /** docs/specs/run-speed.md. The stage rows of each run. */
  stages?: RunStageStore | undefined;
  secrets: SecretStore;
  redactor: Redactor;
  contracts: ValidationContractStore;
  reviewFindings: ReviewFindingStore;
  logger: Logger;
}

const NO_REPORT = "The Reviewer wrote no report.";

/**
 * Redacts the free-text fields of one finding. The Reviewer session receives the Project test
 * secrets in its environment, so a value it echoes into `id`, `requirement`, `evidence`, or
 * `description` must never reach a persisted row, a returned failure line, or a log line. SDD
 * section 60. This must run only after `decideReview` has already used the unredacted finding
 * to decide blocking, because a redaction can change the text of `evidence` and must never
 * change which finding blocks. The redaction returns a new object, so the `finding` inside
 * `decision` stays untouched.
 */
const redactFinding = (redactor: Redactor, finding: ReviewFinding): ReviewFinding => ({
  ...finding,
  id: redactor.redactText(finding.id),
  requirement: redactor.redactText(finding.requirement),
  evidence: redactor.redactText(finding.evidence),
  description: redactor.redactText(finding.description),
});

/** One fresh reviewer session: the review of a run, or the triage of a PR reviewer's findings. */
interface ReviewerSessionInput {
  runId: string;
  tenantId: string;
  productId: string;
  runnerName: string;
  ref: SandboxRef;
  spriteId: string;
  workingDirectory: string;
  primaryPath: string;
  prompt: string;
  promptVersion: string;
  environment: Record<string, string>;
  actionPolicy: ActionPolicy;
  deadline: number;
  attempt: number;
  idempotencyKey: string;
}

/** SDD section 49. An unregistered reviewer runner is a fault in the product settings. */
const reviewerRunnerOf = (dependencies: ReviewActivityDependencies, runnerName: string): AgentRunner => {
  try {
    return dependencies.runners.get(runnerName);
  } catch (error) {
    if (!(error instanceof UnknownAgentRunnerError)) throw error;
    // `RunConfigurationError` routes the Run to `FAILED_CONFIGURATION`, so an operator can repair the name.
    throw new RunConfigurationError(
      `The Product selects the reviewer runner "${runnerName}", which is not registered. ` +
        `Registered runners: ${dependencies.runners.names().join(", ")}. Repair the reviewer runner on the product page.`,
    );
  }
};

/**
 * SDD section 40. Runs one fresh reviewer session as one step, and writes its AgentExecution row
 * and its AgentSession row. A stop cancels its process through `steps`, and a worker shutdown leaves
 * the process to the next attempt (docs/specs/agent-reattach.md). Factoree never resumes a reviewer
 * session and never carries a session reference between sessions.
 */
const runReviewerSession = async (
  dependencies: ReviewActivityDependencies,
  steps: AgentSessionSteps,
  input: ReviewerSessionInput,
): Promise<AgentRunResult> => {
  const runner = reviewerRunnerOf(dependencies, input.runnerName);
  const sessionResult = await steps.step("pass", { key: input.idempotencyKey, continues: null }, (control) =>
    runner.run({
      ...control,
      runId: input.runId,
      tenantId: input.tenantId,
      role: "reviewer",
      sandbox: dependencies.sandbox,
      ref: input.ref,
      workingDirectory: input.workingDirectory,
      // The session reads its model and its provider timeouts from the repository.
      repositoryPath: input.primaryPath,
      prompt: input.prompt,
      promptVersion: input.promptVersion,
      environment: input.environment,
      actionPolicy: input.actionPolicy,
      deadline: input.deadline,
    }),
  );

  await dependencies.executions.record({
    tenantId: input.tenantId,
    runId: input.runId,
    role: "reviewer",
    runner: runner.name,
    model: null,
    sessionRef: sessionResult.session.sessionId,
    promptVersion: input.promptVersion,
    durationMs: sessionResult.durationMs,
    finalResult: {
      completed: sessionResult.completed,
      exitCode: sessionResult.exitCode,
      cancelled: sessionResult.cancelled,
      summary: sessionResult.summary,
    },
    idempotencyKey: input.idempotencyKey,
  });
  await recordAgentSession(
    { sessions: dependencies.sessions, logger: dependencies.logger, stages: dependencies.stages, events: dependencies.events },
    {
      tenantId: input.tenantId,
      productId: input.productId,
      runId: input.runId,
      role: "reviewer",
      attempt: input.attempt,
      runner: runner.name,
      idempotencyKey: input.idempotencyKey,
      sandboxId: input.spriteId,
      // The review activity names no allow list, so its sessions get no host hints.
      egress: { sandbox: dependencies.sandbox, ref: input.ref, allowList: null },
    },
    [sessionResult],
  );
  return sessionResult;
};

/** The dependencies of `runAgentActivity` for a reviewer session. */
const stepDependencies = (dependencies: ReviewActivityDependencies) => ({
  sessions: dependencies.sessions,
  sandbox: dependencies.sandbox,
  logger: dependencies.logger,
  events: dependencies.events,
});

/** SDD section 63 names this file. */
export const createReviewActivities = (dependencies: ReviewActivityDependencies) => ({
  /**
   * SDD section 40 and section 43. Runs a fresh Reviewer session against the frozen Validation
   * Contract and the diff of this Run, then persists every finding through `decideReview`. The
   * activity input carries no Implementer transcript and no Implementer summary. Factoree
   * decides `passed`; the agent `verdict` never decides it. See SDD principle P-01.
   */
  async review(input: ReviewActivityInput): Promise<ReviewActivityOutput> {
    // docs/specs/agent-reattach.md. A worker shutdown leaves the process to the next attempt.
    return await runAgentActivity(
      stepDependencies(dependencies),
      {
        tenantId: input.tenantId,
        runId: input.runId,
        role: "reviewer",
        attempt: input.attempt,
        runner: input.runnerName,
        stage: "REVIEWING",
        label: "reviewer",
        ref: { id: input.spriteId, adapter: input.adapter, workspacePath: input.workspacePath },
      },
      (steps) => reviewOf(dependencies)(input, steps),
    );
  },

  /**
   * docs/specs/pr-review-merge-and-deploy.md, DI-21.110. Runs one fresh reviewer session that keeps
   * only the PR reviewer findings with a concrete defect, a rule and evidence (SDD section 41).
   * Factoree decides each finding from the report. A session that changed the worktree, wrote no
   * report or wrote an invalid one proves nothing, so the answer is not usable.
   */
  async triagePullRequestFindings(input: TriageActivityInput): Promise<TriageActivityOutput> {
    return await runAgentActivity(
      stepDependencies(dependencies),
      {
        tenantId: input.tenantId,
        runId: input.runId,
        role: "reviewer",
        attempt: 0,
        runner: input.runnerName,
        stage: "REVIEWING",
        label: "triage",
        ref: { id: input.spriteId, adapter: input.adapter, workspacePath: input.workspacePath },
      },
      (steps) => triageOf(dependencies)(input, steps),
    );
  },
});

/**
 * docs/specs/agent-reattach.md. One attempt of `review`. `runAgentActivity` decides what a worker
 * shutdown and a retry mean.
 */
const reviewOf = (dependencies: ReviewActivityDependencies) =>
  async (input: ReviewActivityInput, steps: AgentSessionSteps): Promise<ReviewActivityOutput> => {
    const started = Date.now();
    const labels = { tenant_id: input.tenantId, product_id: input.productId };

    try {
      // Step 1. SDD section 60: every Project secret reaches the redactor before any output is
      // captured. This must run before the diff capture below.
      await registerProjectSecrets(
        dependencies.redactor,
        dependencies.secrets,
        input.tenantId,
        input.productId,
        dependencies.logger,
      );

      // Step 2. A Run with no frozen contract cannot reach this activity.
      const storedContract = await dependencies.contracts.findByRun(input.tenantId, input.runId);
      if (storedContract === null) {
        throw new Error(
          `No frozen Validation Contract exists for run "${input.runId}". Review must not start ` +
            "before the contract freezes.",
        );
      }

      // Step 3. DI-8.15: the reviewer role denies `writePrimaryWorktree`. The
      // Reviewer writes only into the review directory, never into the primary worktree.
      const actionPolicy = buildActionPolicy({ role: "reviewer" });

      const ref = { id: input.spriteId, adapter: input.adapter, workspacePath: input.workspacePath };
      // SDD section 30. The runner credential is attached again here, because the attachment lives
      // in the worker process that made it, and another worker can run this activity.
      await attachRunnerEnvironment(
        dependencies.sandbox,
        ref,
        dependencies.secrets,
        input.tenantId,
        input.productId,
        (await dependencies.registryMappings?.forRun(input.tenantId, input.productId, input.runId)),
      );
      const reviewDirectory = `${input.workspacePath}/review`;

      // Step 4. The scratch directory the reviewer session works from. It is never the primary
      // worktree.
      await dependencies.sandbox.exec(ref, {
        file: "mkdir",
        args: ["-p", reviewDirectory],
      });

      // Step 5. A `SourceDiffError` is a real fault, so it must propagate rather than be caught
      // here.
      // docs/specs/change-sets.md. A change set shows the diff of every target, and the guard below
      // covers every target.
      // docs/specs/registry-mapping.md. The diff and the tree are read with the private sources, as
      // the publication captures them.
      const gitDependencies = {
        sandbox: dependencies.sandbox,
        redactor: dependencies.redactor,
        registryMappings: (await dependencies.registryMappings?.forRun(input.tenantId, input.productId, input.runId)) ?? [],
      };
      const setTargets = input.targets !== undefined && input.targets.length > 1 ? input.targets : null;
      const diff =
        setTargets === null
          ? await captureSourceDiff(gitDependencies, { ref, primaryPath: input.primaryPath, baseSha: input.baseSha })
          : await captureSetDiff(gitDependencies, { ref, targets: setTargets });
      const treeFingerprint = (): Promise<string> =>
        setTargets === null
          ? worktreeFingerprint(gitDependencies, { ref, primaryPath: input.primaryPath })
          : setFingerprintOf(setTargets, (path) => worktreeFingerprint(gitDependencies, { ref, primaryPath: path }));
      const gitStateFingerprint = (): Promise<string> =>
        setTargets === null
          ? worktreeGitStateFingerprint(gitDependencies, { ref, primaryPath: input.primaryPath })
          : setFingerprintOf(setTargets, (path) => worktreeGitStateFingerprint(gitDependencies, { ref, primaryPath: path }));

      // Step 6. The staged tree object of the primary worktree, before the Reviewer session
      // runs. The activity compares this to the same fingerprint taken after the session
      // returns. A Reviewer write to the tracked content of the primary worktree is a fact
      // Factoree can detect. docs/specs/agent-reattach.md: a later attempt reads the value the
      // first attempt took, so a write before the worker stopped is still caught.
      const beforeFingerprint = await steps.fact("tree", treeFingerprint);

      // docs/specs/check-file-policy.md. The edited and deleted test files, read from the staged
      // worktree. The prompt asks which criterion each edit serves, and the answer gates nothing.
      const frozenTestPaths = storedContract.assertions.flatMap((assertion) => (assertion.testPath === undefined ? [] : [assertion.testPath]));
      const testFiles: Array<{ path: string; change: "edited" | "deleted" }> = [];
      for (const target of setTargets ?? [{ repository: null, path: input.primaryPath, baseSha: input.baseSha }]) {
        const { changes } = await readTestFileChanges(dependencies, {
          ref,
          path: target.path,
          baseSha: target.baseSha,
          tree: null,
          testPaths: target.repository === null ? frozenTestPaths : testPathsIn(frozenTestPaths, target.repository),
        });
        testFiles.push(...changes.map((change) => ({ path: target.repository === null ? change.path : `${target.repository}/${change.path}`, change: change.change })));
      }

      // The tree object cannot see `HEAD` or the ref set. A Reviewer that commits, resets, or
      // creates a branch changes the base the patch is taken against, and no tree comparison
      // catches that. SDD section 40 requires an independent review, not an edit.
      const beforeGitState = await steps.fact("git-state", gitStateFingerprint);

      // Step 7. The Project test secrets marked for injection. Same rule as the Implementer,
      // SDD section 30.
      const descriptors = await dependencies.secrets.list(input.tenantId, input.productId);
      const projectTestSecrets: Record<string, string> = {};
      for (const descriptor of descriptors) {
        // A credential of another kind reaches its carrier by its own path, never this map.
        if (descriptor.kind !== "test" || !descriptor.injectIntoImplementer) continue;
        const value = await dependencies.secrets.get(input.tenantId, input.productId, descriptor.name);
        if (value !== null) projectTestSecrets[descriptor.name] = value;
      }

      // Defect 3 fix. The report path carries the attempt number, so a stale report from an
      // earlier attempt can never be read as this attempt's report. The prompt below and the
      // `cat` call at step 13 both read this one value.
      // docs/specs/agent-session-usage-and-hangs.md. The fresh session after a hang writes its own
      // report, so a partial report of the hung session is never read.
      const unreachableRetry = input.unreachableRetry ?? 0;
      const afterHang = input.afterHang === true || input.afterKill === true || unreachableRetry > 0;
      await recordSessionRetries(dependencies.events, { tenantId: input.tenantId, runId: input.runId, role: "reviewer", attempt: input.attempt, stage: "REVIEWING", afterHang: input.afterHang === true, afterKill: input.afterKill === true, unreachableRetry });
      const reportPath = `${reviewDirectory}/${reviewerReportName(input.attempt, afterHang, unreachableRetry)}`;
      // docs/specs/self-retro.md, DI-21.443. The prompt files of the reviewed tree, so Factoree can
      // tell a prompt from a helper and find the prompts that import a changed helper.
      const promptFiles = input.selfImprovement === true ? await readPromptFiles(dependencies.sandbox, ref, input.primaryPath) : undefined;
      const reviewerInput = buildReviewerInput({
        goal: input.goal,
        validationContract: storedContract.document,
        contextContract: input.contextContract,
        constraints: input.constraints,
        requirements: input.requirements ?? [],
        sourceDiff: diff.text,
        diffTruncated: diff.truncated,
        changedFiles: diff.changedFiles,
        testFiles,
        verificationSummary: input.verificationSummary,
        repositoryInstructions: input.repositoryInstructions,
        reportPath,
        actionPolicy,
        projectTestSecrets,
        imageFiles: input.imageFiles ?? [],
        selfImprovement: input.selfImprovement === true,
        ...(promptFiles === undefined ? {} : { promptFiles }),
      });

      // Steps 9 to 11. A fresh session, its AgentExecution row and its AgentSession row.
      const sessionResult = await runReviewerSession(dependencies, steps, {
        runId: input.runId,
        tenantId: input.tenantId,
        productId: input.productId,
        runnerName: input.runnerName,
        ref,
        spriteId: input.spriteId,
        workingDirectory: reviewDirectory,
        primaryPath: input.primaryPath,
        prompt: reviewerInput.prompt,
        promptVersion: reviewerInput.promptVersion,
        environment: reviewerInput.environment,
        actionPolicy,
        deadline: sessionDeadlineOf(input),
        attempt: input.attempt,
        idempotencyKey: agentSessionKey(input.runId, "reviewer", input.attempt, afterHang, unreachableRetry),
      });

      // docs/specs/agent-session-usage-and-hangs.md. A hung session proves nothing. The workflow
      // starts one fresh session in the same pass.
      const hang = hangOf([sessionResult]);
      if (hang !== null) {
        return {
          passed: false,
          verdict: "fail",
          findingCount: 0,
          blockingCount: 0,
          summary: "",
          changeDescription: "",
          failures: [],
          sessionId: sessionResult.session.sessionId,
          reportUsable: false,
          reportProblem: `The Reviewer session wrote no output for ${describeSilenceLimit(hang.silenceLimitMs)}, so Factoree stopped it.`,
          changedFiles: diff.changedFiles,
          worktreeSha: "",
          hang,
        };
      }

      // docs/specs/provider-unreachable.md. A session that could not reach the provider proves
      // nothing. The workflow retries it.
      const providerUnreachable = providerUnreachableOf([sessionResult]);
      if (providerUnreachable !== null) {
        return {
          passed: false,
          verdict: "fail",
          findingCount: 0,
          blockingCount: 0,
          summary: "",
          changeDescription: "",
          failures: [],
          sessionId: sessionResult.session.sessionId,
          reportUsable: false,
          reportProblem: "The Reviewer session could not reach the model provider.",
          changedFiles: diff.changedFiles,
          worktreeSha: "",
          hang: null,
          providerUnreachable,
        };
      }

      // Defect 4 fix. A session that did not complete, or that was cancelled, proves nothing.
      // A cancel here is the underlying runner reporting that the live Reviewer session stopped
      // early. `OpenCodeRunner` returns `completed: false` on a timeout. Either way, a report
      // file can still exist on disk from a partial write, and it must never decide the Run. A
      // human stop reaches this same code path, because the activity here handles cancellation
      // itself and returns a normal result rather than throwing, but the workflow already checks
      // `stopRequested` before it reads `reportUsable`, and it takes the stop path first, so this
      // unusable-report result never surfaces as `REVIEW_UNAVAILABLE` on an ordinary human stop.
      if (!sessionResult.completed || sessionResult.cancelled) {
        // DI-21.689. The workflow starts one fresh session after a kill.
        const killed = killedSession(sessionResult);
        return {
          passed: false,
          verdict: "fail",
          findingCount: 0,
          blockingCount: 0,
          summary: "",
          changeDescription: "",
          failures: [],
          sessionId: sessionResult.session.sessionId,
          reportUsable: false,
          reportProblem: sessionResult.cancelled
            ? "The Reviewer session was cancelled."
            : killed
              ? "The Reviewer session was killed (exit 137)."
              : "The Reviewer session did not complete.",
          changedFiles: diff.changedFiles,
          worktreeSha: "",
          hang: null,
          ...(killed ? { killed } : {}),
        };
      }

      // Step 12. The staged tree object of the primary worktree, after the Reviewer session
      // returns and before the report is read. The reviewer role denies `writePrimaryWorktree`.
      // A changed fingerprint proves the tracked content of the primary worktree changed, so
      // Factoree refuses this review and publishes nothing. This check must run before the
      // report is read, so a Reviewer write can never decide the Run.
      const afterFingerprint = await treeFingerprint();
      const afterGitState = await gitStateFingerprint();
      if (afterFingerprint !== beforeFingerprint || afterGitState !== beforeGitState) {
        return {
          passed: false,
          verdict: "fail",
          findingCount: 0,
          blockingCount: 0,
          summary: "",
          changeDescription: "",
          failures: [],
          sessionId: sessionResult.session.sessionId,
          reportUsable: false,
          reportProblem:
            "The Reviewer session changed the primary worktree. The Action Policy of SDD section 29 " +
            "denies that action to the reviewer role, so Factoree refused this review and published " +
            "nothing.",
          changedFiles: diff.changedFiles,
          worktreeSha: "",
          hang: null,
        };
      }

      // Step 13. A missing or unreadable report gives `reportText = null`.
      const reportResult = await dependencies.sandbox.exec(ref, {
        file: "cat",
        args: [reportPath],
      });
      const reportText = reportResult.exitCode === 0 ? reportResult.stdout : null;

      // Step 14. An unusable report is not a repair path. It persists nothing.
      let report;
      if (reportText === null) {
        return {
          passed: false,
          verdict: "fail",
          findingCount: 0,
          blockingCount: 0,
          summary: "",
          changeDescription: "",
          failures: [],
          sessionId: sessionResult.session.sessionId,
          reportUsable: false,
          reportProblem: NO_REPORT,
          changedFiles: diff.changedFiles,
          worktreeSha: "",
          hang: null,
        };
      }
      try {
        report = parseReviewReport(reportText);
      } catch (error) {
        if (!(error instanceof ReviewReportInvalidError)) throw error;
        return {
          passed: false,
          verdict: "fail",
          findingCount: 0,
          blockingCount: 0,
          summary: "",
          changeDescription: "",
          failures: [],
          sessionId: sessionResult.session.sessionId,
          reportUsable: false,
          // A parse error can quote the offending input, for example an unparsable JSON
          // fragment or an unrecognised value, so it must pass through the redactor too.
          reportProblem: dependencies.redactor.redactText(error.message),
          changedFiles: diff.changedFiles,
          worktreeSha: "",
          hang: null,
        };
      }

      // GitHub issue 142, DI-21.240. A description over the limit was cut, and the run says so.
      if (report.changeDescriptionTrimmedFrom !== null) {
        await recordRunEvent(dependencies.events, {
          tenantId: input.tenantId,
          subject: { runId: input.runId },
          stage: "REVIEWING",
          attempt: input.attempt,
          role: "reviewer",
          kind: "review_report_trimmed",
          message: `The reviewer wrote a change description of ${String(report.changeDescriptionTrimmedFrom)} characters, so Factoree cut it to ${String(report.changeDescription.length)} at the end of a sentence.`,
          detail: { originalLength: report.changeDescriptionTrimmedFrom, keptLength: report.changeDescription.length },
          idempotencyKey: `${agentSessionKey(input.runId, "reviewer", input.attempt, afterHang, unreachableRetry)}:report-trimmed`,
        });
      }

      // Step 15. `ValidationContract.version` stays the literal `1` of SDD section 24, so the
      // stored row's numeric `version` column must be dropped here rather than passed through.
      const frozenContract: ValidationContract = {
        version: 1,
        runId: storedContract.runId,
        workItem: storedContract.workItem,
        goal: storedContract.goal,
        assertions: storedContract.assertions,
      };
      const decision = decideReview({
        report,
        contract: frozenContract,
        changedFiles: diff.changedFiles,
      });

      // Step 16. Every finding is persisted, blocking and non-blocking. DI-8.17
      // owns this. `decideReview` already decided `blocking` above, on the unredacted finding,
      // so redacting here cannot change which finding blocks. Only the values that leave this
      // activity are redacted: the persisted row, the returned failure lines below, and the log
      // line at step 17.
      for (const item of decision.decisions) {
        const redacted = redactFinding(dependencies.redactor, item.finding);
        await dependencies.reviewFindings.record({
          tenantId: input.tenantId,
          runId: input.runId,
          attempt: input.attempt,
          verdict: report.verdict,
          findingKey: redacted.id,
          severity: redacted.severity,
          category: redacted.category,
          requirement: redacted.requirement,
          evidence: redacted.evidence,
          description: redacted.description,
          blocking: item.blocking,
          // `item.reason` is plain text `decideReview` built from the unredacted finding, and a
          // non-blocking reason can quote `requirement` or `evidence` verbatim, so it must pass
          // through the redactor too.
          decisionReason: dependencies.redactor.redactText(item.reason),
        });
      }

      // Step 17.
      dependencies.logger.info("review finished", {
        tenant_id: input.tenantId,
        product_id: input.productId,
        run_id: input.runId,
        step: "review",
        verdict: report.verdict,
        finding_count: decision.decisions.length,
        blocking_count: decision.blocking.length,
      });

      // Step 18. `passed` comes from `decideReview`, never from the agent verdict. `failures` is
      // rebuilt from the redacted finding, because `decision.failures` was built from the
      // unredacted finding and must never reach the next Implementer prompt.
      const redactedFailures = decision.blocking.map((item) =>
        failureLine({ ...item, finding: redactFinding(dependencies.redactor, item.finding) }),
      );
      return {
        passed: decision.passed,
        verdict: report.verdict,
        findingCount: decision.decisions.length,
        blockingCount: decision.blocking.length,
        summary: decision.summary,
        changeDescription: dependencies.redactor.redactText(report.changeDescription.trim()),
        whereToLook: guideOfChangedFiles(report.whereToLook, diff.changedFiles).map((entry) => ({
          ...entry,
          reason: dependencies.redactor.redactText(entry.reason.trim()),
        })),
        breaking: guideOfChangedFiles(report.breaking, diff.changedFiles).map((entry) => ({
          ...entry,
          reason: dependencies.redactor.redactText(entry.reason.trim()),
        })),
        failures: redactedFailures,
        sessionId: sessionResult.session.sessionId,
        reportUsable: true,
        reportProblem: null,
        changedFiles: diff.changedFiles,
        ...(testFiles.length === 0
          ? {}
          : {
              testFiles: testFiles.map((file) => file.path),
              testEdits: testEditsOf(
                report.testEdits,
                testFiles.map((file) => file.path),
              ).map((edit) => ({ path: edit.path, reason: dependencies.redactor.redactText(edit.reason) })),
            }),
        // The identity of the reviewed content. The publication refuses a tree that differs.
        worktreeSha: afterFingerprint,
        hang: null,
      };
    } finally {
      if (!isBackgroundRunId(input.runId)) metrics.reviewDuration.observe(labels, (Date.now() - started) / 1000);
    }
  };

/**
 * docs/specs/agent-reattach.md. One attempt of `triagePullRequestFindings`. `runAgentActivity`
 * decides what a worker shutdown and a retry mean.
 */
const triageOf = (dependencies: ReviewActivityDependencies) =>
  async (input: TriageActivityInput, steps: AgentSessionSteps): Promise<TriageActivityOutput> => {
    await registerProjectSecrets(dependencies.redactor, dependencies.secrets, input.tenantId, input.productId, dependencies.logger);
    const unusable = (problem: string, hang: AgentHang = null, providerUnreachable: AgentProviderUnreachable = null): TriageActivityOutput => ({
      decisions: [],
      reportUsable: false,
      reportProblem: dependencies.redactor.redactText(problem),
      hang,
      ...(providerUnreachable === null ? {} : { providerUnreachable }),
    });
    const actionPolicy = buildActionPolicy({ role: "reviewer" });
    const ref = { id: input.spriteId, adapter: input.adapter, workspacePath: input.workspacePath };
    await attachRunnerEnvironment(dependencies.sandbox, ref, dependencies.secrets, input.tenantId, input.productId, (await dependencies.registryMappings?.forRun(input.tenantId, input.productId, input.runId)));
    const triageDirectory = `${input.workspacePath}/triage`;
    await dependencies.sandbox.exec(ref, { file: "mkdir", args: ["-p", triageDirectory] });

    const gitDependencies = {
      sandbox: dependencies.sandbox,
      redactor: dependencies.redactor,
      registryMappings: (await dependencies.registryMappings?.forRun(input.tenantId, input.productId, input.runId)) ?? [],
    };
    const diff = await captureSourceDiff(gitDependencies, { ref, primaryPath: input.primaryPath, baseSha: input.baseSha });
    // docs/specs/agent-reattach.md. A later attempt reads the values the first attempt took.
    const beforeFingerprint = await steps.fact("tree", () => worktreeFingerprint(gitDependencies, { ref, primaryPath: input.primaryPath }));
    const beforeGitState = await steps.fact("git-state", () => worktreeGitStateFingerprint(gitDependencies, { ref, primaryPath: input.primaryPath }));

    const unreachableRetry = input.unreachableRetry ?? 0;
    const afterHang = input.afterHang === true || input.afterKill === true || unreachableRetry > 0;
    const reportPath = `${triageDirectory}/${triageReportName(afterHang, unreachableRetry)}`;
    // docs/specs/run-diagnostics.md. Triage has no attempt, so its events use 0.
    await recordSessionRetries(dependencies.events, { tenantId: input.tenantId, runId: input.runId, role: "reviewer", attempt: 0, stage: "REVIEWING", afterHang: input.afterHang === true, afterKill: input.afterKill === true, unreachableRetry });
    const prompt = renderTriagePrompt({
      pullRequestUrl: input.pullRequestUrl,
      reviewerName: input.reviewerName,
      findings: input.findings,
      sourceDiff: diff.text,
      diffTruncated: diff.truncated,
      changedFiles: diff.changedFiles,
      repositoryInstructions: input.repositoryInstructions,
      reportPath,
      actionPolicy: actionPolicy.describe(),
      reportSchema: TRIAGE_REPORT_SCHEMA_TEXT,
    });
    // The triage reads no secret, so its session gets no project test secret.
    const sessionResult = await runReviewerSession(dependencies, steps, {
      runId: input.runId,
      tenantId: input.tenantId,
      productId: input.productId,
      runnerName: input.runnerName,
      ref,
      spriteId: input.spriteId,
      workingDirectory: triageDirectory,
      primaryPath: input.primaryPath,
      prompt,
      promptVersion: TRIAGE_PROMPT_VERSION,
      environment: {},
      actionPolicy,
      deadline: sessionDeadlineOf(input),
      attempt: 0,
      idempotencyKey: triageSessionKey(input.runId, afterHang, unreachableRetry),
    });

    const hang = hangOf([sessionResult]);
    if (hang !== null) return unusable(`The triage session wrote no output for ${describeSilenceLimit(hang.silenceLimitMs)}, so Factoree stopped it.`, hang);
    const triageUnreachable = providerUnreachableOf([sessionResult]);
    if (triageUnreachable !== null) return unusable("The triage session could not reach the model provider.", null, triageUnreachable);
    if (killedSession(sessionResult)) return { ...unusable("The triage session was killed (exit 137)."), killed: true };
    if (!sessionResult.completed || sessionResult.cancelled) {
      return unusable(sessionResult.cancelled ? "The triage session was cancelled." : "The triage session did not complete.");
    }
    const afterFingerprint = await worktreeFingerprint(gitDependencies, { ref, primaryPath: input.primaryPath });
    const afterGitState = await worktreeGitStateFingerprint(gitDependencies, { ref, primaryPath: input.primaryPath });
    if (afterFingerprint !== beforeFingerprint || afterGitState !== beforeGitState) {
      return unusable("The triage session changed the primary worktree, which the reviewer role may not do, so Factoree refused its report.");
    }
    const reportResult = await dependencies.sandbox.exec(ref, { file: "cat", args: [reportPath] });
    if (reportResult.exitCode !== 0) return unusable("The triage session wrote no report.");
    let decisions: TriagedFinding[];
    try {
      decisions = decideTriage(input.findings, parseTriageReport(reportResult.stdout));
    } catch (error) {
      if (!(error instanceof TriageReportInvalidError)) throw error;
      return unusable(error.message);
    }
    const redacted = decisions.map((decision) => ({
      ...decision,
      defect: dependencies.redactor.redactText(decision.defect),
      rule: dependencies.redactor.redactText(decision.rule),
      evidence: dependencies.redactor.redactText(decision.evidence),
      reason: dependencies.redactor.redactText(decision.reason),
    }));
    dependencies.logger.info("triage finished", {
      tenant_id: input.tenantId,
      run_id: input.runId,
      step: "triage",
      finding_count: redacted.length,
      kept_count: redacted.filter((decision) => decision.kept).length,
    });
    return { decisions: redacted, reportUsable: true, reportProblem: null, hang: null };
  };
