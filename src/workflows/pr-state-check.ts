import { isCancellation, log, patched, proxyActivities } from "@temporalio/workflow";
import type { Activities } from "~/activities/index.js";
import type { StateCheckIntent } from "~/activities/pull-request.activities.js";
import { STATE_CHECK_PATCH } from "./pr-workflow-patches.js";

/** DI-21.404. A state check write goes again a few times. A failure after that costs only the state. */
const stateCheckActivities = proxyActivities<Activities>({
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 6, initialInterval: "2 seconds", backoffCoefficient: 2, maximumInterval: "30 seconds" },
});

/**
 * docs/specs/pr-live-state.md, DI-21.404. Shows one state on the `Factoree` check run of one pull
 * request, behind the patch `pr-state-check`. The state is information: a failure costs only the
 * state, and the PR workflow goes on.
 */
export const stateCheckWriter =
  (tenantId: string, pullRequestId: string) =>
  async (intent: StateCheckIntent): Promise<void> => {
    if (!patched(STATE_CHECK_PATCH)) return;
    try {
      await stateCheckActivities.writeStateCheck({ tenantId, pullRequestId, intent });
    } catch (error) {
      if (isCancellation(error)) throw error;
      log.warn("the state check was not written", { intent: intent.kind, error: String(error) });
    }
  };
