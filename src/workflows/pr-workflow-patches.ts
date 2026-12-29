/**
 * The `patched` gates of the PR workflow. A history from before a gate replays without the commands
 * the gate guards. The workflow bundle imports this module by a relative path, and it imports nothing.
 */

/** docs/specs/pr-review-merge-and-deploy.md, slice 3. A history from before the PR follow-up runs starts none. */
export const PR_FOLLOW_UP_PATCH = "pr-follow-up";

/** docs/specs/pr-review-merge-and-deploy.md, slice 4. A history from before the bring-current update reads no conflict. */
export const BRING_CURRENT_PATCH = "bring-current";

/**
 * docs/specs/pr-review-merge-and-deploy.md, slice 5. A history from before the deploy report ends at
 * the merge, and amends no proof pack.
 */
export const DEPLOYS_PATCH = "deploys";

/**
 * docs/specs/pr-feedback-loop.md, DI-21.209. A history from before the review apps starts a PR
 * follow-up run on each failed PR reviewer check, one event at a time. After it, the workflow waits
 * for the reviews of the head to settle and plans once from every review app, CI check and human.
 */
export const REVIEW_APPS_SETTLE_PATCH = "review-apps-settle";

/** docs/specs/drain-mode.md. While drain mode is on, a PR workflow waits before it starts a run. */
export const DRAIN_MODE_PATCH = "drain-mode";

/**
 * docs/specs/change-sets.md, slice 8. A history from before the change-set status sets none. The
 * activity runs only for a pull request of a change set, so one pull request alone adds no command.
 */
export const CHANGE_SET_STATUS_PATCH = "change-set-status";

/**
 * docs/specs/change-sets.md, slice 9. A history from before the set rules starts the run of one pull
 * request and waits for no other PR workflow. The activities run only for a pull request of a set.
 */
export const SET_RUN_PATCH = "change-set-runs";

/**
 * docs/specs/pr-feedback-loop.md, DI-21.213. The proof pack lists no PR comment and no suggestion of a
 * passed check. A history from before this patch plans the amendment of such an event, which now
 * amends nothing.
 */
export const NO_COMMENT_AMENDMENTS_PATCH = "no-comment-amendments";

/** docs/specs/pr-body-for-humans.md, DI-21.220. A history from before it writes no body after a deployment of the head. */
export const PREVIEW_LINK_PATCH = "pr-preview-link";

/**
 * docs/specs/pr-live-state.md, DI-21.404. A history from before the state check writes no `Factoree`
 * check run. After it, the workflow writes the state of the head at its start, on a new head, while
 * the reviews settle, and around each run it starts.
 */
export const STATE_CHECK_PATCH = "pr-state-check";

/** docs/specs/webhook-recovery.md, DI-21.258. A history from before it re-reads nothing, and closes an ended record again. */
export const PR_REREAD_PATCH = "pr-reread";

/**
 * docs/specs/pr-comments.md, DI-21.462. A history from before it never stops a PR follow-up run for a
 * push to the branch. After it, a push by anyone other than Factoree before the run pushed stops the
 * run as "the branch moved", and the new head starts one run with the open decisions.
 */
export const BRANCH_MOVED_PATCH = "pr-branch-moved";

/**
 * DI-21.454. A history from before it answers no human decision at the end of a run. After it, each
 * decision gets one reply with its outcome, and 🚀 or 😕 in place of 👀.
 */
export const DECISION_OUTCOMES_PATCH = "pr-decision-outcomes";

/** DI-21.459. A history from before it drops the line comments of a pending review that the plan hands back. */
export const PENDING_REVIEW_PATCH = "pr-pending-review";

/**
 * DI-21.463. A history from before it plans a set run with the decisions of its own pull request only.
 * After it, the plan takes the decisions every other open member of the change set holds.
 */
export const SET_DECISIONS_PATCH = "pr-set-decisions";

/**
 * docs/specs/unattended-runs.md, DI-21.519 and DI-21.520. A history from before it steers no auto-merge
 * after the 6 hour re-read, and does not write the state check again when what holds the L4 merge changes.
 */
export const L4_GATE_PATCH = "l4-gate";

/**
 * docs/specs/unattended-runs.md, DI-21.521. A history from before it waits 6 hours for the next event.
 * After it, the wait ends with the grace period of a head whose checks did not start.
 */
export const HEAD_CHECK_WAIT_PATCH = "pr-head-check-wait";

/** DI-21.460. A history from before it answers no mention that waits in the queue of a merged or closed pull request. */
export const ENDED_MENTION_PATCH = "pr-ended-mention";

/**
 * docs/specs/sayso-early-review.md, DI-21.537. A history from before it waits for the quiet window after
 * each review event. After it, the workflow plans as soon as each review app completed its check on the head.
 */
export const SETTLE_COMPLETE_PATCH = "pr-settle-complete";

/** docs/specs/outside-failures.md, DI-21.723. A history from before it keeps the outside failure on the state check after the check passed. */
export const OUTSIDE_FAILURE_STATE_PATCH = "pr-outside-failure-state";
