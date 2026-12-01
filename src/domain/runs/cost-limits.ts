/**
 * docs/specs/cost-limits.md. The cost cap of one run and the budget of one UTC calendar month of a
 * product, in USD. Both are optional: a null cap or budget changes no behaviour.
 *
 * The workflow imports this file by a relative path, so it imports no SDK and no Node module.
 */

/**
 * The Temporal application failure type of an agent activity whose session its runner's spend
 * limit stopped. The run then ends COST_CAP_REACHED and spends no repair.
 */
export const COST_CAP_REACHED_TYPE = "CostCapReached";

/** The share of the monthly budget at which the product page and the Runs page warn. */
export const BUDGET_WARNING_SHARE = 0.8;

/** One UTC calendar month: `start` is its first instant, `end` the first instant of the next month. */
export interface MonthWindow {
  start: Date;
  end: Date;
}

/** The UTC calendar month that holds `now`. */
export const utcMonthOf = (now: Date): MonthWindow => ({
  start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
  end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
});

/** The last day of the month, as `YYYY-MM-DD`: the day the month ends on. */
export const lastDayOf = (window: MonthWindow): string => new Date(window.end.getTime() - 1).toISOString().slice(0, 10);

/** An amount in USD with two decimals, as every message and the page show it. */
export const formatUsd = (amount: number): string => amount.toFixed(2);

/** The elicitation of a run held for the budget, and the fixed answer to a reply while it waits. */
export const budgetHeldLine = (budgetUsd: number, window: MonthWindow): string =>
  `This product spent its monthly budget of ${formatUsd(budgetUsd)} USD. A workspace admin can raise it on the product page. ` +
  `Factoree starts this run when the budget is raised or when the month ends on ${lastDayOf(window)} UTC.`;

/** True when the product has a budget and its spend in the month reached it. */
export const budgetSpent = (budgetUsd: number | null, spentUsd: number): boolean => budgetUsd !== null && spentUsd >= budgetUsd;

/** True when the product page and the Runs page warn: the spend reached 80% of the budget. */
export const budgetWarns = (budgetUsd: number | null, spentUsd: number): boolean =>
  budgetUsd !== null && spentUsd >= budgetUsd * BUDGET_WARNING_SHARE;

/** True when the run has a cap and its spend reached it. */
export const capReached = (capUsd: number | null, spentUsd: number): boolean => capUsd !== null && spentUsd >= capUsd;

/**
 * Where a runner holds the cap. `in_session`: the runner takes a spend limit for one session, so
 * the cap holds inside a session too. `between_sessions`: Factoree checks the spend before each
 * session only, so one session can overshoot the cap.
 */
export type SpendEnforcement = "in_session" | "between_sessions";

/**
 * The runners with a per-session spend flag. Claude Code takes `--max-budget-usd`. The help of the
 * pinned opencode 1.19.5 (`opencode run --help`) names no spend flag, and a step limit is not a
 * spend limit (DI-21.301). A new runner, a cloud runner included, joins this set only when its CLI
 * takes a spend limit.
 */
const IN_SESSION_RUNNERS: ReadonlySet<string> = new Set(["claude"]);

export const spendEnforcementOf = (runner: string): SpendEnforcement => (IN_SESSION_RUNNERS.has(runner) ? "in_session" : "between_sessions");

/** What a runner with a spend flag may still spend in one session: the cap minus the run's spend. */
export const remainingCapUsd = (capUsd: number, spentUsd: number): number => capUsd - spentUsd;

/**
 * The `--max-budget-usd` value of a session: the remainder in whole cents, rounded down so the
 * session never gets more than the cap allows, and at least one cent, because the CLI needs a
 * positive amount. A remainder under one cent ends the session after its first model call
 * (DI-21.302).
 */
export const spendFlagValue = (remainingUsd: number): string => (Math.max(1, Math.floor(remainingUsd * 100 + 1e-9)) / 100).toFixed(2);

/** The spend and the budget of one product in one month. */
export interface ProductMonthSpend {
  budgetUsd: number | null;
  spentUsd: number;
  /** The spend of the runs, the setup runs and the retros of the product. They add up to `spentUsd`. */
  parts: { runs: number; setups: number; retros: number };
}

/**
 * The spend of a product in one UTC calendar month: every agent session that records a cost in it,
 * from its runs, its setup runs and its retros. A session with no recorded cost counts as 0.
 */
export interface ProductSpendReader {
  monthOf(productId: string, window: MonthWindow): Promise<ProductMonthSpend>;
}

/** The cost cap of a run and what its recorded sessions spent. */
export interface RunCost {
  capUsd: number | null;
  spentUsd: number;
}

/** The failure message of a run that the cost cap ended. It names the spend, the cap and the stage. */
export const costCapMessage = (input: {
  spentUsd: number;
  capUsd: number;
  stage: string;
  /** The role as a message names it, such as "Implementer". */
  role: string;
  /** True when the runner's own spend limit stopped the session, false for the check before a session. */
  inSession: boolean;
  hasPatch: boolean;
}): string =>
  (input.inSession
    ? `The ${input.role} session reached what was left of the cost cap, so its runner stopped it. The run spent ${formatUsd(input.spentUsd)} USD of its cost cap of ${formatUsd(input.capUsd)} USD in the ${input.stage} stage, so Factoree ended the Run.`
    : `The run spent ${formatUsd(input.spentUsd)} USD of its cost cap of ${formatUsd(input.capUsd)} USD in the ${input.stage} stage, so Factoree started no ${input.role} session and ended the Run.`) +
  (input.hasPatch
    ? " Factoree published nothing. The last patch is kept, so you can publish it as a draft."
    : " Factoree published nothing. The run stopped before a check sprite received a patch, so it has no patch to publish as a draft.");
