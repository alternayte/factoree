/**
 * The patch ids of the run workflow. Each one is a `deprecatePatch` call now: new runs and open
 * runs of this release take the same path, and the call stays where `patched` stood so a history
 * that holds its marker replays (docs/specs/run-workflow-structure.md). The calls go once no open
 * run is older than release 0.16.0.
 */
export const PATCH = {
  /** docs/specs/run-speed.md. The reviewer runs in its own check sprite beside user validation. */
  parallelReview: "run-speed-parallel-review",
  /** docs/specs/early-review-sprite.md. The reviewer's check sprite builds while verify runs. */
  earlyReviewSprite: "early-review-sprite",
  /** A repair start posts one progress line. */
  repairProgress: "repair-progress",
  /** docs/specs/run-recovery.md. An unstable-only validation continues to a draft pull request. */
  unstableAssertion: "unstable-assertion",
  /** docs/specs/run-recovery.md. A failed run posts what blocked it and how to reply. */
  failurePost: "failure-post",
  /** DI-21.32. A configuration failure post says how to reply. */
  configurationFailurePost: "configuration-failure-post",
  /** docs/specs/run-failure-detail.md. An internal error posts its cause. */
  internalErrorPost: "internal-error-post",
  /** docs/specs/work-item-images-and-links.md. The run reads the comments, images and links. */
  workItemContent: "work-item-content",
  /** docs/specs/skill-registry.md. Skill proposals and the run outcome reach the skill sources. */
  skillRegistry: "skill-registry-signals",
  /** docs/specs/egress-honesty-and-issue-status.md. The run moves its issue to started and back. */
  issueStatus: "issue-status",
  /** docs/specs/egress-honesty-and-issue-status.md. A new pull request links to the issue at once. */
  pullRequestLink: "pull-request-link",
  /** DI-21.56. A wait for a sandbox slot moves the deadline. */
  sandboxSlotWait: "sandbox-slot-wait",
  /** docs/specs/sandbox-provider-spillover.md. The run selects its sandbox provider before the work sprite. */
  sandboxProvider: "sandbox-provider-spillover",
  /** docs/specs/draft-of-failed-run.md. A failed run offers its last patch as a draft. */
  draftOffer: "draft-offer",
  /** docs/specs/provider-unreachable.md. An unreachable provider is retried twice, then ends the Run. */
  providerUnreachable: "provider-unreachable",
  /** docs/specs/pr-review-merge-and-deploy.md. Publication records the pull request and starts its PR workflow. */
  prWorkflow: "pr-workflow",
  /** docs/specs/change-sets.md. The run selects a set of target repositories. */
  changeSet: "change-sets",
  /** docs/specs/change-sets.md, slice 5. The refiner can add a target and cite edges. */
  changeSetRefiner: "change-set-refiner-targets",
  /** docs/specs/change-sets.md, DI-21.143. An added target resolves the context again for the set. */
  changeSetContext: "change-set-context-refreeze",
  /** docs/specs/change-sets.md, slice 7. A change set publishes all or nothing. */
  changeSetPublication: "change-set-publication",
  /** docs/specs/change-sets.md, slice 8. A set publication sets the `factoree/change-set` statuses. */
  changeSetStatus: "change-set-status",
  /** docs/specs/context-authority-and-cited-conflicts.md. The context resolves again with cited conflicts. */
  citedConflicts: "cited-context-conflicts",
  /**
   * docs/specs/check-faults.md, GitHub issue 49. A `patched` gate, not yet deprecated: a FAIL whose
   * unchanged check passed in an earlier attempt is UNSTABLE when the reviewer passed the change.
   */
  crossAttemptUnstable: "cross-attempt-unstable",
  /**
   * docs/specs/pr-feedback-loop.md, DI-21.215. A `patched` gate: the refiner of a PR follow-up run
   * answers its human decisions, and a run of questions only ends ANSWERED.
   */
  decisionAnswers: "decision-answers",
  /**
   * DI-21.216. A `patched` gate: after publication, a PR follow-up run replies in each thread it
   * handled, and answers the handled items with no thread in one comment.
   */
  handledThreadReplies: "handled-thread-replies",
  /**
   * Issue #157, DI-21.316. A `patched` gate: after the refiner, the open findings that only a
   * question decision references go back to a triage of this run. Only a decision with referenced
   * findings reaches it, so no older history meets the gate.
   */
  questionFindingTriage: "question-finding-triage",
  /**
   * DI-21.363, DI-21.370, replacing `questionFindingTriage` for a new run. A `patched` gate: the open
   * findings that any human decision references go to their own triage before the refiner, each
   * verdict reaches the refiner under its decision, and after the refiner only the verdicts of
   * findings that question decisions alone reference count. Only a decision with referenced findings
   * reaches it.
   */
  questionFindingPretriage: "question-finding-pretriage",
  /**
   * docs/specs/agent-reattach.md, DI-21.264. A `patched` gate: the run cancels an agent process by
   * its process id with `cancelAgentProcess`, and cancels the process of a running session row when
   * an agent activity failed for good or a stop came between two of its attempts.
   */
  agentReattach: "agent-reattach",
  /**
   * docs/specs/cost-limits.md. A `patched` gate: before each agent session the run reads its spend
   * and the cap of its product with `readRunCost`, and ends COST_CAP_REACHED at the cap.
   */
  costLimits: "cost-limits",
  /**
   * docs/specs/secret-in-patch.md. A `patched` gate: a captured patch that holds a secret is a repair
   * of the implementer, and a hit after the last repair ends the run SECRET_IN_PATCH.
   */
  secretInPatch: "secret-in-patch",
  /**
   * docs/specs/proof-without-a-page.md. A `patched` gate: after the last attempt passes, the run
   * runs its stored plan once more in a base sprite at the base SHA, with no agent.
   */
  baseRun: "proof-base-run",
  /**
   * docs/specs/proof-without-a-page.md. A `patched` gate: the reviewer's check sprite goes before
   * the base sprite starts, so the run holds at most three sandboxes.
   */
  reviewSpriteRelease: "proof-review-sprite-release",
  /** docs/specs/proof-without-a-page.md. A `patched` gate: one more validator round for the Not proven checks. */
  notProvenRound: "proof-not-proven-round",
  /** docs/specs/proof-without-a-page.md. A `patched` gate: the coverage command runs once after review. */
  coverage: "proof-coverage",
  /**
   * docs/specs/self-retro.md, DI-21.437. A `patched` gate: a run of a `self-improvement` work item
   * whose verified patch changes a protected path ends PUBLICATION_FAILED before it publishes.
   */
  protectedCore: "self-retro-protected-core",
  /**
   * docs/specs/pr-comments.md, DI-21.454. A `patched` gate: the result of a PR follow-up run names the
   * criteria that cite each human decision. A history from before it names none, and the PR workflow
   * maps a decision by the verified commit alone.
   */
  decisionCriteria: "pr-decision-criteria",
  /**
   * docs/specs/refiner-context-search.md. A `patched` gate: the documents the refiner selected through
   * the context gateway freeze in a new resolution, and the work sprite receives their files.
   */
  refinerContextSearch: "refiner-context-search",
  /** docs/specs/sandbox-url.md. A `patched` gate: a refiner without a reachable gateway freezes the suggestions. */
  sandboxUrl: "sandbox-url",
  /** docs/specs/openspec.md. A `patched` gate: an implementer edit of `openspec/` is a repair finding. */
  openSpecEdit: "openspec-edit",
  /** DI-21.724. A `patched` gate: a patch that removes a file a person added to the pull request is a repair finding. */
  personFiles: "person-files",
  /**
   * docs/specs/check-file-policy.md. A `patched` gate: after a review with no blocker, the run runs the
   * original version of each edited or deleted test file in the reviewer's check sprite. Only a change
   * that edits or deletes a test file reaches it, so no older history meets the gate.
   */
  originalTests: "check-file-policy-original-tests",
  /**
   * docs/specs/check-file-policy.md. A `patched` gate: a bring-current run runs the original test files
   * on the merge before it pushes. Only a merge whose patch touches a test file reaches it.
   */
  mergedOriginalTests: "check-file-policy-merged-tests",
  /**
   * docs/specs/check-file-policy.md. A `patched` gate: a bring-current run of a change set writes the
   * files of the whole set to each other open pull request whose head did not move.
   */
  memberCheckFiles: "check-file-policy-member-files",
  /**
   * docs/specs/unattended-runs.md. A `patched` gate: a run that ended on a fault outside the ticket,
   * the configuration and the change starts one recovery run, and its failure post is held back.
   */
  recoveryRun: "recovery-run",
  /**
   * docs/specs/unattended-runs.md. A `patched` gate: the wait for a human answer moves the deadline and
   * lasts at most 24 hours, and the work sprite is checked, or prepared again, after it.
   */
  humanWait: "human-wait",
  /**
   * docs/specs/waiting-slot.md. A `patched` gate: a run that asks a question while it has a work sprite
   * gives back its slots, and claims them again after the answer.
   */
  waitingSlot: "waiting-slot",
  /**
   * DI-21.719. A `patched` gate, read only in a run that carries an answer to a missing fact:
   * the first refiner session gets that answer. A history from before it asks the question again.
   */
  carriedFacts: "carried-facts",
  /**
   * DI-21.722. A `patched` gate, read only when a person answered a missing fact: the run stores each
   * answer as a decision. A history from before it stores none.
   */
  answerDecisions: "answer-decisions",
  /**
   * docs/specs/sayso-early-review.md. A `patched` gate: after verification passes, the run asks Sayso
   * for an early review of the patch beside its own reviewer, and the acting findings join the repair.
   * A history from before it adds no activity, no timer and no await.
   */
  earlyReview: "sayso-early-review",
  /**
   * docs/specs/sayso-integration.md, DI-21.681. A `patched` gate: a run that ends while Sayso still
   * reviews its patch cancels that review. A history from before it only stops the wait.
   */
  earlyReviewCancel: "sayso-early-review-cancel",
  /**
   * Issue 242, DI-21.571. A `patched` gate: while an agent session runs, the run posts one progress
   * line every 15 minutes, so Linear does not mark the agent session as stale.
   */
  sessionProgress: "session-progress",
} as const;
