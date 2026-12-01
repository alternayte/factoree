import type { Logger } from "~/telemetry/logger.js";
import type { AgentRunWorkflowInput } from "~/workflows/agent-run.workflow.js";
import type { CreateWaitingRunInput, WaitingRun, WaitingRunStore } from "./blocker-wait.js";
import { budgetHeldLine, budgetSpent, utcMonthOf, type ProductMonthSpend, type ProductSpendReader } from "./cost-limits.js";

export interface MonthlyBudgetDependencies {
  spend: ProductSpendReader;
  store: Pick<WaitingRunStore, "createWaiting" | "listBudgetHeld" | "holdForBudget">;
  /** The idempotent start of the blocked-by wait: "already_started" when the workflow id exists. */
  start: (workflowId: string, input: AgentRunWorkflowInput) => Promise<"started" | "already_started">;
  post: (tenantId: string, sessionId: string, kind: "elicitation" | "response", body: string) => Promise<void>;
  logger: Logger;
  now?: () => Date;
}

/**
 * docs/specs/cost-limits.md. The monthly budget of a product. While the product's spend in the
 * current UTC calendar month is at or over its budget, each new agent run waits as a
 * WAITING_FOR_BUDGET row with no workflow. The sweep starts the held runs, oldest first, once the
 * spend is under the budget: after a raise, or when the month turns. Open runs finish.
 */
export class MonthlyBudget {
  constructor(private readonly dependencies: MonthlyBudgetDependencies) {}

  private now(): Date {
    return this.dependencies.now?.() ?? new Date();
  }

  /** The budget and the spend of the product in the current month. */
  current(productId: string): Promise<ProductMonthSpend> {
    return this.dependencies.spend.monthOf(productId, utcMonthOf(this.now()));
  }

  async isSpent(productId: string): Promise<boolean> {
    const { budgetUsd, spentUsd } = await this.current(productId);
    return budgetSpent(budgetUsd, spentUsd);
  }

  /** The held line of the product while its budget is spent, else null. */
  async heldLineOf(productId: string): Promise<string | null> {
    const { budgetUsd, spentUsd } = await this.current(productId);
    return budgetUsd !== null && budgetSpent(budgetUsd, spentUsd) ? budgetHeldLine(budgetUsd, utcMonthOf(this.now())) : null;
  }

  /**
   * At delegation, after the blocked-by check and drain mode. While the budget is spent it writes the
   * held row and posts the held line once, and answers true. Else it answers false and the caller
   * starts the run.
   */
  async hold(input: Omit<CreateWaitingRunInput, "blockers" | "status">): Promise<boolean> {
    const line = await this.heldLineOf(input.productId);
    if (line === null) return false;
    const { runId, created } = await this.dependencies.store.createWaiting({ ...input, blockers: null, status: "WAITING_FOR_BUDGET" });
    if (!created) return true;
    this.dependencies.logger.info("run held for the monthly budget", { tenant_id: input.tenantId, product_id: input.productId, run_id: runId, step: "budget" });
    await this.post(input.tenantId, input.linearAgentSessionId, line);
    return true;
  }

  /**
   * A run that left the blocker wait or the drain wait while its product's budget is spent waits for
   * the budget instead. It answers false when another sweep, a stop or the start took the run.
   */
  async holdReleasedRun(run: WaitingRun): Promise<boolean> {
    if (run.status === "WAITING_FOR_BUDGET") return true;
    if (!(await this.dependencies.store.holdForBudget(run.id, run.status))) return false;
    this.dependencies.logger.info("run held for the monthly budget", { tenant_id: run.tenantId, product_id: run.productId, run_id: run.id, step: "budget" });
    const line = await this.heldLineOf(run.productId);
    if (line !== null) await this.post(run.tenantId, run.linearAgentSessionId, line);
    return true;
  }

  /**
   * Starts every run held for the budget whose product's spend is now under the budget, oldest
   * first. Each start is idempotent. The caller runs it only while drain mode is off.
   */
  async release(): Promise<number> {
    const spent = new Map<string, boolean>();
    let started = 0;
    for (const run of await this.dependencies.store.listBudgetHeld()) {
      const log = { tenant_id: run.tenantId, product_id: run.productId, run_id: run.id, step: "budget" };
      try {
        let held = spent.get(run.productId);
        if (held === undefined) {
          held = await this.isSpent(run.productId);
          spent.set(run.productId, held);
        }
        if (held) continue;
        const outcome = await this.dependencies.start(run.temporalWorkflowId, run.startInput);
        if (outcome === "started") started += 1;
        this.dependencies.logger.info(outcome === "started" ? "run started; the monthly budget allows it" : "budget-held run already started", log);
      } catch (error) {
        this.dependencies.logger.warn("a budget-held run did not start; the next sweep tries again", { ...log, error: String(error) });
      }
    }
    return started;
  }

  /** A Linear fault never undoes the row the post describes, so it is logged. */
  private async post(tenantId: string, sessionId: string, body: string): Promise<void> {
    try {
      await this.dependencies.post(tenantId, sessionId, "elicitation", body);
    } catch (error) {
      this.dependencies.logger.warn("the budget line was not posted", { tenant_id: tenantId, session_id: sessionId, step: "budget", error: String(error) });
    }
  }
}
