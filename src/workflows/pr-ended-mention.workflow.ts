import { proxyActivities } from "@temporalio/workflow";
import type { Activities } from "~/activities/index.js";
import type { DecisionEvent } from "~/domain/pull-requests/pr-follow-up.js";

/** One GitHub read and one reply. A fault goes again a few times. */
const activities = proxyActivities<Activities>({
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 5, initialInterval: "5 seconds", backoffCoefficient: 2, maximumInterval: "1 minute" },
});

/**
 * docs/specs/pr-comments.md, DI-21.460. A mention of Factoree on a pull request that merged or closed.
 * The PR workflow of that pull request ended, so this short workflow answers it: one line and 😕, once,
 * for a human with write access. The reply marker keeps a second delivery from a second reply. The
 * worker registers every function this module exports as a workflow type, so it exports this one only.
 */
export const endedPullRequestMentionWorkflow = async (input: { tenantId: string; pullRequestId: string; event: DecisionEvent }): Promise<void> => {
  await activities.acknowledgeHumanDecision(input);
};
