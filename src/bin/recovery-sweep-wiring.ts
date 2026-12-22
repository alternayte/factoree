import type { HeldFailurePost } from "~/domain/runs/recovery-run.js";
import type { RecoverySweep } from "~/domain/runs/recovery-sweep.js";
import type { Logger } from "~/telemetry/logger.js";

export interface RecoverySweepPassInput {
  sweep: RecoverySweep;
  /** The failure post of a run, from its recorded facts. */
  describeRunFailure: (input: { tenantId: string; runId: string; message: string }) => Promise<string>;
  fail: (sessionId: string, message: string) => Promise<void>;
  offerDraft: (input: { tenantId: string; runId: string; sessionId: string }) => Promise<void>;
  logger: Logger;
}

/**
 * docs/specs/unattended-runs.md. One pass of the worker: it starts each recovery run whose time came,
 * and sends the failure post of a failed run whose recovery run cannot start, with the draft offer
 * after it. Two passes at the same time start each run once and send each post once.
 */
export const createRecoverySweepPass = (input: RecoverySweepPassInput) => async (): Promise<void> => {
  const post = async ({ tenantId, runId, linearAgentSessionId: sessionId, failureMessage: message }: HeldFailurePost): Promise<void> => {
    await input.fail(sessionId, await input.describeRunFailure({ tenantId, runId, message }));
    // The post went out, so a failed offer must not repeat it.
    await input.offerDraft({ tenantId, runId, sessionId }).catch((error: unknown) => {
      input.logger.warn("the draft offer after a held failure post was not sent", { tenant_id: tenantId, run_id: runId, error: String(error), step: "recovery" });
    });
  };
  try {
    await input.sweep.release();
    await input.sweep.postHeldFailures(post);
  } catch (error) {
    input.logger.error("the recovery sweep failed", { error: String(error), step: "recovery" });
  }
};
