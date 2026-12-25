import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ProductRegistry } from "~/domain/products/product-registry.js";
import type { TenantRegistry } from "~/domain/products/tenant-registry.js";
import { budgetWarns, utcMonthOf, type ProductSpendReader } from "~/domain/runs/cost-limits.js";
import { buildCostOverview, type CostOverviewReader } from "~/domain/runs/cost-overview.js";
import { PRODUCT_ROLES } from "~/domain/products/agent-settings.js";
import { errorSchema, schemaOf, SESSION_SECURITY, useSchemasAsDocumentation } from "../openapi.js";

const workspaceQuery = z.object({ linearWorkspaceId: z.string().min(1) });

const partsSchema = z.object({ runs: z.number(), setups: z.number(), retros: z.number() });

export const costOverviewSchema = z.object({
  maxRunCostUsd: z.number().nullable(),
  monthlyBudgetUsd: z.number().nullable(),
  monthStart: z.string(),
  monthEnd: z.string(),
  /** The last day of the UTC month, `YYYY-MM-DD`. */
  monthLastDay: z.string(),
  /** Every agent session of the product that records a cost in the month: runs, setup runs and retros. */
  spentUsd: z.number(),
  parts: partsSchema,
  /** At 80% of the monthly budget or more. */
  warning: z.boolean(),
  /** At the monthly budget or more: new runs wait as WAITING_FOR_BUDGET. */
  spent: z.boolean(),
  roles: z.array(
    z.object({
      role: z.enum(PRODUCT_ROLES),
      runner: z.string(),
      model: z.string().nullable(),
      /** Null for setup, which has no cost cap per run. */
      enforcement: z.enum(["in_session", "between_sessions"]).nullable(),
      /** The newest finished session of this runner and model recorded no cost. */
      costUnknown: z.boolean(),
    }),
  ),
  history: z.array(
    z.object({
      field: z.string(),
      oldValue: z.number().nullable(),
      newValue: z.number().nullable(),
      changedBy: z.string().nullable(),
      changedAt: z.string(),
    }),
  ),
});

export const budgetWarningSchema = z.object({
  productId: z.string(),
  productName: z.string(),
  spentUsd: z.number(),
  monthlyBudgetUsd: z.number(),
  /** At the budget or more: new runs of the product wait. */
  spent: z.boolean(),
  monthLastDay: z.string(),
});

export interface CostLimitRouteDependencies {
  products: ProductRegistry;
  tenants: TenantRegistry;
  spend: ProductSpendReader;
  overview: CostOverviewReader;
  now?: () => Date;
}

/**
 * docs/specs/cost-limits.md. The product page reads the month's spend, where the cap holds per role,
 * and the history of the limits. The Runs page reads the products at 80% of their budget or more.
 */
export const registerCostLimitRoutes = (app: FastifyInstance, dependencies: CostLimitRouteDependencies): void => {
  useSchemasAsDocumentation(app);
  const now = (): Date => dependencies.now?.() ?? new Date();

  app.get<{ Params: { id: string } }>(
    "/admin/products/:id/cost",
    {
      schema: {
        tags: ["products"],
        operationId: "getProductCost",
        summary: "Read the product spend",
        description: "Answers the spend of the current UTC month and the history of the limits.",
        security: SESSION_SECURITY,
        params: schemaOf(z.object({ id: z.string() })),
        querystring: schemaOf(workspaceQuery),
        response: { 200: schemaOf(costOverviewSchema), 400: errorSchema, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const query = workspaceQuery.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      const tenant = await dependencies.tenants.findByWorkspace(query.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const product = await dependencies.products.findById(tenant.id, request.params.id);
      if (!product) return reply.code(404).send({ error: "product not found" });
      const overview = await buildCostOverview(product, dependencies.spend, dependencies.overview, now());
      return {
        ...overview,
        monthStart: overview.monthStart.toISOString(),
        monthEnd: overview.monthEnd.toISOString(),
        history: overview.history.map((change) => ({ ...change, changedAt: change.changedAt.toISOString() })),
      };
    },
  );

  app.get(
    "/admin/budget-warnings",
    {
      schema: {
        tags: ["products"],
        operationId: "listBudgetWarnings",
        summary: "List the products near their budget",
        description: "Lists each product that spent at least 80% of its monthly budget.",
        security: SESSION_SECURITY,
        querystring: schemaOf(workspaceQuery),
        response: { 200: schemaOf(z.array(budgetWarningSchema)), 400: errorSchema, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const query = workspaceQuery.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      const tenant = await dependencies.tenants.findByWorkspace(query.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const window = utcMonthOf(now());
      const warnings: Array<z.infer<typeof budgetWarningSchema>> = [];
      for (const product of await dependencies.products.list(tenant.id)) {
        const budget = product.monthlyBudgetUsd;
        if (budget === null) continue;
        const { spentUsd } = await dependencies.spend.monthOf(product.id, window);
        if (!budgetWarns(budget, spentUsd)) continue;
        warnings.push({
          productId: product.id,
          productName: product.name,
          spentUsd,
          monthlyBudgetUsd: budget,
          spent: spentUsd >= budget,
          monthLastDay: new Date(window.end.getTime() - 1).toISOString().slice(0, 10),
        });
      }
      return warnings;
    },
  );
};
