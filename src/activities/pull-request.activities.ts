import { issueTaskText, type ProductionErrorIssues } from "~/domain/error-watch/issue-text.js";
import { visibleIssueText, type HiddenText } from "~/domain/context/hidden-text.js";
import { createHash } from "node:crypto";
import type { Logger } from "~/telemetry/logger.js";
import { mentionsApp, mentionsFactoree, type PullRequestEvent } from "~/domain/pull-requests/pull-request-event.js";
import {
  automaticLimitNotice,
  conflictUnpreparedNotice,
  type DecisionEvent,
  type HumanDecision,
  type ReviewAppFinding,
  droppedFindingReply,
  droppedUnthreadedReply,
  findingPlace,
  MAX_FINDING_BODY_CHARACTERS,
  MAX_FINDINGS,
  type PrChangeSet,
  type PrFollowUpInput,
  type PrFollowUpTrigger,
  type PrReviewFinding,
  type PullRequestReviewPort,
  type TriagedFinding,
  decisionAnswerReply,
  decisionPlace,
  doneDecisionReply,
  fixedFindingReply,
  referencedFindingReply,
  unresolvedSentences,
  handledUnthreadedComment,
  type HandledUnthreaded,
  decisionMarkersIn,
  decisionOutcomeOf,
  decisionOutcomeReply,
  decisionOutcomesComment,
  decisionReplyBody,
  endedPullRequestReply,
  MAX_THREAD_COMMENTS,
  neutralizeMentions,
  outcomeReaction,
  suggestionsOf,
  type DecisionOutcome,
  type LineCommentOnGitHub,
  type ReviewOfPullRequest,
} from "~/domain/pull-requests/pr-follow-up.js";
import { runDiagnosisOf } from "~/domain/diagnostics/diagnosis.js";
import type { RepositoryRegistry } from "~/domain/products/repository-registry.js";
import type { WorkItemPort } from "~/domain/runs/ports.js";
import { agentRunProductInput } from "~/domain/runs/agent-run-product.js";
import { buildPrFollowUpWorkflowId, parseWorkflowId } from "~/temporal/workflow-id.js";
import type { AgentRunWorkflowInput } from "~/workflows/agent-run.workflow.js";
import type {
  PublishedPullRequest,
  PullRequestOriginFacts,
  PullRequestStore,
  RecordPublishedPullRequestInput,
} from "~/domain/pull-requests/pull-request-store.js";
import { MAX_CONFLICT_FILES, type BringCurrentInput } from "~/domain/pull-requests/bring-current.js";
import type { PullRequestCloseHandler } from "~/domain/runs/pull-request-close.js";
import type { PullRequestState } from "~/domain/runs/issue-status.js";
import type { AutoMergeState } from "~/domain/pull-requests/pull-request-store.js";
import type { ProductRecord, ProductRegistry } from "~/domain/products/product-registry.js";
import type { AgentSessionPort } from "~/domain/runs/ports.js";
import {
  decideAutoMerge,
  gateGaps,
  mergeabilityOf,
  mergeMethodOf,
  NO_CHECK_FILE_HOLD,
  openChangeRequests,
  reviewAppHoldNotice,
  unmetConditions,
  type AutoMergeGate,
  type AutoMergePort,
  type BringCurrentReason,
  type CheckFileHold,
  type Mergeability,
} from "~/domain/pull-requests/auto-merge.js";
import {
  deployFailureNotice,
  deployKeyOf,
  deployResultOf,
  deploySuccessNotice,
  type DeployPort,
  type FailedDeployIssueMove,
  type PullRequestDeployRecord,
} from "~/domain/pull-requests/deploys.js";
import type { ProofPackDeploy } from "~/domain/evidence/proof-pack.js";
import {
  CHANGE_SET_STATUS_CONTEXT,
  changeSetStatusKey,
  decideChangeSetStatuses,
  providersNotMerged,
  type ChangeSet,
  type ChangeSetStore,
  type CommitStatusPort,
} from "~/domain/pull-requests/change-set-status.js";
import type { AmendProofPackActivityInput } from "./evidence.activities.js";
import type { AgentRunWorkflowResult } from "~/workflows/agent-run.workflow.js";
import { recordRunEvent, type RunEventRecorder } from "~/domain/diagnostics/run-event.js";
import { stateCheckView, type StateCheckPort, type StateCheckState } from "~/domain/pull-requests/state-check.js";
import { bringCurrentGreeting, prFollowUpGreeting } from "~/domain/pull-requests/start-post.js";
import { causesOfMessage } from "~/domain/publishing/commit-trailers.js";
import {
  actingCheckRunsOf,
  actionsJobIdOf,
  failedCiChecks,
  findingLabelOf,
  failureAnnotations,
  logTailOf,
  reviewAppHolds,
  reviewAppsOf,
  reviewAppVerdict,
  resolveFindingReferences,
  unansweredThreadsOf,
  unthreadedFindingFingerprintText,
  type CheckOnCommit,
  type CiFinding,
  type ReviewAppHold,
  type ReviewThreadOnGitHub,
} from "~/domain/pull-requests/review-apps.js";
import { outsideFailureComment, outsideFailureFingerprint, type OutsideFailure } from "~/domain/refinement/outside-failures.js";
import { CHECK_START_GRACE_MS, headCheckHolds, type HeadCheckHold } from "~/domain/pull-requests/head-checks.js";
import {
  provenSaysoFindings,
  reviewsComplete,
  saysoHoldsOf,
  saysoRecheckAt,
  saysoSlugOf,
  saysoBlocked,
  saysoStillReviews,
  type SaysoHead,
} from "~/domain/pull-requests/sayso-head.js";
import type { InstallSayso } from "~/domain/review/sayso.js";
import { saysoTakesAnswers, withdrawnOnHeadKey } from "~/domain/review/sayso.js";
import { readSaysoHead, readSettledSaysoHead } from "./sayso-head.js";

import { heldFilesOfPullRequest } from "~/domain/validation/original-tests.js";

export interface PullRequestActivityDependencies {
  pullRequests: PullRequestStore;
  close: Pick<PullRequestCloseHandler, "closeOfRecord" | "afterFailedDeploy">;
  logger: Logger;
  /** docs/specs/pr-review-merge-and-deploy.md. The GitHub calls of the L4 merge. */
  autoMerge: AutoMergePort;
  products: Pick<ProductRegistry, "findById">;
  agentSession: Pick<AgentSessionPort, "respond" | "url">;
  /** docs/specs/pr-review-merge-and-deploy.md, slice 3. The review reads and the replies on GitHub. */
  reviews: PullRequestReviewPort;
  repositories: Pick<RepositoryRegistry, "listByProduct">;
  workItems: WorkItemPort;
  /** docs/specs/error-watch.md. Finds the production error of an issue. */
  productionErrors?: ProductionErrorIssues | undefined;
  /** The GitHub web URL from the install settings. */
  repositoryBaseUrl: () => Promise<string>;
  productPageUrl?: ((productId: string) => string) | undefined;
  /** docs/specs/pr-review-merge-and-deploy.md, slice 5. The GitHub reads of the deploy report. */
  deploys: DeployPort;
  /** docs/specs/change-sets.md, slices 8 and 9. The pull requests of a change set. */
  changeSets: ChangeSetStore;
  /** docs/specs/change-sets.md, slice 8. The `factoree/change-set` commit status. */
  commitStatuses: CommitStatusPort;
  /** docs/specs/pr-feedback-loop.md. The slug of Factoree's own GitHub App, from the install settings. */
  factoreeAppSlug?: () => Promise<string | null>;
  /** DI-21.208. Redacts a CI job log before it leaves the control plane. */
  redactText?: (text: string) => string;
  /**
   * docs/specs/self-retro.md, DI-21.434. Keeps each dropped review app finding with its reason, so
   * the self retro reads it. Absent in a test that keeps none.
   */
  triageDrops?: {
    record(input: { tenantId: string; pullRequestId: string; runId: string; drops: ReadonlyArray<{ findingKey: string; author: string; place: string; body: string; reason: string }> }): Promise<void>;
  };
  /** docs/specs/pr-live-state.md, DI-21.404. The `Factoree` state check of each head. Absent writes none. */
  stateChecks?: StateCheckPort | undefined;
  /** DI-21.405. The run page URL of a run, which the state check links. */
  runPageUrl?: ((runId: string) => string) | undefined;
  /** DI-21.405. The id of the run of a workflow, or null before the workflow created it. */
  runIdOfWorkflow?: ((tenantId: string, workflowId: string) => Promise<string | null>) | undefined;
  /** DI-21.406. Where a refused state check is recorded. */
  events?: RunEventRecorder | undefined;
  /**
   * docs/specs/pr-comments.md, DI-21.454. The run of a workflow with its end, for the diagnosis of a
   * failed run, or null before the workflow created it.
   */
  runOfWorkflow?: ((tenantId: string, workflowId: string) => Promise<{ id: string; status: string; failureReason: string | null; failureMessage: string | null } | null>) | undefined;
  /**
   * docs/specs/pr-comments.md, DI-21.463. The human decisions that the PR workflow of another member of
   * a change set holds, from its state query. Absent takes none.
   */
  heldDecisionsOf?: ((workflowId: string) => Promise<DecisionEvent[]>) | undefined;
  /** docs/specs/sayso-early-review.md. The Sayso of the install, or null with no connection. Absent means none. */
  sayso?: (() => Promise<InstallSayso | null>) | undefined;
}

/**
 * docs/specs/pr-live-state.md, DI-21.404. What the PR workflow asks the state check of its pull
 * request to show. The activity reads the facts and renders the check run.
 */
export type StateCheckIntent =
  /** Factoree waits for the next event of the head. */
  | { kind: "waiting" }
  /** A new head: its check run, unless a run already wrote one, and the old head superseded. */
  | { kind: "new_head"; beforeSha: string | null }
  /** The reviews of the head settle until `until`, in milliseconds since the epoch. */
  | { kind: "settling"; until: number }
  /** The PR workflow started a PR follow-up run or a bring-current run. */
  | { kind: "run_started"; workflowId: string; prFollowUp?: PrFollowUpInput; bringCurrent?: BringCurrentInput }
  /** The run ended, or did not start. `headSha` is the head it started from. */
  | { kind: "run_ended"; workflowId: string; headSha: string; result: AgentRunWorkflowResult | null }
  /** Factoree hands the pull request to a human, for this reason. */
  | { kind: "handover"; reason: string }
  /** DI-21.408. A run waits to start, for this reason: drain mode or a spent budget. */
  | { kind: "held"; reason: string }
  /** DI-21.408. The pull request merged or closed. */
  | { kind: "ended" }
  /**
   * docs/specs/unattended-runs.md, DI-21.520. What holds back the L4 merge changed, so the resting state
   * `shown` is written again with it. No `shown`, or a run that ended on an older head, is `waiting`.
   */
  | { kind: "hold_changed"; shown: StateCheckIntent | null };

/**
 * docs/specs/pr-comments.md, DI-21.456. The decision keys that a reply of Factoree on the pull request
 * already answers. A read that fails answers none, so a reply goes out rather than never.
 */
const answeredDecisionKeys = async (
  dependencies: PullRequestActivityDependencies,
  record: PublishedPullRequest,
  installationId: string,
  log: Record<string, string>,
): Promise<Set<string>> => {
  const self = (await dependencies.factoreeAppSlug?.()) ?? null;
  try {
    const bodies = await dependencies.reviews.commentBodies(record.repositoryFullName, record.number, installationId);
    const own = self === null ? bodies : bodies.filter((entry) => entry.authorLogin.toLowerCase() === `${self.toLowerCase()}[bot]`);
    return decisionMarkersIn(own.map((entry) => entry.body));
  } catch (error) {
    dependencies.logger.warn("the replies of Factoree on the pull request were not read", { ...log, error: String(error) });
    return new Set();
  }
};

/**
 * docs/specs/pr-comments.md, DI-21.460. A mention from a human with write access on a pull request that
 * merged or closed gets one line and 😕, once. A mention from anyone else gets nothing, so a read-only
 * user cannot make Factoree write on the pull request.
 */
const answerEndedMention = async (dependencies: PullRequestActivityDependencies, record: PublishedPullRequest, event: DecisionEvent): Promise<void> => {
  if (event.kind === "linear_reply" || !mentionsFactoree(event)) return;
  const login = event.kind === "review" ? event.reviewerLogin : event.authorLogin;
  const type = event.kind === "review" ? event.reviewerType : event.authorType;
  if (type !== "User") return;
  const slug = record.repositoryFullName;
  const log = { pull_request: `${slug}#${String(record.number)}`, step: "ended_mention", delivery_id: event.deliveryId };
  const { githubInstallationId: installationId } = await dependencies.pullRequests.originFacts(record.tenantId, record.id);
  if (!(await dependencies.reviews.canWrite(slug, login, installationId))) {
    dependencies.logger.info("a mention on an ended pull request from a user without write access gets no reply", { ...log, author: login });
    return;
  }
  const key = decisionKeyOf(event);
  if ((await answeredDecisionKeys(dependencies, record, installationId, log)).has(key)) return;
  const body = decisionReplyBody(endedPullRequestReply(record.state === "merged"), [key], dependencies.redactText);
  if (event.kind === "review_comment") {
    const thread: PrReviewFinding = { key, reviewId: 0, commentId: event.inReplyToId ?? event.commentId, author: login, path: event.path, line: event.line, body: event.body };
    await dependencies.reviews.reply(slug, record.number, thread, body, installationId);
  } else {
    await dependencies.reviews.comment(slug, record.number, body, installationId);
  }
  if (event.kind === "comment" || event.kind === "review_comment") {
    try {
      await dependencies.reviews.react(slug, { kind: event.kind, commentId: event.commentId }, installationId, "confused");
    } catch (error) {
      dependencies.logger.warn("the 😕 reaction did not reach the comment", { ...log, error: String(error) });
    }
  }
  dependencies.logger.info("a mention on an ended pull request got its reply", { ...log, author: login });
};

/**
 * docs/specs/pr-feedback-loop.md, DI-21.209. The review apps whose check on the head still runs. A
 * pull request with no review app has none. Factoree is no review app, so its own state check never
 * counts (docs/specs/pr-live-state.md). docs/specs/sayso-early-review.md: Sayso counts while its API
 * says that it still reviews the head, before its first review too. `complete` is true when the plan
 * needs no quiet window (DI-21.537): the app `openedBy`, whose event opened the settle, is a review app
 * of the head, no review app can still say something, and no other check is pending or failed.
 */
const reviewStateOf = async (
  dependencies: PullRequestActivityDependencies,
  record: PublishedPullRequest,
  origin: PullRequestOriginFacts,
  openedBy: string | null = null,
): Promise<{ pending: string[]; complete: boolean }> => {
  const product = await dependencies.products.findById(record.tenantId, origin.productId);
  const self = (await dependencies.factoreeAppSlug?.()) ?? null;
  const installationId = origin.githubInstallationId;
  const reviews = await dependencies.reviews.reviews(record.repositoryFullName, record.number, installationId);
  const denyList = product?.reviewAppDenyList ?? [];
  const apps = reviewAppsOf(reviews, self, denyList);
  const connected = ((await dependencies.sayso?.().catch(() => null)) ?? null) !== null;
  if (apps.length === 0 && !connected) return { pending: [], complete: false };
  const checks = await dependencies.reviews.checksOnCommit(record.repositoryFullName, record.headSha, installationId);
  const sayso = await readSettledSaysoHead(dependencies, { repository: record.repositoryFullName, number: record.number, headSha: record.headSha, checks, denyList });
  const saysoSlug = saysoSlugOf(sayso);
  const pending = apps.filter((app) => app !== saysoSlug && reviewAppVerdict(checks, app) === "pending");
  if (saysoStillReviews(sayso)) pending.push(saysoSlug ?? "sayso");
  const known = saysoSlug === null || apps.includes(saysoSlug) ? apps : [...apps, saysoSlug];
  // A failure on the base is no excuse here: it only keeps the window, and it starts no run.
  const others = headCheckHolds({ head: checks, base: [], reviewApps: known, factoreeSlug: self, inGrace: false });
  return { pending, complete: openedBy !== null && known.includes(openedBy) && others.length === 0 && reviewsComplete(apps, checks, sayso) };
};

const OUTSIDE_FAILURE_REASON = "a CI check failed for a reason outside this change, so a person must run it again";

/**
 * DI-21.404. The reason a run ended with no commit, or null when a human decides the next step.
 * DI-21.408: a run that ended READY_FOR_HUMAN and pushed nothing here is a set run that changed
 * another pull request of its change set.
 */
const noCommitReason = (result: AgentRunWorkflowResult, baseBranch: string, inSet: boolean): string | null => {
  if (result.noCommit === "triage_kept_none") return "triage kept no finding";
  if (result.noCommit === "outside_failure") return OUTSIDE_FAILURE_REASON;
  if (result.noCommit === "sayso_withdrew") return "the implementer contested each Sayso finding, and Sayso withdrew them";
  if (result.status === "ANSWERED") return "Factoree answered the question in its thread";
  if (result.status === "READY_FOR_HUMAN") return inSet ? "the change set pushed no commit to this pull request" : "the run pushed no commit to this pull request";
  const update = result.bringCurrent;
  if (update?.kind === "conflict") return `the merge of ${baseBranch} conflicts in ${String(update.conflicts.length)} ${update.conflicts.length === 1 ? "file" : "files"}`;
  if (update?.kind === "failed") return `a check failed after the merge of ${baseBranch}`;
  return null;
};

/**
 * Slice 5, DI-21.122. What one deployment status did for a merged pull request: nothing, or a
 * recorded deploy result with the notice for Linear and the amendment of the proof pack.
 */
export type TakeDeploymentOutput =
  | { kind: "none"; reason: string }
  | { kind: "recorded"; notice: string; sessionId: string; amend: AmendProofPackActivityInput };

/** DI-21.122. The deploys of a pull request, as the proof pack lists them. */
const proofPackDeploys = (deploys: readonly PullRequestDeployRecord[]): ProofPackDeploy[] =>
  deploys.map((deploy) => ({
    environment: deploy.environment,
    state: deploy.state,
    sha: deploy.sha,
    previousSha: deploy.previousSha,
    logUrl: deploy.logUrl,
    environmentUrl: deploy.environmentUrl,
    resolved: deploy.resolvedAt !== null,
  }));

/**
 * What one event of the PR workflow asks for: nothing, or one PR follow-up run. `changeSet` marks a
 * set run, which takes the set first (DI-21.158).
 */
export type PullRequestFollowUpPlan =
  /**
   * `handover` names why a human must decide the next step: docs/specs/pr-live-state.md shows it on
   * the state check (DI-21.404). Absent when Factoree only waits for the next event.
   */
  | { kind: "none"; reason: string; handover?: string; waiting?: DecisionEvent[] }
  /**
   * docs/specs/pr-comments.md, DI-21.459. `waiting` holds the line comments of a review that is still
   * pending. The PR workflow holds them again until the review is submitted.
   */
  | { kind: "start"; workflowId: string; input: AgentRunWorkflowInput; changeSet?: boolean; waiting?: DecisionEvent[] };

/**
 * docs/specs/pr-feedback-loop.md, DI-21.212, and docs/specs/unattended-runs.md, DI-21.518. What holds
 * back an L4 merge of one head: the review apps of the pull request, other than Factoree and the
 * product deny list, whose checks did not all pass, or that have no check and an unanswered open
 * thread; and each other check that is pending, or that failed and passes on the verified base.
 */
const holdsOnHead = async (
  dependencies: PullRequestActivityDependencies,
  record: PublishedPullRequest,
  productId: string,
  headSha: string,
  installationId: string,
  inGrace: boolean,
): Promise<{ reviewAppHolds: ReviewAppHold[]; headCheckHolds: HeadCheckHold[]; saysoHead: SaysoHead }> => {
  const product = await dependencies.products.findById(record.tenantId, productId);
  const self = (await dependencies.factoreeAppSlug?.()) ?? null;
  const reviews = await dependencies.reviews.reviews(record.repositoryFullName, record.number, installationId);
  const denyList = product?.reviewAppDenyList ?? [];
  const checks = await dependencies.reviews.checksOnCommit(record.repositoryFullName, headSha, installationId);
  // docs/specs/sayso-early-review.md. The Sayso API decides for Sayso, so its check decides nothing here.
  const saysoHead = await readSaysoHead(dependencies, { repository: record.repositoryFullName, number: record.number, headSha, checks, denyList });
  const saysoSlug = saysoSlugOf(saysoHead);
  const apps = reviewAppsOf(reviews, self, denyList).filter((app) => app !== saysoSlug);
  const base = record.verifiedBaseSha === null ? [] : await dependencies.reviews.checksOnCommit(record.repositoryFullName, record.verifiedBaseSha, installationId);
  const threads = apps.some((app) => reviewAppVerdict(checks, app) === "none")
    ? await dependencies.reviews.reviewThreads(record.repositoryFullName, record.number, installationId)
    : [];
  return {
    reviewAppHolds: reviewAppHolds({ apps, checks, threads, factoreeSlug: self }),
    headCheckHolds: headCheckHolds({ head: checks, base, reviewApps: saysoSlug === null ? apps : [...apps, saysoSlug], factoreeSlug: self, inGrace }),
    saysoHead,
  };
};

/** DI-21.541. The open majors that Factoree published on the verified head, or none for another head. */
const openMajorsOf = (record: PublishedPullRequest): string[] => (record.openMajorsHeadSha === record.verifiedHeadSha ? record.openMajors : []);

/** DI-21.520. The intent of one state check write. A changed hold writes the resting state of the head again. */
const restingIntentOf = (intent: StateCheckIntent, record: PublishedPullRequest | null): Exclude<StateCheckIntent, { kind: "hold_changed" }> => {
  if (intent.kind !== "hold_changed") return intent;
  const shown = intent.shown;
  if (shown === null || shown.kind === "hold_changed") return { kind: "waiting" };
  if (shown.kind !== "run_ended" || record === null) return shown;
  const pushed = shown.result !== null && record.verifiedRunId === shown.result.runId && record.verifiedHeadSha === record.headSha;
  return pushed || shown.headSha === record.headSha ? shown : { kind: "waiting" };
};

/** DI-21.520. The answer of one steer, with the reason of an auto-merge that is not on. */
const heldOr = (state: AutoMergeState, reason: string | null): SteerAutoMergeOutput =>
  state === "enabled" || reason === null ? { state } : { state, hold: reason };

/**
 * docs/specs/unattended-runs.md, DI-21.520. Why Factoree does not merge an open L4 pull request now, for
 * its state check, or null at another level and while auto-merge is on.
 */
const autoMergeHoldOf = (record: PublishedPullRequest): string | null =>
  record.state === "open" && record.autonomyLevel === "L4" && record.autoMerge !== "enabled" ? record.autoMergeReason : null;

/**
 * docs/specs/check-file-policy.md. The files that hold an L4 merge of this head back, from the policy
 * the product has now. The record names the files of the head Factoree checked last. Any other head,
 * such as one a person pushed, gets its files from GitHub, so a hold never belongs to an old head. The
 * files of the other targets of a change set stay, because their pull requests did not move. A list
 * that GitHub cut holds the head too, because a check file can be in the rest.
 */
const checkFileHoldOn = async (
  dependencies: PullRequestActivityDependencies,
  record: PublishedPullRequest,
  productId: string,
  headSha: string,
  installationId: string,
): Promise<CheckFileHold> => {
  if (record.autonomyLevel !== "L4") return NO_CHECK_FILE_HOLD;
  const product = await dependencies.products.findById(record.tenantId, productId);
  if (product?.checkFilePolicy === "allow") return NO_CHECK_FILE_HOLD;
  if (record.checkFilesHeadSha === headSha) return { files: record.checkFiles, listCut: false };
  const changed = await dependencies.reviews.changedFiles(record.repositoryFullName, record.number, installationId);
  const files = heldFilesOfPullRequest(changed.files);
  if ((await dependencies.changeSets.changeSetOfPullRequest(record.tenantId, record.id)) === null) return { files, listCut: changed.cut };
  const own = `${record.repositoryFullName}/`;
  return {
    files: [...files.map((file) => `${own}${file}`), ...record.checkFiles.filter((file) => !file.toLowerCase().startsWith(own.toLowerCase()))],
    listCut: changed.cut,
  };
};

/** DI-21.214. The SHA-256 fingerprint of a review app finding with no thread. */
const fingerprintOf = (finding: ReviewAppFinding): string =>
  createHash("sha256").update(unthreadedFindingFingerprintText(finding)).digest("hex");

/** Issue #157, DI-21.311. The label field of a thread finding whose first comment starts with one. */
const labelOf = (firstComment: string): { label?: string } => {
  const label = findingLabelOf(firstComment);
  return label === null ? {} : { label };
};

/** docs/specs/check-file-policy.md. The states of a head that name the files that hold its merge back. */
const NAMES_HOLD: ReadonlySet<StateCheckState["kind"]> = new Set(["waiting", "pushed", "no_commit", "handover"]);

/** DI-21.158. A PR workflow that held the set longer than this died with it, so another one may take it. */
const CHANGE_SET_LOCK_STALE_MS = 24 * 60 * 60_000;

/**
 * docs/specs/change-sets.md, slice 9, DI-21.159. The members of a set run: every open pull request of
 * the set at its head and verified base, and every merged one at its merge commit. A closed pull
 * request leaves the set. The answer is null when fewer than two members stay, and a problem when an
 * open member holds no verified base. `base` replaces the base of the pull request a base update
 * brings current.
 */
const setRunOf = (
  set: ChangeSet,
  base?: { pullRequestId: string; baseSha: string },
): { changeSet: PrChangeSet } | { problem: string } | null => {
  const members: PrChangeSet["members"] = [];
  for (const member of set.members) {
    const record = member.record;
    if (record === null) return { problem: `Factoree holds no record of ${member.url} yet.` };
    if (record.state === "closed") continue;
    const baseSha =
      record.state === "merged" ? record.mergeCommitSha : base !== undefined && base.pullRequestId === record.id ? base.baseSha : record.verifiedBaseSha;
    if (baseSha === null) {
      return { problem: record.state === "merged" ? `Factoree holds no merge commit of ${record.url}.` : `Factoree holds no verified base of ${record.url}.` };
    }
    members.push({
      pullRequestId: record.id,
      repositoryId: record.repositoryId,
      repositoryFullName: record.repositoryFullName,
      number: record.number,
      url: record.url,
      headBranch: record.headBranch,
      headSha: record.headSha,
      ...personPushedAfter(record),
      baseSha,
      baseBranch: record.baseBranch,
      state: record.state === "merged" ? "merged" : "open",
      contractRevision: record.contractRevision,
      // DI-21.104. An unknown level never takes auto-merge, and neither does L3.
      autonomyLevel: record.autonomyLevel ?? "L3",
    });
  }
  if (members.length < 2) return null;
  const inSet = (name: string) => members.some((member) => member.repositoryFullName.toLowerCase() === name.toLowerCase());
  return { changeSet: { members, edges: set.edges.filter((edge) => inSet(edge.provider) && inSet(edge.consumer)) } };
};

/** DI-21.160. The PR reviewer follow-up runs of a whole set: each counted run id once. */
const setReviewerFollowUps = (set: ChangeSet): number => {
  const keys = new Set(set.members.flatMap((member) => member.record?.reviewerFollowUpKeys ?? []));
  return Math.max(keys.size, ...set.members.map((member) => member.record?.reviewerFollowUps ?? 0));
};

const oneLine = (text: string, limit: number): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit)}…`;
};

/**
 * What made the PR workflow steer auto-merge: the start of the workflow, a new head commit, an
 * auto-merge that GitHub reports off, or any other event of the pull request.
 */
export type AutoMergeTrigger = "start" | "new_head" | "auto_merge_disabled" | "event" | "base_moved";

/** What one steer did, and the bring-current update it asks the PR workflow for (slice 4). */
/** DI-21.521. A head commit, and when a steer first saw it, in milliseconds since the epoch. */
export interface SeenHead {
  sha: string;
  at: number;
}

export interface SteerAutoMergeOutput {
  state: AutoMergeState;
  bringCurrent?: BringCurrentReason;
  /** docs/specs/unattended-runs.md, DI-21.520. Why Factoree does not merge the L4 pull request now. Absent when nothing holds it. */
  hold?: string;
  /** DI-21.521. The head this steer read. The PR workflow gives it to the next steer. */
  seenHead?: SeenHead;
  /** DI-21.521. When the grace period of a head with no check ends, so the PR workflow steers again then. */
  recheckAt?: number;
}

export interface SteerAutoMergeInput {
  tenantId: string;
  pullRequestId: string;
  trigger: AutoMergeTrigger;
  /** The head commit the event named. */
  eventHeadSha?: string | null;
  /** DI-21.518. Who caused the event. Absent in a history from before it. */
  eventSenderLogin?: string | null;
  /** DI-21.521. The head the last steer saw. Null before the first one. */
  seenHead?: SeenHead | null;
}

const NEEDS_ATTENTION = "### Needs your attention";

/** The start of the auto-merge reason of a pull request whose auto-merge GitHub refused. */
const AUTO_MERGE_REFUSED = "GitHub refused auto-merge:";

export interface TakePullRequestEventOutput {
  isNew: boolean;
  state: PullRequestState;
  headSha: string;
  /** Slice 5, DI-21.121. The time of the merge, as an ISO string, or null when the pull request did not merge. */
  mergedAt?: string | null;
  /** docs/specs/change-sets.md, DI-21.155. True when the pull request belongs to a change set of two or more. */
  changeSet?: boolean;
}

/** DI-21.155. What one pass over the statuses of a change set did. */
export interface SetChangeSetStatusesOutput {
  /** Each status Factoree set, as `<repository>#<number> <state>`. */
  set: string[];
  /** Each status that failed to reach GitHub, with the cause. */
  failed: string[];
}

/**
 * The workflow id and the input of a run that the PR workflow starts on its pull request: a PR
 * follow-up run or a bring-current run. It shares the agent session of the origin run (D6), and
 * reads the issue text from Linear, which is context only.
 */
const runStartOf = async (
  dependencies: PullRequestActivityDependencies,
  input: {
    tenantId: string;
    record: PublishedPullRequest;
    origin: PullRequestOriginFacts;
    product: ProductRecord;
    /** Hashed into the workflow id, so a retry of the plan names the same run. */
    key: string;
    log: Record<string, unknown>;
    extra: Pick<AgentRunWorkflowInput, "prFollowUp" | "bringCurrent">;
  },
): Promise<{ workflowId: string; input: AgentRunWorkflowInput }> => {
  const { origin, product, record } = input;
  const { workspaceId } = parseWorkflowId(origin.originWorkflowId);
  let title = origin.workItemTitle ?? "";
  let description = "";
  let url = origin.workItemUrl;
  let hiddenText: HiddenText[] = [];
  if (origin.linearIssueId !== null) {
    try {
      const facts = await dependencies.workItems.facts(origin.linearAgentSessionId, origin.linearIssueId);
      const visible = visibleIssueText(facts.title ?? title, await issueTaskText(dependencies.productionErrors, input.tenantId, origin.linearIssueId, facts.description ?? ""));
      title = visible.title;
      description = visible.description;
      hiddenText = visible.hidden;
      url = facts.url ?? url;
    } catch (error) {
      // The issue text is context. The review or the update is the change, so the run still starts.
      dependencies.logger.warn("the issue text of the run was not read", { ...input.log, error: String(error) });
    }
  }
  // docs/specs/hidden-ticket-text.md. The posts of the run name what Factoree removed from a Linear reply too.
  hiddenText.push(...(input.extra.prFollowUp?.decisions ?? []).flatMap((decision) => decision.hiddenText ?? []));
  const defaultAutonomy = product.status === "pending" ? "L0" : product.defaultAutonomy;
  const key = createHash("sha256").update(input.key).digest("hex").slice(0, 32);
  return {
    workflowId: buildPrFollowUpWorkflowId(workspaceId, origin.linearAgentSessionId, key),
    input: {
      tenantId: input.tenantId,
      workspaceId,
      productId: product.id,
      linearIssueId: origin.linearIssueId,
      agentSessionId: origin.linearAgentSessionId,
      autonomyLevel: defaultAutonomy,
      maxRunMinutes: product.maxRunMinutes,
      workItem: { issueId: origin.linearIssueId, title, description, url, labels: [], ...(hiddenText.length === 0 ? {} : { hiddenText }) },
      product: agentRunProductInput({
        product,
        defaultAutonomy,
        repositories: await dependencies.repositories.listByProduct(product.id),
        repositoryBaseUrl: await dependencies.repositoryBaseUrl(),
        productPageUrl: dependencies.productPageUrl === undefined ? null : dependencies.productPageUrl(product.id),
      }),
      followUpOfRunId: record.verifiedRunId ?? record.originRunId,
      ...(origin.answeredFacts.length === 0 ? {} : { carriedDecisions: origin.answeredFacts }),
      delegatedAt: new Date().toISOString(),
      ...input.extra,
    },
  };
};

/** DI-21.724. The last verified commit of Factoree, when the head is a later push of a person. */
const personPushedAfter = (record: PublishedPullRequest): { verifiedHeadSha?: string } =>
  record.verifiedHeadSha === null || record.verifiedHeadSha === record.headSha ? {} : { verifiedHeadSha: record.verifiedHeadSha };

/** The key of a failed CI check: its check run, or its commit status. */
const ciKeyOf = (check: CheckOnCommit): string => (check.kind === "check_run" ? `check-${String(check.id)}` : `status-${check.name}`);

/**
 * DI-21.208. One failed CI check as a finding: its output, its annotations, and the redacted tail of
 * its job log for a GitHub Actions check. A log or an annotation GitHub does not answer leaves only
 * that part out: the check output still names the failure.
 */
const ciFindingOf = async (
  dependencies: PullRequestActivityDependencies,
  slug: string,
  check: CheckOnCommit,
  installationId: string,
  log: Record<string, unknown>,
): Promise<CiFinding> => {
  let annotations: string[] = [];
  if (check.kind === "check_run" && check.id !== null) {
    try {
      annotations = failureAnnotations(await dependencies.reviews.annotations(slug, check.id, installationId)).map(
        (annotation) =>
          `${annotation.path === null ? "" : `${annotation.path}${annotation.startLine === null ? "" : `:${String(annotation.startLine)}`}: `}` +
          `${annotation.title === null ? "" : `${annotation.title}: `}${annotation.message}`,
      );
    } catch (error) {
      dependencies.logger.warn("the annotations of a failed CI check were not read", { ...log, check: check.name, error: String(error) });
    }
  }
  let logTail: string | null = null;
  const jobId = check.kind === "check_run" && check.appSlug === "github-actions" ? actionsJobIdOf(check.detailsUrl) : null;
  if (jobId !== null) {
    try {
      const jobLog = await dependencies.reviews.jobLog(slug, jobId, installationId);
      if (jobLog !== null) {
        const tail = logTailOf(jobLog);
        logTail = dependencies.redactText === undefined ? tail : dependencies.redactText(tail);
      }
    } catch (error) {
      // An install that has not accepted Actions read answers 403 here.
      dependencies.logger.warn("the job log of a failed CI check was not read", { ...log, check: check.name, error: String(error) });
    }
  }
  return {
    key: ciKeyOf(check),
    name: check.name,
    appSlug: check.appSlug,
    conclusion: check.conclusion ?? "failure",
    summary: [check.title, check.summary, check.text]
      .filter((part): part is string => part !== null && part.trim() !== "")
      .join("\n\n")
      .slice(0, 4_000),
    annotations: annotations.slice(0, 50),
    logTail,
    detailsUrl: check.detailsUrl,
  };
};

/** docs/specs/pr-review-merge-and-deploy.md. The activities of publication and of the PR workflow. */
export const createPullRequestActivities = (dependencies: PullRequestActivityDependencies) => ({
  /**
   * D3, DI-21.99. Records the pull request a run published, and names its PR workflow. The agent run
   * starts that workflow with the answer.
   */
  async recordPullRequest(
    input: RecordPublishedPullRequestInput & {
      /** docs/specs/sayso-integration.md, DI-21.676. The findings that the run contested before the pull request existed. */
      contestedFindings?: string[];
    },
  ): Promise<{ pullRequestId: string; workflowId: string }> {
    const { contestedFindings, ...published } = input;
    const pullRequest = await dependencies.pullRequests.recordPublished(published);
    if (contestedFindings !== undefined) await dependencies.pullRequests.addContestedFindings(input.tenantId, pullRequest.id, contestedFindings);
    dependencies.logger.info("pull request recorded", {
      run_id: input.runId,
      pull_request: `${pullRequest.repositoryFullName}#${String(pullRequest.number)}`,
      step: "pull_request_record",
    });
    return { pullRequestId: pullRequest.id, workflowId: pullRequest.workflowId };
  },

  /** DI-21.100. Records one event once per delivery. */
  async takePullRequestEvent(input: { tenantId: string; pullRequestId: string; event: PullRequestEvent }): Promise<TakePullRequestEventOutput> {
    const { isNew, pullRequest } = await dependencies.pullRequests.recordEvent(input.tenantId, input.pullRequestId, input.event);
    dependencies.logger.info("pull request event taken", {
      pull_request: `${pullRequest.repositoryFullName}#${String(pullRequest.number)}`,
      event: input.event.kind,
      delivery_id: input.event.deliveryId,
      new: isNew,
      step: "pull_request_event",
    });
    const changeSet = await dependencies.changeSets.changeSetOfPullRequest(input.tenantId, input.pullRequestId);
    return {
      isNew,
      state: pullRequest.state,
      headSha: pullRequest.headSha,
      mergedAt: pullRequest.state === "merged" && pullRequest.closedAt !== null ? pullRequest.closedAt.toISOString() : null,
      ...(changeSet === null ? {} : { changeSet: true }),
    };
  },

  /**
   * docs/specs/change-sets.md, slice 8, DI-21.155. Sets the `factoree/change-set` commit status on the
   * head of each open consumer pull request of the set, from the records of every pull request of
   * the set. A status equal to the last one Factoree set on that head is not set again. A set with no
   * safe order gets no status. A failed GitHub call costs only that status: the next event of the set
   * sets it again, and the activity then fails so that Temporal retries it.
   */
  async setChangeSetStatuses(input: { tenantId: string; pullRequestId?: string; originRunId?: string }): Promise<SetChangeSetStatusesOutput> {
    let changeSet: ChangeSet | null = null;
    if (input.pullRequestId !== undefined) changeSet = await dependencies.changeSets.changeSetOfPullRequest(input.tenantId, input.pullRequestId);
    else if (input.originRunId !== undefined) changeSet = await dependencies.changeSets.changeSetOfRun(input.tenantId, input.originRunId);
    if (changeSet === null) return { set: [], failed: [] };
    const set: string[] = [];
    const failed: string[] = [];
    for (const status of decideChangeSetStatuses(changeSet)) {
      const record = status.member.record;
      if (record === null) continue;
      const key = changeSetStatusKey(status);
      const name = `${status.member.repositoryFullName}#${String(status.member.number)}`;
      if (status.member.statusKey === key) continue;
      try {
        await dependencies.commitStatuses.setStatus(
          status.member.repositoryFullName,
          status.sha,
          { state: status.state, context: CHANGE_SET_STATUS_CONTEXT, description: status.description, targetUrl: status.targetUrl },
          status.member.githubInstallationId,
        );
        await dependencies.changeSets.markChangeSetStatus(input.tenantId, record.id, key);
        set.push(`${name} ${status.state}`);
        dependencies.logger.info("the change-set status was set", {
          pull_request: name,
          state: status.state,
          sha: status.sha,
          origin_run_id: changeSet.originRunId,
          step: "change_set_status",
        });
      } catch (error) {
        failed.push(`${name}: ${String(error)}`);
        dependencies.logger.warn("the change-set status did not reach GitHub", { pull_request: name, error: String(error), step: "change_set_status" });
      }
    }
    if (failed.length > 0) throw new Error(`Factoree could not set the change-set status on ${failed.join("; ")}`);
    return { set, failed };
  },

  /**
   * docs/specs/pr-review-merge-and-deploy.md, slice 5, DI-21.120 to DI-21.122. Takes one deployment
   * status of a merged pull request. A deploy result counts as a deploy of the run only when the
   * deployed commit is in the history of the base branch and holds the merge commit. A success counts
   * once per environment. A failure counts when the merge commit is in its commit range: after the
   * previous successful deploy of the environment, up to the failed commit. A failure moves the issue
   * back from completed. The answer carries the one Linear notice and the proof pack amendment, which
   * the PR workflow applies. Factoree never deploys, approves or dispatches a deploy, and reverts
   * nothing. DI-21.126: a retry of the same delivery answers the same outcome and notice.
   */
  async takeDeployment(input: { tenantId: string; pullRequestId: string; event: PullRequestEvent }): Promise<TakeDeploymentOutput> {
    const event = input.event;
    if (event.kind !== "deployment_status") return { kind: "none", reason: "no deployment status" };
    const result = deployResultOf(event.state);
    if (result === null) return { kind: "none", reason: `the deployment is ${event.state}` };
    const store = dependencies.pullRequests;
    const record = await store.find(input.tenantId, input.pullRequestId);
    if (record === null || record.state !== "merged" || record.mergeCommitSha === null) return { kind: "none", reason: "the pull request did not merge" };
    const mergeCommitSha = record.mergeCommitSha;
    const label = `${record.repositoryFullName}#${String(record.number)}`;
    const log = { pull_request: label, step: "deploy", environment: event.environment, deployment_id: event.deploymentId, state: result };
    const key = deployKeyOf({ state: result, environment: event.environment, deploymentId: String(event.deploymentId) });
    const deliveryId = event.deliveryId;
    const deploys = await store.listDeploys(input.tenantId, record.id);
    let row = deploys.find((deploy) => deployKeyOf(deploy) === key) ?? null;
    // DI-21.126. A retry of the delivery that recorded the row takes it again, so it answers the same
    // notice. Another delivery of the same key takes nothing.
    if (row !== null && row.deliveryId !== deliveryId) {
      return { kind: "none", reason: result === "success" ? "the environment holds the change already" : "the failed deployment is recorded already" };
    }
    const origin = await store.originFacts(input.tenantId, record.id);
    if (row === null) {
      if (deploys.some((deploy) => deploy.environment === event.environment && deploy.state === "success")) {
        return { kind: "none", reason: "the environment holds the change already" };
      }
      const slug = record.repositoryFullName;
      const installationId = origin.githubInstallationId;
      const port = dependencies.deploys;
      // DI-21.120. Only a commit of the base branch is a deploy. A deployment of a pull request head
      // is a preview, and so is any other branch.
      if (!(await port.contains(slug, event.sha, record.baseBranch, installationId))) {
        dependencies.logger.info("the deployed commit is not in the base branch, so it is no deploy of the run", log);
        return { kind: "none", reason: "the deployed commit is not in the base branch" };
      }
      if (!(await port.contains(slug, mergeCommitSha, event.sha, installationId))) {
        return { kind: "none", reason: "the deployed commit does not hold the merge commit" };
      }
      let previousSha: string | null = null;
      if (result === "failure") {
        previousSha = await port.previousSuccess(slug, event.environment, event.deploymentId, installationId);
        // The previous successful deploy held the change already, so the failure is not in its range.
        if (previousSha !== null && (await port.contains(slug, mergeCommitSha, previousSha, installationId))) {
          return { kind: "none", reason: "an earlier successful deploy holds the change" };
        }
      }
      const isNew = await store.recordDeploy({
        tenantId: input.tenantId,
        pullRequestId: record.id,
        runId: record.verifiedRunId ?? record.originRunId,
        environment: event.environment,
        state: result,
        deploymentId: String(event.deploymentId),
        sha: event.sha,
        previousSha,
        logUrl: event.logUrl,
        environmentUrl: event.environmentUrl,
        deliveryId,
      });
      if (!isNew) return { kind: "none", reason: "the deploy is recorded already" };
      row = (await store.listDeploys(input.tenantId, record.id)).find((deploy) => deployKeyOf(deploy) === key) ?? null;
      if (row === null) throw new Error(`the deploy ${key} of ${label} is not readable after its record`);
    }
    const deploy = row;
    // DI-21.126. The issue move is stored on the row before the notice, and a retry reads it. A
    // `moving` row tells the move that a first attempt may have moved the issue already.
    let issue: { move: FailedDeployIssueMove; stateName: string | null } | null = null;
    if (deploy.state === "failure") {
      if (deploy.issueMove !== null && deploy.issueMove !== "moving") {
        issue = { move: deploy.issueMove, stateName: deploy.issueStateName };
      } else {
        issue = await dependencies.close.afterFailedDeploy({
          tenantId: input.tenantId,
          originRunId: record.originRunId,
          moveStarted: deploy.issueMove === "moving",
          beforeMove: () => store.setDeployIssueMove(input.tenantId, deploy.id, "moving", null),
        });
        await store.setDeployIssueMove(input.tenantId, deploy.id, issue.move, issue.stateName);
      }
    }
    dependencies.logger.info("deploy recorded", { ...log, issue_move: issue?.move ?? "none" });
    const notice =
      deploy.state === "success"
        ? deploySuccessNotice({ environment: deploy.environment, sha: deploy.sha })
        : deployFailureNotice({
            environment: deploy.environment,
            sha: deploy.sha,
            previousSha: deploy.previousSha,
            logUrl: deploy.logUrl,
            pullRequestUrl: record.url,
            issueMove: issue?.move ?? "not_moved",
            issueStateName: issue?.stateName ?? null,
          });
    return {
      kind: "recorded",
      notice,
      sessionId: origin.linearAgentSessionId,
      amend: {
        tenantId: input.tenantId,
        productId: origin.productId,
        runId: deploy.runId,
        afterPublication: {
          amendedFor:
            deploy.state === "success"
              ? `the change is deployed to ${deploy.environment} at commit ${deploy.sha.slice(0, 12)}.`
              : `the deploy to ${deploy.environment} failed at commit ${deploy.sha.slice(0, 12)}.`,
          deploys: proofPackDeploys(await store.listDeploys(input.tenantId, record.id)),
        },
      },
    };
  },

  /**
   * docs/specs/pr-feedback-loop.md, DI-21.213. The proof pack lists no PR comment and no suggestion
   * of a passed check any more. A PR workflow from before the patch `no-comment-amendments` still
   * schedules this activity on replay, so it stays, and it amends nothing.
   */
  planProofPackAmendment(input: { tenantId: string; pullRequestId: string; event: PullRequestEvent }): Promise<{ amend: AmendProofPackActivityInput | null }> {
    dependencies.logger.info("a PR workflow from before no-comment-amendments planned a comment amendment, which amends nothing", {
      pull_request_id: input.pullRequestId,
      delivery_id: input.event.deliveryId,
      step: "proof_pack_amend",
    });
    return Promise.resolve({ amend: null });
  },

  /** Slice 5. One notice in the agent session of the origin run. */
  async postPullRequestNotice(input: { sessionId: string; body: string }): Promise<void> {
    await dependencies.agentSession.respond(input.sessionId, input.body);
  },

  /**
   * docs/specs/webhook-recovery.md, DI-21.258. The re-read of an open pull request after 6 hours with
   * no event. It answers the events to queue: a `closed` event when GitHub reports it closed or
   * merged, a `synchronized` event when GitHub reports a head the record does not hold, or none. The
   * fixed delivery ids let `pull_request_event` drop a second re-read of the same fact. The re-read
   * rebuilds no review, check, comment, push, deployment or installation event.
   */
  async rereadPullRequest(input: { tenantId: string; pullRequestId: string }): Promise<{ events: PullRequestEvent[] }> {
    const record = await dependencies.pullRequests.find(input.tenantId, input.pullRequestId);
    if (record === null || record.state !== "open") return { events: [] };
    const { githubInstallationId } = await dependencies.pullRequests.steeringFacts(input.tenantId, input.pullRequestId);
    const live = await dependencies.autoMerge.pullRequest(record.repositoryFullName, record.number, githubInstallationId);
    const label = `${record.repositoryFullName}#${String(record.number)}`;
    if (!live.open) {
      const event: PullRequestEvent = {
        kind: "closed",
        deliveryId: `reread:${record.id}:closed`,
        merged: live.merged,
        mergeCommitSha: live.merged ? live.mergeCommitSha : null,
        headSha: live.headSha,
        ...(live.merged && live.mergedAt !== null ? { mergedAt: live.mergedAt } : {}),
      };
      dependencies.logger.info("the re-read found the pull request ended", { pull_request: label, merged: live.merged, step: "pull_request_reread" });
      return { events: [event] };
    }
    if (live.headSha !== record.headSha) {
      dependencies.logger.info("the re-read found a new head", { pull_request: label, head_sha: live.headSha, step: "pull_request_reread" });
      return {
        events: [
          { kind: "synchronized", deliveryId: `reread:${record.id}:synchronize:${live.headSha}`, headSha: live.headSha, beforeSha: record.headSha, senderLogin: null },
        ],
      };
    }
    return { events: [] };
  },

  /**
   * DI-21.51, D3. A merge or a close: the record takes the state, and the origin run moves the issue.
   * A retry writes the same state and decides again, and the issue move holds only while the issue is
   * in the state Factoree set.
   */
  async closePullRequestOfRecord(input: {
    tenantId: string;
    pullRequestId: string;
    merged: boolean;
    mergeCommitSha: string | null;
    /** docs/specs/webhook-recovery.md, DI-21.258. GitHub's `merged_at` of a merge that a re-read found. */
    closedAt?: string;
  }): Promise<PullRequestState> {
    const pullRequest = await dependencies.pullRequests.markClosed(input.tenantId, input.pullRequestId, {
      merged: input.merged,
      mergeCommitSha: input.mergeCommitSha,
      closedAt: input.closedAt === undefined ? new Date() : new Date(input.closedAt),
    });
    await dependencies.close.closeOfRecord({
      tenantId: input.tenantId,
      repositoryFullName: pullRequest.repositoryFullName,
      number: pullRequest.number,
      merged: input.merged,
      originRunId: pullRequest.originRunId,
    });
    return pullRequest.state;
  },

  /**
   * docs/specs/pr-review-merge-and-deploy.md, slice 3, DI-21.108 and DI-21.109. Decides whether one
   * taken event starts a PR follow-up run, and builds its input. A failed PR reviewer check on the
   * current head starts one under the limit, with that app's review comments on that head as the
   * findings to triage. A "request changes" review from a human with write access starts one with
   * the review as a decision. Every other event starts nothing. A retry reads GitHub again, and the
   * check that started a triage is marked once, so a retry decides the same.
   */
  async planPullRequestFollowUp(input: { tenantId: string; pullRequestId: string; event: PullRequestEvent }): Promise<PullRequestFollowUpPlan> {
    const store = dependencies.pullRequests;
    const record = await store.find(input.tenantId, input.pullRequestId);
    if (record === null || record.state !== "open") return { kind: "none", reason: "the pull request is not open" };
    const event = input.event;
    if (event.kind !== "check_run" && event.kind !== "commit_status" && event.kind !== "review") return { kind: "none", reason: "no review event" };
    const label = `${record.repositoryFullName}#${String(record.number)}`;
    const log = { pull_request: label, step: "pr_follow_up", event: event.kind, delivery_id: event.deliveryId };
    const origin = await store.originFacts(input.tenantId, record.id);
    const product = await dependencies.products.findById(input.tenantId, origin.productId);
    if (product === null) return { kind: "none", reason: "the product is gone" };
    const installationId = origin.githubInstallationId;
    const slug = record.repositoryFullName;
    const say = async (body: string) => {
      try {
        await dependencies.agentSession.respond(origin.linearAgentSessionId, body);
      } catch (error) {
        dependencies.logger.warn("the PR follow-up notice did not reach Linear", { ...log, error: String(error) });
      }
    };
    // docs/specs/change-sets.md, slice 9. A PR follow-up run on any open pull request of a set runs as a set.
    const changeSet = await dependencies.changeSets.changeSetOfPullRequest(input.tenantId, record.id);

    // docs/specs/pr-feedback-loop.md, DI-21.209. A history from before the settle takes only a
    // "request changes" review here. No product names a PR reviewer any more, so a check starts
    // nothing on this path: the settled plan acts on review apps.
    if (event.kind !== "review") return { kind: "none", reason: "no product names a PR reviewer" };
    // The spec: only a "request changes" review from a human with write access is a decision. A
    // bot's verdict reaches Factoree through its check, and a COMMENTED review starts nothing.
    if (event.action !== "submitted" || event.state !== "changes_requested") return { kind: "none", reason: "no change request" };
    if (event.reviewerType !== "User") return { kind: "none", reason: "the reviewer is no human" };
    if (!(await dependencies.reviews.canWrite(slug, event.reviewerLogin, installationId))) {
      dependencies.logger.info("a change request from a user without write access starts nothing", { ...log, reviewer: event.reviewerLogin });
      return { kind: "none", reason: "the reviewer holds no write access" };
    }
    const review = await dependencies.reviews.review(slug, record.number, event.reviewId, installationId);
    if (review.findings.length === 0) {
      await say(`${review.reviewerLogin} requested changes on ${record.url} without a comment, so Factoree has nothing to act on and starts no run.`);
      return { kind: "none", reason: "the review holds no text" };
    }
    const trigger: PrFollowUpTrigger = "human";
    const reviewerLogin = review.reviewerLogin;
    const findings = review.findings;

    if (record.verifiedBaseSha === null) {
      dependencies.logger.warn("the pull request holds no verified base, so no PR follow-up run starts", log);
      await say(`Factoree cannot start a PR follow-up run on ${record.url}, because it holds no verified base for it.`);
      return { kind: "none", reason: "no verified base" };
    }
    const followUp: PrFollowUpInput = {
      pullRequestId: record.id,
      repositoryId: record.repositoryId,
      repositoryFullName: record.repositoryFullName,
      number: record.number,
      url: record.url,
      headBranch: record.headBranch,
      headSha: record.headSha,
      baseSha: record.verifiedBaseSha,
      baseBranch: record.baseBranch,
      contractRevision: record.contractRevision + 1,
      trigger,
      reviewer: null,
      reviewerLogin,
      findings: findings.slice(0, MAX_FINDINGS),
      omittedFindings: Math.max(0, findings.length - MAX_FINDINGS),
    };
    const setRun = changeSet === null ? null : setRunOf(changeSet);
    if (setRun !== null && "problem" in setRun) {
      dependencies.logger.warn("the change set of the pull request cannot run as a set, so no PR follow-up run starts", { ...log, problem: setRun.problem });
      await say(`Factoree cannot start a PR follow-up run on ${record.url}, which runs as its whole change set. ${setRun.problem}`);
      return { kind: "none", reason: setRun.problem };
    }
    if (setRun !== null) followUp.changeSet = setRun.changeSet;
    const start = await runStartOf(dependencies, {
      tenantId: input.tenantId,
      record,
      origin,
      product,
      key: `${record.id}\n${event.deliveryId}`,
      log,
      extra: { prFollowUp: followUp },
    });
    dependencies.logger.info("a PR follow-up run starts", {
      ...log,
      trigger,
      workflow_id: start.workflowId,
      findings: findings.length,
      change_set: setRun === null ? 0 : setRun.changeSet.members.length,
    });
    return { kind: "start", ...start, ...(changeSet === null ? {} : { changeSet: true }) };
  },

  /**
   * docs/specs/pr-feedback-loop.md, DI-21.209. Whether a review app check on the head still runs. The
   * PR workflow waits while one does, up to the upper wait. A pull request with no review app has
   * nothing pending. docs/specs/sayso-early-review.md: `complete` ends the settle without the quiet
   * window. Absent in a history from before it. `openedBy` is the app whose event opened the settle.
   */
  async readReviewSettle(input: { tenantId: string; pullRequestId: string; openedBy?: string }): Promise<{ pending: boolean; complete?: boolean }> {
    const record = await dependencies.pullRequests.find(input.tenantId, input.pullRequestId);
    if (record === null || record.state !== "open") return { pending: false };
    const origin = await dependencies.pullRequests.originFacts(input.tenantId, record.id);
    const { pending, complete } = await reviewStateOf(dependencies, record, origin, input.openedBy ?? null);
    return { pending: pending.length > 0, complete };
  },

  /**
   * docs/specs/pr-live-state.md, DI-21.404 to DI-21.406. Writes the `Factoree` state check of the
   * pull request for one intent of the PR workflow. A pushed head gets "Pushed <sha>" with the causes
   * of its commit, and the head the run read gets "Superseded by <sha>". An installation that has not
   * accepted `checks: write` refuses: the activity records a run event once per pull request, writes
   * nothing, and answers. A run whose row does not exist yet fails the activity, so Temporal tries
   * again once its workflow created it.
   */
  async writeStateCheck(input: { tenantId: string; pullRequestId: string; intent: StateCheckIntent }): Promise<{ written: boolean }> {
    const checks = dependencies.stateChecks;
    if (checks === undefined) return { written: false };
    const record = await dependencies.pullRequests.find(input.tenantId, input.pullRequestId);
    const intent = restingIntentOf(input.intent, record);
    // DI-21.408. A merged or closed pull request takes only the end of its state: no state stays queued or in progress.
    const ending = intent.kind === "ended" || intent.kind === "run_ended";
    if (record === null || (record.state !== "open" && !ending) || (record.state === "open" && intent.kind === "ended")) return { written: false };
    const origin = await dependencies.pullRequests.originFacts(input.tenantId, record.id);
    const slug = record.repositoryFullName;
    const installationId = origin.githubInstallationId;
    const label = `${slug}#${String(record.number)}`;
    const log = { pull_request: label, step: "state_check", intent: intent.kind };

    // DI-21.405. The run page of the run the state is about, and the agent session.
    let runId = record.verifiedRunId ?? record.originRunId;
    if (intent.kind === "run_started" && dependencies.runIdOfWorkflow !== undefined) {
      const started = await dependencies.runIdOfWorkflow(input.tenantId, intent.workflowId);
      if (started === null) throw new Error(`the run of ${intent.workflowId} has no row yet`);
      runId = started;
    } else if (intent.kind === "run_ended" && intent.result !== null) {
      runId = intent.result.runId;
    }
    let agentSession: string | null = null;
    if ((intent.kind === "run_started" || intent.kind === "run_ended") && dependencies.agentSession.url !== undefined) {
      try {
        agentSession = await dependencies.agentSession.url(origin.linearAgentSessionId);
      } catch (error) {
        dependencies.logger.warn("the agent session link of the state check was not read", { ...log, error: String(error) });
      }
    }
    const runPage = dependencies.runPageUrl?.(runId) ?? null;
    const links = { runPage, agentSession };

    const writes: Array<{ headSha: string; state: StateCheckState; when: "always" | "absent" | "present" }> = [];
    if (record.state !== "open") {
      const heads = new Set([record.headSha, ...(intent.kind === "run_ended" ? [intent.headSha] : [])]);
      for (const headSha of heads) writes.push({ headSha, state: { kind: "ended", merged: record.state === "merged" }, when: "present" });
    } else switch (intent.kind) {
      case "waiting":
        writes.push({ headSha: record.headSha, state: { kind: "waiting" }, when: "always" });
        break;
      case "new_head":
        // A run that pushed this head wrote its check run already.
        writes.push({ headSha: record.headSha, state: { kind: "waiting" }, when: "absent" });
        if (intent.beforeSha !== null && intent.beforeSha !== record.headSha) {
          writes.push({ headSha: intent.beforeSha, state: { kind: "superseded", by: record.headSha }, when: "present" });
        }
        break;
      case "settling":
        writes.push({
          headSha: record.headSha,
          state: { kind: "settling", headSha: record.headSha, pendingApps: (await reviewStateOf(dependencies, record, origin)).pending, until: intent.until },
          when: "always",
        });
        break;
      case "run_started":
        if (intent.prFollowUp !== undefined) {
          const followUp = intent.prFollowUp;
          writes.push({ headSha: followUp.headSha, state: { kind: "follow_up", followUp, startPost: prFollowUpGreeting(followUp) }, when: "always" });
        } else if (intent.bringCurrent !== undefined) {
          const update = intent.bringCurrent;
          writes.push({ headSha: update.headSha, state: { kind: "bring_current", update, startPost: bringCurrentGreeting(update) }, when: "always" });
        }
        break;
      case "run_ended": {
        const result = intent.result;
        const pushedSha =
          result?.bringCurrent?.kind === "pushed"
            ? result.bringCurrent.commitSha
            : result !== null && record.verifiedRunId === result.runId && record.verifiedHeadSha !== null && record.verifiedHeadSha !== intent.headSha
              ? record.verifiedHeadSha
              : null;
        if (pushedSha !== null) {
          let causes: string[] = [];
          try {
            causes = causesOfMessage(await checks.commitMessage(slug, pushedSha, installationId));
          } catch (error) {
            dependencies.logger.warn("the commit of the state check was not read", { ...log, sha: pushedSha, error: String(error) });
          }
          writes.push({ headSha: pushedSha, state: { kind: "pushed", sha: pushedSha, causes }, when: "always" });
          writes.push({ headSha: intent.headSha, state: { kind: "superseded", by: pushedSha }, when: "present" });
          break;
        }
        // A head that moved during the run has its own check run, and its old one is superseded.
        if (record.headSha !== intent.headSha) break;
        if (result === null) {
          writes.push({ headSha: intent.headSha, state: { kind: "handover", reason: "the run did not start or did not finish" }, when: "always" });
          break;
        }
        if (result.bringCurrent?.kind === "current" || result.bringCurrent?.kind === "moved") {
          writes.push({ headSha: intent.headSha, state: { kind: "waiting" }, when: "always" });
          break;
        }
        const inSet = result.status === "READY_FOR_HUMAN" && (await dependencies.changeSets.changeSetOfPullRequest(input.tenantId, record.id)) !== null;
        const reason = noCommitReason(result, record.baseBranch, inSet);
        writes.push({
          headSha: intent.headSha,
          state: reason === null ? { kind: "handover", reason: `the run ended ${result.status}` } : { kind: "no_commit", reason },
          when: "always",
        });
        break;
      }
      case "handover":
        writes.push({ headSha: record.headSha, state: { kind: "handover", reason: intent.reason }, when: "always" });
        break;
      case "held":
        writes.push({ headSha: record.headSha, state: { kind: "held", reason: intent.reason }, when: "always" });
        break;
      case "ended":
        break;
    }

    // docs/specs/outside-failures.md, DI-21.723. The outside failure shows as long as the check it answered fails
    // on the head: a later review does not hide it, and a passed re-run ends it. A failed read keeps the state.
    const resting = writes.find(({ headSha, state }) => headSha === record.headSha && (state.kind === "waiting" || (state.kind === "no_commit" && state.reason === OUTSIDE_FAILURE_REASON)));
    const answered = new Set(record.answeredFindingFingerprints.filter((fingerprint) => fingerprint.startsWith(outsideFailureFingerprint(record.headSha, ""))));
    if (record.state === "open" && resting !== undefined && answered.size > 0) {
      try {
        const failed = failedCiChecks({ head: await dependencies.reviews.checksOnCommit(slug, record.headSha, installationId), base: [], reviewApps: [], factoreeSlug: null });
        const outside = failed.some((check) => answered.has(outsideFailureFingerprint(record.headSha, ciKeyOf(check))));
        resting.state = outside ? { kind: "no_commit", reason: OUTSIDE_FAILURE_REASON } : { kind: "waiting" };
      } catch (error) {
        dependencies.logger.warn("the outside failures of the state check were not read", { ...log, error: String(error) });
      }
    }

    const autoMergeHold = autoMergeHoldOf(record);
    // docs/specs/check-file-policy.md. A state that ends on the current head names the files that hold
    // its L4 merge back. A failed read costs only that line.
    let held = NO_CHECK_FILE_HOLD;
    if (record.state === "open" && writes.some((write) => NAMES_HOLD.has(write.state.kind))) {
      try {
        held = await checkFileHoldOn(dependencies, record, origin.productId, record.headSha, installationId);
      } catch (error) {
        dependencies.logger.warn("the check files of the state check were not read", { ...log, error: String(error) });
      }
    }

    let written = false;
    for (const write of writes) {
      // DI-21.408. The summary quotes human and app text, and anyone who reads the repository reads it.
      const redact = dependencies.redactText ?? ((text: string) => text);
      // The title is cut, and a cut secret no longer matches the redactor, so the holds are redacted first.
      const current = write.headSha === record.headSha;
      const rendered = stateCheckView(
        write.state,
        links,
        current ? { ...held, files: held.files.map(redact) } : NO_CHECK_FILE_HOLD,
        current && autoMergeHold !== null ? redact(autoMergeHold) : null,
      );
      const view = { ...rendered, title: redact(rendered.title), summary: redact(rendered.summary) };
      const outcome = await checks.write({ slug, headSha: write.headSha, installationId, view, detailsUrl: runPage, when: write.when });
      if (outcome.kind === "written") {
        written = true;
        dependencies.logger.info("the state check was written", { ...log, sha: write.headSha, status: view.status, title: view.title });
      } else if (outcome.kind === "refused" || outcome.kind === "unconfigured") {
        // DI-21.406. The state is information: a missing permission records an event and stops nothing.
        // DI-21.408: so does an install with no GitHub App slug, where Factoree writes no state check.
        const refused = outcome.kind === "refused";
        dependencies.logger.warn("Factoree wrote no state check, and goes on without it", { ...log, ...(refused ? { status: outcome.status } : {}), error: outcome.message });
        await recordRunEvent(dependencies.events, {
          tenantId: input.tenantId,
          subject: { runId: record.verifiedRunId ?? record.originRunId },
          stage: "PULL_REQUEST",
          attempt: 0,
          role: null,
          kind: "state_check_refused",
          message: refused
            ? `The GitHub App installation refused the Factoree check run on ${label}. An owner must accept the checks: write permission on the installation page.`
            : `Factoree wrote no Factoree check run on ${label}, because the install settings name no GitHub App slug.`,
          detail: { pullRequest: label, headSha: write.headSha, status: refused ? outcome.status : 0, reason: outcome.message },
          idempotencyKey: `pull_request:${record.id}:state_check_refused`,
        });
        return { written: false };
      }
    }
    return { written };
  },

  /**
   * docs/specs/pr-feedback-loop.md, DI-21.211. Takes one event that may be a human decision. A GitHub
   * decision counts only from a human (account type User) with write access, and a mention gets 👀.
   * A Linear reply always counts: the agent session belongs to the issue's workspace. Factoree
   * comments on the pull request with a link to it, so GitHub readers see why the next commit came.
   */
  async acknowledgeHumanDecision(input: { tenantId: string; pullRequestId: string; event: DecisionEvent }): Promise<{ accepted: boolean }> {
    const record = await dependencies.pullRequests.find(input.tenantId, input.pullRequestId);
    if (record === null) return { accepted: false };
    // docs/specs/pr-comments.md, DI-21.460. A mention on a merged or closed pull request gets one line and 😕.
    if (record.state !== "open") {
      await answerEndedMention(dependencies, record, input.event);
      return { accepted: false };
    }
    const origin = await dependencies.pullRequests.originFacts(input.tenantId, record.id);
    const slug = record.repositoryFullName;
    const installationId = origin.githubInstallationId;
    const event = input.event;
    const log = { pull_request: `${slug}#${String(record.number)}`, step: "human_decision", event: event.kind, delivery_id: event.deliveryId };
    if (event.kind === "linear_reply") {
      const author = event.authorName ?? "A human";
      try {
        await dependencies.reviews.comment(
          slug,
          record.number,
          [
            `${author} replied in the Linear agent session${event.url === null ? "" : ` (${event.url})`}. Factoree takes the reply as a decision on this pull request:`,
            "",
            `> ${oneLine(event.body, 500)}`,
          ]
            .map(neutralizeMentions)
            .join("\n"),
          installationId,
        );
      } catch (error) {
        dependencies.logger.warn("the link to the Linear reply did not reach the pull request", { ...log, error: String(error) });
      }
      return { accepted: true };
    }
    const login = event.kind === "review" ? event.reviewerLogin : event.authorLogin;
    const type = event.kind === "review" ? event.reviewerType : event.authorType;
    if (type !== "User") return { accepted: false };
    if (!(await dependencies.reviews.canWrite(slug, login, installationId))) {
      dependencies.logger.info("a decision from a user without write access starts nothing", { ...log, author: login });
      return { accepted: false };
    }
    if (event.kind === "comment" || event.kind === "review_comment") {
      try {
        await dependencies.reviews.react(slug, { kind: event.kind, commentId: event.commentId }, installationId);
      } catch (error) {
        dependencies.logger.warn("the 👀 reaction did not reach the comment", { ...log, error: String(error) });
      }
    }
    return { accepted: true };
  },

  /**
   * docs/specs/pr-feedback-loop.md, DI-21.206 to DI-21.210. Plans one PR follow-up run once the
   * reviews of the head settled. It reads every fact fresh: the review apps and their verdicts on the
   * head, the unanswered threads, annotations and review bodies of each app that acts, the CI checks
   * that failed on the head and pass on the base, and the human decisions the PR workflow held. A
   * run with no human decision counts toward the product limit of automatic follow-up runs.
   */
  async planSettledFollowUp(input: SettledPlanInput): Promise<PullRequestFollowUpPlan> {
    // docs/specs/pr-comments.md, DI-21.459. The line comments of a pending review go back to the PR workflow.
    const waiting: DecisionEvent[] = [];
    const plan = await planSettled(dependencies, input, waiting);
    return waiting.length === 0 ? plan : { ...plan, waiting };
  },

  /**
   * docs/specs/pr-review-merge-and-deploy.md, slice 4, DI-21.115. Reads whether the branch conflicts
   * with its base, as GitHub answers it now. `unknown` while GitHub computes it: the PR workflow
   * reads again later.
   */
  async readPullRequestMergeability(input: { tenantId: string; pullRequestId: string }): Promise<{ mergeability: Mergeability | "ended" }> {
    const record = await dependencies.pullRequests.find(input.tenantId, input.pullRequestId);
    if (record === null || record.state !== "open") return { mergeability: "ended" };
    const facts = await dependencies.pullRequests.steeringFacts(input.tenantId, input.pullRequestId);
    const pullRequest = await dependencies.autoMerge.pullRequest(record.repositoryFullName, record.number, facts.githubInstallationId);
    if (!pullRequest.open) return { mergeability: "ended" };
    return { mergeability: mergeabilityOf(pullRequest) };
  },

  /**
   * docs/specs/pr-review-merge-and-deploy.md, slice 4, DI-21.117 and DI-21.118. Decides whether a
   * bring-current run starts, and builds its input. It starts only on the verified head, with a
   * frozen contract to replay, and once per head that an earlier update did not move.
   */
  async planBringCurrent(input: {
    tenantId: string;
    pullRequestId: string;
    reason: BringCurrentReason;
    /** The delivery that asked for the update, or `start`. It keys the run. */
    triggerKey: string;
  }): Promise<PullRequestFollowUpPlan> {
    const store = dependencies.pullRequests;
    const record = await store.find(input.tenantId, input.pullRequestId);
    if (record === null || record.state !== "open") return { kind: "none", reason: "the pull request is not open" };
    const label = `${record.repositoryFullName}#${String(record.number)}`;
    const log = { pull_request: label, step: "bring_current", reason: input.reason };
    if (record.verifiedHeadSha === null || record.headSha !== record.verifiedHeadSha) {
      dependencies.logger.info("the head is not the verified head, so Factoree does not bring it current", log);
      return { kind: "none", reason: "the head is not verified" };
    }
    if (record.bringCurrentHeadSha === record.headSha) return { kind: "none", reason: "an update of this head already pushed nothing" };
    if (record.verifiedBaseSha === null || record.verifiedRunId === null) return { kind: "none", reason: "no verified base" };
    // The event that asked for the update can carry a stale merge state. GitHub answers again here,
    // so an update with nothing to do starts no run that ends REPORTED with nothing done.
    const { githubInstallationId } = await store.steeringFacts(input.tenantId, record.id);
    const live = await dependencies.autoMerge.pullRequest(record.repositoryFullName, record.number, githubInstallationId);
    if (!live.open) return { kind: "none", reason: "the pull request is not open" };
    if (live.headSha !== record.headSha) {
      dependencies.logger.info("the head moved since Factoree recorded it, so Factoree does not bring it current", log);
      return { kind: "none", reason: "the head moved" };
    }
    if (input.reason === "conflict" && mergeabilityOf(live) === "clean") {
      dependencies.logger.info("GitHub reports no conflict now, so Factoree does not bring it current", log);
      return { kind: "none", reason: "the branch does not conflict" };
    }
    if ((await dependencies.autoMerge.behindBy(record.repositoryFullName, record.baseBranch, record.headSha, githubInstallationId)) === 0) {
      dependencies.logger.info("the head holds the base already, so Factoree does not bring it current", log);
      return { kind: "none", reason: "the head holds the base already" };
    }
    const origin = await store.originFacts(input.tenantId, record.id);
    const product = await dependencies.products.findById(input.tenantId, origin.productId);
    if (product === null) return { kind: "none", reason: "the product is gone" };
    const bringCurrent: BringCurrentInput = {
      pullRequestId: record.id,
      repositoryId: record.repositoryId,
      repositoryFullName: record.repositoryFullName,
      number: record.number,
      url: record.url,
      headBranch: record.headBranch,
      headSha: record.headSha,
      baseSha: record.verifiedBaseSha,
      baseBranch: record.baseBranch,
      contractRunId: record.verifiedRunId,
      contractRevision: record.contractRevision,
      // DI-21.104. An unknown level never takes auto-merge, and neither does L3.
      autonomyLevel: record.autonomyLevel ?? "L3",
      reason: input.reason,
    };
    // docs/specs/change-sets.md, slice 9, DI-21.161. A merge that brings one pull request of a set
    // current gets the set check. An open sibling with a head that Factoree did not check would make
    // that check prove nothing, so the update waits for a set PR follow-up run.
    const changeSet = await dependencies.changeSets.changeSetOfPullRequest(input.tenantId, record.id);
    const setRun = changeSet === null ? null : setRunOf(changeSet);
    if (setRun !== null && "problem" in setRun) return { kind: "none", reason: setRun.problem };
    if (setRun !== null) {
      const unchecked = setRun.changeSet.members.filter(
        (member) => member.state === "open" && changeSet?.members.find((candidate) => candidate.record?.id === member.pullRequestId)?.record?.verifiedHeadSha !== member.headSha,
      );
      if (unchecked.length > 0) {
        dependencies.logger.info("a pull request of the change set holds a head Factoree did not check, so Factoree does not bring it current", {
          ...log,
          unchecked: unchecked.map((member) => member.url).join(", "),
        });
        return { kind: "none", reason: "a pull request of the change set holds an unchecked head" };
      }
      bringCurrent.changeSet = setRun.changeSet;
    }
    const start = await runStartOf(dependencies, {
      tenantId: input.tenantId,
      record,
      origin,
      product,
      key: `${record.id}\nbring-current\n${input.triggerKey}`,
      log,
      extra: { bringCurrent },
    });
    dependencies.logger.info("a bring-current run starts", { ...log, workflow_id: start.workflowId, change_set: setRun === null ? 0 : setRun.changeSet.members.length });
    return { kind: "start", ...start, ...(changeSet === null ? {} : { changeSet: true }) };
  },

  /**
   * docs/specs/pr-review-merge-and-deploy.md, slice 4, DI-21.119. A conflict, or a failed check after
   * a clean update, starts a PR follow-up run with the conflict or the failure as a finding. It does
   * not count toward the limit of PR reviewer follow-up runs.
   */
  async planBaseUpdateFollowUp(input: {
    tenantId: string;
    pullRequestId: string;
    /** The head the bring-current run started from. */
    headSha: string;
    baseSha: string;
    conflicts: string[];
    failure: string | null;
    /** The workflow id of the bring-current run. It keys the PR follow-up run. */
    bringCurrentWorkflowId: string;
  }): Promise<PullRequestFollowUpPlan> {
    const store = dependencies.pullRequests;
    const record = await store.find(input.tenantId, input.pullRequestId);
    if (record === null || record.state !== "open") return { kind: "none", reason: "the pull request is not open" };
    if (record.headSha !== input.headSha) return { kind: "none", reason: "the head moved" };
    if (record.verifiedBaseSha === null) return { kind: "none", reason: "no verified base" };
    const label = `${record.repositoryFullName}#${String(record.number)}`;
    const log = { pull_request: label, step: "pr_follow_up", trigger: "base" };
    const origin = await store.originFacts(input.tenantId, record.id);
    // DI-21.304, DI-21.308. A conflict follow-up of this base and head that could not prepare the
    // conflicted merge would fail the same way again, so none starts, and the human hears it once.
    // A new head is a new merge, so it starts one.
    const merge = { baseSha: input.baseSha, headSha: input.headSha };
    if (input.conflicts.length > 0) {
      const previous = await store.baseFollowUpOutcome(input.tenantId, record.id, merge);
      if (previous?.failureReason === "MERGE_CONFLICT_UNPREPARED") {
        if (!previous.noticePosted && (await store.markConflictNotice(input.tenantId, record.id, merge))) {
          const notice = conflictUnpreparedNotice({
            url: record.url,
            baseBranch: record.baseBranch,
            baseSha: input.baseSha,
            headSha: input.headSha,
            files: input.conflicts.slice(0, MAX_CONFLICT_FILES),
          });
          try {
            await dependencies.agentSession.respond(origin.linearAgentSessionId, notice);
          } catch (error) {
            dependencies.logger.warn("the conflict notice did not reach Linear", { ...log, error: String(error) });
          }
          try {
            await dependencies.reviews.comment(record.repositoryFullName, record.number, notice, origin.githubInstallationId);
          } catch (error) {
            dependencies.logger.warn("the conflict notice did not reach the pull request", { ...log, error: String(error) });
          }
        }
        return { kind: "none", reason: "a PR follow-up run of this base and head could not prepare the conflicted merge" };
      }
    }
    const product = await dependencies.products.findById(input.tenantId, origin.productId);
    if (product === null) return { kind: "none", reason: "the product is gone" };
    const followUp: PrFollowUpInput = {
      pullRequestId: record.id,
      repositoryId: record.repositoryId,
      repositoryFullName: record.repositoryFullName,
      number: record.number,
      url: record.url,
      headBranch: record.headBranch,
      headSha: record.headSha,
      // The work starts at the new base, with the head merged into it.
      baseSha: input.baseSha,
      baseBranch: record.baseBranch,
      contractRevision: record.contractRevision + 1,
      trigger: "base",
      reviewer: null,
      reviewerLogin: null,
      findings: [],
      omittedFindings: 0,
      baseUpdate: {
        previousBaseSha: record.verifiedBaseSha,
        conflicts: input.conflicts.slice(0, MAX_CONFLICT_FILES),
        failure: input.failure,
      },
    };
    // docs/specs/change-sets.md, slice 9. The base update of a set member runs as a set, with the new
    // base for the member it brings current.
    const changeSet = await dependencies.changeSets.changeSetOfPullRequest(input.tenantId, record.id);
    const setRun = changeSet === null ? null : setRunOf(changeSet, { pullRequestId: record.id, baseSha: input.baseSha });
    if (setRun !== null && "problem" in setRun) return { kind: "none", reason: setRun.problem };
    if (setRun !== null) followUp.changeSet = setRun.changeSet;
    const start = await runStartOf(dependencies, {
      tenantId: input.tenantId,
      record,
      origin,
      product,
      key: `${record.id}\nbase\n${input.bringCurrentWorkflowId}`,
      log,
      extra: { prFollowUp: followUp },
    });
    // DI-21.304, DI-21.308. The next conflict of this base and head reads how this run ended.
    if (input.conflicts.length > 0) await store.recordBaseFollowUp(input.tenantId, record.id, merge, start.workflowId);
    dependencies.logger.info("a PR follow-up run starts", { ...log, workflow_id: start.workflowId, conflicts: input.conflicts.length });
    return { kind: "start", ...start, ...(changeSet === null ? {} : { changeSet: true }) };
  },

  /** DI-21.118. Records that a bring-current update of this head pushed nothing. */
  async markBringCurrentTried(input: { tenantId: string; pullRequestId: string; headSha: string }): Promise<void> {
    await dependencies.pullRequests.markBringCurrentTried(input.tenantId, input.pullRequestId, input.headSha);
  },

  /**
   * The spec: Factoree replies on the pull request to each finding the triage dropped, with the
   * reason. A finding in a review thread gets its reply in the thread. DI-21.214: the dropped
   * findings with no thread (annotations and review bodies) of one triage get one combined comment,
   * and their fingerprints join the record, so a later plan skips them until their text changes. A
   * reply that fails is logged, and the others still go.
   */
  async answerDroppedFindings(input: {
    tenantId: string;
    pullRequestId: string;
    findings: Array<PrReviewFinding & { fingerprint?: string }>;
    dropped: TriagedFinding[];
  }): Promise<{ answered: number }> {
    const record = await dependencies.pullRequests.find(input.tenantId, input.pullRequestId);
    if (record === null) return { answered: 0 };
    const origin = await dependencies.pullRequests.originFacts(input.tenantId, record.id);
    const label = `${record.repositoryFullName}#${String(record.number)}`;
    const byKey = new Map(input.findings.map((finding) => [finding.key, finding]));
    // docs/specs/self-retro.md, DI-21.434. A failed write never stops the replies.
    if (dependencies.triageDrops !== undefined) {
      const redact = dependencies.redactText ?? ((text: string) => text);
      const drops = input.dropped.flatMap((dropped) => {
        const finding = byKey.get(dropped.key);
        return finding === undefined
          ? []
          : [{ findingKey: dropped.key, author: finding.author, place: findingPlace(finding), body: redact(finding.body).slice(0, 2_000), reason: redact(dropped.reason).slice(0, 2_000) }];
      });
      if (drops.length > 0) {
        await dependencies.triageDrops
          .record({ tenantId: input.tenantId, pullRequestId: record.id, runId: record.originRunId, drops })
          .catch((error: unknown) => dependencies.logger.warn("the dropped findings were not kept for the self retro", { pull_request: label, error: String(error), step: "triage" }));
      }
    }
    let answered = 0;
    const unthreaded: Array<{ finding: PrReviewFinding & { fingerprint?: string }; dropped: TriagedFinding }> = [];
    for (const dropped of input.dropped) {
      const finding = byKey.get(dropped.key);
      if (finding === undefined) continue;
      if (finding.commentId === null) {
        unthreaded.push({ finding, dropped });
        continue;
      }
      try {
        await dependencies.reviews.reply(record.repositoryFullName, record.number, finding, droppedFindingReply(dropped), origin.githubInstallationId);
        answered += 1;
      } catch (error) {
        dependencies.logger.warn("the reply to a dropped finding did not reach the pull request", { pull_request: label, finding: dropped.key, error: String(error), step: "triage" });
      }
    }
    if (unthreaded.length > 0) {
      try {
        await dependencies.reviews.comment(
          record.repositoryFullName,
          record.number,
          droppedUnthreadedReply(unthreaded.map(({ finding, dropped }) => ({ author: finding.author, place: findingPlace(finding), body: finding.body, reason: dropped.reason }))),
          origin.githubInstallationId,
        );
        answered += unthreaded.length;
        const fingerprints = unthreaded.flatMap(({ finding }) => (finding.fingerprint === undefined ? [] : [finding.fingerprint]));
        await dependencies.pullRequests.addAnsweredFingerprints(input.tenantId, record.id, fingerprints);
      } catch (error) {
        dependencies.logger.warn("the reply to the dropped findings with no thread did not reach the pull request", {
          pull_request: label,
          findings: unthreaded.length,
          error: String(error),
          step: "triage",
        });
      }
    }
    return { answered };
  },

  /**
   * docs/specs/outside-failures.md. Says on the pull request which CI checks no change repairs, and
   * keeps each one, so a later event on the same head starts no run for it. The record comes first: a
   * lost comment costs less than a second run.
   */
  async answerOutsideFailures(input: { tenantId: string; pullRequestId: string; headSha: string; failures: OutsideFailure[] }): Promise<void> {
    const record = await dependencies.pullRequests.find(input.tenantId, input.pullRequestId);
    if (record === null) return;
    const origin = await dependencies.pullRequests.originFacts(input.tenantId, record.id);
    await dependencies.pullRequests.addAnsweredFingerprints(input.tenantId, record.id, input.failures.map((failure) => outsideFailureFingerprint(input.headSha, failure.key)));
    try {
      await dependencies.reviews.comment(record.repositoryFullName, record.number, outsideFailureComment(input.failures), origin.githubInstallationId);
    } catch (error) {
      dependencies.logger.warn("the comment on an outside failure did not reach the pull request", {
        pull_request: `${record.repositoryFullName}#${String(record.number)}`,
        checks: input.failures.map((failure) => failure.name).join(", "),
        error: String(error),
        step: "outside_failure",
      });
    }
  },

  /**
   * docs/specs/pr-feedback-loop.md, DI-21.215. Answers each human decision on GitHub that asked a
   * question and changed nothing: in its thread, or as a conversation comment that quotes it. A Linear
   * decision is answered in the agent session by the run, so it is skipped here. A failed reply costs
   * only that reply.
   */
  async answerHumanDecisions(input: {
    tenantId: string;
    pullRequestId: string;
    answers: Array<{ decision: HumanDecision; answer: string }>;
  }): Promise<{ answered: number }> {
    let answered = 0;
    // docs/specs/pr-comments.md, DI-21.463. A decision of another member of the change set gets its answer on its own pull request.
    for (const [pullRequestId, answers] of byPullRequest(input.answers, (entry) => entry.decision, input.pullRequestId)) {
      answered += await answerQuestionsOn(dependencies, { tenantId: input.tenantId, pullRequestId, answers });
    }
    return { answered };
  },

  /**
   * docs/specs/pr-feedback-loop.md, DI-21.216. After a PR follow-up run published its commit: a
   * reply in each thread it handled ("Fixed in" for a kept review app finding, "Done in" for a human
   * decision), and one comment for the handled items with no thread, whose fingerprints the record
   * keeps so no later plan triages them again. Factoree never resolves a thread. A failed reply
   * costs only that reply. docs/specs/pr-comments.md, DI-21.463: a decision of another member of the
   * change set gets its outcome at the end of the run, with the commit of its own pull request.
   * docs/specs/sayso-integration.md, DI-21.677: a finding in `unfixed` gets no reply, and the record keeps
   * no fingerprint of it, so the next plan takes it while Sayso holds it open.
   */
  async answerHandledThreads(input: {
    tenantId: string;
    pullRequestId: string;
    commitSha: string;
    kept: Array<{ finding: PrReviewFinding & { fingerprint?: string }; defect: string }>;
    decisions: HumanDecision[];
    /** The keys of the kept Sayso findings that Sayso did not close as fixed. Absent when there is none. */
    unfixed?: string[];
  }): Promise<{ answered: number }> {
    const unfixed = new Set(input.unfixed ?? []);
    return {
      answered: await answerHandledOn(dependencies, {
        ...input,
        kept: input.kept.filter(({ finding }) => !unfixed.has(finding.key)),
        decisions: input.decisions.filter((decision) => decision.pullRequestId === undefined || decision.pullRequestId === input.pullRequestId),
      }),
    };
  },

  /**
   * docs/specs/pr-comments.md, DI-21.454 to DI-21.457, DI-21.463. At the end of a PR follow-up run, each
   * human decision on GitHub gets one reply with its outcome on its own pull request: in its thread, or
   * in one shared comment per pull request for the decisions with no thread. A reply that the run posted
   * already, found by its marker, is not posted again. Each comment of a decision then loses Factoree's
   * 👀 and gets 🚀 or 😕. A failed write costs only that write.
   */
  async answerDecisionOutcomes(input: {
    tenantId: string;
    pullRequestId: string;
    /** The workflow of the run, for the diagnosis of a failed run. */
    workflowId: string;
    /** The head the run started from. */
    headSha: string;
    /** DI-21.463. The head each other member of a change set started from, by pull request id. */
    memberHeads?: Record<string, string>;
    decisions: HumanDecision[];
    result: AgentRunWorkflowResult | null;
  }): Promise<{ answered: number }> {
    const decisions = input.decisions.filter((decision) => decision.source === "github");
    if (decisions.length === 0) return { answered: 0 };
    // DI-21.454. The diagnosis of the run (docs/specs/run-diagnostics.md), and its message for any other end.
    let diagnosis: string | null = null;
    let runMessage: string | null = null;
    const run = await dependencies.runOfWorkflow?.(input.tenantId, input.workflowId);
    if (run !== undefined && run !== null) {
      runMessage = run.failureMessage;
      const found = dependencies.events === undefined ? null : await runDiagnosisOf(dependencies.events.store, input.tenantId, run);
      diagnosis = found?.message ?? run.failureMessage;
    }
    let answered = 0;
    for (const [pullRequestId, group] of byPullRequest(decisions, (decision) => decision, input.pullRequestId)) {
      const headSha = pullRequestId === input.pullRequestId ? input.headSha : (input.memberHeads?.[pullRequestId] ?? null);
      answered += await answerOutcomesOn(dependencies, { tenantId: input.tenantId, pullRequestId, workflowId: input.workflowId, headSha, decisions: group, result: input.result, diagnosis, runMessage });
    }
    return { answered };
  },

  /**
   * docs/specs/pr-comments.md, DI-21.462. True when Factoree pushed this head of the pull request: the
   * push came from its app, or the commit carries the `Factoree-Run:` trailer. A head Factoree cannot
   * read counts as its own, so a failed read never stops a run.
   */
  async isFactoreePush(input: { tenantId: string; pullRequestId: string; headSha: string; senderLogin: string | null }): Promise<{ factoree: boolean }> {
    const self = (await dependencies.factoreeAppSlug?.()) ?? null;
    if (self !== null && input.senderLogin?.toLowerCase() === `${self.toLowerCase()}[bot]`) return { factoree: true };
    const record = await dependencies.pullRequests.find(input.tenantId, input.pullRequestId);
    if (record === null || dependencies.stateChecks === undefined) return { factoree: true };
    const { githubInstallationId } = await dependencies.pullRequests.originFacts(input.tenantId, record.id);
    try {
      const message = await dependencies.stateChecks.commitMessage(record.repositoryFullName, input.headSha, githubInstallationId);
      return { factoree: /^Factoree-Run:/m.test(message) };
    } catch (error) {
      dependencies.logger.warn("the pushed commit was not read, so Factoree counts it as its own", {
        pull_request: `${record.repositoryFullName}#${String(record.number)}`,
        sha: input.headSha,
        error: String(error),
      });
      return { factoree: true };
    }
  },

  /**
   * The spec, DI-21.114: counts one PR follow-up run from the PR reviewer, once its triage kept a
   * finding. The run id keys the count, so a retry after a successful write counts nothing.
   */
  async countReviewerFollowUp(input: { tenantId: string; pullRequestId: string; runId: string }): Promise<{ count: number }> {
    const record = await dependencies.pullRequests.find(input.tenantId, input.pullRequestId);
    if (record === null) throw new Error(`no pull request "${input.pullRequestId}" of tenant "${input.tenantId}"`);
    if (record.reviewerFollowUpKeys.includes(input.runId)) return { count: record.reviewerFollowUps };
    return { count: await dependencies.pullRequests.countReviewerFollowUp(input.tenantId, input.pullRequestId, input.runId) };
  },

  /**
   * docs/specs/change-sets.md, slice 9, DI-21.158. Takes the set for one set run of a PR workflow. Only
   * one set run runs at a time across the PR workflows of a set. A holder whose pull request ended,
   * or that held the set for a day, died with it, and the set passes on. The answer names the run of
   * the holder, which a close in the queue of another member stops. A pull request of no set needs
   * no lock.
   */
  async acquireChangeSetRun(input: {
    tenantId: string;
    pullRequestId: string;
    holderWorkflowId: string;
    /** The set run, or null while the holder still plans it. */
    runWorkflowId: string | null;
  }): Promise<{ acquired: boolean; heldBy: string | null }> {
    const changeSet = await dependencies.changeSets.changeSetOfPullRequest(input.tenantId, input.pullRequestId);
    if (changeSet === null) return { acquired: true, heldBy: null };
    const lock = await dependencies.changeSets.changeSetLock(input.tenantId, changeSet.originRunId);
    let replaces: string | null = null;
    if (lock.holder !== null && lock.holder !== input.holderWorkflowId) {
      const holder = changeSet.members.find((member) => member.workflowId === lock.holder);
      const stale =
        lock.at === null || Date.now() - lock.at.getTime() > CHANGE_SET_LOCK_STALE_MS || (holder !== undefined && holder.record !== null && holder.record.state !== "open");
      if (!stale) return { acquired: false, heldBy: lock.runWorkflowId };
      replaces = lock.holder;
      dependencies.logger.warn("a stale holder held the change set, so another PR workflow takes it", {
        origin_run_id: changeSet.originRunId,
        holder: lock.holder,
        step: "change_set_lock",
      });
    }
    const acquired = await dependencies.changeSets.acquireChangeSetLock(input.tenantId, changeSet.originRunId, {
      holder: input.holderWorkflowId,
      runWorkflowId: input.runWorkflowId,
      at: new Date(),
      replaces,
    });
    if (!acquired) return { acquired: false, heldBy: (await dependencies.changeSets.changeSetLock(input.tenantId, changeSet.originRunId)).runWorkflowId };
    dependencies.logger.info("a PR workflow took the change set for a set run", {
      origin_run_id: changeSet.originRunId,
      holder: input.holderWorkflowId,
      run: input.runWorkflowId,
      step: "change_set_lock",
    });
    return { acquired: true, heldBy: input.runWorkflowId };
  },

  /**
   * docs/specs/change-sets.md, slice 9, DI-21.162. A set run checked an open member that it changed
   * nothing on: its head becomes the verified head, with the run, its base and its level, while the
   * record still names that head.
   */
  async recordCheckedHead(input: {
    tenantId: string;
    pullRequestId: string;
    headSha: string;
    baseSha: string;
    runId: string;
    autonomyLevel: string;
    /** docs/specs/check-file-policy.md. The files of the set for this head. Absent in an older history. */
    checkFiles?: string[];
    /** DI-21.541. The open majors of this head. Absent in an older history. */
    openMajors?: string[];
    /** DI-21.682. The contested findings that Sayso withdrew on this content. */
    withdrawnFindings?: string[];
  }): Promise<{ recorded: boolean }> {
    if (input.withdrawnFindings !== undefined) {
      await dependencies.pullRequests.addContestedFindings(input.tenantId, input.pullRequestId, input.withdrawnFindings.map((key) => withdrawnOnHeadKey(input.headSha, key)));
    }
    const recorded = await dependencies.changeSets.recordCheckedHead(input.tenantId, input.pullRequestId, {
      headSha: input.headSha,
      baseSha: input.baseSha,
      runId: input.runId,
      autonomyLevel: input.autonomyLevel,
      ...(input.checkFiles === undefined ? {} : { checkFiles: input.checkFiles }),
      ...(input.openMajors === undefined ? {} : { openMajors: input.openMajors }),
    });
    if (!recorded) dependencies.logger.info("the head moved after the set run checked it, so it stays unverified", { pull_request_id: input.pullRequestId, step: "pull_request_record" });
    return { recorded };
  },

  /**
   * docs/specs/check-file-policy.md. Writes the files of the whole set to an open pull request whose head
   * a bring-current run of the set checked and did not move. Its verified head and level stay.
   */
  async recordCheckFiles(input: { tenantId: string; pullRequestId: string; headSha: string; checkFiles: string[] }): Promise<{ recorded: boolean }> {
    const recorded = await dependencies.changeSets.recordCheckFiles(input.tenantId, input.pullRequestId, { headSha: input.headSha, checkFiles: input.checkFiles });
    if (!recorded) dependencies.logger.info("the head moved, so its check files stay unread", { pull_request_id: input.pullRequestId, step: "pull_request_record" });
    return { recorded };
  },

  /** DI-21.158. Gives the set back after a set run, and names the other PR workflows of the set, which wait for it. */
  async releaseChangeSetRun(input: { tenantId: string; pullRequestId: string; holderWorkflowId: string }): Promise<{ siblings: string[] }> {
    const changeSet = await dependencies.changeSets.changeSetOfPullRequest(input.tenantId, input.pullRequestId);
    if (changeSet === null) return { siblings: [] };
    await dependencies.changeSets.releaseChangeSetLock(input.tenantId, changeSet.originRunId, input.holderWorkflowId);
    return { siblings: changeSet.members.map((member) => member.workflowId).filter((workflowId) => workflowId !== input.holderWorkflowId) };
  },

  /**
   * DI-21.158. Whether another PR workflow of the set holds the set now, and its run. A PR workflow of
   * the set takes no event while it is held, so a push of the set run never reads as a human push.
   */
  async changeSetRunHolder(input: { tenantId: string; pullRequestId: string; holderWorkflowId: string }): Promise<{ held: boolean; runWorkflowId: string | null }> {
    const changeSet = await dependencies.changeSets.changeSetOfPullRequest(input.tenantId, input.pullRequestId);
    if (changeSet === null) return { held: false, runWorkflowId: null };
    const lock = await dependencies.changeSets.changeSetLock(input.tenantId, changeSet.originRunId);
    if (lock.holder === null || lock.holder === input.holderWorkflowId) return { held: false, runWorkflowId: null };
    const holder = changeSet.members.find((member) => member.workflowId === lock.holder);
    const stale =
      lock.at === null || Date.now() - lock.at.getTime() > CHANGE_SET_LOCK_STALE_MS || (holder !== undefined && holder.record !== null && holder.record.state !== "open");
    return stale ? { held: false, runWorkflowId: null } : { held: true, runWorkflowId: lock.runWorkflowId };
  },

  /**
   * docs/specs/pr-review-merge-and-deploy.md, D5, DI-21.104 to DI-21.107. Turns GitHub auto-merge on
   * or off for an L4 pull request, from what GitHub answers now. A retry reads GitHub again and
   * decides again, so it never acts twice on one state.
   */
  async steerAutoMerge(input: SteerAutoMergeInput): Promise<SteerAutoMergeOutput> {
    const store = dependencies.pullRequests;
    const record = await store.find(input.tenantId, input.pullRequestId);
    if (record === null || record.state !== "open") return { state: record?.autoMerge ?? "off" };
    const label = `${record.repositoryFullName}#${String(record.number)}`;
    const log = { pull_request: label, step: "auto_merge", trigger: input.trigger };
    const facts = await store.steeringFacts(input.tenantId, input.pullRequestId);
    const say = async (body: string) => {
      try {
        await dependencies.agentSession.respond(facts.linearAgentSessionId, body);
      } catch (error) {
        // The Linear line is a notice. The auto-merge state is already written.
        dependencies.logger.warn("the auto-merge notice did not reach Linear", { ...log, error: String(error) });
      }
    };

    // DI-21.105. GitHub reports auto-merge off on the head Factoree turned it on for. Factoree did not
    // turn it off, because it writes its own off before GitHub reports it, so a human stopped it.
    // DI-21.518. A check that starts late turns auto-merge off and on again on one head, so a late event
    // of Factoree's own app is no human either.
    const self = (await dependencies.factoreeAppSlug?.()) ?? null;
    const byFactoree = self !== null && input.eventSenderLogin?.toLowerCase() === `${self.toLowerCase()}[bot]`;
    if (input.trigger === "auto_merge_disabled" && !byFactoree && record.autoMerge === "enabled" && input.eventHeadSha === record.verifiedHeadSha) {
      await store.setAutoMerge(input.tenantId, record.id, { state: "stopped", reason: "A human turned off auto-merge on this pull request." });
      dependencies.logger.info("a human turned off auto-merge", log);
      await say(`A human turned off auto-merge on ${record.url}. Factoree does not turn it on again for this pull request.`);
      return heldOr("stopped", "A human turned off auto-merge on this pull request.");
    }
    if (record.autonomyLevel !== "L4") return { state: record.autoMerge };

    const slug = record.repositoryFullName;
    const installationId = facts.githubInstallationId;
    const port = dependencies.autoMerge;
    const pullRequest = await port.pullRequest(slug, record.number, installationId);
    if (!pullRequest.open) return { state: record.autoMerge };
    let state = record.autoMerge;
    let reason = record.autoMergeReason;
    // A check name and a GitHub message come from outside, and the reason reaches the UI and GitHub.
    const redact = dependencies.redactText ?? ((text: string) => text);
    // DI-21.521. The grace period starts at the first steer that sees the head, whatever event caused it.
    const seenHead = input.seenHead?.sha === pullRequest.headSha ? input.seenHead : { sha: pullRequest.headSha, at: Date.now() };
    const graceEndsAt = seenHead.at + CHECK_START_GRACE_MS;

    // The spec: a new head turns off the auto-merge Factoree turned on. It turns on again only when
    // every condition holds for the new head.
    if (input.trigger === "new_head" && state === "enabled" && pullRequest.autoMergeEnabled) {
      await port.disable(slug, pullRequest, installationId);
      pullRequest.autoMergeEnabled = false;
      state = "off";
      reason = `The head moved to ${pullRequest.headSha.slice(0, 12)}, so Factoree turned off auto-merge.`;
      await store.setAutoMerge(input.tenantId, record.id, { state, reason });
      dependencies.logger.info("auto-merge turned off for a new head", log);
    }
    // GitHub turned it off itself, for example after a push.
    if (state === "enabled" && !pullRequest.autoMergeEnabled) state = "off";

    // docs/specs/unattended-runs.md, DI-21.519. Every steer reads the gate again, so a repository setting
    // that a human changes takes effect on an open pull request. A human who turned auto-merge off
    // stays the last word, so the gate then decides nothing.
    const refused = state === "unavailable" && (reason ?? "").startsWith(AUTO_MERGE_REFUSED);
    let gate: AutoMergeGate | null = null;
    if (state !== "stopped") {
      gate = await port.gate(slug, pullRequest.baseBranch, installationId);
      const gaps = gateGaps(gate, slug, pullRequest.baseBranch);
      if (gaps.length > 0) {
        if (state === "enabled") await port.disable(slug, pullRequest, installationId);
        const before = await store.setAutoMerge(input.tenantId, record.id, { state: "unavailable", reason: gaps.join(" "), gateBase: pullRequest.baseBranch });
        dependencies.logger.info("the L4 gate failed", { ...log, gaps: gaps.length });
        if (before.autoMerge !== "unavailable") {
          await say(
            [
              NEEDS_ATTENTION,
              "",
              `The pull request ${record.url} runs at L4, but Factoree did not turn on auto-merge, so it stays open as at L3.`,
              ...gaps.map((gap) => `- ${gap}`),
            ].join("\n"),
          );
        }
        return { ...heldOr("unavailable", gaps.join(" ")), seenHead };
      }
      if (state === "unavailable") {
        state = "off";
        reason = null;
      }
    }

    const verified = pullRequest.headSha === record.verifiedHeadSha;
    // docs/specs/pr-feedback-loop.md, DI-21.212. At L4 every review app must pass the verified head.
    // docs/specs/unattended-runs.md, DI-21.518. Every other check of the head must pass too.
    const { reviewAppHolds, headCheckHolds, saysoHead } = verified
      ? await holdsOnHead(dependencies, record, facts.productId, pullRequest.headSha, installationId, Date.now() < graceEndsAt)
      : { reviewAppHolds: [], headCheckHolds: [], saysoHead: { kind: "absent" } as SaysoHead };
    const openMajors = verified ? openMajorsOf(record) : [];
    // DI-21.536. An override of Sayso can send no GitHub event, so a head that Sayso holds is steered again.
    const rechecks = [
      ...(headCheckHolds.some((hold) => hold.reason === "not_started") ? [graceEndsAt] : []),
      ...(saysoHoldsOf(saysoHead, openMajors).length === 0 ? [] : [saysoRecheckAt(Date.now(), seenHead.at)]),
    ];
    const steered = (output: SteerAutoMergeOutput): SteerAutoMergeOutput => ({
      ...output,
      seenHead,
      ...(rechecks.length === 0 ? {} : { recheckAt: Math.min(...rechecks) }),
    });
    const changeRequests = verified ? openChangeRequests(await port.reviews(slug, record.number, installationId)) : [];
    const unmet = unmetConditions({
      level: record.autonomyLevel,
      verifiedHeadSha: record.verifiedHeadSha,
      pullRequest,
      reviewAppHolds,
      changeRequests,
      headCheckHolds,
      saysoHead,
      openMajors,
      checkFileHold: await checkFileHoldOn(dependencies, record, facts.productId, pullRequest.headSha, installationId).catch((error: unknown) => {
        // A head Factoree did not verify never merges, so a failed read must not keep auto-merge on.
        if (pullRequest.headSha === record.verifiedHeadSha) throw error;
        return NO_CHECK_FILE_HOLD;
      }),
    });
    // docs/specs/pr-review-merge-and-deploy.md, D7, DI-21.157. In a change set, a consumer pull request
    // takes auto-merge only after every provider pull request merged.
    const changeSet = await dependencies.changeSets.changeSetOfPullRequest(input.tenantId, record.id);
    const providersWaiting = changeSet === null ? null : providersNotMerged(changeSet, record.id);
    if (providersWaiting !== null) unmet.push(providersWaiting);
    // GitHub refused auto-merge before. Factoree asks again only once every condition holds, so the
    // refusal reaches Linear once, not once per event.
    if (refused && unmet.length > 0) return steered(heldOr("unavailable", record.autoMergeReason));
    const action = decideAutoMerge({ state, unmet, pullRequest });
    const write = async (next: AutoMergeState, rawReason: string | null) => {
      const nextReason = rawReason === null ? null : redact(rawReason);
      await store.setAutoMerge(input.tenantId, record.id, { state: next, reason: nextReason, gateBase: pullRequest.baseBranch });
      return steered(heldOr(next, nextReason));
    };

    // docs/specs/pr-review-merge-and-deploy.md, slice 4, DI-21.115. Just before an L4 merge, a branch
    // that conflicts, or that the base branch requires up to date and that is behind, is brought
    // current first. An auto-merge that is on already is checked when the base branch moved, because
    // GitHub then holds it back for ever.
    const mergesSoon =
      action.kind === "enable" ||
      action.kind === "merge" ||
      (action.kind === "none" &&
        unmet.length === 0 &&
        state === "enabled" &&
        pullRequest.autoMergeEnabled &&
        (input.trigger === "base_moved" || input.trigger === "start"));
    if (mergesSoon) {
      if (mergeabilityOf(pullRequest) === "conflict") {
        dependencies.logger.info("the pull request conflicts with its base, so Factoree brings it current first", log);
        return { ...(await write(state, "The branch conflicts with its base, so Factoree brings it current first.")), bringCurrent: "conflict" };
      }
      gate ??= await port.gate(slug, pullRequest.baseBranch, installationId);
      if (gate.requiresUpToDate || pullRequest.mergeableState === "behind") {
        const behind =
          pullRequest.mergeableState === "behind" || (await port.behindBy(slug, pullRequest.baseBranch, pullRequest.headSha, installationId)) > 0;
        if (behind) {
          dependencies.logger.info("the base branch requires the branch up to date, so Factoree brings it current first", log);
          return {
            ...(await write(state, `The base branch ${pullRequest.baseBranch} requires the branch up to date, so Factoree brings it current first.`)),
            bringCurrent: "up_to_date",
          };
        }
      }
    }

    switch (action.kind) {
      case "none":
        return write(state, action.reason ?? (state === "enabled" ? reason : null));
      case "disable":
        await port.disable(slug, pullRequest, installationId);
        dependencies.logger.info("auto-merge turned off", log);
        return write("off", action.reason);
      case "enable":
      case "merge": {
        // The merge method is read when Factoree turns auto-merge on, because a repository can
        // change it after the gate read.
        const method = mergeMethodOf((gate ?? (await port.gate(slug, pullRequest.baseBranch, installationId))).settings);
        if (method === null) {
          await say(`${NEEDS_ATTENTION}\n\n${slug} allows no merge method, so Factoree did not turn on auto-merge for ${record.url}.`);
          return write("unavailable", `${slug} allows no merge method.`);
        }
        let merge = action.kind === "merge";
        if (!merge) {
          const outcome = await port.enable(slug, pullRequest, method, installationId);
          if (outcome.kind === "refused") {
            const message = redact(outcome.message);
            const refusal = `${AUTO_MERGE_REFUSED} ${message}`;
            if (record.autoMergeReason !== refusal) {
              await say(`${NEEDS_ATTENTION}\n\nGitHub refused auto-merge for ${record.url}, so it stays open as at L3. GitHub said: ${message}`);
            }
            dependencies.logger.warn("GitHub refused auto-merge", { ...log, error: outcome.message });
            return write("unavailable", refusal);
          }
          merge = outcome.kind === "clean";
          if (!merge) {
            dependencies.logger.info("auto-merge turned on", { ...log, method });
            await say(`Factoree turned on auto-merge (${method}) for ${record.url}. The repository rules decide when it merges.`);
            return write("enabled", `Factoree turned on auto-merge with ${method}.`);
          }
        }
        // DI-21.105. Every condition and every rule already holds, so GitHub merges at once.
        const merged = await port.merge(slug, record.number, pullRequest.headSha, method, installationId);
        if (merged.kind === "refused") {
          dependencies.logger.info("GitHub held the merge back", { ...log, error: merged.message });
          return write("off", `GitHub held the merge back: ${merged.message}`);
        }
        dependencies.logger.info("pull request merged", { ...log, method });
        return write("enabled", `Every condition and rule held, so Factoree merged with ${method}.`);
      }
    }
  },
});

/**
 * docs/specs/pr-comments.md, DI-21.457. The comment a human decision is, for its reactions. A decision
 * planned before the spec names it by its key only.
 */
const originOf = (decision: HumanDecision): { kind: "comment" | "review_comment"; commentId: number } | null => {
  if (decision.source !== "github") return null;
  if (decision.origin !== undefined) return decision.origin;
  const match = /^(issue-comment|review-comment)-(\d+)$/.exec(decision.key);
  if (match === null) return null;
  return { kind: match[1] === "issue-comment" ? "comment" : "review_comment", commentId: Number(match[2]) };
};

/** DI-21.456. The decision key of one GitHub event that may be a human decision. */
const decisionKeyOf = (event: DecisionEvent): string =>
  event.kind === "comment"
    ? `issue-comment-${String(event.commentId)}`
    : event.kind === "review_comment"
      ? `review-comment-${String(event.commentId)}`
      : event.kind === "review"
        ? `review-${String(event.reviewId)}`
        : `linear-${event.replyId}`;

/**
 * DI-21.458. The human decision of one line comment: its thread root to reply in, its own comment for
 * the reactions, the earlier comments of its thread, an outdated hunk and its suggestion blocks.
 */
const lineDecisionOf = (comment: LineCommentOnGitHub, earlier: readonly LineCommentOnGitHub[]): HumanDecision => {
  const thread = earlier.slice(-MAX_THREAD_COMMENTS).map((entry) => ({ author: entry.authorLogin, body: entry.body }));
  const suggestions = suggestionsOf(comment.body);
  return {
    key: `review-comment-${String(comment.commentId)}`,
    source: "github",
    author: comment.authorLogin,
    body: comment.body,
    path: comment.path,
    line: comment.line ?? comment.originalLine,
    // GitHub takes a reply to the first comment of a thread only.
    commentId: comment.inReplyToId ?? comment.commentId,
    url: comment.url,
    origin: { kind: "review_comment", commentId: comment.commentId },
    ...(thread.length === 0 ? {} : { thread }),
    ...(comment.line === null && comment.diffHunk !== null && comment.originalCommitSha !== null
      ? { outdated: { madeAgainst: comment.originalCommitSha, diffHunk: comment.diffHunk } }
      : {}),
    ...(suggestions.length === 0 ? {} : { suggestions }),
  };
};

/** DI-21.458. The suggestion blocks of a body, as the optional field of a decision. */
const suggestionsField = (body: string): { suggestions?: string[] } => {
  const suggestions = suggestionsOf(body);
  return suggestions.length === 0 ? {} : { suggestions };
};

/** DI-21.459. True for an error that says GitHub holds the object no longer. */
const isGone = (error: unknown): boolean => typeof error === "object" && error !== null && (error as { status?: unknown }).status === 404;

/** DI-21.215. The thread a human decision sits in, in the shape the reply port takes. */
const threadOfDecision = (decision: HumanDecision): PrReviewFinding => ({
  key: decision.key,
  reviewId: 0,
  commentId: decision.commentId,
  author: decision.author,
  path: decision.path,
  line: decision.line,
  body: decision.body,
});

/** docs/specs/pr-feedback-loop.md, DI-21.209. The settle a PR workflow plans from. */
export interface SettledPlanInput {
  tenantId: string;
  pullRequestId: string;
  decisions: DecisionEvent[];
  /** The delivery of the last event of the settle. It keys the run, so a retry names the same run. */
  settleKey: string;
  /**
   * docs/specs/pr-comments.md, DI-21.463. True when the plan of a set run takes the decisions that the
   * PR workflow of each other open member holds. Absent in a history from before the patch.
   */
  setDecisions?: boolean;
}

/** docs/specs/sayso-integration.md. True when the Sayso of the install takes answers to its findings. */
const takesAnswers = async (dependencies: PullRequestActivityDependencies, log: Record<string, string>): Promise<boolean> => {
  try {
    const sayso = (await dependencies.sayso?.()) ?? null;
    return sayso !== null && saysoTakesAnswers((await sayso.client.connection()).version);
  } catch (error) {
    dependencies.logger.warn("the Sayso version was not read, so the run contests no finding", { ...log, error: String(error) });
    return false;
  }
};

/**
 * docs/specs/pr-feedback-loop.md, DI-21.206 to DI-21.210. The plan of `planSettledFollowUp`. Each line
 * comment of a pending review goes into `waiting` (docs/specs/pr-comments.md, DI-21.459).
 */
const planSettled = async (dependencies: PullRequestActivityDependencies, input: SettledPlanInput, waiting: DecisionEvent[]): Promise<PullRequestFollowUpPlan> => {
    const store = dependencies.pullRequests;
    const record = await store.find(input.tenantId, input.pullRequestId);
    if (record === null || record.state !== "open") return { kind: "none", reason: "the pull request is not open" };
    const slug = record.repositoryFullName;
    const label = `${slug}#${String(record.number)}`;
    const log = { pull_request: label, step: "pr_follow_up", settle: input.settleKey };
    const origin = await store.originFacts(input.tenantId, record.id);
    const product = await dependencies.products.findById(input.tenantId, origin.productId);
    if (product === null) return { kind: "none", reason: "the product is gone" };
    const installationId = origin.githubInstallationId;
    const self = (await dependencies.factoreeAppSlug?.()) ?? null;
    const say = async (body: string) => {
      try {
        await dependencies.agentSession.respond(origin.linearAgentSessionId, body);
      } catch (error) {
        dependencies.logger.warn("the PR follow-up notice did not reach Linear", { ...log, error: String(error) });
      }
    };

    /**
     * DI-21.212. A settled L4 head that review apps hold back, and that leaves Factoree nothing to act
     * on, needs a human: the post names each app once per head and set of apps.
     */
    const holdNotice = async (apps: readonly string[], checks: readonly CheckOnCommit[], threads: readonly ReviewThreadOnGitHub[], sayso: SaysoHead) => {
      if (record.autonomyLevel !== "L4" || record.verifiedHeadSha !== record.headSha) return;
      const holds = reviewAppHolds({ apps: apps.filter((app) => app !== saysoSlugOf(sayso)), checks, threads, factoreeSlug: self });
      // docs/specs/sayso-early-review.md. A review that did not start or end yet needs no human.
      // DI-21.678. One that a label, a pause, a draft or a spent budget stops does need one.
      const waits = !saysoBlocked(sayso) && sayso.kind === "read" && (sayso.review.status === "none" || saysoStillReviews(sayso));
      const saysoHolds = waits ? [] : saysoHoldsOf(sayso, openMajorsOf(record));
      if (holds.length === 0 && saysoHolds.length === 0) return;
      const saysoKey = saysoHolds.length === 0 ? [] : [`sayso=${sayso.kind === "read" ? `${sayso.review.status}${sayso.review.blockedBy === undefined ? "" : `/${sayso.review.blockedBy}`}` : sayso.kind}`];
      const key = `${record.headSha}:${[...holds.map((hold) => `${hold.appSlug}=${hold.reason}`), ...saysoKey].join(",")}`;
      if (record.reviewAppNoticeKey === key || !(await store.markReviewAppNotice(input.tenantId, record.id, key))) return;
      const notice = reviewAppHoldNotice(record.url, holds, saysoHolds);
      await say(notice);
      try {
        await dependencies.reviews.comment(slug, record.number, notice, installationId);
      } catch (error) {
        dependencies.logger.warn("the review app notice did not reach the pull request", { ...log, error: String(error) });
      }
    };

    const decisions = await takeDecisions(dependencies, { record, installationId, own: true }, input.decisions, { self, say, log, waiting });
    // docs/specs/pr-comments.md, DI-21.463. In a change set, the decisions that each other open member
    // holds join the plan, so one set run takes the open decisions of every member.
    const changeSet = await dependencies.changeSets.changeSetOfPullRequest(input.tenantId, record.id);
    if (changeSet !== null && input.setDecisions === true && dependencies.heldDecisionsOf !== undefined) {
      for (const member of changeSet.members) {
        if (member.record === null || member.record.id === record.id || member.record.state !== "open") continue;
        let held: DecisionEvent[] = [];
        try {
          held = await dependencies.heldDecisionsOf(member.workflowId);
        } catch (error) {
          dependencies.logger.warn("the decisions of a member of the change set were not read", { ...log, member: member.workflowId, error: String(error) });
        }
        if (held.length === 0) continue;
        const taken = await takeDecisions(dependencies, { record: member.record, installationId: member.githubInstallationId, own: false }, held, { self, say, log, waiting });
        for (const decision of taken) if (!decisions.some((known) => known.key === decision.key)) decisions.push(decision);
      }
    }

    // DI-21.206, DI-21.207. The review apps and the findings of each one that acts.
    const reviews = await dependencies.reviews.reviews(slug, record.number, installationId);
    const reviewers = reviewAppsOf(reviews, self, product.reviewAppDenyList);
    const checks = await dependencies.reviews.checksOnCommit(slug, record.headSha, installationId);
    // docs/specs/sayso-early-review.md. The Sayso API gives the verdict, the severities and the override.
    const sayso = await readSettledSaysoHead(dependencies, { repository: slug, number: record.number, headSha: record.headSha, checks, denyList: product.reviewAppDenyList });
    const saysoSlug = saysoSlugOf(sayso);
    const apps = saysoSlug === null || reviewers.includes(saysoSlug) ? reviewers : [...reviewers, saysoSlug];
    const threads = apps.length === 0 ? [] : await dependencies.reviews.reviewThreads(slug, record.number, installationId);
    const reviewAppFindings: ReviewAppFinding[] = [];
    const actingApps: string[] = [];
    // DI-21.214. A finding with no thread that Factoree answered starts nothing until its text changes.
    const answered = new Set(record.answeredFindingFingerprints);
    const unthreaded = (finding: ReviewAppFinding) => {
      const fingerprint = fingerprintOf(finding);
      if (answered.has(fingerprint) || reviewAppFindings.some((known) => known.fingerprint === fingerprint)) return;
      reviewAppFindings.push({ ...finding, fingerprint });
    };
    for (const app of apps) {
      if (app === saysoSlug) {
        // Only a blocker or a confirmed major starts a run. An override and a minor start nothing.
        const redact = dependencies.redactText ?? ((text: string) => text);
        const contested = { contested: record.contestedFindings, headSha: record.headSha };
        let proven = provenSaysoFindings(sayso, threads, self, redact, { taken: false, ...contested });
        // docs/specs/sayso-integration.md. Only an early review carries an answer to Sayso.
        if (proven.length > 0 && product.earlySaysoReview && (await takesAnswers(dependencies, log))) {
          proven = provenSaysoFindings(sayso, threads, self, redact, { taken: true, ...contested });
        }
        if (proven.length > 0) actingApps.push(app);
        for (const finding of proven) if (finding.commentId === null) unthreaded(finding); else reviewAppFindings.push(finding);
        continue;
      }
      const verdict = reviewAppVerdict(checks, app);
      const unanswered = unansweredThreadsOf(threads, app, self);
      if (!(verdict === "acts" || (verdict === "none" && unanswered.length > 0))) continue;
      actingApps.push(app);
      const bot = `${app}[bot]`;
      for (const thread of unanswered) {
        const first = thread.comments[0];
        if (first === undefined) continue;
        reviewAppFindings.push({
          key: `comment-${String(first.commentId)}`,
          appSlug: app,
          reviewId: 0,
          commentId: first.commentId,
          author: bot,
          path: thread.path,
          line: thread.line,
          body: thread.comments.map((comment) => (comment.authorLogin.toLowerCase() === bot ? comment.body : `${comment.authorLogin}: ${comment.body}`)).join("\n\n"),
          ...labelOf(first.body),
        });
      }
      for (const run of actingCheckRunsOf(checks, app)) {
        const annotations = await dependencies.reviews.annotations(slug, run.id as number, installationId);
        annotations.forEach((annotation, index) => {
          unthreaded({
            key: `annotation-${String(run.id)}-${String(index)}`,
            appSlug: app,
            reviewId: 0,
            commentId: null,
            author: bot,
            path: annotation.path,
            line: annotation.startLine,
            body: annotation.title === null ? annotation.message : `${annotation.title}: ${annotation.message}`,
          });
        });
      }
      for (const review of reviews) {
        if (review.authorLogin.toLowerCase() !== bot || review.commitSha !== record.headSha || review.body.trim() === "") continue;
        unthreaded({ key: `review-${String(review.reviewId)}`, appSlug: app, reviewId: review.reviewId, commentId: null, author: bot, path: null, line: null, body: review.body.trim() });
      }
    }

    // Issue #157, DI-21.312 and DI-21.313. Each decision takes the review app findings it names by
    // label, open, answered or resolved, and the references with a label prefix that name none. A
    // named finding skips triage, so it leaves the findings to triage: the triage can never drop it.
    // DI-21.317: only the decisions the run carries resolve, so no finding leaves the triage for a
    // decision the run drops. DI-21.320: each named finding is clipped as a finding body is.
    const carriedDecisions = decisions.slice(0, MAX_FINDINGS);
    const namedKeys = new Set<string>();
    for (const decision of carriedDecisions) {
      // DI-21.463. A decision of another member names the findings of that pull request, which this plan does not read.
      if (decision.pullRequestId !== undefined) continue;
      const resolved = resolveFindingReferences({ body: decision.body, threads, apps, factoreeSlug: self });
      const named = resolved.named.map((finding) => ({ ...finding, body: finding.body.slice(0, MAX_FINDING_BODY_CHARACTERS) }));
      const unresolved = resolved.unresolved;
      if (named.length > 0) decision.namedFindings = named;
      if (unresolved.length > 0) decision.unresolvedReferences = unresolved;
      for (const finding of named) namedKeys.add(`comment-${String(finding.commentId)}`);
    }
    if (namedKeys.size > 0) {
      const untriaged = reviewAppFindings.filter((finding) => !namedKeys.has(finding.key));
      reviewAppFindings.splice(0, reviewAppFindings.length, ...untriaged);
    }

    // DI-21.208. The CI checks that failed on the head and pass on the base.
    const base = record.verifiedBaseSha === null ? [] : await dependencies.reviews.checksOnCommit(slug, record.verifiedBaseSha, installationId);
    const ciFindings: CiFinding[] = [];
    for (const check of failedCiChecks({ head: checks, base, reviewApps: apps, factoreeSlug: self })) {
      // docs/specs/outside-failures.md. Factoree answered this run of the check. A new run of it has a new key.
      if (answered.has(outsideFailureFingerprint(record.headSha, ciKeyOf(check)))) continue;
      ciFindings.push(await ciFindingOf(dependencies, slug, check, installationId, log));
    }

    const automatic = reviewAppFindings.length + ciFindings.length;
    if (decisions.length === 0) {
      if (automatic === 0) {
        await holdNotice(apps, checks, threads, sayso);
        return { kind: "none", reason: "nothing to act on" };
      }
      // DI-21.210. The product limit counts the automatic runs, per set in a change set (DI-21.160).
      const counted = changeSet === null ? record.reviewerFollowUps : setReviewerFollowUps(changeSet);
      if (counted >= product.automaticFollowUpLimit) {
        const key = `limit:${record.headSha}`;
        const handover = `the limit of ${String(product.automaticFollowUpLimit)} automatic follow-up runs holds`;
        if (record.reviewerHandledKey === key || !(await store.markReviewerHandled(input.tenantId, record.id, key))) {
          return { kind: "none", reason: "the limit notice of this head was posted", handover };
        }
        const notice = automaticLimitNotice(record.url, product.automaticFollowUpLimit, [...actingApps, ...ciFindings.map((finding) => finding.name)], changeSet !== null);
        dependencies.logger.info("the automatic follow-up limit holds", log);
        await say(notice);
        try {
          await dependencies.reviews.comment(slug, record.number, notice, installationId);
        } catch (error) {
          dependencies.logger.warn("the limit notice did not reach the pull request", { ...log, error: String(error) });
        }
        return { kind: "none", reason: "the automatic follow-up limit holds", handover };
      }
    }
    if (record.verifiedBaseSha === null) {
      dependencies.logger.warn("the pull request holds no verified base, so no PR follow-up run starts", log);
      await say(`Factoree cannot start a PR follow-up run on ${record.url}, because it holds no verified base for it.`);
      return { kind: "none", reason: "no verified base", handover: "Factoree holds no verified base for this pull request" };
    }
    const carried = reviewAppFindings.slice(0, MAX_FINDINGS);
    const followUp: PrFollowUpInput = {
      pullRequestId: record.id,
      repositoryId: record.repositoryId,
      repositoryFullName: slug,
      number: record.number,
      url: record.url,
      headBranch: record.headBranch,
      headSha: record.headSha,
      ...personPushedAfter(record),
      baseSha: record.verifiedBaseSha,
      baseBranch: record.baseBranch,
      contractRevision: record.contractRevision + 1,
      trigger: decisions.length > 0 ? "human" : "automatic",
      omittedFindings: Math.max(0, reviewAppFindings.length - MAX_FINDINGS),
      reviewAppFindings: carried,
      ciFindings,
      decisions: carriedDecisions,
    };
    // DI-21.677. An outage of Sayso names no app, so the stored one stands in.
    const saysoApp = saysoSlug ?? (sayso.kind === "unread" ? ((await dependencies.sayso?.().catch(() => null))?.appSlug ?? null) : null);
    if (saysoApp !== null) followUp.saysoApp = saysoApp;
    const setRun = changeSet === null ? null : setRunOf(changeSet);
    if (setRun !== null && "problem" in setRun) {
      dependencies.logger.warn("the change set of the pull request cannot run as a set, so no PR follow-up run starts", { ...log, problem: setRun.problem });
      await say(`Factoree cannot start a PR follow-up run on ${record.url}, which runs as its whole change set. ${setRun.problem}`);
      return { kind: "none", reason: setRun.problem, handover: setRun.problem };
    }
    if (setRun !== null) followUp.changeSet = setRun.changeSet;
    const start = await runStartOf(dependencies, {
      tenantId: input.tenantId,
      record,
      origin,
      product,
      key: `${record.id}\nsettle\n${input.settleKey}`,
      log,
      extra: { prFollowUp: followUp },
    });
    dependencies.logger.info("a PR follow-up run starts", {
      ...log,
      trigger: followUp.trigger,
      workflow_id: start.workflowId,
      review_apps: actingApps.join(","),
      review_app_findings: carried.length,
      ci_findings: ciFindings.length,
      decisions: decisions.length,
    });
    return { kind: "start", ...start, ...(changeSet === null ? {} : { changeSet: true }) };
};

/**
 * docs/specs/pr-comments.md, DI-21.459, DI-21.463. The human decisions of the held events of one pull
 * request, read again from GitHub: each once, oldest first. `own` is false for another open member of
 * the change set, whose decisions name their pull request; its Linear replies and pending comments
 * stay with its own PR workflow.
 */
const takeDecisions = async (
  dependencies: PullRequestActivityDependencies,
  target: { record: PublishedPullRequest; installationId: string; own: boolean },
  events: readonly DecisionEvent[],
  context: { self: string | null; say: (body: string) => Promise<void>; log: Record<string, string>; waiting: DecisionEvent[] },
): Promise<HumanDecision[]> => {
  const { record, installationId } = target;
  const { self, say, waiting } = context;
  const slug = record.repositoryFullName;
  const label = `${slug}#${String(record.number)}`;
  const log = { ...context.log, pull_request: label };
  // The human decisions, each once, oldest first. docs/specs/pr-comments.md, DI-21.456: a decision
  // that a reply of Factoree answers already, such as a redelivered comment, is taken no more.
  const answeredKeys = events.some((event) => event.kind !== "linear_reply")
    ? await answeredDecisionKeys(dependencies, record, installationId, log)
    : new Set<string>();
  const decisions: HumanDecision[] = [];
  const add = (decision: HumanDecision) => {
    if (answeredKeys.has(decision.key)) {
      dependencies.logger.info("Factoree answered this decision already, so it takes it no more", { ...log, decision: decision.key });
      return;
    }
    // docs/specs/pr-comments.md, DI-21.463. A decision of another member of the change set names its pull request.
    const member = target.own ? {} : { pullRequestId: record.id, pullRequestLabel: label };
    if (!decisions.some((known) => known.key === decision.key)) decisions.push({ ...decision, ...member });
  };
  // DI-21.459. A line comment of a review that is still pending waits for the submit of the review.
  // DI-21.458. The line comments of the pull request, read once, for the threads of the replies.
  let allLineComments: LineCommentOnGitHub[] | null = null;
  const earlierInThread = async (comment: LineCommentOnGitHub): Promise<LineCommentOnGitHub[]> => {
    const root = comment.inReplyToId;
    if (root === null) return [];
    allLineComments ??= await dependencies.reviews.lineComments(slug, record.number, installationId);
    return allLineComments.filter((entry) => (entry.commentId === root || entry.inReplyToId === root) && entry.commentId < comment.commentId);
  };
  const lineDecision = async (comment: LineCommentOnGitHub): Promise<HumanDecision> => lineDecisionOf(comment, await earlierInThread(comment));
  /** DI-21.459. The mention is gone after an edit: the comment starts nothing, and its 👀 goes. */
  const unmentioned = async (kind: "comment" | "review_comment", commentId: number) => {
    dependencies.logger.info("the comment mentions Factoree no more, so it starts nothing", { ...log, comment_id: String(commentId) });
    try {
      await dependencies.reviews.unreact(slug, { kind, commentId }, "eyes", installationId);
    } catch (error) {
      dependencies.logger.warn("the 👀 reaction was not removed", { ...log, error: String(error) });
    }
  };
  /**
   * DI-21.452, DI-21.459. A submitted review is one unit: a "request changes" review, or one whose body
   * or any line comment mentions Factoree, takes its body and every line comment as GitHub holds them now.
   */
  const takeReview = async (review: ReviewOfPullRequest, reviewId: number): Promise<void> => {
    if (review.comments === undefined) {
      // A port from before the spec answers the findings only.
      for (const finding of review.findings) {
        add({ key: finding.key, source: "github", author: review.reviewerLogin, body: finding.body, path: finding.path, line: finding.line, commentId: finding.commentId, url: null });
      }
      if (review.findings.length === 0) {
        await say(`${review.reviewerLogin} requested changes on ${record.url} without a comment, so Factoree has nothing to act on from that review.`);
      }
      return;
    }
    const body = (review.body ?? "").trim();
    const takes = review.state === "CHANGES_REQUESTED" || mentionsApp(body, self) || review.comments.some((comment) => mentionsApp(comment.body, self));
    if (!takes) {
      dependencies.logger.info("the review mentions Factoree no more and requests no change, so it starts nothing", { ...log, review_id: String(reviewId) });
      return;
    }
    const comments = review.comments.filter((comment) => comment.body.trim() !== "");
    if (body === "" && comments.length === 0) {
      await say(`${review.reviewerLogin} requested changes on ${record.url} without a comment, so Factoree has nothing to act on from that review.`);
      return;
    }
    if (body !== "") {
      add({ key: `review-${String(reviewId)}`, source: "github", author: review.reviewerLogin, body, path: null, line: null, commentId: null, url: null, ...suggestionsField(body) });
    }
    for (const comment of comments) add(await lineDecision(comment));
  };
  /** DI-21.459. Reads a review again. A deleted review starts nothing. */
  const reviewNow = async (reviewId: number): Promise<ReviewOfPullRequest | null> => {
    try {
      return await dependencies.reviews.review(slug, record.number, reviewId, installationId);
    } catch (error) {
      if (isGone(error)) return null;
      throw error;
    }
  };
  for (const event of events) {
    if (event.kind === "linear_reply") {
      // DI-21.463. A Linear reply holds no marker, so only the PR workflow that holds it takes it.
      if (!target.own) continue;
      add({ key: `linear-${event.replyId}`, source: "linear", author: event.authorName ?? "A human", body: event.body, path: null, line: null, commentId: null, url: event.url, ...(event.hiddenText === undefined ? {} : { hiddenText: event.hiddenText }) });
    } else if (event.kind === "comment") {
      // DI-21.459. The comment as GitHub holds it now: a deleted one starts nothing, an edited one counts with its new text.
      const live = await dependencies.reviews.conversationComment(slug, event.commentId, installationId);
      if (live === null) {
        dependencies.logger.info("the comment is gone, so it starts nothing", { ...log, comment_id: String(event.commentId) });
        continue;
      }
      if (!mentionsApp(live.body, self)) {
        await unmentioned("comment", event.commentId);
        continue;
      }
      add({
        key: `issue-comment-${String(event.commentId)}`,
        source: "github",
        author: event.authorLogin,
        body: live.body,
        path: null,
        line: null,
        commentId: null,
        url: live.url ?? event.url,
        origin: { kind: "comment", commentId: event.commentId },
        ...suggestionsField(live.body),
      });
    } else if (event.kind === "review_comment") {
      const live = await dependencies.reviews.lineComment(slug, event.commentId, installationId);
      if (live === null) {
        dependencies.logger.info("the line comment is gone, so it starts nothing", { ...log, comment_id: String(event.commentId) });
        continue;
      }
      if (live.reviewId === null) {
        if (mentionsApp(live.body, self)) add(await lineDecision(live));
        else await unmentioned("review_comment", event.commentId);
        continue;
      }
      const review = await reviewNow(live.reviewId);
      if (review === null) continue;
      if (review.state === "PENDING") {
        dependencies.logger.info("the review of the line comment is pending, so the comment waits for its submit", { ...log, comment_id: String(event.commentId) });
        // DI-21.463. A pending comment of another member stays with its own PR workflow.
        if (target.own) waiting.push(event);
        continue;
      }
      if (review.comments === undefined) {
        add(await lineDecision(live));
        continue;
      }
      await takeReview(review, live.reviewId);
    } else {
      const review = await reviewNow(event.reviewId);
      if (review === null) {
        dependencies.logger.info("the review is gone, so it starts nothing", { ...log, review_id: String(event.reviewId) });
        continue;
      }
      await takeReview(review, event.reviewId);
    }
  }

  return decisions;
};

/** docs/specs/pr-comments.md, DI-21.463. The items by the pull request of their decision, the run's own first. */
const byPullRequest = <T>(items: readonly T[], decisionOf: (item: T) => HumanDecision, own: string): Map<string, T[]> => {
  const groups = new Map<string, T[]>([[own, []]]);
  for (const item of items) {
    const id = decisionOf(item).pullRequestId ?? own;
    groups.set(id, [...(groups.get(id) ?? []), item]);
  }
  for (const [id, group] of groups) if (group.length === 0) groups.delete(id);
  return groups;
};

/** DI-21.215, DI-21.455, DI-21.456. The answers to the questions on one pull request, each once, with no mention. */
const answerQuestionsOn = async (
  dependencies: PullRequestActivityDependencies,
  input: { tenantId: string; pullRequestId: string; answers: Array<{ decision: HumanDecision; answer: string }> },
): Promise<number> => {
    const record = await dependencies.pullRequests.find(input.tenantId, input.pullRequestId);
    if (record === null) return 0;
    const origin = await dependencies.pullRequests.originFacts(input.tenantId, record.id);
    const label = `${record.repositoryFullName}#${String(record.number)}`;
    // docs/specs/pr-comments.md, DI-21.455, DI-21.456. No mention, and a marker that a retry finds.
    const done = input.answers.some(({ decision }) => decision.source === "github")
      ? await answeredDecisionKeys(dependencies, record, origin.githubInstallationId, { pull_request: label, step: "answer" })
      : new Set<string>();
    let answered = 0;
    for (const { decision, answer } of input.answers) {
      if (decision.source !== "github" || done.has(decision.key)) continue;
      const body = decisionReplyBody(decisionAnswerReply(decision, answer), [decision.key], dependencies.redactText);
      try {
        if (decision.commentId === null) {
          await dependencies.reviews.comment(record.repositoryFullName, record.number, body, origin.githubInstallationId);
        } else {
          await dependencies.reviews.reply(record.repositoryFullName, record.number, threadOfDecision(decision), body, origin.githubInstallationId);
        }
        answered += 1;
      } catch (error) {
        dependencies.logger.warn("the answer to a human decision did not reach the pull request", { pull_request: label, decision: decision.key, error: String(error), step: "answer" });
      }
    }
  return answered;
};

/** DI-21.216. The replies of one publication on its own pull request. */
const answerHandledOn = async (
  dependencies: PullRequestActivityDependencies,
  input: {
    tenantId: string;
    pullRequestId: string;
    commitSha: string;
    kept: Array<{ finding: PrReviewFinding & { fingerprint?: string }; defect: string }>;
    decisions: HumanDecision[];
  },
): Promise<number> => {
    const record = await dependencies.pullRequests.find(input.tenantId, input.pullRequestId);
    if (record === null) return 0;
    const origin = await dependencies.pullRequests.originFacts(input.tenantId, record.id);
    const label = `${record.repositoryFullName}#${String(record.number)}`;
    const installationId = origin.githubInstallationId;
    let answered = 0;
    const unthreaded: HandledUnthreaded[] = [];
    const unthreadedKeys: string[] = [];
    const fingerprints: string[] = [];
    // docs/specs/pr-comments.md, DI-21.456. A decision that a reply answers already gets no second one.
    const done = input.decisions.some((decision) => decision.source === "github")
      ? await answeredDecisionKeys(dependencies, record, installationId, { pull_request: label, step: "handled_threads" })
      : new Set<string>();
    const reply = async (finding: PrReviewFinding, body: string, key: string): Promise<void> => {
      try {
        await dependencies.reviews.reply(record.repositoryFullName, record.number, finding, body, installationId);
        answered += 1;
      } catch (error) {
        dependencies.logger.warn("the reply to a handled thread did not reach the pull request", { pull_request: label, item: key, error: String(error), step: "handled_threads" });
      }
    };
    // Issue #157, DI-21.315, DI-21.318. A review app finding that a handled change-request decision
    // references gets one neutral reply in its thread, from a Linear decision too. A thread that a kept
    // finding or a GitHub decision written in it answers already gets no second reply.
    const repliedThreads = new Set([
      ...input.kept.flatMap(({ finding }) => (finding.commentId === null ? [] : [finding.commentId])),
      ...input.decisions.flatMap((decision) => (decision.source === "github" && decision.commentId !== null ? [decision.commentId] : [])),
    ]);
    for (const decision of input.decisions) {
      for (const named of decision.namedFindings ?? []) {
        if (repliedThreads.has(named.commentId)) continue;
        repliedThreads.add(named.commentId);
        const thread: PrReviewFinding = { key: `comment-${String(named.commentId)}`, reviewId: 0, commentId: named.commentId, author: `${named.appSlug}[bot]`, path: named.path, line: named.line, body: named.body };
        await reply(thread, referencedFindingReply(input.commitSha, decision), thread.key);
      }
    }
    for (const { finding, defect } of input.kept) {
      if (finding.commentId === null) {
        unthreaded.push({ kind: "fixed", author: finding.author, place: `at ${findingPlace(finding)}`, text: defect });
        if (finding.fingerprint !== undefined) fingerprints.push(finding.fingerprint);
        continue;
      }
      await reply(finding, fixedFindingReply(input.commitSha, defect), finding.key);
    }
    for (const decision of input.decisions) {
      // A Linear decision has its link on the pull request already, and its answer in the session.
      if (decision.source !== "github" || done.has(decision.key)) continue;
      if (decision.commentId === null) {
        const note = unresolvedSentences(decision).join(" ");
        unthreaded.push({ kind: "done", author: decision.author, place: `in ${decisionPlace(decision)}`, text: decision.body, ...(note === "" ? {} : { note }) });
        unthreadedKeys.push(decision.key);
        continue;
      }
      await reply(
        threadOfDecision(decision),
        decisionReplyBody(doneDecisionReply(input.commitSha, decision.unresolvedReferences), [decision.key], dependencies.redactText),
        decision.key,
      );
    }
    if (unthreaded.length > 0) {
      try {
        await dependencies.reviews.comment(
          record.repositoryFullName,
          record.number,
          decisionReplyBody(handledUnthreadedComment(input.commitSha, unthreaded), unthreadedKeys, dependencies.redactText),
          installationId,
        );
        answered += unthreaded.length;
        if (fingerprints.length > 0) await dependencies.pullRequests.addAnsweredFingerprints(input.tenantId, record.id, fingerprints);
      } catch (error) {
        dependencies.logger.warn("the comment on the handled items with no thread did not reach the pull request", {
          pull_request: label,
          items: unthreaded.length,
          error: String(error),
          step: "handled_threads",
        });
      }
    }
  return answered;
};

/**
 * DI-21.454 to DI-21.457, DI-21.463. The outcomes of the decisions on one pull request. `headSha` is the
 * head of that pull request when the run started, or null when the plan named none.
 */
const answerOutcomesOn = async (
  dependencies: PullRequestActivityDependencies,
  input: {
    tenantId: string;
    pullRequestId: string;
    workflowId: string;
    headSha: string | null;
    decisions: HumanDecision[];
    result: AgentRunWorkflowResult | null;
    diagnosis: string | null;
    runMessage: string | null;
  },
): Promise<number> => {
    const { decisions, diagnosis, runMessage } = input;
    const record = await dependencies.pullRequests.find(input.tenantId, input.pullRequestId);
    if (record === null) return 0;
    const origin = await dependencies.pullRequests.originFacts(input.tenantId, record.id);
    const slug = record.repositoryFullName;
    const installationId = origin.githubInstallationId;
    const log = { pull_request: `${slug}#${String(record.number)}`, step: "decision_outcomes", workflow_id: input.workflowId };
    const result = input.result;
    const pushedSha =
      result !== null && record.verifiedRunId === result.runId && record.verifiedHeadSha !== null && record.verifiedHeadSha !== input.headSha ? record.verifiedHeadSha : null;
    const inSet = result?.status === "READY_FOR_HUMAN" && (await dependencies.changeSets.changeSetOfPullRequest(input.tenantId, record.id)) !== null;
    const noChangeReason =
      (result === null ? null : noCommitReason(result, record.baseBranch, inSet)) ?? runMessage ?? `the run ended ${result?.status ?? "with no result"} and pushed no commit`;
    const outcomes = decisions.map((decision) => ({
      decision,
      // DI-21.454. Done only when a frozen criterion cites the decision; a history from before the patch has no criteria.
      outcome: decisionOutcomeOf({ key: decision.key, result, pushedSha, noChangeReason, diagnosis, criteria: result?.decisionCriteria }),
    }));
    const done = await answeredDecisionKeys(dependencies, record, installationId, log);
    let answered = 0;
    const unthreaded: Array<{ decision: HumanDecision; outcome: DecisionOutcome }> = [];
    for (const item of outcomes) {
      if (done.has(item.decision.key)) continue;
      if (item.decision.commentId === null) {
        unthreaded.push(item);
        continue;
      }
      const body = decisionReplyBody(decisionOutcomeReply(item.outcome, item.decision.unresolvedReferences), [item.decision.key], dependencies.redactText);
      try {
        await dependencies.reviews.reply(slug, record.number, threadOfDecision(item.decision), body, installationId);
        answered += 1;
      } catch (error) {
        dependencies.logger.warn("the outcome of a human decision did not reach its thread", { ...log, decision: item.decision.key, error: String(error) });
      }
    }
    if (unthreaded.length > 0) {
      const body = decisionReplyBody(
        decisionOutcomesComment(unthreaded),
        unthreaded.map((item) => item.decision.key),
        dependencies.redactText,
      );
      try {
        await dependencies.reviews.comment(slug, record.number, body, installationId);
        answered += unthreaded.length;
      } catch (error) {
        dependencies.logger.warn("the outcomes of the human decisions with no thread did not reach the pull request", { ...log, error: String(error) });
      }
    }
    for (const { decision, outcome } of outcomes) {
      const target = originOf(decision);
      if (target === null) continue;
      try {
        await dependencies.reviews.unreact(slug, target, "eyes", installationId);
        await dependencies.reviews.react(slug, target, installationId, outcomeReaction(outcome));
      } catch (error) {
        dependencies.logger.warn("the reaction of a human decision did not reach its comment", { ...log, decision: decision.key, error: String(error) });
      }
    }
    dependencies.logger.info("the human decisions of the run got their outcomes", {
      ...log,
      outcomes: outcomes.map(({ decision, outcome }) => `${decision.key}=${outcome.kind}`).join(","),
    });
    return answered;
};
