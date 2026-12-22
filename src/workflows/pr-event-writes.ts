import { isCancellation, log, proxyActivities } from "@temporalio/workflow";
import type { Activities } from "~/activities/index.js";
import type { PullRequestEvent } from "~/domain/pull-requests/pull-request-event.js";

/** The writes one event of the PR workflow causes on GitHub. A failure costs only that write. */
const activities = proxyActivities<Activities>({
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 10, initialInterval: "2 seconds", backoffCoefficient: 2, maximumInterval: "5 minutes" },
});

/**
 * docs/specs/change-sets.md, slice 8, DI-21.155. Sets the `factoree/change-set` status of each
 * consumer of the set again, from the records after the event. A failure costs only the status:
 * the next event of the set sets it again.
 */
export const setChangeSetStatuses = async (tenantId: string, pullRequestId: string, event: PullRequestEvent): Promise<void> => {
  try {
    await activities.setChangeSetStatuses({ tenantId, pullRequestId });
  } catch (error) {
    if (isCancellation(error)) throw error;
    log.warn("the change-set status was not set", { delivery_id: event.deliveryId, error: String(error) });
  }
};

/** DI-21.220. Writes the body again with the preview link of the head. */
export const writePreview = async (tenantId: string, pullRequestId: string, event: PullRequestEvent): Promise<void> => {
  try {
    await activities.writePullRequestPreviewBody({ tenantId, pullRequestId });
  } catch (error) {
    if (isCancellation(error)) throw error;
    log.warn("the preview link was not written", { delivery_id: event.deliveryId, error: String(error) });
  }
};
