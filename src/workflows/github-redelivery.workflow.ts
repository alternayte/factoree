import { proxyActivities } from "@temporalio/workflow";
import type { Activities } from "~/activities/index.js";

/**
 * docs/specs/webhook-recovery.md. One pass of the `github-redelivery` schedule. A fault ends the
 * pass: the next pass, 15 minutes later, reads from the same mark.
 */
const activities = proxyActivities<Activities>({
  startToCloseTimeout: "10 minutes",
  retry: { maximumAttempts: 2, initialInterval: "30 seconds" },
});

export const githubRedeliveryWorkflow = async (): Promise<void> => {
  await activities.redeliverGitHubWebhooks();
};
