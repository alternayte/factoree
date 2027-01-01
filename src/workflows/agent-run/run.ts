import type { HiddenText } from "~/domain/context/hidden-text.js";
import {
  ApplicationFailure,
  CancellationScope,
  condition,
  deprecatePatch,
  isCancellation,
  patched,
  sleep,
  TemporalFailure,
} from "@temporalio/workflow";
import type { Activities } from "~/activities/index.js";
import type { PrepareCheckSandboxActivityOutput, PrepareSandboxActivityOutput } from "~/activities/sandbox.activities.js";
import type { RunFailureReason, RunStatus } from "~/domain/runs/run-status.js";
import type { RecordedDecision } from "~/domain/refinement/refinement-engine.js";
import type { SkillRegistrySettings } from "~/domain/runs/skill-registry.js";
import type { AgentSessionRef } from "~/domain/runs/agent-runner.js";
import type { AgentSessionRole, BackgroundSessionRole } from "~/domain/runs/agent-session.js";
import type { SandboxRef } from "~/domain/runs/sandbox.js";
// The workflow bundler resolves a relative path only, so value imports do not use the `~/` alias.
import { EARLY_REQUEST_GRACE_MS, HUMAN_WAIT_LIMIT_MS, MAX_QUESTION_ROUNDS } from "../../domain/runs/run-limits.js";
import { stopResponse, type StopRequest } from "../../domain/runs/run-stop.js";
import { INTERNAL_ERROR_SENTENCE } from "../../domain/runs/failure-cause.js";
import { queuedMessage } from "../../domain/runs/run-slots.js";
import { endsWithoutPullRequest } from "../../domain/runs/issue-status.js";
import { describeDecision, type FactoreeDecision } from "../../domain/runs/factoree-decision.js";
import { capReached } from "../../domain/runs/cost-limits.js";
import { recoversFrom } from "../../domain/runs/recovery-run.js";
import { activities, cancelActivities, legacyCancelActivities } from "./activities.js";
import {
  causeOf,
  isConfigurationFault,
  isHostCredentialRefusal,
  costCapInSession,
  isCostCapFailure,
  isSandboxFault,
  isSandboxSlotUnavailable,
  notify,
  SANDBOX_FAULT_SENTENCE,
  withCause,
} from "./failures.js";
import { PATCH } from "./patches.js";
import { postSessionProgress } from "./session-progress.js";
import type { AgentRunWorkflowInput, AgentRunWorkflowResult, OpenQuestion, RunSnapshot } from "./types.js";

/** docs/specs/release-0-1-0.md, DI-15.13. How often a queued Run asks for a slot of its Product. */
const RUN_SLOT_POLL_MS = 20_000;
/** DI-15.14. How long a Run waits before it asks the sandbox provider for a slot again. */
const SANDBOX_SLOT_POLL_MS = 30_000;

const TIMEOUT_MESSAGE = "Factoree stopped the Run because it reached the maximum Run duration.";

/**
 * Thrown once the Run is terminal: its row is written and its Linear post is sent. The story that
 * runs the Run returns its result. Every `catch` in a story or a stage rethrows it.
 */
export class RunEnded extends Error {
  constructor(public result: AgentRunWorkflowResult) {
    super(`the run ended ${result.status}`);
    this.name = "RunEnded";
  }
}

/**
 * docs/specs/cost-limits.md. The run spent its cost cap: the check before an agent session found the
 * spend at the cap, or the runner's own spend limit stopped a session (`inSession`). The story ends
 * the Run COST_CAP_REACHED with no repair, wherever the error surfaces.
 */
export class CostCapReached extends Error {
  constructor(
    readonly role: AgentActivityOwner["role"],
    readonly attempt: number,
    readonly inSession: boolean,
  ) {
    super(inSession ? `the ${role} session reached the cost cap` : `the run reached its cost cap before the ${role} session`);
    this.name = "CostCapReached";
  }
}

/** Rethrows what no stage may handle: the end of the Run, the cost cap and a cancellation. */
export const rethrowControl = (error: unknown): void => {
  if (error instanceof RunEnded || error instanceof CostCapReached || isCancellation(error)) throw error;
};

/** The state that a signal or the query reads. It exists before the Run row. */
export class RunControl {
  runId: string | null = null;
  status: RunStatus = "RECEIVED";
  readonly humanInputs: string[] = [];
  stopRequested = false;
  /** Issue #45. Where the first stop came from, or null for a stop with no payload. */
  stopRequest: StopRequest | null = null;
  workSprite: PrepareSandboxActivityOutput | null = null;
  /** SDD section 21. Only a frozen Context Contract has a version. */
  contextContractVersion: string | null = null;
  validationContractVersion: string | null = null;
  openQuestion: string | null = null;

  snapshot(): RunSnapshot {
    return {
      runId: this.runId,
      status: this.status,
      humanInputs: this.humanInputs,
      spriteId: this.workSprite?.spriteId ?? null,
      contextContractVersion: this.contextContractVersion,
      validationContractVersion: this.validationContractVersion,
      openQuestion: this.openQuestion,
    };
  }
}

/** How a failed Run of one kind talks to Linear. The story chooses it. */
export interface RunEnding {
  /**
   * Null for a run that takes a Linear reply: the post describes the failure and Factoree offers a
   * draft. A PR follow-up run and a bring-current run name the pull request they left unchanged.
   */
  failureNote: string | null;
  /** The internal error path offers a draft of the last patch. */
  draftOnInternalError: boolean;
  /** docs/specs/benchmark.md and docs/specs/pr-proof.md. The run posts nothing at all, asks nobody and starts no recovery run. */
  silent?: true;
}

export interface SkillSources {
  skillRegistry: SkillRegistrySettings | null;
  organizationSkills: { slug: string; repository: { url: string; ref: string } } | null;
  githubInstallationId: string;
}

type FailureReason = Exclude<RunFailureReason, "STOPPED_BY_HUMAN" | "INTERNAL_ERROR">;

/**
 * docs/specs/agent-reattach.md. Whose sessions an agent activity runs, and in which sandbox, so the
 * run can cancel the process an attempt left running when the activity fails for good.
 */
export interface AgentActivityOwner {
  role: Exclude<AgentSessionRole, "retro" | "setup" | BackgroundSessionRole>;
  attempt: number;
  ref: SandboxRef;
}
type CompleteArgs = Omit<Parameters<Activities["completeRun"]>[0], "tenantId" | "runId" | "status" | "completedAt" | "waitedMs">;

/**
 * One Run after its row exists: the state that the end of the Run reads, and the steps every story
 * shares. A terminal step writes the row, posts to Linear and throws `RunEnded`.
 */
export class Run {
  /** DI-15.13. A wait in QUEUED or for a sandbox slot is no work, so it moves the deadline. */
  deadline: number;
  /** DI-21.56. The total wait. completeRun records it, and the shown duration leaves it out. */
  waitedMs = 0;
  /** SDD section 23. Every answer a human gave to a question Factoree asked in this Run. */
  readonly decisions: RecordedDecision[] = [];
  /** docs/specs/own-proposals-and-parallel-runs.md. Every proposal Factoree took without asking. */
  readonly factoreeDecisions: FactoreeDecision[] = [];
  private questionRounds = 0;
  implementerSession: AgentSessionRef | null = null;
  /** docs/specs/agent-reattach.md. The sandbox of the last implementer process, for its cancel by process id. */
  implementerRef: SandboxRef | null = null;
  /** True once the implement activity itself has cancelled the live session. */
  implementerCancelled = false;
  /** DI-21.50. True once this run moved, or tried to move, its issue to started. */
  issueStatusTracked = false;
  /** docs/specs/check-isolation.md. The check sprite of the current attempt. */
  checkSprite: PrepareCheckSandboxActivityOutput | null = null;
  /** docs/specs/run-speed.md. The reviewer's check sprite of the current attempt. */
  reviewSprite: PrepareCheckSandboxActivityOutput | null = null;
  /** docs/specs/self-retro.md. True for a `self-improvement` work item: the reviewer applies its veto rules. */
  selfImprovement = false;
  /** docs/specs/proof-without-a-page.md. The base sprite while the base run uses it. */
  baseSprite: PrepareSandboxActivityOutput | null = null;
  /** docs/specs/early-review-sprite.md. The reviewer's sprite build that the end of the Run waits for. */
  reviewBuild: Promise<unknown> | null = null;
  /** docs/specs/run-speed.md. The reviewer that runs beside user validation. */
  liveReview: { scope: CancellationScope; branch: Promise<unknown> } | null = null;
  /** docs/specs/check-file-policy.md. The original tests run in the reviewer's check sprite, once it started. */
  liveOriginalTests: { scope: CancellationScope; branch: Promise<unknown> } | null = null;
  /** docs/specs/sayso-early-review.md. The early reviews of the current attempt, until the run read them. */
  liveEarlyReview: { scope: CancellationScope; branch: Promise<unknown>; inFlight: number; open: ReadonlySet<string> } | null = null;
  /** docs/specs/hidden-ticket-text.md. What Factoree removed from the ticket, for the context post and the proof pack. */
  readonly hiddenText: HiddenText[];
  skillSources: SkillSources | null = null;
  skillProposalsSent = false;
  repairs = 0;
  reviewVerdict: string | null = null;
  /** DI-21.512. The answers of the failed run that no question of this recovery run took yet. */
  readonly carried: RecordedDecision[];
  /** docs/specs/unattended-runs.md and docs/specs/waiting-slot.md. The work sprite around a wait for a human. Set once one exists. */
  workspace: { giveBackSlots: () => Promise<boolean>; resume: (gaveBackSlots: boolean) => Promise<void> } | null = null;
  /** docs/specs/change-sets.md. A stop or timeout message must not claim that nothing was published. */
  readonly publishedPullRequestUrls: string[] = [];

  constructor(
    readonly id: string,
    readonly input: AgentRunWorkflowInput,
    readonly control: RunControl,
    readonly ending: RunEnding,
  ) {
    // `maxRunMinutes` can be a fraction. A whole number of milliseconds, with a floor of one
    // second, keeps every derived Temporal duration valid.
    this.deadline = Date.now() + Math.max(1_000, Math.round(input.maxRunMinutes * 60_000));
    this.hiddenText = [...(input.workItem.hiddenText ?? [])];
    this.carried = [...(input.carriedDecisions ?? [])];
  }

  get stopped(): boolean {
    return this.control.stopRequested;
  }

  remainingMs(): number {
    return Math.max(0, this.deadline - Date.now());
  }

  // `enter` and `progress` return the activity promise itself. An extra async layer would add a
  // microtask turn, and the reviewer branch and the sprite release run beside the main path: one
  // more turn on one side changes which command reaches the history first, so an open run would
  // no longer replay.
  enter(status: RunStatus, extra: { startedAt?: string; repairCount?: number; repairReason?: string } = {}): Promise<void> {
    this.control.status = status;
    return activities.setRunStatus({ runId: this.id, status, ...extra } as Parameters<Activities["setRunStatus"]>[0]);
  }

  progress(message: string): Promise<void> {
    if (this.ending.silent === true) return Promise.resolve();
    return notify(() => activities.postProgress({ sessionId: this.input.agentSessionId, message }));
  }

  /**
   * docs/specs/check-file-policy.md. Stops an original tests run whose change a repair replaces, or
   * whose Run ends. A Run that started none adds no command.
   */
  async cancelOriginalTests(): Promise<void> {
    const tests = this.liveOriginalTests;
    this.liveOriginalTests = null;
    if (tests === null) return;
    tests.scope.cancel();
    await tests.branch;
  }

  /**
   * docs/specs/sayso-early-review.md. Stops the wait for an early review whose run ends.
   * docs/specs/sayso-integration.md, DI-21.681: it also cancels the review in Sayso, because nobody reads
   * it. A request that is still on its way gets a moment to name its review, which only its answer does.
   */
  async cancelEarlyReview(): Promise<void> {
    const early = this.liveEarlyReview;
    this.liveEarlyReview = null;
    if (early === null) return;
    const cancels = patched(PATCH.earlyReviewCancel);
    if (cancels && early.inFlight > 0) await condition(() => early.inFlight === 0, EARLY_REQUEST_GRACE_MS);
    early.scope.cancel();
    await early.branch;
    const ids = [...early.open];
    if (!cancels || ids.length === 0) return;
    await notify(() => cancelActivities.cancelEarlyReviews({ tenantId: this.input.tenantId, runId: this.id, ids }));
  }

  /** Ends the Run on its deadline when no time remains. */
  async ensureTime(): Promise<void> {
    if (this.remainingMs() === 0) await this.timeout();
  }

  /** A stop ends the Run CANCELLED, and a spent budget ends it RUN_TIMEOUT. */
  async checkpoint(): Promise<void> {
    if (this.stopped) await this.cancel();
    await this.ensureTime();
  }

  timeout(): Promise<never> {
    return this.fail("RUN_TIMEOUT", TIMEOUT_MESSAGE);
  }

  /**
   * The common end of a failed step: a configuration fault ends FAILED_CONFIGURATION with the
   * sentence and the cause, a refused host credential ends HOST_CREDENTIAL_REFUSED, a spent budget ends
   * RUN_TIMEOUT, and any other error stays an error.
   */
  async failFrom(error: unknown, configurationSentence: string): Promise<never> {
    if (error instanceof CostCapReached) return await this.failCostCap(error);
    rethrowControl(error);
    // docs/specs/host-credential-health.md, DI-21.581. A refused host credential names the host and the
    // secret to replace. No history from before the mark holds such a message, so no patch gates it.
    if (isHostCredentialRefusal(error)) {
      const page = this.input.product.productPageUrl ?? null;
      return await this.fail("HOST_CREDENTIAL_REFUSED", page === null ? causeOf(error) : `${causeOf(error)} Product page: ${page}`);
    }
    // docs/specs/sandbox-memory-and-size.md. A sandbox fault names itself, not the step's configuration.
    if (isConfigurationFault(error)) {
      return await this.fail("CONFIGURATION_INVALID", withCause(isSandboxFault(error) ? SANDBOX_FAULT_SENTENCE : configurationSentence, error));
    }
    if (this.remainingMs() > 0) throw error;
    return await this.timeout();
  }

  /** A step bounded by the Run budget: an error after the budget ran out is a Run timeout, not a fault. */
  async timeoutFrom(error: unknown): Promise<never> {
    if (error instanceof CostCapReached) return await this.failCostCap(error);
    rethrowControl(error);
    if (this.remainingMs() > 0) throw error;
    return await this.timeout();
  }

  /**
   * A terminal write must run even when the workflow scope is cancelled, or the Run row stays in
   * a working state while the workflow has already ended.
   */
  private complete(status: RunStatus, args: CompleteArgs = {}): Promise<void> {
    this.control.status = status;
    return CancellationScope.nonCancellable(async () => {
      // docs/specs/run-speed.md. A reviewer that still runs has no use once the Run ends.
      const review = this.liveReview;
      this.liveReview = null;
      if (review !== null) {
        review.scope.cancel();
        await review.branch;
      }
      if (this.liveOriginalTests !== null) await this.cancelOriginalTests();
      if (this.liveEarlyReview !== null) await this.cancelEarlyReview();
      // docs/specs/early-review-sprite.md. A reviewer's check sprite that still builds ends first.
      const pendingBuild = this.reviewBuild;
      this.reviewBuild = null;
      if (pendingBuild !== null) await pendingBuild;
      for (const check of [this.checkSprite, this.reviewSprite, this.baseSprite]) {
        if (check === null) continue;
        await notify(() =>
          cancelActivities.releaseCheckSandbox({ runId: this.id, spriteId: check.spriteId, adapter: check.adapter, workspacePath: check.workspacePath }),
        );
      }
      // docs/specs/skill-registry.md. The proposal leaves the work sprite before the Run ends.
      const sources = this.skillSources;
      const work = this.control.workSprite;
      if (sources !== null && work !== null) {
        deprecatePatch(PATCH.skillRegistry);
        if (!this.skillProposalsSent) await notify(() => this.sendSkillProposals(sources, work));
      }
      await activities.completeRun({
        tenantId: this.input.tenantId,
        runId: this.id,
        status,
        ...args,
        completedAt: new Date(Date.now()).toISOString(),
        waitedMs: this.waitedMs,
        humanMessages: this.control.humanInputs.length,
      });
      // DI-21.50. A run that ends with no pull request moves its issue back.
      if (this.issueStatusTracked && endsWithoutPullRequest(status) && this.publishedPullRequestUrls.length === 0) {
        await notify(() => activities.restoreIssueStatus({ tenantId: this.input.tenantId, runId: this.id }));
      }
      if (sources !== null) {
        deprecatePatch(PATCH.skillRegistry);
        await notify(() =>
          activities.reportSkillOutcome({
            tenantId: this.input.tenantId,
            productId: this.input.productId,
            runId: this.id,
            ...sources,
            outcome: status === "READY_FOR_HUMAN" ? "succeeded" : status === "CANCELLED" ? "cancelled" : "failed",
            repairs: this.repairs,
            reviewVerdict: this.reviewVerdict,
            evidenceUrl: this.input.workItem.url,
          }),
        );
      }
    });
  }

  sendSkillProposals(sources: SkillSources, work: PrepareSandboxActivityOutput): Promise<void> {
    return activities.submitSkillProposals({
      tenantId: this.input.tenantId,
      productId: this.input.productId,
      runId: this.id,
      ...sources,
      runLink: this.input.workItem.url,
      work: { spriteId: work.spriteId, adapter: work.adapter, workspacePath: work.workspacePath, primaryPath: work.primaryPath },
    });
  }

  private ended(): RunEnded {
    return new RunEnded({ runId: this.id, status: this.control.status });
  }

  /** `recovers: false` is a refusal that a new run would meet again, whatever its reason. */
  async fail(failureReason: FailureReason, message: string, options: { recovers?: boolean } = {}): Promise<never> {
    // SDD section 50 obligation 1. The live implementer session goes, unless its activity cancelled it.
    // An older history keeps the exact awaits it recorded, so its commands replay in order.
    const live = this.implementerSession;
    if (live !== null && !this.implementerCancelled) {
      if (patched(PATCH.agentReattach)) await this.cancelImplementerProcess(live);
      else await notify(() => legacyCancelActivities.cancelImplementer({ runnerName: live.runner, session: live }));
    }
    // SDD section 48. A blocking review finding has its own terminal state.
    const status: RunStatus =
      failureReason === "CONFIGURATION_INVALID" ? "FAILED_CONFIGURATION" : failureReason === "REVIEW_BLOCKING_FINDINGS" ? "FAILED_REVIEW" : "FAILED";
    // Write the durable terminal state first. A Linear outage must not leave the Run open.
    await this.complete(status, { failureReason, failureMessage: message });
    if (this.ending.silent === true) throw this.ended();
    if (options.recovers !== false && (await this.startRecoveryRun(failureReason, message))) throw this.ended();
    const note = this.ending.failureNote;
    let post = note === null ? message : `${message}\n\n${note}`;
    // docs/specs/run-recovery.md. A run that can take a follow-up says what blocked it and how to reply.
    // docs/specs/cost-limits.md. A run the cap ended asks to raise the cap or split the issue.
    const kind =
      note !== null
        ? null
        : failureReason === "COST_CAP_REACHED"
          ? "cost"
          : failureReason === "HOST_CREDENTIAL_REFUSED"
            ? "credential"
            : status === "FAILED" || status === "FAILED_REVIEW"
              ? "run"
              : status === "FAILED_CONFIGURATION"
                ? "configuration"
                : null;
    if (kind === "run") deprecatePatch(PATCH.failurePost);
    if (kind === "configuration") deprecatePatch(PATCH.configurationFailurePost);
    if (kind !== null) {
      try {
        post = await activities.describeRunFailure({ tenantId: this.input.tenantId, runId: this.id, message, kind });
      } catch (error) {
        if (isCancellation(error)) throw error;
      }
    }
    await notify(() => activities.postError({ sessionId: this.input.agentSessionId, message: post }));
    if (note === null) await this.offerDraft();
    throw this.ended();
  }

  /**
   * docs/specs/cost-limits.md. Ends the Run COST_CAP_REACHED. The post names the spend, the cap and
   * the stage, and whether a patch is kept for a draft.
   */
  async failCostCap(reached: CostCapReached): Promise<never> {
    const stage = this.control.status;
    let message = `The run reached its cost cap in the ${stage} stage, so Factoree ended the Run. Factoree published nothing.`;
    try {
      message = await activities.describeCostCap({
        tenantId: this.input.tenantId,
        runId: this.id,
        stage,
        role: reached.role,
        attempt: reached.attempt,
        inSession: reached.inSession,
      });
    } catch (error) {
      if (isCancellation(error)) throw error;
    }
    return await this.fail("COST_CAP_REACHED", message);
  }

  /** The story's last catch: the cost cap ends the Run, and its result returns. */
  async endAtCostCap(reached: CostCapReached): Promise<AgentRunWorkflowResult> {
    try {
      return await this.failCostCap(reached);
    } catch (error) {
      if (error instanceof RunEnded) return error.result;
      throw error;
    }
  }

  /**
   * docs/specs/unattended-runs.md, DI-21.510 and DI-21.511. Starts the one recovery run of a new run or
   * a follow-up run that a fault outside the ticket, the configuration and the change ended. It
   * answers true once the recovery run holds the failure post back. The row of the recovery run holds
   * its wait, so this workflow ends at once. The recovery run is best effort: without one, the run
   * posts its failure as before.
   */
  private async startRecoveryRun(reason: RunFailureReason, message: string): Promise<boolean> {
    if (this.ending.silent === true || this.ending.failureNote !== null || this.input.recoveryOfRunId !== undefined || !recoversFrom(reason)) return false;
    if (this.stopped || this.publishedPullRequestUrls.length > 0 || !patched(PATCH.recoveryRun)) return false;
    return await CancellationScope.nonCancellable(async () => {
      const decisions = [...this.decisions, ...this.carried];
      let recovery: { runId: string; workflowId: string; line: string } | null = null;
      try {
        recovery = await activities.planRecoveryRun({
          tenantId: this.input.tenantId,
          runId: this.id,
          reason,
          message,
          startInput: { ...this.input, recoveryOfRunId: this.id, ...(decisions.length === 0 ? {} : { carriedDecisions: decisions }) },
        });
      } catch {
        // A person must still learn of the failure, so the failure post goes out.
      }
      if (recovery === null) return false;
      const { runId, workflowId, line } = recovery;
      await this.progress(line);
      if (!this.stopped) await notify(() => activities.releaseRecoveryRun({ runId }));
      // A stop that reached this run while it ended stops the recovery run too.
      if (this.stopped) {
        const request = this.control.stopRequest ?? { source: "linear" as const };
        await notify(() => activities.stopRecoveryRun({ tenantId: this.input.tenantId, runId, workflowId, request }));
      }
      return true;
    });
  }

  private async offerDraft(): Promise<void> {
    deprecatePatch(PATCH.draftOffer);
    await notify(() => activities.offerDraft({ tenantId: this.input.tenantId, runId: this.id, sessionId: this.input.agentSessionId }));
  }

  /**
   * SDD section 50 obligation 1. The live implementer process goes, unless its activity cancelled it.
   * docs/specs/agent-reattach.md: the cancel names the process, so it works on any worker.
   */
  private async cancelImplementerProcess(live: AgentSessionRef): Promise<void> {
    const ref = this.implementerRef;
    if (ref === null) return;
    await notify(() => cancelActivities.cancelAgentProcess({ sandboxRef: ref, processId: live.processId, run: { tenantId: this.input.tenantId, runId: this.id } }));
  }

  /** SDD section 50. A stop terminates the active agent process, and no change is published. */
  async cancel(): Promise<never> {
    // SDD section 50 obligation 1. The live implementer session goes, unless its activity cancelled it.
    const live = this.implementerSession;
    if (live !== null && !this.implementerCancelled) {
      if (patched(PATCH.agentReattach)) await this.cancelImplementerProcess(live);
      else await notify(() => legacyCancelActivities.cancelImplementer({ runnerName: live.runner, session: live }));
    }
    await this.complete("CANCELLED", { failureReason: "STOPPED_BY_HUMAN" });
    if (this.ending.silent === true) throw this.ended();
    await notify(() =>
      activities.postFinalResponse({
        sessionId: this.input.agentSessionId,
        body: stopResponse(this.control.stopRequest, this.publishedPullRequestUrls),
      }),
    );
    throw this.ended();
  }

  /** docs/specs/autonomy-levels.md. The Run posts its report as the final response and ends REPORTED. */
  async report(body: string): Promise<never> {
    await this.complete("REPORTED", { finalResponse: body });
    await notify(() => activities.postFinalResponse({ sessionId: this.input.agentSessionId, body }));
    throw this.ended();
  }

  /**
   * docs/specs/pr-feedback-loop.md, DI-21.215. A PR follow-up run whose human decisions only asked
   * questions answered each one, pushed no commit, and ends ANSWERED. The body is its final response.
   */
  async answer(body: string): Promise<never> {
    await this.complete("ANSWERED", { finalResponse: body });
    await notify(() => activities.postFinalResponse({ sessionId: this.input.agentSessionId, body }));
    throw this.ended();
  }

  /**
   * Specification sections 8 and 17. A repository that claims a different Product at the base
   * commit is a binding problem that only an operator can settle.
   */
  async routingMismatch(declaredProductSlug: string): Promise<never> {
    await this.complete("BLOCKED_ROUTING");
    await notify(() =>
      activities.postError({
        sessionId: this.input.agentSessionId,
        message:
          "Factoree stopped, because the target repository names a different Product at its " +
          `base commit. Routing used "${this.input.product.productSlug}". The repository names ` +
          `"${declaredProductSlug}". An operator must resolve this binding. Factoree published ` +
          "nothing.",
      }),
    );
    throw this.ended();
  }

  /** SDD section 48. The one success terminal state. The completion invariant is its only gate. */
  async succeed(): Promise<never> {
    await this.complete("READY_FOR_HUMAN");
    throw this.ended();
  }

  /** Any unhandled failure still drives the Run to a terminal state, and ends the workflow. */
  async failInternally(error: unknown): Promise<never> {
    // docs/specs/run-failure-detail.md. The row and the agent session keep the cause.
    const message = withCause(INTERNAL_ERROR_SENTENCE, error);
    await this.complete("FAILED", { failureReason: "INTERNAL_ERROR", failureMessage: message });
    deprecatePatch(PATCH.internalErrorPost);
    // An operator who cancelled the workflow wants no new run, and a configuration fault repeats in it.
    const recovering = !isCancellation(error) && !isConfigurationFault(error) && (await this.startRecoveryRun("INTERNAL_ERROR", message));
    if (!recovering && this.ending.silent !== true) await CancellationScope.nonCancellable(async () => {
      let post = message;
      try {
        post = await activities.describeRunFailure({ tenantId: this.input.tenantId, runId: this.id, message });
      } catch {
        // The post falls back to the message when the facts cannot be read.
      }
      await notify(() => activities.postError({ sessionId: this.input.agentSessionId, message: post }));
      if (this.ending.draftOnInternalError) await this.offerDraft();
    });
    // A plain error fails the workflow task, and Temporal retries that task for ever while the
    // row says FAILED. A Temporal failure ends the workflow.
    if (error instanceof TemporalFailure) throw error;
    throw ApplicationFailure.fromError(error, { nonRetryable: true });
  }

  /**
   * SDD section 23. One focused question, one human input, recorded against that question. The wait
   * lasts at most 24 hours and moves the deadline (docs/specs/unattended-runs.md), and a stop ends it.
   * An unanswered question ends the Run with the reason and the message the caller names. It answers
   * the reply.
   */
  async ask(
    question: OpenQuestion,
    unanswered: { reason: FailureReason; message: string },
  ): Promise<string> {
    // DI-21.512. The failed run asked this question already, so its answer counts here too.
    const known = this.carried.findIndex((decision) => decision.questionId === question.id && decision.question === question.question);
    const [carried] = known < 0 ? [] : this.carried.splice(known, 1);
    if (carried !== undefined) {
      this.decisions.push(carried);
      return carried.answer;
    }
    const answered = this.ending.silent === true ? false : await this.askAndWait(question);
    if (this.stopped) await this.cancel();
    if (!answered) {
      await this.ensureTime();
      await this.fail(unanswered.reason, unanswered.message);
    }
    return this.decisions[this.decisions.length - 1]?.answer ?? "";
  }

  private async askAndWait(question: OpenQuestion): Promise<boolean> {
    if (this.questionRounds >= MAX_QUESTION_ROUNDS) return false;
    // The count is read before the first await, so an answer that arrives before the
    // elicitation reaches Linear still answers this question.
    const answersBefore = this.control.humanInputs.length;
    this.questionRounds += 1;
    this.control.openQuestion = question.question;
    // Specification section 10. The target-selection gate reports BLOCKED_TARGET while it waits.
    await this.enter(question.waitingStatus ?? "WAITING_FOR_INPUT");
    await notify(() => activities.postElicitation({ sessionId: this.input.agentSessionId, question: question.post ?? question.question }));
    const answers = () => this.stopped || this.control.humanInputs.length > answersBefore;
    // SDD section 23 permits one question at a time, so the last input belongs to this question. It is
    // read when the wait ends: a message that arrives while the sandbox resumes does not replace it.
    const lastInput = () => this.control.humanInputs[this.control.humanInputs.length - 1] ?? "";
    let answered: boolean;
    let answer: string;
    if (patched(PATCH.humanWait)) {
      const asked = Date.now();
      const gaveBackSlots = !answers() && ((await this.workspace?.giveBackSlots()) ?? false);
      answered = await condition(answers, HUMAN_WAIT_LIMIT_MS);
      answer = lastInput();
      this.addWait(Date.now() - asked);
      if (answered && !this.stopped) await this.workspace?.resume(gaveBackSlots);
    } else {
      answered = await condition(answers, this.remainingMs());
      answer = lastInput();
    }
    this.control.openQuestion = null;
    if (!answered || this.stopped) return false;
    this.decisions.push({
      questionId: question.id,
      question: question.question,
      answer,
      ...(question.subject === undefined ? {} : { subject: question.subject }),
      ...(question.domain === undefined ? {} : { domain: question.domain }),
    });
    return true;
  }

  /** docs/specs/own-proposals-and-parallel-runs.md. Takes a determined proposal without asking. */
  async takeDecision(decision: FactoreeDecision): Promise<void> {
    this.factoreeDecisions.push(decision);
    await activities.recordDecision({ tenantId: this.input.tenantId, runId: this.id, decision });
    await this.progress(describeDecision(decision));
  }

  /**
   * SDD section 50. Runs one long agent activity in a cancellable scope that a stop cancels. The
   * result is null when the activity was cancelled. Every agent stage uses it, so the ordering
   * rules below hold for all of them.
   *
   * docs/specs/agent-reattach.md. When the activity fails for good, or a stop cancels it between two
   * attempts, an attempt can have left its process running. The run then cancels the process of the
   * newest running session of the owner, so no agent outlives its activity.
   */
  async agentActivity<T>(start: () => Promise<T>, owner?: AgentActivityOwner): Promise<T | null> {
    // A stop before the stage must not schedule the activity: a cancel in the same activation
    // can race the schedule at the server, and WAIT_CANCELLATION_COMPLETED would wait for ever.
    if (this.stopped) return null;
    // docs/specs/cost-limits.md. Before each agent session the run compares its spend with the cap of
    // its product, read now. At the cap no session starts.
    if (owner !== undefined && patched(PATCH.costLimits)) {
      const cost = await activities.readRunCost({ tenantId: this.input.tenantId, runId: this.id });
      if (capReached(cost.capUsd, cost.spentUsd)) throw new CostCapReached(owner.role, owner.attempt, false);
      // DI-21.300. A stop that came during the read must not schedule the activity either.
      if (this.stopped) return null;
    }
    const scope = new CancellationScope({ cancellable: true });
    const running = scope.run(start);
    // An activity that fails before the timer below fires must not reject unobserved: the workflow
    // task would fail on an unhandled rejection. The `await running` below still throws it.
    running.catch(() => undefined);
    // This durable timer flushes the schedule command in its own activation, before any cancel.
    await sleep(1);
    const watching = scope
      .run(() => condition(() => this.stopped))
      .then(() => scope.cancel())
      .catch(() => undefined);
    const posting = owner !== undefined && this.ending.silent !== true && patched(PATCH.sessionProgress) ? scope.run(() => postSessionProgress(this, owner.role)).catch(() => undefined) : null;
    try {
      return await running;
    } catch (error) {
      if (owner !== undefined && patched(PATCH.agentReattach)) await this.cancelLeftProcess(owner);
      // docs/specs/cost-limits.md. The runner's own spend limit stopped a session of the activity.
      if (owner !== undefined && isCostCapFailure(error)) throw new CostCapReached(owner.role, owner.attempt, costCapInSession(error));
      // A cancelled agent activity is the stop path, not a fault.
      if (!isCancellation(error)) throw error;
      return null;
    } finally {
      // The activity has settled. This cancel ends the watcher's own `condition` and sends no
      // command, because the SDK cancels only a pending activity.
      scope.cancel();
      await watching;
      // Issue 242. The same cancel ends the timer of the progress posts.
      if (posting !== null) await posting;
    }
  }

  /** docs/specs/agent-reattach.md. Cancels the process of the newest running session of one agent activity. */
  private cancelLeftProcess(owner: AgentActivityOwner): Promise<void> {
    return CancellationScope.nonCancellable(async () => {
      let left: { processId: string } | null = null;
      try {
        left = await cancelActivities.findRunningAgentProcess({ tenantId: this.input.tenantId, runId: this.id, role: owner.role, attempt: owner.attempt });
      } catch {
        // The lookup is best effort: the run still ends.
      }
      if (left === null) return;
      const processId = left.processId;
      await notify(() => cancelActivities.cancelAgentProcess({ sandboxRef: owner.ref, processId, run: { tenantId: this.input.tenantId, runId: this.id } }));
    });
  }

  /**
   * docs/specs/release-0-1-0.md, DI-15.13. A Run over its Product's maxConcurrentRuns waits in
   * QUEUED. Linear shows its position when it changes. A stop ends the Run CANCELLED.
   */
  async waitForRunSlot(): Promise<void> {
    let queuedSince: number | null = null;
    let shownAhead: number | null = null;
    for (;;) {
      const claim = await activities.claimRunSlot({ runId: this.id });
      if (claim.granted) break;
      if (queuedSince === null) {
        queuedSince = Date.now();
        // The claim wrote QUEUED to the row in the same transaction that counted the queue.
        this.control.status = "QUEUED";
      }
      if (claim.ahead !== shownAhead) {
        shownAhead = claim.ahead;
        await this.progress(queuedMessage(claim.ahead));
      }
      if (await condition(() => this.stopped, RUN_SLOT_POLL_MS)) await this.cancel();
    }
    if (queuedSince !== null) this.addWait(Date.now() - queuedSince);
  }

  private addWait(waited: number): void {
    this.deadline += waited;
    this.waitedMs += waited;
  }

  /**
   * DI-15.14. A preparation that finds every provider at its live sandbox limit waits here and
   * asks again. Only a stop or the Run budget ends the wait, and then the answer is null.
   */
  async withSandboxSlot<T>(prepare: (budgetMs: number) => Promise<T>): Promise<T | null> {
    let told = false;
    for (;;) {
      if (this.remainingMs() === 0) return null;
      try {
        return await prepare(this.remainingMs());
      } catch (error) {
        if (!isSandboxSlotUnavailable(error)) throw error;
      }
      if (!told) {
        told = true;
        await this.progress(
          "No sandbox provider this run may use can start a sandbox now: each one is at its limit of live " +
            "sandboxes or did not answer. Factoree waits for a free sandbox.",
        );
      }
      const waitStarted = Date.now();
      const stopped = await condition(() => this.stopped, Math.max(1, Math.min(SANDBOX_SLOT_POLL_MS, this.remainingMs())));
      deprecatePatch(PATCH.sandboxSlotWait);
      this.addWait(Date.now() - waitStarted);
      if (stopped) return null;
    }
  }

  /** A sprite prepare that a stop or the deadline ended with no sprite ends the Run. */
  async required<T>(prepared: T | null): Promise<T> {
    if (prepared !== null) return prepared;
    if (this.stopped) await this.cancel();
    return await this.timeout();
  }
}
