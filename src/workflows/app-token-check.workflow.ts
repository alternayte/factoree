import { proxyActivities } from "@temporalio/workflow";
import type { Activities } from "~/activities/index.js";

/** Issue #273. One pass of the `app-token-check` schedule. The next pass repeats a failed one. */
const activities = proxyActivities<Activities>({
  startToCloseTimeout: "5 minutes",
  retry: { maximumAttempts: 1 },
});

export const appTokenCheckWorkflow = async (): Promise<void> => {
  await activities.checkAppTokens();
};
