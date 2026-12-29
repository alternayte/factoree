import { isCancellation, log, patched, proxyActivities } from "@temporalio/workflow";
import type { Activities } from "~/activities/index.js";
import type { StateCheckIntent } from "~/activities/pull-request.activities.js";
import { L4_GATE_PATCH, OUTSIDE_FAILURE_STATE_PATCH, STATE_CHECK_PATCH } from "./pr-workflow-patches.js";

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

/** DI-21.520. What a state check shows at rest, and the hold of the L4 merge it names. A continue-as-new carries it. */
export interface ShownState {
  resting: StateCheckIntent | null;
  hold: string | null;
  /** DI-21.723. A run answered a failed check of this head as an outside failure. */
  outsideFailure?: boolean;
}

/**
 * docs/specs/unattended-runs.md, DI-21.520. Follows the states the PR workflow shows, and writes the
 * resting one again when the hold of the L4 merge changed. A follow-up run, a settle and a held run
 * show their own state, and the state that ends them names the hold.
 */
export const holdWriter = (write: (intent: StateCheckIntent) => Promise<void>, shown: ShownState) => {
  let hold = shown.hold;
  return {
    /** It adds no promise of its own, so an old history replays with the same turns. */
    show: (intent: StateCheckIntent): Promise<void> => {
      if (intent.kind === "waiting" || intent.kind === "handover" || intent.kind === "run_ended") shown.resting = intent;
      // A run that pushed the new head shows on it, and the activity compares the heads.
      else if (intent.kind === "new_head" && shown.resting?.kind !== "run_ended") shown.resting = null;
      if (intent.kind === "new_head") shown.outsideFailure = false;
      else if (intent.kind === "run_ended" && intent.result?.noCommit === "outside_failure") shown.outsideFailure = true;
      return write(intent);
    },
    steered: (next: string | null): void => {
      hold = next;
    },
    holdChanged: (): boolean => hold !== shown.hold,
    /** DI-21.723. A check passed on a head with an outside failure, so what the state check says may be over. */
    checkPassed: async (): Promise<void> => {
      if (shown.outsideFailure === true && patched(OUTSIDE_FAILURE_STATE_PATCH)) await write(shown.resting ?? { kind: "waiting" });
    },
    refresh: async (): Promise<void> => {
      if (!patched(L4_GATE_PATCH)) return;
      shown.hold = hold;
      await write({ kind: "hold_changed", shown: shown.resting });
    },
  };
};
