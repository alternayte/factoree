import { isCancellation, log, patched, proxyActivities } from "@temporalio/workflow";
import type { Activities } from "~/activities/index.js";
import { SETTLE_COMPLETE_PATCH } from "./pr-workflow-patches.js";

/** One read after one event. A read that fails costs nothing, because the quiet window still ends the settle. */
const activities = proxyActivities<Activities>({
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 2, initialInterval: "5 seconds" },
});

/**
 * docs/specs/sayso-early-review.md, DI-21.537. True when each review app of the head completed its check,
 * so the PR workflow plans now and needs no quiet window. The caller asks only while a settle is open,
 * no human decision is held and no event waits.
 */
export const reviewsAreComplete = async (tenantId: string, pullRequestId: string): Promise<boolean> => {
  if (!patched(SETTLE_COMPLETE_PATCH)) return false;
  try {
    return (await activities.readReviewSettle({ tenantId, pullRequestId })).complete === true;
  } catch (error) {
    if (isCancellation(error)) throw error;
    log.warn("the review checks of the head were not read, so the quiet window decides", { error: String(error) });
    return false;
  }
};
