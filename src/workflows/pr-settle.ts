import { isCancellation, log, patched, proxyActivities } from "@temporalio/workflow";
import type { Activities } from "~/activities/index.js";
import type { PullRequestEvent } from "~/domain/pull-requests/pull-request-event.js";
// The workflow bundler resolves a relative path only. The module imports nothing at run time.
import { appSlugOfLogin } from "../domain/pull-requests/review-apps.js";
import { SETTLE_COMPLETE_PATCH } from "./pr-workflow-patches.js";

/**
 * docs/specs/pr-feedback-loop.md, DI-21.209. The reviews of the head settle: the time of the first
 * event that asked for attention, the time of the newest one, and the delivery of the newest one,
 * which keys the run that the settle plans. Times are milliseconds since the epoch.
 */
export interface ReviewSettle {
  since: number;
  lastAt: number;
  key: string;
  /** True when the pull request belongs to a change set, so the plan takes the set. */
  inSet: boolean;
  /**
   * DI-21.537. The app whose review or check run opened the settle. Absent when a commit status or a
   * person opened it, and in a history from before it.
   */
  openedBy?: string;
}

/** One read after one event. A read that fails costs nothing, because the quiet window still ends the settle. */
const activities = proxyActivities<Activities>({
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 2, initialInterval: "5 seconds" },
});

/** The settle that one event opens. */
export const openedSettle = (event: PullRequestEvent, inSet: boolean): ReviewSettle => {
  const now = Date.now();
  const app = event.kind === "check_run" ? event.appSlug : event.kind === "review" && event.reviewerType === "Bot" ? appSlugOfLogin(event.reviewerLogin) : null;
  return { since: now, lastAt: now, key: event.deliveryId, inSet, ...(app === null ? {} : { openedBy: app.toLowerCase() }) };
};

/**
 * docs/specs/sayso-early-review.md, DI-21.537. True when the PR workflow plans now and needs no quiet
 * window: a review app opened the settle, each review app of the head completed its check, and no other
 * check of the head is pending or failed. A failed CI check keeps the window, because more failures can
 * follow it, and one run then repairs them together. The caller asks only while no human decision is
 * held and no event waits.
 */
export const settleIsComplete = async (tenantId: string, pullRequestId: string, settle: ReviewSettle): Promise<boolean> => {
  if (settle.openedBy === undefined || !patched(SETTLE_COMPLETE_PATCH)) return false;
  try {
    return (await activities.readReviewSettle({ tenantId, pullRequestId, openedBy: settle.openedBy })).complete === true;
  } catch (error) {
    if (isCancellation(error)) throw error;
    log.warn("the review checks of the head were not read, so the quiet window decides", { error: String(error) });
    return false;
  }
};
