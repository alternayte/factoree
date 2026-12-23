-- docs/specs/error-watch.md. Error sources, production errors with their hourly counts, investigations, the
-- investigator role and the caps of the product.
-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "effort_investigator" TEXT,
ADD COLUMN     "error_daily_cost_cap_usd" DOUBLE PRECISION NOT NULL DEFAULT 10,
ADD COLUMN     "error_daily_issue_cap" INTEGER NOT NULL DEFAULT 5,
ADD COLUMN     "error_min_events" INTEGER NOT NULL DEFAULT 10,
ADD COLUMN     "model_investigator" TEXT,
ADD COLUMN     "runner_investigator" TEXT;

-- AlterTable
ALTER TABLE "session_pulse" ADD COLUMN     "investigation_id" TEXT;

-- CreateTable
CREATE TABLE "error_source" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "settings" JSONB NOT NULL,
    "secrets" JSONB NOT NULL,
    "environments" TEXT[] DEFAULT ARRAY['production']::TEXT[],
    "service_rules" JSONB NOT NULL DEFAULT '[]',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "connected_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_position" TIMESTAMP(3),
    "last_check_at" TIMESTAMP(3),
    "last_error" TEXT,
    "alert_token_sha256" TEXT,
    "alert_check_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "error_source_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "production_error" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "source_id" TEXT,
    "tool" TEXT NOT NULL,
    "tool_error_id" TEXT NOT NULL,
    "service" TEXT,
    "error_class" TEXT NOT NULL,
    "message" TEXT,
    "url" TEXT,
    "first_seen_at" TIMESTAMP(3) NOT NULL,
    "last_seen_at" TIMESTAMP(3) NOT NULL,
    "users" INTEGER NOT NULL DEFAULT 0,
    "events" INTEGER NOT NULL DEFAULT 0,
    "existed_before" BOOLEAN NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'seen',
    "state_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "chosen_as" TEXT,
    "wait_reason" TEXT,
    "repository_full_name" TEXT,
    "repository_match" TEXT,
    "details" JSONB,
    "details_at" TIMESTAMP(3),
    "deployed_commit" TEXT,
    "dismissed_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "production_error_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "production_error_count" (
    "tenant_id" TEXT NOT NULL,
    "error_id" TEXT NOT NULL,
    "hour" TIMESTAMP(3) NOT NULL,
    "events" INTEGER NOT NULL,

    CONSTRAINT "production_error_count_pkey" PRIMARY KEY ("error_id","hour")
);

-- CreateTable
CREATE TABLE "error_investigation" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "error_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "outcome" TEXT,
    "reason" TEXT,
    "repository_full_name" TEXT NOT NULL,
    "base_sha" TEXT,
    "head_sha" TEXT,
    "prompt_version" TEXT,
    "runner" TEXT,
    "model" TEXT,
    "effort" TEXT,
    "cost_usd" DOUBLE PRECISION,
    "evictions" INTEGER NOT NULL DEFAULT 0,
    "cause" TEXT,
    "citations" JSONB NOT NULL DEFAULT '[]',
    "reproduction" JSONB,
    "reproduced" BOOLEAN NOT NULL DEFAULT false,
    "linear_issue_id" TEXT,
    "linear_issue_identifier" TEXT,
    "linear_issue_url" TEXT,
    "issue_created_at" TIMESTAMP(3),
    "issue_created_by" TEXT,
    "delegated" BOOLEAN NOT NULL DEFAULT false,
    "issue_closed_at" TIMESTAMP(3),
    "measurements" JSONB NOT NULL DEFAULT '[]',
    "deploy_result" TEXT,
    "follow_up_workflow_id" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),

    CONSTRAINT "error_investigation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "error_source_alert_token_sha256_key" ON "error_source"("alert_token_sha256");

-- CreateIndex
CREATE INDEX "error_source_tenant_id_idx" ON "error_source"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "error_source_product_id_name_key" ON "error_source"("product_id", "name");

-- CreateIndex
CREATE INDEX "production_error_tenant_id_state_idx" ON "production_error"("tenant_id", "state");

-- CreateIndex
CREATE INDEX "production_error_product_id_state_idx" ON "production_error"("product_id", "state");

-- CreateIndex
CREATE UNIQUE INDEX "production_error_product_id_tool_tool_error_id_key" ON "production_error"("product_id", "tool", "tool_error_id");

-- CreateIndex
CREATE INDEX "production_error_count_hour_idx" ON "production_error_count"("hour");

-- CreateIndex
CREATE INDEX "error_investigation_error_id_started_at_idx" ON "error_investigation"("error_id", "started_at");

-- CreateIndex
CREATE INDEX "error_investigation_product_id_started_at_idx" ON "error_investigation"("product_id", "started_at");

-- CreateIndex
CREATE INDEX "error_investigation_tenant_id_linear_issue_id_idx" ON "error_investigation"("tenant_id", "linear_issue_id");

-- CreateIndex
CREATE INDEX "error_investigation_product_id_issue_created_at_idx" ON "error_investigation"("product_id", "issue_created_at");

-- CreateIndex
CREATE INDEX "session_pulse_investigation_id_created_at_idx" ON "session_pulse"("investigation_id", "created_at");

-- AddForeignKey
ALTER TABLE "session_pulse" ADD CONSTRAINT "session_pulse_investigation_id_fkey" FOREIGN KEY ("investigation_id") REFERENCES "error_investigation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "error_source" ADD CONSTRAINT "error_source_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "production_error" ADD CONSTRAINT "production_error_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "production_error" ADD CONSTRAINT "production_error_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "error_source"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "production_error_count" ADD CONSTRAINT "production_error_count_error_id_fkey" FOREIGN KEY ("error_id") REFERENCES "production_error"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "error_investigation" ADD CONSTRAINT "error_investigation_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "error_investigation" ADD CONSTRAINT "error_investigation_error_id_fkey" FOREIGN KEY ("error_id") REFERENCES "production_error"("id") ON DELETE CASCADE ON UPDATE CASCADE;

