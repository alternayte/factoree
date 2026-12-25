import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { getProductCostOptions, listBudgetWarningsOptions } from "@/api/@tanstack/react-query.gen";
import type { GetProductCostResponse } from "@/api/types.gen";
import { Field, Input } from "@/components/form";
import { Alert, Badge, ErrorAlert, Section, SkeletonRows } from "@/components/layout";
import { formatDate } from "@/lib/utils";
import { formatUsd } from "@/features/runs/run-format";
import type { ProductForm } from "./product-form";
import { PreviewTitle } from "@/components/preview-badge";

/**
 * docs/specs/cost-limits.md. The cost cap of one run and the budget of one UTC calendar month of a
 * product, the month's spend, and per role whether the cap holds inside a session.
 */

type Cost = GetProductCostResponse;

const ROLE_LABEL: Record<Cost["roles"][number]["role"], string> = {
  refiner: "Refiner",
  implementer: "Implementer",
  validator: "Validator",
  reviewer: "Reviewer",
  setup: "Setup",
  investigator: "Investigator",
  mapper: "Mapper",
  explorer: "Explorer",
  refuter: "Refuter",
};

const RUNNER_LABEL: Record<string, string> = { opencode: "opencode", claude: "Claude Code" };

const FIELD_LABEL: Record<string, string> = { maxRunCostUsd: "Cost cap per run", monthlyBudgetUsd: "Monthly budget" };

/** The banner at 80% of the monthly budget or more. At the budget, new runs wait. */
export function BudgetBanner({
  spentUsd,
  budgetUsd,
  spent,
  monthLastDay,
  product,
  className,
}: {
  spentUsd: number;
  budgetUsd: number;
  spent: boolean;
  monthLastDay: string;
  /** The product a Runs page banner names, with its page. */
  product?: { id: string; name: string; workspaceId: string };
  className?: string;
}) {
  const share = Math.floor((spentUsd / budgetUsd) * 100);
  const name = product ? (
    <Link to="/products/$productId" params={{ productId: product.id }} search={{ ws: product.workspaceId }} className="link">
      {product.name}
    </Link>
  ) : (
    "This product"
  );
  return (
    <Alert
      tone={spent ? "danger" : "warning"}
      className={className}
      title={spent ? "The monthly budget is spent" : `${share}% of the monthly budget is spent`}
    >
      <p>
        {name} spent {formatUsd(spentUsd)} of its monthly budget of {formatUsd(budgetUsd)} this month.{" "}
        {spent
          ? `New runs wait until an admin raises the budget or the month ends on ${monthLastDay} UTC. Open runs finish.`
          : `At the budget, new runs wait until the budget is raised or the month ends on ${monthLastDay} UTC.`}
      </p>
    </Alert>
  );
}

/** The Runs page banners: one per product at 80% of its budget or more. */
export function BudgetWarnings({ linearWorkspaceId }: { linearWorkspaceId: string }) {
  const warnings = useQuery({
    ...listBudgetWarningsOptions({ query: { linearWorkspaceId } }),
    enabled: Boolean(linearWorkspaceId),
    refetchInterval: 60_000,
  });
  if (!warnings.data || warnings.data.length === 0) return null;
  return (
    <div className="mb-5 flex flex-col gap-3">
      {warnings.data.map((warning) => (
        <BudgetBanner
          key={warning.productId}
          spentUsd={warning.spentUsd}
          budgetUsd={warning.monthlyBudgetUsd}
          spent={warning.spent}
          monthLastDay={warning.monthLastDay}
          product={{ id: warning.productId, name: warning.productName, workspaceId: linearWorkspaceId }}
        />
      ))}
    </div>
  );
}

/** The product page banner, from the saved budget. */
export function ProductBudgetBanner({ productId, linearWorkspaceId }: { productId: string; linearWorkspaceId: string }) {
  const cost = useQuery({ ...getProductCostOptions({ path: { id: productId }, query: { linearWorkspaceId } }), refetchInterval: 60_000 });
  const data = cost.data;
  if (!data || !data.warning || data.monthlyBudgetUsd === null) return null;
  return (
    <BudgetBanner
      spentUsd={data.spentUsd}
      budgetUsd={data.monthlyBudgetUsd}
      spent={data.spent}
      monthLastDay={data.monthLastDay}
      className="mb-4"
    />
  );
}

const limitText = (value: number | null, none: string) => (value === null ? none : formatUsd(value));

/** The cost limits inside the product form, with the month's spend and where the cap holds per role. */
export function CostLimitsSection({
  productId,
  linearWorkspaceId,
  form,
  set,
  disabled,
}: {
  productId: string;
  linearWorkspaceId: string;
  form: ProductForm;
  set: <K extends keyof ProductForm>(k: K, value: ProductForm[K]) => void;
  disabled: boolean;
}) {
  const cost = useQuery(getProductCostOptions({ path: { id: productId }, query: { linearWorkspaceId } }));
  const data = cost.data;
  const unknown = data?.roles.filter((role) => role.costUnknown) ?? [];
  return (
    <Section
      title={<PreviewTitle features={["cost-limits"]}>Cost limits</PreviewTitle>}
      description="Factoree checks the run's spend before each agent session and ends the run at the cap. At the monthly budget, new runs wait and open runs finish. The month is the calendar month in UTC."
    >
      <div className="flex flex-col gap-5">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3.5 sm:grid-cols-2">
          <Field label="Cost cap per run (USD)" hint="Empty for no cost cap. A follow-up run has its own cap.">
            {(props) => (
              <Input
                {...props}
                type="number"
                min={0.01}
                step={0.01}
                inputMode="decimal"
                placeholder="No cost cap"
                disabled={disabled}
                value={form.maxRunCostUsd}
                onChange={(e) => set("maxRunCostUsd", e.target.value)}
              />
            )}
          </Field>
          <Field label="Monthly budget (USD)" hint="Empty for no monthly budget. Runs, setup runs, retros, test reviews, error investigations and QA sweeps count.">
            {(props) => (
              <Input
                {...props}
                type="number"
                min={0.01}
                step={0.01}
                inputMode="decimal"
                placeholder="No monthly budget"
                disabled={disabled}
                value={form.monthlyBudgetUsd}
                onChange={(e) => set("monthlyBudgetUsd", e.target.value)}
              />
            )}
          </Field>
        </div>

        {cost.isPending ? <SkeletonRows rows={2} label="Loading the spend" /> : null}
        <ErrorAlert error={cost.error} title="The spend did not load" />
        {data ? (
          <>
            <div className="flex flex-col gap-1 text-sm">
              <p className="text-ink">
                {limitText(data.maxRunCostUsd, "No cost cap")} per run ·{" "}
                {data.monthlyBudgetUsd === null
                  ? `No monthly budget · ${formatUsd(data.spentUsd)} spent this month`
                  : `${formatUsd(data.spentUsd)} of ${formatUsd(data.monthlyBudgetUsd)} spent this month`}
              </p>
              <p className="text-mute">
                Runs {formatUsd(data.parts.runs)} · setup runs {formatUsd(data.parts.setups)} · retros {formatUsd(data.parts.retros)}. The month
                ends on {data.monthLastDay} UTC. Sandbox cost is not counted.
              </p>
            </div>

            {unknown.length > 0 ? (
              <Alert tone="warning" title="The cost of some sessions is unknown">
                <p>
                  The newest session of {unknown.map((role) => `${ROLE_LABEL[role.role]} (${RUNNER_LABEL[role.runner] ?? role.runner}${role.model ? `, ${role.model}` : ""})`).join(", ")}{" "}
                  recorded no cost. Factoree counts such a session as 0, so the cap and the budget do not see what it spends.
                </p>
              </Alert>
            ) : null}

            <div className="overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th>Role</th>
                    <th>Runner</th>
                    <th>Run cost cap</th>
                  </tr>
                </thead>
                <tbody>
                  {data.roles.map((role) => (
                    <tr key={role.role}>
                      <td className="text-ink">{ROLE_LABEL[role.role]}</td>
                      <td className="t-value">
                        <span className="block text-ink">{RUNNER_LABEL[role.runner] ?? role.runner}</span>
                        {role.model ? <span className="block text-mute">{role.model}</span> : null}
                      </td>
                      <td>
                        <span className="flex flex-wrap items-center gap-1.5">
                          {role.enforcement === "in_session" ? (
                            <Badge tone="success">enforced in session</Badge>
                          ) : role.enforcement === "between_sessions" ? (
                            <Badge tone="warning">checked between sessions</Badge>
                          ) : (
                            <Badge>no cap per setup run</Badge>
                          )}
                          {role.costUnknown ? <Badge tone="danger">cost unknown</Badge> : null}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-mute">
              Claude Code takes what is left of the cap with --max-budget-usd, so the cap holds inside a session. opencode has no
              spend limit: Factoree checks between sessions, and one session can spend past the cap.
            </p>

            {data.history.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <p className="t-label text-mute">Changes</p>
                <ul className="flex flex-col gap-1 text-sm">
                  {data.history.map((change) => (
                    <li key={`${change.field}-${change.changedAt}`} className="text-body">
                      <span className="text-mute">{formatDate(change.changedAt)}</span> · {FIELD_LABEL[change.field] ?? change.field}{" "}
                      {limitText(change.oldValue, "none")} → {limitText(change.newValue, "none")}
                      {change.changedBy ? <span className="text-mute"> · {change.changedBy}</span> : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </Section>
  );
}
