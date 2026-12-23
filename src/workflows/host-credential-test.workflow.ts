import { proxyActivities } from "@temporalio/workflow";
import type { Activities } from "~/activities/index.js";

/** docs/specs/host-credential-health.md. One pass of the `host-credential-test` schedule. */
const activities = proxyActivities<Activities>({
  startToCloseTimeout: "30 minutes",
  retry: { maximumAttempts: 2, initialInterval: "1 minute" },
});

export const hostCredentialTestWorkflow = async (): Promise<void> => {
  await activities.testHostCredentials();
};
