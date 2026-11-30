import type { Logger } from "~/telemetry/logger.js";

/** The open pull requests whose PR workflow got no wake-up yet. */
export interface RereadWakeStore {
  listUnwoken(limit: number): Promise<Array<{ id: string; workflowId: string }>>;
  markWoken(id: string, at: Date): Promise<void>;
}

/** The most wake-ups one pass sends. */
export const MAX_WAKES_PER_PASS = 100;

/**
 * docs/specs/webhook-recovery.md, DI-21.267. A PR workflow from before `pr-reread` waits for an
 * event with no timer. One `rereadWake` signal per open pull request makes its loop pass the patch,
 * which arms the 6-hour re-read. The row records the wake-up, so each workflow gets one. A workflow
 * that already re-reads ignores the signal, and a workflow that no longer runs needs none, so both
 * are marked too. Any other failure leaves the row for the next pass.
 */
export const wakeOpenPullRequestWorkflows = async (dependencies: {
  store: RereadWakeStore;
  /** Signals the workflow. Answers "gone" when no such workflow runs. */
  signal: (workflowId: string) => Promise<"woken" | "gone">;
  logger: Logger;
  now?: () => Date;
}): Promise<{ woken: number; gone: number; failed: number }> => {
  const result = { woken: 0, gone: 0, failed: 0 };
  for (const pullRequest of await dependencies.store.listUnwoken(MAX_WAKES_PER_PASS)) {
    let outcome: "woken" | "gone";
    try {
      outcome = await dependencies.signal(pullRequest.workflowId);
    } catch (error) {
      result.failed += 1;
      dependencies.logger.warn("the PR workflow was not woken for its re-read", { step: "pr_reread_wake", workflow_id: pullRequest.workflowId, error: String(error) });
      continue;
    }
    result[outcome] += 1;
    await dependencies.store.markWoken(pullRequest.id, dependencies.now?.() ?? new Date());
  }
  if (result.woken + result.gone + result.failed > 0) dependencies.logger.info("PR workflows woken for their re-read", { step: "pr_reread_wake", ...result });
  return result;
};
