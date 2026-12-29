import type { RecordedDecision } from "~/domain/refinement/refinement-engine.js";
import type { PullRequestState } from "~/domain/runs/issue-status.js";
import type { PullRequestEvent } from "./pull-request-event.js";
import type { DeployIssueMoveState, OpenDeployFailure, PullRequestDeployRecord, RecordDeployInput } from "./deploys.js";

/**
 * off until Factoree turns on GitHub auto-merge, and unavailable when the L4 gate of the repository
 * fails (D5). enabled means Factoree turned it on. stopped means a human turned off what Factoree
 * turned on, so Factoree never turns it on again on this pull request (DI-21.105).
 */
export type AutoMergeState = "off" | "enabled" | "unavailable" | "stopped";

/**
 * docs/specs/pr-review-merge-and-deploy.md, DI-21.99. One pull request that a run published. The PR
 * workflow owns it after the run ends.
 */
export interface PublishedPullRequest {
  id: string;
  tenantId: string;
  repositoryId: string;
  repositoryFullName: string;
  number: number;
  url: string;
  headBranch: string;
  headSha: string;
  baseBranch: string;
  /** The run that published the pull request. Issue completion reads its issue state. */
  originRunId: string;
  state: PullRequestState;
  mergeCommitSha: string | null;
  /** The time of the merge or the close, or null while open. */
  closedAt: Date | null;
  reviewerFollowUps: number;
  /** The contract revision of the head commit. It starts at 1. */
  contractRevision: number;
  autoMerge: AutoMergeState;
  autoMergeReason: string | null;
  /** DI-21.104. The head commit a publication pushed, after every Factoree check passed. */
  verifiedHeadSha: string | null;
  /** The autonomy level of the run that published the verified head. */
  autonomyLevel: string | null;
  /** DI-21.106. The base branch whose L4 gate Factoree read, or null before the first read. */
  autoMergeGateBase: string | null;
  /** D2. The base SHA of the verified head. A PR follow-up run starts from it. */
  verifiedBaseSha: string | null;
  /** The run that published the verified head. */
  verifiedRunId: string | null;
  /** DI-21.108. The failed PR reviewer check that last started a triage or a limit notice. */
  reviewerHandledKey: string | null;
  /** DI-21.114. The run ids that `reviewerFollowUps` counted. */
  reviewerFollowUpKeys: string[];
  /** DI-21.118. The head commit of the last bring-current update that pushed nothing, until the base moves. */
  bringCurrentHeadSha: string | null;
  /** DI-21.214. The fingerprints of the answered review app findings with no thread. */
  answeredFindingFingerprints: string[];
  /** DI-21.212. The head and the review apps of the last L4 hold notice. */
  reviewAppNoticeKey: string | null;
  /**
   * docs/specs/pr-body-for-humans.md, DI-21.220. The pull request preview: the environment URL of the
   * last successful deployment on the head, and that head. Null until one, and again after a new head.
   */
  previewUrl: string | null;
  previewHeadSha: string | null;
  /**
   * docs/specs/check-file-policy.md. The check-defining files and the weakened test files of the whole
   * change, and the head they belong to. In a change set they are those of every target, as
   * `<owner/repo>/<path>`, because one weak target weakens the set. Another head needs its own read.
   */
  checkFiles: string[];
  checkFilesHeadSha: string | null;
  /** docs/specs/sayso-early-review.md, DI-21.541. The open majors of the published patch, and the head they belong to. */
  openMajors: string[];
  openMajorsHeadSha: string | null;
  /** docs/specs/sayso-integration.md, DI-21.676. The key of each Sayso finding that a run contested. Each has one contest. */
  contestedFindings: string[];
  workflowId: string;
}

/** What a PR follow-up run needs of the run that published the pull request. */
export interface PullRequestOriginFacts {
  productId: string;
  githubInstallationId: string;
  /** The workflow id of the origin run, which names the Linear workspace. */
  originWorkflowId: string;
  linearAgentSessionId: string;
  linearIssueId: string | null;
  workItemTitle: string | null;
  workItemUrl: string | null;
  /** DI-21.722. The missing facts that a person answered in the origin run. */
  answeredFacts: RecordedDecision[];
}

/** DI-21.104. What the L4 merge reads beside the record: the product, the installation and the Linear session. */
export interface PullRequestSteeringFacts {
  productId: string;
  githubInstallationId: string;
  /** The agent session of the origin run, where "Needs your attention" goes. */
  linearAgentSessionId: string;
}

export interface AutoMergeUpdate {
  state: AutoMergeState;
  reason: string | null;
  /** Set when Factoree read the L4 gate of this base branch. */
  gateBase?: string;
}

export interface RecordPublishedPullRequestInput {
  tenantId: string;
  runId: string;
  repositoryId: string;
  number: number;
  url: string;
  headBranch: string;
  headSha: string;
  baseBranch: string;
  /** The autonomy level of the publishing run. The head it pushed becomes the verified head. */
  autonomyLevel: string;
  /** D2. The base SHA the publishing run verified the patch against. */
  baseSha: string;
  /** The contract revision of the pushed head. Absent for the run that opened the pull request. */
  contractRevision?: number;
  /** docs/specs/check-file-policy.md. The files of `checkFiles` for this head. Absent in an older history. */
  checkFiles?: string[];
  /** DI-21.541. The open majors of this head. Absent keeps those of the verified head before it, as a clean merge does. */
  openMajors?: string[];
}

/** DI-21.308. The merge a conflict follow-up prepares: the new base and the pull request head. */
export interface ConflictMergeKey {
  baseSha: string;
  headSha: string;
}

export interface PullRequestStore {
  /**
   * Records a pull request after publication. A second publication of the same pull request (DI-9.8)
   * moves the head and keeps the origin run.
   */
  recordPublished(input: RecordPublishedPullRequestInput): Promise<PublishedPullRequest>;
  find(tenantId: string, id: string): Promise<PublishedPullRequest | null>;
  /** GitHub names a repository with its own case, so the match ignores case. */
  findByNumber(tenantId: string, repositoryFullName: string, number: number): Promise<PublishedPullRequest | null>;
  /** The pull requests whose head commit or merge commit is that SHA. */
  findByCommit(tenantId: string, repositoryFullName: string, sha: string): Promise<PublishedPullRequest[]>;
  /**
   * Records one event once per delivery, and applies the facts it carries: a new head commit, or a
   * reopen. `isNew` is false for a delivery the pull request already took.
   */
  recordEvent(tenantId: string, pullRequestId: string, event: PullRequestEvent): Promise<{ isNew: boolean; pullRequest: PublishedPullRequest }>;
  /** Marks the pull request merged or closed. A repeated call writes the same facts. */
  markClosed(
    tenantId: string,
    pullRequestId: string,
    close: { merged: boolean; mergeCommitSha: string | null; closedAt: Date },
  ): Promise<PublishedPullRequest>;
  steeringFacts(tenantId: string, pullRequestId: string): Promise<PullRequestSteeringFacts>;
  /** Writes the auto-merge state, and answers the record before the write. */
  setAutoMerge(tenantId: string, pullRequestId: string, update: AutoMergeUpdate): Promise<PublishedPullRequest>;
  /** D5. The open pull requests of a product whose L4 gate failed, newest first. */
  listAutoMergeUnavailable(tenantId: string, productId: string): Promise<PublishedPullRequest[]>;
  originFacts(tenantId: string, pullRequestId: string): Promise<PullRequestOriginFacts>;
  /** DI-21.108. Marks one failed PR reviewer check as handled. False when it already was. */
  markReviewerHandled(tenantId: string, pullRequestId: string, key: string): Promise<boolean>;
  /**
   * DI-21.114. Counts one PR follow-up run from the PR reviewer once per key, the run id, and answers
   * the count. A second call with the same key writes nothing.
   */
  countReviewerFollowUp(tenantId: string, pullRequestId: string, key: string): Promise<number>;
  /** DI-21.214. Adds the fingerprints of answered review app findings with no thread. A known one is kept once. */
  addAnsweredFingerprints(tenantId: string, pullRequestId: string, fingerprints: readonly string[]): Promise<void>;
  /** docs/specs/sayso-integration.md, DI-21.676. Adds the keys of contested Sayso findings. A known one is kept once. */
  addContestedFindings(tenantId: string, pullRequestId: string, keys: readonly string[]): Promise<void>;
  /** DI-21.212. Marks one L4 hold notice as posted. False when this key was the last one posted. */
  markReviewAppNotice(tenantId: string, pullRequestId: string, key: string): Promise<boolean>;
  /** DI-21.118. Records the head of a bring-current update that pushed nothing. */
  markBringCurrentTried(tenantId: string, pullRequestId: string, headSha: string): Promise<void>;
  /** DI-21.304, DI-21.308. Records the PR follow-up run that a bring-current conflict of this base and head starts. */
  recordBaseFollowUp(tenantId: string, pullRequestId: string, merge: ConflictMergeKey, workflowId: string): Promise<void>;
  /**
   * DI-21.304, DI-21.308. The failure reason of the last PR follow-up run of a bring-current
   * conflict of this base and head, and whether its conflict notice went out. Null when no such run
   * is recorded for this base and head. The reason is null while the run has not failed.
   */
  baseFollowUpOutcome(tenantId: string, pullRequestId: string, merge: ConflictMergeKey): Promise<{ failureReason: string | null; noticePosted: boolean } | null>;
  /** DI-21.304, DI-21.308. Marks the conflict notice of this base and head as posted. False when it already was. */
  markConflictNotice(tenantId: string, pullRequestId: string, merge: ConflictMergeKey): Promise<boolean>;
  /**
   * docs/specs/pr-feedback-loop.md, DI-21.211. The open pull requests whose origin run has this
   * Linear agent session, oldest first.
   */
  listOpenByAgentSession(tenantId: string, agentSessionId: string): Promise<PublishedPullRequest[]>;
  /** DI-21.117. The open pull requests of a repository that target that base branch. */
  listOpenByBase(tenantId: string, repositoryFullName: string, baseBranch: string): Promise<PublishedPullRequest[]>;
  /** The recorded events of one kind, oldest first. */
  listEvents(tenantId: string, pullRequestId: string, kind: PullRequestEvent["kind"]): Promise<PullRequestEvent[]>;
  /**
   * Slice 5, DI-21.121. The pull requests of a repository that merged at or after `since` and hold
   * no successful deploy of the environment yet, oldest first.
   */
  listMergedForDeploy(tenantId: string, repositoryFullName: string, environment: string, since: Date): Promise<PublishedPullRequest[]>;
  /** DI-21.122. The deploy results of one pull request, oldest first. */
  listDeploys(tenantId: string, pullRequestId: string): Promise<PullRequestDeployRecord[]>;
  /**
   * DI-21.122. Records one deploy result once by its key. A success also resolves every open failure
   * of its environment on the pull request. False when the key was recorded already.
   */
  recordDeploy(input: RecordDeployInput): Promise<boolean>;
  /** DI-21.126. Writes the issue move of a recorded failed deploy. */
  setDeployIssueMove(tenantId: string, deployId: string, move: DeployIssueMoveState, stateName: string | null): Promise<void>;
  /** DI-21.124. The newest open failed deploy of a pull request whose origin run has this agent session. */
  openDeployFailure(tenantId: string, agentSessionId: string): Promise<OpenDeployFailure | null>;
  /** DI-21.124. Marks a failed deploy as followed up. False when a reply followed it up already. */
  markDeployFollowedUp(tenantId: string, deployId: string, workflowId: string): Promise<boolean>;
}
