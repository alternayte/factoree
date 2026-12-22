import type { Logger } from "~/telemetry/logger.js";
import type { AgentRunWorkflowInput } from "~/workflows/agent-run.workflow.js";
import type { DrainMode } from "./drain-mode.js";
import type { MonthlyBudget } from "./monthly-budget.js";
import type { HeldFailurePost, RecoveryRunStore } from "./recovery-run.js";

export interface RecoverySweepDependencies {
  store: Pick<RecoveryRunStore, "listDue" | "listHeldFailurePosts" | "sendHeldFailurePost">;
  /** The idempotent start of the blocked-by wait: "already_started" when the workflow id exists. */
  start: (workflowId: string, input: AgentRunWorkflowInput) => Promise<"started" | "already_started">;
  drain: Pick<DrainMode, "isOn" | "holdReleasedBlockedRun">;
  budget: Pick<MonthlyBudget, "isSpent" | "holdReleasedRun">;
  logger: Logger;
  now?: () => Date;
}

/**
 * docs/specs/unattended-runs.md. Starts each recovery run whose time came. The rows hold the wait, so
 * a worker restart loses none. Drain mode and the monthly budget hold a recovery run as each new run.
 */
export class RecoverySweep {
  constructor(private readonly dependencies: RecoverySweepDependencies) {}

  /** Releases every due recovery run, or only the named one. Each start is idempotent. */
  async release(runId?: string): Promise<number> {
    let started = 0;
    for (const run of await this.dependencies.store.listDue(this.dependencies.now?.() ?? new Date(), runId)) {
      const log = { tenant_id: run.tenantId, product_id: run.productId, run_id: run.id, step: "recovery" };
      try {
        if (await this.dependencies.drain.isOn()) {
          await this.dependencies.drain.holdReleasedBlockedRun(run);
          continue;
        }
        if (await this.dependencies.budget.isSpent(run.productId)) {
          await this.dependencies.budget.holdReleasedRun(run);
          continue;
        }
        const outcome = await this.dependencies.start(run.temporalWorkflowId, run.startInput);
        if (outcome === "started") started += 1;
        this.dependencies.logger.info(outcome === "started" ? "recovery run started" : "recovery run already started", log);
      } catch (error) {
        this.dependencies.logger.warn("a recovery run did not start; the next sweep tries again", { ...log, error: String(error) });
      }
    }
    return started;
  }

  /**
   * DI-21.513. Sends the failure post that a recovery run held back, once that run cannot start: a
   * stop cancelled it, or the monthly budget holds it. The mark follows the post, so a crash between
   * the two repeats the post and never loses it.
   */
  async postHeldFailures(post: (held: HeldFailurePost) => Promise<void>): Promise<void> {
    for (const held of await this.dependencies.store.listHeldFailurePosts()) {
      const log = { tenant_id: held.tenantId, run_id: held.runId, step: "recovery" };
      try {
        const sent = await this.dependencies.store.sendHeldFailurePost(held.runId, () => post(held));
        if (sent) this.dependencies.logger.info("the held failure post was sent", log);
      } catch (error) {
        this.dependencies.logger.warn("the held failure post was not sent; the next sweep tries again", { ...log, error: String(error) });
      }
    }
  }
}
