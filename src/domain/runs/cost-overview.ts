import type { BackgroundSessionRole } from "./agent-session.js";
import { PRODUCT_ROLES, resolveRole, type ProductAgentSettings, type ProductRole } from "~/domain/products/agent-settings.js";
import {
  budgetSpent,
  budgetWarns,
  lastDayOf,
  spendEnforcementOf,
  utcMonthOf,
  type ProductSpendReader,
  type SpendEnforcement,
} from "./cost-limits.js";

/** The newest finished session of a runner and model, and the cost it recorded. */
export interface SessionCostSample {
  model: string | null;
  costUsd: number | null;
  at: Date;
}

/** One change of a cost limit, with who made it. */
export interface CostLimitChange {
  field: string;
  oldValue: number | null;
  newValue: number | null;
  /** The name of the user, or the API key, or null for a change of an older release. */
  changedBy: string | null;
  changedAt: Date;
}

/** What the product page reads about the cost limits besides the spend. */
export interface CostOverviewReader {
  /**
   * The newest finished run session of the product with this runner and model. With no model it is
   * the newest of the role, because the CLI chose the model.
   */
  newestFinishedSession(tenantId: string, productId: string, role: string, runner: string, model: string | null): Promise<SessionCostSample | null>;
  newestFinishedSetupSession(tenantId: string, productId: string, runner: string, model: string | null): Promise<SessionCostSample | null>;
  /** docs/specs/error-watch.md and docs/specs/qa-sweep.md. The newest ended session of a role that works in no run, with this runner and model. */
  newestBackgroundSession(tenantId: string, productId: string, role: BackgroundSessionRole, runner: string, model: string | null): Promise<SessionCostSample | null>;
  history(tenantId: string, productId: string, fields: readonly string[]): Promise<CostLimitChange[]>;
}

const BACKGROUND_ROLES: ReadonlySet<ProductRole> = new Set<BackgroundSessionRole>(["investigator", "mapper", "explorer", "refuter"]);
const isBackgroundRole = (role: ProductRole): role is BackgroundSessionRole => BACKGROUND_ROLES.has(role);

export const COST_LIMIT_FIELDS = ["maxRunCostUsd", "monthlyBudgetUsd"] as const;

export interface RoleCostView {
  role: ProductRole;
  runner: string;
  model: string | null;
  /**
   * Where the run cap holds for the role: inside a session or only between sessions. Null for the
   * roles that work in no run, whose cost counts in the monthly budget. Error watch has its own daily
   * cost cap (docs/specs/error-watch.md), and a QA sweep its own cap (docs/specs/qa-sweep.md).
   */
  enforcement: SpendEnforcement | null;
  /** True when the newest finished session of the role's runner and model recorded no cost. */
  costUnknown: boolean;
}

export interface CostOverview {
  maxRunCostUsd: number | null;
  monthlyBudgetUsd: number | null;
  monthStart: Date;
  monthEnd: Date;
  /** The last day of the month, `YYYY-MM-DD`, the day the month ends on. */
  monthLastDay: string;
  spentUsd: number;
  parts: { runs: number; setups: number; retros: number };
  /** True at 80% of the budget or more. */
  warning: boolean;
  /** True at the budget or more: new runs wait as WAITING_FOR_BUDGET. */
  spent: boolean;
  roles: RoleCostView[];
  history: CostLimitChange[];
}

/**
 * docs/specs/cost-limits.md. The cost limits of a product as its page shows them: the month's spend
 * against the budget, and per role where the cap holds and whether the runner reports a cost.
 */
export const buildCostOverview = async (
  product: ProductAgentSettings & { id: string; tenantId: string; maxRunCostUsd: number | null; monthlyBudgetUsd: number | null },
  spend: ProductSpendReader,
  reader: CostOverviewReader,
  now: Date,
): Promise<CostOverview> => {
  const window = utcMonthOf(now);
  const month = await spend.monthOf(product.id, window);
  const roles = await Promise.all(
    PRODUCT_ROLES.map(async (role): Promise<RoleCostView> => {
      const resolved = resolveRole(product, role);
      const sample =
        role === "setup"
          ? await reader.newestFinishedSetupSession(product.tenantId, product.id, resolved.runner, resolved.model)
          : isBackgroundRole(role)
            ? await reader.newestBackgroundSession(product.tenantId, product.id, role, resolved.runner, resolved.model)
            : await reader.newestFinishedSession(product.tenantId, product.id, role, resolved.runner, resolved.model);
      return {
        role,
        runner: resolved.runner,
        model: resolved.model,
        enforcement: role === "setup" || isBackgroundRole(role) ? null : spendEnforcementOf(resolved.runner),
        costUnknown: sample !== null && sample.costUsd === null,
      };
    }),
  );
  return {
    maxRunCostUsd: product.maxRunCostUsd,
    monthlyBudgetUsd: product.monthlyBudgetUsd,
    monthStart: window.start,
    monthEnd: window.end,
    monthLastDay: lastDayOf(window),
    spentUsd: month.spentUsd,
    parts: month.parts,
    warning: budgetWarns(product.monthlyBudgetUsd, month.spentUsd),
    spent: budgetSpent(product.monthlyBudgetUsd, month.spentUsd),
    roles,
    history: await reader.history(product.tenantId, product.id, COST_LIMIT_FIELDS),
  };
};
