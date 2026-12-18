import { ActivityFailure, ApplicationFailure, log, proxyActivities, sleep, workflowInfo } from "@temporalio/workflow";
import type { Activities, HeartbeatActivities } from "~/activities/index.js";
import { SANDBOX_SLOT_UNAVAILABLE_TYPE } from "../domain/runs/sandbox-slot-error.js";

/**
 * docs/specs/self-retro.md. The self retro is its own install-level workflow. An agent session is
 * expensive and not idempotent, so it runs once. A full sandbox provider is worth a wait.
 */
const sessions = proxyActivities<HeartbeatActivities>({
  startToCloseTimeout: "45 minutes",
  heartbeatTimeout: "2 minutes",
  retry: { maximumAttempts: 1 },
});

const record = proxyActivities<Activities>({
  startToCloseTimeout: "5 minutes",
  retry: { maximumAttempts: 5 },
});

const SLOT_POLL_MS = 60_000;
const SLOT_WAIT_MS = 2 * 60 * 60_000;

const isSlotUnavailable = (error: unknown): boolean => {
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    if (current instanceof ApplicationFailure && current.type === SANDBOX_SLOT_UNAVAILABLE_TYPE) return true;
  }
  return false;
};

const messageOf = (error: unknown): string => {
  const cause = error instanceof ActivityFailure && error.cause !== undefined ? error.cause : error;
  return cause instanceof Error ? cause.message : String(cause);
};

export interface SelfRetroWorkflowInput {
  trigger: "schedule" | "manual";
}

/**
 * docs/specs/self-retro.md. One self retro: one session over the shared runs and the source of the
 * running build, then the prediction check of each merged self pull request. It never steers a run.
 */
export const selfRetroWorkflow = async (input: SelfRetroWorkflowInput): Promise<void> => {
  const prepared = await record.prepareSelfRetro({ workflowId: workflowInfo().workflowId, trigger: input.trigger });
  if (prepared.kind === "skipped") {
    log.info("the self retro did not start", { reason: prepared.reason });
    return;
  }
  try {
    let waited = 0;
    let failure: string | null = null;
    for (;;) {
      try {
        failure = (await sessions.runSelfRetroSession({ selfRetroId: prepared.selfRetroId })).failure;
        break;
      } catch (error) {
        if (isSlotUnavailable(error) && waited < SLOT_WAIT_MS) {
          await sleep(SLOT_POLL_MS);
          waited += SLOT_POLL_MS;
          continue;
        }
        throw error;
      }
    }
    // The session records its own faults and returns, so the predictions are checked after a session
    // that found nothing too: they rest on runs, not on the session.
    await record.checkSelfRetroPredictions({ selfRetroId: prepared.selfRetroId });
    await record.finishSelfRetro({ selfRetroId: prepared.selfRetroId, status: failure === null ? "succeeded" : "failed", failureMessage: failure });
  } catch (error) {
    log.warn("the self retro failed", { self_retro_id: prepared.selfRetroId, error: messageOf(error) });
    await record.finishSelfRetro({ selfRetroId: prepared.selfRetroId, status: "failed", failureMessage: messageOf(error) });
  }
};
