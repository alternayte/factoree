-- docs/specs/cost-limits.md. A product holds an optional cost cap per run and an optional budget per
-- UTC calendar month, and each policy change names who made it. Every column is nullable, so the
-- change only expands the schema and an upgrade changes no behaviour.
-- AlterTable
ALTER TABLE "Product" ADD COLUMN "max_run_cost_usd" DOUBLE PRECISION,
ADD COLUMN "monthly_budget_usd" DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "ProductPolicyChange" ADD COLUMN "changed_by" TEXT;
