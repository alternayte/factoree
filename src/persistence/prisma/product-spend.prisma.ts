import type { FactoreePrismaClient } from "./client.js";
import type { MonthWindow, ProductMonthSpend, ProductSpendReader } from "~/domain/runs/cost-limits.js";

/**
 * docs/specs/cost-limits.md. The spend of a product in one UTC calendar month: the agent sessions of
 * its runs, the setup sessions of its setup runs, and the sessions of its retros, test reviews, error
 * investigations and QA sweeps, each by the time its row was written. A session with no recorded cost counts as 0 (DI-21.292).
 */
export class PrismaProductSpend implements ProductSpendReader {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  async monthOf(productId: string, window: MonthWindow): Promise<ProductMonthSpend> {
    const product = await this.prisma.product.findUnique({ where: { id: productId }, select: { monthlyBudgetUsd: true } });
    const [row] = await this.prisma.$queryRaw<Array<{ runs: number; setups: number; retros: number }>>`
      SELECT
        (SELECT COALESCE(SUM(s."cost_usd"), 0) FROM "AgentSession" s JOIN "Run" r ON r."id" = s."run_id"
          WHERE r."productId" = ${productId} AND s."created_at" >= ${window.start} AND s."created_at" < ${window.end})::float8 AS "runs",
        (SELECT COALESCE(SUM((u."session_usage" ->> 'costUsd')::float8), 0) FROM "repository_setup" u
          WHERE u."product_id" = ${productId} AND u."created_at" >= ${window.start} AND u."created_at" < ${window.end}
            AND jsonb_typeof(u."session_usage" -> 'costUsd') = 'number')::float8 AS "setups",
        -- docs/specs/test-review.md, DI-21.553. A test review counts with the retros.
        -- docs/specs/error-watch.md, DI-21.607. An error investigation counts there too.
        ((SELECT COALESCE(SUM(t."cost_usd"), 0) FROM "retro_session" t
          WHERE t."product_id" = ${productId} AND t."created_at" >= ${window.start} AND t."created_at" < ${window.end})
        + (SELECT COALESCE(SUM(v."cost_usd"), 0) FROM "test_review" v
          WHERE v."product_id" = ${productId} AND v."started_at" >= ${window.start} AND v."started_at" < ${window.end})
        + (SELECT COALESCE(SUM(e."cost_usd"), 0) FROM "error_investigation" e
          WHERE e."product_id" = ${productId} AND e."started_at" >= ${window.start} AND e."started_at" < ${window.end})
        -- docs/specs/qa-sweep.md. So does each session of a QA sweep.
        + (SELECT COALESCE(SUM(q."cost_usd"), 0) FROM "qa_session" q
          WHERE q."product_id" = ${productId} AND q."started_at" >= ${window.start} AND q."started_at" < ${window.end}))::float8 AS "retros"`;
    const parts = { runs: row?.runs ?? 0, setups: row?.setups ?? 0, retros: row?.retros ?? 0 };
    return { budgetUsd: product?.monthlyBudgetUsd ?? null, spentUsd: parts.runs + parts.setups + parts.retros, parts };
  }
}
