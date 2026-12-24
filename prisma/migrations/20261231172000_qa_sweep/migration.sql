-- docs/specs/qa-sweep.md. The settings, sweeps, areas, sessions and findings of QA sweeps, and the three roles.
-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "effort_explorer" TEXT,
ADD COLUMN     "effort_mapper" TEXT,
ADD COLUMN     "effort_refuter" TEXT,
ADD COLUMN     "model_explorer" TEXT,
ADD COLUMN     "model_mapper" TEXT,
ADD COLUMN     "model_refuter" TEXT,
ADD COLUMN     "runner_explorer" TEXT,
ADD COLUMN     "runner_mapper" TEXT,
ADD COLUMN     "runner_refuter" TEXT;

-- AlterTable
ALTER TABLE "session_pulse" ADD COLUMN     "qa_session_id" TEXT;

-- CreateTable
CREATE TABLE "qa_settings" (
    "product_id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "schedule" TEXT NOT NULL DEFAULT 'off',
    "weekday" INTEGER NOT NULL DEFAULT 1,
    "hour" INTEGER NOT NULL DEFAULT 2,
    "time_zone" TEXT NOT NULL DEFAULT 'UTC',
    "cost_cap_usd" DOUBLE PRECISION NOT NULL DEFAULT 10,
    "daily_issue_cap" INTEGER NOT NULL DEFAULT 5,
    "excluded_repositories" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "qa_settings_pkey" PRIMARY KEY ("product_id")
);

-- CreateTable
CREATE TABLE "qa_sweep" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "reason" TEXT,
    "cost_cap_usd" DOUBLE PRECISION NOT NULL,
    "repositories" JSONB NOT NULL DEFAULT '[]',
    "evictions" INTEGER NOT NULL DEFAULT 0,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),

    CONSTRAINT "qa_sweep_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qa_area" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "repository_full_name" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "rank" INTEGER NOT NULL,
    "routes" TEXT[],
    "source_paths" TEXT[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "changed" BOOLEAN NOT NULL DEFAULT false,
    "last_explored_sha" TEXT,
    "last_explored_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "qa_area_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qa_session" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "sweep_id" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "repository_full_name" TEXT NOT NULL,
    "sha" TEXT NOT NULL,
    "area_id" TEXT,
    "finding_id" TEXT,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "budget_usd" DOUBLE PRECISION NOT NULL,
    "cost_usd" DOUBLE PRECISION,
    "runner" TEXT,
    "model" TEXT,
    "effort" TEXT,
    "prompt_version" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),

    CONSTRAINT "qa_session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qa_finding" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "sweep_id" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "area_id" TEXT,
    "repository_full_name" TEXT NOT NULL,
    "sha" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "source" JSONB,
    "entry" JSONB,
    "replays" JSONB NOT NULL DEFAULT '[]',
    "result" TEXT,
    "signature" TEXT,
    "verdict" TEXT,
    "verdict_reason" TEXT,
    "citations" JSONB NOT NULL DEFAULT '[]',
    "state" TEXT NOT NULL DEFAULT 'open',
    "state_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "counted_on_id" TEXT,
    "seen" INTEGER NOT NULL DEFAULT 1,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dismiss_reason" TEXT,
    "dismissed_by" TEXT,
    "linear_issue_id" TEXT,
    "linear_issue_identifier" TEXT,
    "linear_issue_url" TEXT,
    "issue_created_at" TIMESTAMP(3),
    "issue_created_by" TEXT,
    "delegated" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "qa_finding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qa_finding_image" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "finding_id" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "qa_finding_image_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "qa_settings_tenant_id_idx" ON "qa_settings"("tenant_id");

-- CreateIndex
CREATE INDEX "qa_sweep_product_id_started_at_idx" ON "qa_sweep"("product_id", "started_at");

-- CreateIndex
CREATE INDEX "qa_sweep_tenant_id_started_at_idx" ON "qa_sweep"("tenant_id", "started_at");

-- CreateIndex
CREATE INDEX "qa_area_tenant_id_idx" ON "qa_area"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "qa_area_product_id_repository_full_name_name_key" ON "qa_area"("product_id", "repository_full_name", "name");

-- CreateIndex
CREATE INDEX "qa_session_sweep_id_role_idx" ON "qa_session"("sweep_id", "role");

-- CreateIndex
CREATE INDEX "qa_session_product_id_started_at_idx" ON "qa_session"("product_id", "started_at");

-- CreateIndex
CREATE INDEX "qa_session_tenant_id_started_at_idx" ON "qa_session"("tenant_id", "started_at");

-- CreateIndex
CREATE INDEX "qa_session_area_id_started_at_idx" ON "qa_session"("area_id", "started_at");

-- CreateIndex
CREATE INDEX "qa_finding_product_id_state_idx" ON "qa_finding"("product_id", "state");

-- CreateIndex
CREATE INDEX "qa_finding_product_id_repository_full_name_kind_signature_idx" ON "qa_finding"("product_id", "repository_full_name", "kind", "signature");

-- CreateIndex
CREATE INDEX "qa_finding_product_id_issue_created_at_idx" ON "qa_finding"("product_id", "issue_created_at");

-- CreateIndex
CREATE INDEX "qa_finding_tenant_id_linear_issue_id_idx" ON "qa_finding"("tenant_id", "linear_issue_id");

-- CreateIndex
CREATE INDEX "qa_finding_sweep_id_idx" ON "qa_finding"("sweep_id");

-- CreateIndex
CREATE INDEX "qa_finding_image_tenant_id_idx" ON "qa_finding_image"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "qa_finding_image_finding_id_origin_key" ON "qa_finding_image"("finding_id", "origin");

-- CreateIndex
CREATE INDEX "session_pulse_qa_session_id_created_at_idx" ON "session_pulse"("qa_session_id", "created_at");

-- AddForeignKey
ALTER TABLE "session_pulse" ADD CONSTRAINT "session_pulse_qa_session_id_fkey" FOREIGN KEY ("qa_session_id") REFERENCES "qa_session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qa_settings" ADD CONSTRAINT "qa_settings_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qa_sweep" ADD CONSTRAINT "qa_sweep_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qa_area" ADD CONSTRAINT "qa_area_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qa_session" ADD CONSTRAINT "qa_session_sweep_id_fkey" FOREIGN KEY ("sweep_id") REFERENCES "qa_sweep"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qa_session" ADD CONSTRAINT "qa_session_area_id_fkey" FOREIGN KEY ("area_id") REFERENCES "qa_area"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qa_session" ADD CONSTRAINT "qa_session_finding_id_fkey" FOREIGN KEY ("finding_id") REFERENCES "qa_finding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qa_finding" ADD CONSTRAINT "qa_finding_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qa_finding" ADD CONSTRAINT "qa_finding_sweep_id_fkey" FOREIGN KEY ("sweep_id") REFERENCES "qa_sweep"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qa_finding" ADD CONSTRAINT "qa_finding_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "qa_session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qa_finding" ADD CONSTRAINT "qa_finding_area_id_fkey" FOREIGN KEY ("area_id") REFERENCES "qa_area"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qa_finding" ADD CONSTRAINT "qa_finding_counted_on_id_fkey" FOREIGN KEY ("counted_on_id") REFERENCES "qa_finding"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qa_finding_image" ADD CONSTRAINT "qa_finding_image_finding_id_fkey" FOREIGN KEY ("finding_id") REFERENCES "qa_finding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

