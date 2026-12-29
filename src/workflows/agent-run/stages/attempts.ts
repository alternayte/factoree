import type { ReviewGuideEntry, ReviewTestEdit } from "~/domain/review/review-report.js";
import { ActivityFailure, ApplicationFailure, deprecatePatch, isCancellation, patched } from "@temporalio/workflow";
import type { PrepareCheckSandboxActivityOutput } from "~/activities/sandbox.activities.js";
import type { UserValidateActivityOutput } from "~/activities/validation.activities.js";
import type { VerifyActivityOutput } from "~/activities/verification.activities.js";
import type { ImplementActivityOutput } from "~/activities/agent.activities.js";
import type { AgentSessionRef } from "~/domain/runs/agent-runner.js";
import type { WeakenedTests } from "~/domain/validation/original-tests.js";
import { PROVIDER_UNREACHABLE_ATTEMPTS } from "../../../domain/runs/run-limits.js";
import { outsideSetDecision, type FactoreeDecision } from "../../../domain/runs/factoree-decision.js";
import type { EarlyFinding, EarlyReviewFacts } from "~/domain/review/sayso.js";
// The workflow bundler resolves a relative path only, so value imports do not use the `~/` alias.
import { contestedSaysoLines } from "../../../domain/review/sayso.js";
import { describeSpentRepairBudget } from "../../../domain/runs/repair-budget.js";
import { targetResultsSentence } from "../../../domain/publishing/change-set.js";
import { buildVerifyActivities, cancelActivities, validationActivities } from "../activities.js";
import { causeOf, openSpecEditFindingsOf, personFileFindingsOf, SANDBOX_FAULT_SENTENCE, secretFindingsOf } from "../failures.js";
import { PATCH } from "../patches.js";
import { CostCapReached, type Run } from "../run.js";
import {
  failHung,
  failProviderUnreachable,
  hangOf,
  killedOf,
  providerUnreachableOf,
  reportHang,
  reportKill,
  retryWhileUnreachable,
  runImplementer,
  runUserValidate,
  spriteOf,
} from "../sessions.js";
import { dropReviewSpriteBuild, prepareCheckSprite, startReviewSpriteBuild } from "./checks.js";
import type { ResolvedContext } from "./context.js";
import type { Workspace } from "./preparation.js";
import { awaitReview, startReview, type CheckBrief } from "./review.js";
import { proveOnBase, stepBudget, type BaseProof } from "./base-run.js";
import { reachesGitHub } from "../../../domain/benchmark/trial-sandbox.js";
import { awaitOriginalTests, startOriginalTests } from "./original-tests.js";
import { awaitEarlyReview, earlyBlockerCount, earlyRepairLines, earlyReviewFactsOf, startEarlyReview, type EarlyOutcome, type EarlyPullRequest } from "./early-review.js";
import { SaysoLedger } from "./sayso-ledger.js";
import type { ValidationContract } from "./validation-contract.js";

/**
 * docs/specs/check-faults.md. True when every FAIL of the pass is a flip, and nothing else keeps the
 * pass from an unstable-only result: no blocked or manual assertion and no failed in-between check.
 */
const flipsCoverFailures = (validation: UserValidateActivityOutput): boolean => {
  const flipped = new Set((validation.flipped ?? []).map((flip) => flip.assertionId));
  const failed = validation.results.filter((result) => result.result === "FAIL");
  return (
    flipped.size > 0 &&
    failed.length > 0 &&
    failed.every((result) => flipped.has(result.assertionId)) &&
    !validation.hasBlocked &&
    !validation.hasManual &&
    (validation.inBetweenFailedConsumers ?? []).length === 0
  );
};

/** The pass with its flipped FAIL results as UNSTABLE, as the result rows now hold them. */
const withFlipsUnstable = (validation: UserValidateActivityOutput): UserValidateActivityOutput => {
  const flipped = new Set((validation.flipped ?? []).map((flip) => flip.assertionId));
  return {
    ...validation,
    results: validation.results.map((result) => (flipped.has(result.assertionId) ? { ...result, result: "UNSTABLE" } : result)),
    hasFailure: false,
    hasUnstable: true,
    failures: [],
  };
};

/** What the passing attempt proved. Publication and the Proof Pack read it. */
export interface Verified {
  checked: PrepareCheckSandboxActivityOutput;
  changedFiles: string[];
  verificationSummary: string;
  /** The git tree the review examined. The publication refuses a tree that differs. */
  worktreeSha: string;
  verificationPassed: boolean;
  validationPassed: boolean;
  /** docs/specs/run-recovery.md. The only unproven assertions are unstable, so the run publishes a draft. */
  validationUnstableOnly: boolean;
  blockingCount: number;
  reviewVerdict: "pass" | "fail";
  reviewPasses: number;
  /** The attempt of the last Reviewer session. A passing review writes no finding row that names it. */
  reviewAttempt: number;
  previewUrl: string | null;
  fakes: Array<{ service: string; name: string; target?: string }>;
  /** DI-21.148. The pairs the last set check tested alone, with the reason. */
  setCheckNotes: string[];
  changeDescription: string;
  /** docs/specs/pr-body-for-humans.md, DI-21.219. The reviewer's reading guide of the change. */
  whereToLook: ReviewGuideEntry[];
  /** docs/specs/commit-format.md. The breaking changes the reviewer cited. Absent in an older history. */
  breaking?: ReviewGuideEntry[];
  /** docs/specs/check-file-policy.md. The criterion each edit of a test file serves. Absent when none was edited. */
  testEdits?: ReviewTestEdit[];
  repairCount: number;
  repairLimit: number;
  /** SDD sections 24 and 68. The moment the first Implementer attempt started. */
  implementationStartedAt: string | null;
  /**
   * docs/specs/proof-without-a-page.md. True when a check is still Not proven after the base run: the
   * pull request is a draft at every autonomy level. Absent before the base run existed.
   */
  notProven?: boolean;
  /** docs/specs/sayso-integration.md. The assertions that are Not proven. Absent when there is none. */
  notProvenAssertions?: string[];
  /** docs/specs/check-file-policy.md. Why the change weakens test files of the base. Absent when it weakens none. */
  weakenedTests?: WeakenedTests[];
  /** docs/specs/sayso-early-review.md. The open Sayso findings of the published patch, and each missing early review. */
  earlyReview?: EarlyReviewFacts;
  /** docs/specs/sayso-integration.md. What the run knows about each Sayso finding. Absent when no run asks Sayso. */
  sayso?: SaysoLedger;
  /** docs/specs/proof-without-a-page.md. Why the run has no base run, for the proof pack. */
  baseRunNote?: string;
  /** docs/specs/proof-without-a-page.md. The coverage line of the added lines. */
  coverage?: string;
}

export interface AttemptPlan {
  workspace: Workspace;
  context: Pick<ResolvedContext, "document" | "requiredContext" | "primary">;
  validation: Pick<ValidationContract, "document" | "testPaths" | "onBase">;
  brief: Omit<CheckBrief, "attempt">;
  /** The findings the first attempt repairs: kept PR reviewer findings, a base update, a failed deploy. */
  initialFindings: string[];
  /**
   * docs/specs/sayso-early-review.md, DI-21.534. The open pull requests that the run changes, for the
   * early reviews. Null asks for none: an L1 run opens no pull request.
   * docs/specs/sayso-integration.md: `criteria` are the statements of the contract, and `findings` are
   * the Sayso findings of the pull request that the first attempt repairs or answers.
   */
  earlyReview: { pullRequests: EarlyPullRequest[]; criteria: string[]; findings: EarlyFinding[] } | null;
  /**
   * docs/specs/benchmark.md. A trial: the stored checks of the past run judge the change with no
   * validator session, and the run ends after the review. `deniedHosts` are the hosts of GitHub that the
   * implementer does not reach by design. Absent for every other run.
   */
  trial?: { deniedHosts: string[] };
}

/**
 * SDD section 42. One repair budget covers the Run. The reviewer branch and the release of a dropped
 * reviewer sprite run beside the attempt loop, so the loop keeps the awaits it had when the open runs
 * of this release were recorded: no helper adds a microtask turn before a command, or the commands
 * of the two paths reach the history in another order and an open run no longer replays.
 */
class Attempts {
  attempt = 1;
  repairCount = 0;
  repairFindings: string[];
  /** DI-21.142. The repositories outside the frozen set an implementer named, and the finding each later attempt reads. */
  readonly outsideSet = new Set<string>();
  readonly outsideSetFindings: string[] = [];
  /** docs/specs/agent-session-usage-and-hangs.md. The hung or killed session that goes on. One step allows one hang. */
  continueSession: AgentSessionRef | null = null;
  resumedAfterHang = false;
  /** DI-21.690. True once a session of the current attempt was killed. One attempt allows one kill. */
  resumedAfterKill = false;
  /** docs/specs/provider-unreachable.md. The consecutive implementer sessions that could not reach the provider. */
  unreachableRetries = 0;
  reviewPasses = 0;
  implementationStartedAt: string | null = null;
  /** docs/specs/sayso-early-review.md. The last early review of each repository, which the next attempt names. */
  readonly earlyReviewIds = new Map<string, string>();
  /** docs/specs/sayso-integration.md. The Sayso findings of the run, with the answers of the implementer. */
  readonly sayso: SaysoLedger;
  /** docs/specs/proof-without-a-page.md. One Not proven round per run. */
  notProvenRoundUsed = false;
  /** DI-21.542. When the attempt that runs now started, in milliseconds since the epoch. */
  attemptStartedAt = 0;
  readonly limit: number;
  /** Issue #43, DI-21.67. A spent budget names its size and where it comes from. */
  readonly spent: { clause: string; hint: string };

  constructor(
    private readonly run: Run,
    private readonly plan: AttemptPlan,
  ) {
    this.repairFindings = plan.initialFindings;
    this.sayso = new SaysoLedger(plan.context.primary.slug, plan.earlyReview?.findings ?? []);
    this.limit = plan.workspace.work.runtime.repairMaxAttempts;
    this.spent = describeSpentRepairBudget(this.limit, plan.workspace.work.runtime.repairBudgetSource);
  }

  /** SDD section 42. False once the repair budget is spent: the next failed check ends the run. */
  get budgetLeft(): boolean {
    return this.repairCount < this.limit;
  }

  /**
   * DI-21.542. True when the run can hold another attempt as long as this one, and still has the time
   * that publication needs. Only a finding that may be published open asks for it.
   */
  get timeForAttempt(): boolean {
    return stepBudget(this.run) >= Math.max(1, Date.now() - this.attemptStartedAt);
  }

  private count(): void {
    this.repairCount += 1;
    this.run.repairs = this.repairCount;
    this.attempt += 1;
    this.resumedAfterKill = false;
  }

  /**
   * SDD section 42. A failed check enters repair while budget and time remain, else the Run ends
   * with the reason of the check. The REPAIRING write is the first await.
   */
  async repair(
    failed: { reason: "VERIFICATION_FAILED" | "VALIDATION_FAILED" | "REVIEW_BLOCKING_FINDINGS" | "SECRET_IN_PATCH"; sentence: string; detail: string },
    repairReason: "VERIFICATION" | "VALIDATION" | "REVIEW" | "SECRET",
    because: string,
    findings: string[],
  ): Promise<void> {
    if (this.repairCount >= this.limit) {
      await this.run.fail(failed.reason, `${failed.sentence}, and ${this.spent.clause}. ${this.spent.hint} ${failed.detail}Factoree published nothing.`);
    }
    if (this.run.remainingMs() === 0) await this.run.timeout();
    this.count();
    this.repairFindings = [...this.outsideSetFindings, ...findings];
    this.sayso.startRepair();
    await this.run.enter("REPAIRING", { repairCount: this.repairCount, repairReason });
    await this.announce(because);
  }

  /** Tells the human that a repair starts, why, and what the implementer receives, so a long repair never looks dead. */
  private async announce(because: string): Promise<void> {
    deprecatePatch(PATCH.repairProgress);
    const total = this.repairFindings.length;
    await this.run.progress(
      `Factoree starts repair ${this.repairCount} of ${this.limit}, because ${because}. ` +
        `The implementer receives ${total} ${total === 1 ? "finding" : "findings"}. Factoree posts again when it checks the new change.`,
    );
  }

  /** docs/specs/change-sets.md, DI-21.154. A change set that fails its checks names the result of each target. */
  setResults(results: Parameters<typeof targetResultsSentence>[1]): string {
    const sentence = targetResultsSentence(this.plan.workspace.bases.map((target) => target.fullName), results);
    return sentence === "" ? "" : `${sentence} `;
  }

  /**
   * DI-21.142. The set froze with the Validation Contract. A repository the implementer names
   * outside it is a new criterion: Factoree lists it as not built, and each later attempt reads it.
   * It answers the decision of each new name.
   */
  outsideSetDecisions(implementation: ImplementActivityOutput | null): FactoreeDecision[] {
    const decisions: FactoreeDecision[] = [];
    for (const missing of implementation?.missingRepositories ?? []) {
      const name = missing.repository.trim();
      const key = name.toLowerCase();
      if (name === "" || this.outsideSet.has(key) || this.plan.workspace.bases.some((target) => target.slug.toLowerCase() === key)) continue;
      this.outsideSet.add(key);
      const reason = missing.reason.trim().replace(/[.\s]+$/, "");
      decisions.push(outsideSetDecision(name, reason));
      this.outsideSetFindings.push(
        `${name} is not a target of this Run, and the targets froze with the Validation Contract. Make the change work in the targets alone. Factoree lists ${name} as not built.`,
      );
    }
    return decisions;
  }

  /**
   * docs/specs/provider-unreachable.md. The first retry is a fresh session in the same sandbox, the
   * second one runs in a fresh sandbox while the Run holds no earlier change, and a third failure
   * ends the Run. None of them uses the repair budget.
   */
  async retryUnreachable(unreachable: { summary: string }): Promise<void> {
    const run = this.run;
    if (run.remainingMs() === 0) await run.timeout();
    if (this.unreachableRetries >= PROVIDER_UNREACHABLE_ATTEMPTS - 1) await failProviderUnreachable(run, "implementer", unreachable);
    this.unreachableRetries += 1;
    const freshSandbox = this.unreachableRetries === 2 && this.repairCount === 0;
    await run.progress(
      `The Implementer session could not reach the model provider, so Factoree starts one fresh session ` +
        `${freshSandbox ? "in a fresh sandbox" : "in the same sandbox"} (retry ${this.unreachableRetries} of ${PROVIDER_UNREACHABLE_ATTEMPTS - 1}).`,
    );
    if (!freshSandbox) return;
    await run.enter("PREPARING");
    const old = this.plan.workspace.work;
    // The old work sandbox goes before the fresh one is built, so the run never holds a fourth live
    // sandbox. The release is best effort: an ActivityFailure means it failed for good, and the
    // preparation below releases the superseded sandbox.
    try {
      await cancelActivities.destroySandbox({
        tenantId: run.input.tenantId,
        runId: run.id,
        spriteId: old.spriteId,
        adapter: old.adapter,
        workspacePath: old.workspacePath,
        reason: "SUPERSEDED",
      });
    } catch (error) {
      if (isCancellation(error) || !(error instanceof ActivityFailure)) throw error;
      const releaseCause = causeOf(error).trim().slice(0, 1_000);
      await run.progress(
        `Factoree could not release the old work sandbox ${old.spriteId}. It continues, ` +
          `because the next preparation releases the superseded sandbox.${releaseCause === "" ? "" : ` Cause: ${releaseCause}`}`,
      );
    }
    await this.plan.workspace.prepare(this.plan.workspace.workInput(true));
    await run.checkpoint();
  }

  /**
   * docs/specs/agent-session-usage-and-hangs.md. The first hang resumes the session once with
   * "continue", and that attempt uses the repair budget. A second hang in the same step ends the Run.
   */
  async resumeHang(implementation: ImplementActivityOutput, hang: { silenceLimitMs: number }): Promise<void> {
    const run = this.run;
    if (run.remainingMs() === 0) await run.timeout();
    if (this.resumedAfterHang) await failHung(run, "implementer", hang);
    if (this.repairCount >= this.limit) await failHung(run, "implementer", hang, `and ${this.spent.clause}, so Factoree cannot resume it`, this.spent.hint);
    await reportHang(run, "implementer", hang, "resumes it once");
    this.count();
    this.resumedAfterHang = true;
    this.continueSession = { sessionId: implementation.sessionId, processId: implementation.processId, runner: implementation.runner };
    await run.enter("REPAIRING", { repairCount: this.repairCount, repairReason: "AGENT_HUNG" });
  }

  /**
   * DI-21.690. The first kill of an attempt resumes the session once with "continue". A kill comes
   * from the sandbox and not from the change, so the attempt stays the same and no repair is spent.
   */
  async resumeKill(implementation: ImplementActivityOutput): Promise<void> {
    const run = this.run;
    if (run.remainingMs() === 0) await run.timeout();
    if (this.resumedAfterKill) {
      await run.fail(
        "IMPLEMENTATION_FAILED",
        "The Implementer session was killed in its sandbox for the second time in the same attempt, so Factoree ended the Run. " +
          "The events of the run say what the kernel log shows. Factoree published nothing.",
      );
    }
    await reportKill(run, "implementer", "resumes it once");
    this.resumedAfterKill = true;
    this.continueSession = { sessionId: implementation.sessionId, processId: implementation.processId, runner: implementation.runner };
  }
}

/**
 * SDD sections 35 to 49. One Implementer attempt, then verification, user validation and review
 * in check sprites, each failure a repair while the budget lasts. The agent's claim never decides
 * what follows; only the checks do.
 */
export const runAttempts = async (run: Run, plan: AttemptPlan): Promise<Verified> => {
  const { workspace, context, validation } = plan;
  const state = new Attempts(run, plan);
  for (;;) {
    if (run.remainingMs() === 0) await run.timeout();
    state.implementationStartedAt ??= new Date(Date.now()).toISOString();
    state.attemptStartedAt = Date.now();
    await run.enter("IMPLEMENTING");
    const implementation = await runImplementer(run, {
      prepared: workspace.work,
      goal: workspace.goal,
      attempt: state.attempt,
      unreachableRetry: state.unreachableRetries,
      repairFindings: state.repairFindings,
      contextContract: context.document,
      requiredContext: context.requiredContext,
      validationContract: validation.document,
      requirements: [...new Set([...plan.brief.constraints, ...plan.brief.unchecked])],
      continueSession: state.continueSession,
      afterKill: state.resumedAfterKill,
      contestable: state.sayso.contestable(),
    });
    state.continueSession = null;
    state.sayso.take(implementation);
    if (run.stopped) await run.cancel();
    // DI-21.48. A host the implementer named and the allow list does not hold ends the Run.
    // docs/specs/benchmark.md. A trial does not reach GitHub by design, so such a host ends no trial.
    const trial = plan.trial;
    const missingHosts = (implementation?.missingHosts ?? []).filter((missing) => trial === undefined || !reachesGitHub(missing.host, trial.deniedHosts));
    if (missingHosts.length > 0) await workspace.failMissingHosts("implementer", missingHosts, context.primary.slug);
    deprecatePatch(PATCH.changeSetRefiner);
    for (const decision of state.outsideSetDecisions(implementation)) await run.takeDecision(decision);
    const unreachable = providerUnreachableOf(implementation);
    if (implementation !== null && unreachable !== null) {
      await state.retryUnreachable(unreachable);
      continue;
    }
    // DI-21.690. The count of unreachable retries stays, so each session of the attempt keeps its own rows.
    if (implementation !== null && killedOf(implementation)) {
      await state.resumeKill(implementation);
      continue;
    }
    state.unreachableRetries = 0;
    const hang = hangOf(implementation);
    if (implementation !== null && hang !== null) {
      await state.resumeHang(implementation, hang);
      continue;
    }
    state.resumedAfterHang = false;
    if (implementation === null || !implementation.completed) {
      // SDD section 50. The runner reports a cancelled process as an incomplete attempt, so the deadline decides.
      if (run.remainingMs() === 0) await run.timeout();
      deprecatePatch(PATCH.providerUnreachable);
      // docs/specs/provider-unreachable.md. The message carries the agent's own output, capped at 1000 characters.
      const cause = (implementation?.summary ?? "").trim().slice(0, 1_000);
      return await run.fail(
        "IMPLEMENTATION_FAILED",
        `The Implementer did not complete the change. Factoree ended the Run.${cause === "" ? "" : ` Agent output: ${cause}`}`,
      );
    }
    if (run.remainingMs() === 0) await run.timeout();

    // docs/specs/check-isolation.md. The Implementer controlled the work sprite, so every check runs in a new sprite.
    let checked: PrepareCheckSandboxActivityOutput;
    try {
      // docs/specs/openspec.md. A capture renders into the work sprite and restores it, so the reviewer
      // sprite build of the attempt before, which captures too, ends first. Only a run with an
      // OpenSpec change waits: no older history holds one.
      if (workspace.openSpec.length > 0 && run.reviewBuild !== null) await run.reviewBuild;
      const check = await prepareCheckSprite(run, workspace, run.checkSprite, state.attempt);
      if (check === null) return await (run.stopped ? run.cancel() : run.timeout());
      checked = check;
    } catch (error) {
      // docs/specs/secret-in-patch.md. A captured patch that adds a secret never reaches a check
      // sprite. The implementer wrote the file, so each hit is its repair finding and spends the budget.
      const secretFindings = secretFindingsOf(error);
      if (secretFindings !== null && patched(PATCH.secretInPatch)) {
        await state.repair(
          { reason: "SECRET_IN_PATCH", sentence: "The patch adds a secret", detail: `${secretFindings.join(" ")} ` },
          "SECRET",
          "the patch adds a secret",
          secretFindings,
        );
        continue;
      }
      // docs/specs/openspec.md. Factoree writes the OpenSpec change itself. An implementer edit of
      // openspec/ fails the check, and the implementer puts the files back in its repair.
      const openSpecFindings = openSpecEditFindingsOf(error);
      if (openSpecFindings !== null && patched(PATCH.openSpecEdit)) {
        await state.repair(
          { reason: "VERIFICATION_FAILED", sentence: "The implementer changed openspec/", detail: `${openSpecFindings.join(" ")} ` },
          "VERIFICATION",
          "the implementer changed openspec/, which Factoree writes itself",
          openSpecFindings,
        );
        continue;
      }
      // DI-21.724. A check that passes because the work of a person is gone is not repaired.
      const personFindings = personFileFindingsOf(error);
      if (personFindings !== null && patched(PATCH.personFiles)) {
        await state.repair(
          { reason: "VERIFICATION_FAILED", sentence: "The change removes a file that a person added to the pull request", detail: `${personFindings.join(" ")} ` },
          "VERIFICATION",
          "the change removes a file that a person added to the pull request",
          personFindings,
        );
        continue;
      }
      return await run.failFrom(
        error,
        "Factoree could not prepare the check sandbox, because the Run configuration is invalid. Repair the bootstrap command or the repository reference.",
      );
    }
    run.checkSprite = checked;
    if (run.stopped) await run.cancel();
    if (run.remainingMs() === 0) await run.timeout();
    await run.enter("VERIFYING");
    const reviewSprite = await startReviewSpriteBuild(run, workspace, state.attempt, checked);
    let verification: VerifyActivityOutput;
    try {
      verification = await buildVerifyActivities(run.remainingMs()).verify({
        runId: run.id,
        tenantId: run.input.tenantId,
        productId: run.input.productId,
        ...spriteOf(checked),
        commands: checked.verifyCommands,
        timeoutMs: run.remainingMs(),
        attempt: state.attempt,
        // DI-21.146. Each target of a change set verifies with its own stack.
        ...(checked.setCheck === undefined
          ? {}
          : { stacks: checked.setCheck.targets.map((target) => ({ repository: target.repository, path: target.path, services: target.services })) }),
      });
    } catch (error) {
      // docs/specs/sandbox-memory-and-size.md. A sandbox fault ends the run FAILED_CONFIGURATION.
      return await run.failFrom(error, SANDBOX_FAULT_SENTENCE);
    }
    await run.progress(verification.summary);
    if (!verification.passed) dropReviewSpriteBuild(run, reviewSprite.build);
    if (run.stopped) await run.cancel();
    if (!verification.passed) {
      await state.repair(
        {
          reason: "VERIFICATION_FAILED",
          sentence: "Deterministic verification did not pass",
          detail: `${verification.summary} ${state.setResults({ verification: verification.checks })}`,
        },
        "VERIFICATION",
        "deterministic verification did not pass",
        verification.failures,
      );
      continue;
    }
    if (run.remainingMs() === 0) await run.timeout();

    // SDD sections 36, 48 and 49. The reviewer starts beside user validation, and a fresh validator
    // session checks the frozen Validation Contract in the check sprite of the attempt.
    const brief: CheckBrief = { ...plan.brief, attempt: state.attempt };
    state.reviewPasses += 1;
    const review = startReview(run, brief, reviewSprite.build, verification.summary);
    const originalTests = plan.trial === undefined ? startOriginalTests(run, review, state.attempt) : null;
    // docs/specs/sayso-early-review.md. Null in an older history, which then takes no other await below.
    // A run that opens no pull request asks for none.
    const early =
      plan.earlyReview === null
        ? null
        : startEarlyReview(run, {
            checked,
            attempt: state.attempt,
            primary: context.primary.slug,
            pullRequests: plan.earlyReview.pullRequests,
            previousIds: state.earlyReviewIds,
            content: {
              intent: { goal: brief.goal, criteria: plan.earlyReview.criteria, unchecked: brief.unchecked, constraints: brief.constraints },
              answersFor: (repository) => state.sayso.answersFor(repository),
            },
          });
    await run.enter("USER_VALIDATING");
    const validate = (afterHang: boolean, unreachableRetry: number) =>
      runUserValidate(run, { prepared: checked, goal: brief.goal, attempt: brief.attempt, forYourEye: brief.forYourEye, edges: brief.edges, afterHang, unreachableRetry, ...(plan.trial === undefined ? {} : { replay: true }) });
    let userValidation: UserValidateActivityOutput;
    try {
      let result = await validate(false, 0);
      if (run.stopped) await run.cancel();
      result = await retryWhileUnreachable(run, "validator", result, (retry) => validate(false, retry), 0);
      if (run.stopped) await run.cancel();
      const validatorHang = hangOf(result);
      if (validatorHang !== null && run.remainingMs() > 0) {
        await reportHang(run, "validator", validatorHang, "starts one fresh session");
        result = await validate(true, 0);
        result = await retryWhileUnreachable(run, "validator", result, (retry) => validate(true, retry), PROVIDER_UNREACHABLE_ATTEMPTS - 1);
        if (run.stopped) await run.cancel();
      }
      if (result === null) {
        if (run.remainingMs() === 0) await run.timeout();
        throw ApplicationFailure.nonRetryable("the userValidate activity returned no result");
      }
      userValidation = result;
    } catch (error) {
      return await run.failFrom(
        error,
        "Factoree could not start the User Validator, because the Run configuration is invalid. Check the validator runner, its model and its key on the product page.",
      );
    }
    const validatorUnreachable = providerUnreachableOf(userValidation);
    if (validatorUnreachable !== null) {
      if (run.remainingMs() === 0) await run.timeout();
      await failProviderUnreachable(run, "validator", validatorUnreachable);
    }
    const validatorHang = hangOf(userValidation);
    if (validatorHang !== null) {
      if (run.remainingMs() === 0) await run.timeout();
      await failHung(run, "validator", validatorHang);
    }
    await run.progress(userValidation.summary);
    if (run.stopped) await run.cancel();
    // docs/specs/run-recovery.md. When every assertion that did not pass is unstable, no repair can
    // help and nothing failed. The run continues to the review and a draft pull request.
    let unstableOnly =
      !userValidation.passed && userValidation.hasUnstable === true && !userValidation.hasFailure && !userValidation.hasBlocked && !userValidation.hasManual;
    if (unstableOnly) deprecatePatch(PATCH.unstableAssertion);
    if (!userValidation.passed && !unstableOnly) {
      // SDD section 36. Only a failing assertion can be repaired.
      if (userValidation.hasFailure) {
        // docs/specs/run-speed.md. The reviewer of the same attempt usually ended first. Its blockers
        // join the validation failures, so one repair fixes both. A reviewer that spent its retries
        // on an outage ends the Run, and never reads as "no findings".
        const parallel = await awaitReview(run, review);
        if (run.stopped) await run.cancel();
        // docs/specs/cost-limits.md. A reviewer the cap stopped ends the Run, and no repair starts.
        if (parallel.kind === "error" && parallel.error instanceof CostCapReached) await run.failCostCap(parallel.error);
        if (parallel.kind === "review") {
          const reviewerUnreachable = providerUnreachableOf(parallel.review);
          if (reviewerUnreachable !== null) {
            if (run.remainingMs() === 0) await run.timeout();
            await failProviderUnreachable(run, "reviewer", reviewerUnreachable);
          }
        }
        const reviewFindings =
          parallel.kind === "review" && hangOf(parallel.review) === null && parallel.review.reportUsable && !parallel.review.passed ? [...parallel.review.failures] : [];
        const inBetweenFailed = userValidation.inBetweenFailedConsumers;
        // docs/specs/check-faults.md, GitHub issue 49. Every failure is a check that passed in an
        // earlier attempt with the same plan entry, and the reviewer passed this change: no repair
        // can fix it, so the failures are UNSTABLE and the run goes on to a draft pull request.
        const reviewerPassed =
          parallel.kind === "review" && hangOf(parallel.review) === null && parallel.review.reportUsable && parallel.review.passed;
        if (reviewerPassed && flipsCoverFailures(userValidation) && patched(PATCH.crossAttemptUnstable)) {
          const flipped = userValidation.flipped ?? [];
          await validationActivities.markFlippedUnstable({ tenantId: run.input.tenantId, runId: run.id, attempt: state.attempt, flipped });
          userValidation = withFlipsUnstable(userValidation);
          unstableOnly = true;
          await run.progress(
            `${flipped.map((flip) => flip.assertionId).join(", ")} passed in an earlier attempt with the same check and failed now, while the reviewer passed the change. ` +
              "Factoree counts them as unstable, starts no repair, and offers the change as a draft pull request.",
          );
        } else {
          // docs/specs/check-file-policy.md. The repair replaces the change the original tests run on.
          if (run.liveOriginalTests !== null) await run.cancelOriginalTests();
          // docs/specs/sayso-early-review.md. A repair costs more than the wait, so the Sayso findings
          // of the attempt join it. A spent budget starts no repair, so nothing waits.
          const earlyLines = early === null || !state.budgetLeft ? [] : earlyRepairLines(state.sayso.settle(await awaitEarlyReview(run, early)));
          reviewFindings.push(...earlyLines);
          if (early !== null && run.stopped) await run.cancel();
          await state.repair(
            {
              reason: "VALIDATION_FAILED",
              sentence: "User validation did not pass",
              detail: `${userValidation.summary} ${state.setResults({ validation: userValidation.results, ...(inBetweenFailed === undefined ? {} : { inBetweenFailed }) })}`,
            },
            "VALIDATION",
            reviewFindings.length === 0 ? "user validation did not pass" : "user validation did not pass and the review found blocking findings",
            [...userValidation.failures, ...reviewFindings],
          );
          continue;
        }
      }
    }
    if (!userValidation.passed && !unstableOnly) {
      if (userValidation.hasBlocked) {
        return await run.fail(
          "VALIDATION_BLOCKED",
          `Factoree could not run at least one user validation check, so it proved nothing. ${userValidation.summary} A repair cannot help. Factoree published nothing.`,
          { recovers: userValidation.blockedByConfiguration !== true },
        );
      }
      // SDD section 36 forbids completion of an L3 Run without a human.
      if (userValidation.hasManual) {
        return await run.fail(
          "VALIDATION_MANUAL_REQUIRED",
          `At least one user validation assertion needs a human, so Factoree cannot complete this Run on its own. ${userValidation.summary} Factoree published nothing.`,
        );
      }
      // A pass that did not pass must report a failed, blocked or manual assertion.
      throw ApplicationFailure.nonRetryable("User validation did not pass, and reported no failed, blocked, or manual assertion.", "USER_VALIDATION_INCONSISTENT");
    }

    // SDD sections 40 and 43. User validation passed, so the review of the attempt decides.
    if (run.remainingMs() === 0) await run.timeout();
    await run.enter("REVIEWING");
    const outcome = await awaitReview(run, review);
    if (run.stopped) await run.cancel();
    if (outcome.kind === "error") {
      return await run.failFrom(
        outcome.error,
        "Factoree could not start the Reviewer, because the Run configuration is invalid. Check the reviewer runner, its model and its key on the product page.",
      );
    }
    if (outcome.kind === "unavailable") {
      if (run.remainingMs() === 0) await run.timeout();
      throw ApplicationFailure.nonRetryable("the review activity returned no result");
    }
    const passed = outcome.review;
    const reviewerUnreachable = providerUnreachableOf(passed);
    if (reviewerUnreachable !== null) {
      if (run.remainingMs() === 0) await run.timeout();
      await failProviderUnreachable(run, "reviewer", reviewerUnreachable);
    }
    const reviewerHang = hangOf(passed);
    if (reviewerHang !== null) {
      if (run.remainingMs() === 0) await run.timeout();
      await failHung(run, "reviewer", reviewerHang);
    }
    await run.progress(passed.summary);
    if (run.stopped) await run.cancel();
    // DI-8.7. A report Factoree cannot read proves nothing, and a repair cannot fix it.
    if (!passed.reportUsable) {
      return await run.fail(
        "REVIEW_UNAVAILABLE",
        `Factoree could not obtain a usable independent review, so it proved nothing about this change. ${passed.reportProblem ?? ""} Factoree published nothing.`.trim(),
      );
    }
    if (passed.passed) {
      run.reviewVerdict = passed.verdict;
      // docs/specs/sayso-early-review.md. A Sayso blocker or a confirmed major starts a repair. With the
      // budget spent, a blocker ends the run and a major is published first under "Needs your attention".
      // DI-21.542. A run with no time for another attempt publishes its proven work with the major too.
      let sayso: EarlyOutcome | null = null;
      if (early !== null) {
        sayso = state.sayso.settle(await awaitEarlyReview(run, early));
        if (run.stopped) await run.cancel();
        const lines = earlyRepairLines(sayso);
        const blockers = earlyBlockerCount(sayso);
        if (blockers > 0 || (lines.length > 0 && state.budgetLeft && state.timeForAttempt)) {
          if (run.liveOriginalTests !== null) await run.cancelOriginalTests();
          await state.repair(
            {
              reason: "REVIEW_BLOCKING_FINDINGS",
              sentence: `The Sayso review of this change has ${String(blockers)} open blocking ${blockers === 1 ? "finding" : "findings"}`,
              detail: `${sayso.findings
                .filter((finding) => finding.rank === "blocker")
                .map((finding) => `${finding.place}: ${finding.title}${finding.roundUrl === null ? "" : ` (${finding.roundUrl})`}.`)
                .join(" ")} ${contestedSaysoLines(state.sayso.contested()).map((line) => `${line} `).join("")}`,
            },
            "REVIEW",
            "the Sayso review found defects",
            lines,
          );
          continue;
        }
      }
      const earlyFacts = earlyReviewFactsOf(sayso, state.budgetLeft, state.sayso);
      // docs/specs/check-file-policy.md. The original tests run uses the reviewer's check sprite, which
      // the base run releases, so it ends first. A mark starts no repair.
      const testFiles = passed.testFiles ?? [];
      const weakenedTests = testFiles.length === 0 || originalTests === null ? [] : await awaitOriginalTests(run, originalTests, testFiles);
      if (run.stopped) await run.cancel();
      // docs/specs/proof-without-a-page.md. The base run, the Not proven round and the coverage command.
      const proof: BaseProof =
        plan.trial !== undefined
          ? { kind: "done", roundUsed: false, notProven: [] }
          : await proveOnBase(run, {
              workspace,
              checked,
              attempt: state.attempt,
              goal: brief.goal,
              testPaths: validation.testPaths ?? [],
              onBase: validation.onBase ?? {},
              changeResults: userValidation.results,
              notProvenRoundUsed: state.notProvenRoundUsed,
            });
      if (proof.roundUsed) state.notProvenRoundUsed = true;
      if (proof.kind === "repair") {
        await state.repair(
          {
            reason: "VALIDATION_FAILED",
            sentence: "A check the validator rewrote in the Not proven round failed on the change",
            detail: `${proof.failures.join(" ")} `,
          },
          "VALIDATION",
          "a check the validator rewrote in the Not proven round failed on the change",
          proof.failures,
        );
        continue;
      }
      return {
        ...(proof.notProven.length > 0 ? { notProven: true, notProvenAssertions: proof.notProven } : {}),
        ...(weakenedTests.length === 0 ? {} : { weakenedTests }),
        ...(earlyFacts === undefined ? {} : { earlyReview: earlyFacts }),
        ...(sayso === null ? {} : { sayso: state.sayso }),
        ...(proof.baseRunNote === undefined ? {} : { baseRunNote: proof.baseRunNote }),
        checked,
        changedFiles: passed.changedFiles,
        verificationSummary: verification.summary,
        worktreeSha: passed.worktreeSha,
        verificationPassed: verification.passed,
        validationPassed: userValidation.passed,
        validationUnstableOnly: unstableOnly,
        blockingCount: passed.blockingCount,
        reviewVerdict: passed.verdict,
        reviewPasses: state.reviewPasses,
        reviewAttempt: state.attempt,
        previewUrl: userValidation.previewUrl,
        fakes: userValidation.fakes ?? [],
        setCheckNotes: userValidation.setCheckNotes ?? [],
        changeDescription: passed.changeDescription,
        whereToLook: passed.whereToLook ?? [],
        breaking: passed.breaking ?? [],
        ...((passed.testEdits ?? []).length === 0 ? {} : { testEdits: passed.testEdits }),
        repairCount: state.repairCount,
        repairLimit: state.limit,
        implementationStartedAt: state.implementationStartedAt,
      };
    }
    // docs/specs/sayso-early-review.md. The Sayso findings of the attempt join the repair that follows.
    const earlyLines = early === null || !state.budgetLeft ? [] : earlyRepairLines(state.sayso.settle(await awaitEarlyReview(run, early)));
    if (early !== null && run.stopped) await run.cancel();
    // SDD section 42. A blocking finding enters the same bounded repair loop.
    await state.repair(
      { reason: "REVIEW_BLOCKING_FINDINGS", sentence: "The independent review rejected this change", detail: `${passed.summary} ` },
      "REVIEW",
      earlyLines.length === 0 ? "the independent review found blocking findings" : "the independent review and the Sayso review found blocking findings",
      [...passed.failures, ...earlyLines],
    );
  }
};
