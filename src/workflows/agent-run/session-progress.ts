import { sleep } from "@temporalio/workflow";
import { activities } from "./activities.js";
import { notify } from "./failures.js";
import type { AgentActivityOwner, Run } from "./run.js";

/** Issue 242. Linear marks an agent session stale after about 30 minutes with no activity. */
const SESSION_PROGRESS_INTERVAL_MS = 15 * 60_000;

/** Issue 242, DI-21.571. Posts what a long session does, until the scope of the caller is cancelled. */
export const postSessionProgress = async (run: Run, role: AgentActivityOwner["role"]): Promise<never> => {
  const startedAt = Date.now();
  for (;;) {
    await sleep(SESSION_PROGRESS_INTERVAL_MS);
    await notify(() =>
      activities.postSessionProgress({
        tenantId: run.input.tenantId,
        runId: run.id,
        sessionId: run.input.agentSessionId,
        role,
        minutes: Math.round((Date.now() - startedAt) / 60_000),
      }),
    );
  }
};
