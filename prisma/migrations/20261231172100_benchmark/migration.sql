-- docs/specs/benchmark.md. Benchmarks with their past runs, trials and snapshots, and what a run records for them.
-- AlterTable
ALTER TABLE "Run" ADD COLUMN     "benchmark_trial_id" TEXT,
ADD COLUMN     "human_messages" INTEGER,
ADD COLUMN     "work_item_sha256" TEXT;

-- CreateTable
CREATE TABLE "benchmark" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "configurations" JSONB NOT NULL,
    "trials_per_pair" INTEGER NOT NULL,
    "cost_cap_usd" DOUBLE PRECISION NOT NULL,
    "estimated_cost_usd" DOUBLE PRECISION,
    "started_by" TEXT NOT NULL,
    "stopped_by" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),

    CONSTRAINT "benchmark_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "benchmark_past_run" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "benchmark_id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "estimated_cost_usd" DOUBLE PRECISION,

    CONSTRAINT "benchmark_past_run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "benchmark_trial" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "benchmark_id" TEXT NOT NULL,
    "past_run_id" TEXT NOT NULL,
    "configuration" INTEGER NOT NULL,
    "number" INTEGER NOT NULL,
    "judged_by" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "taken_run_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "benchmark_trial_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "benchmark_snapshot" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "past_run_id" TEXT NOT NULL,
    "adapter" TEXT NOT NULL,
    "repository_url" TEXT NOT NULL,
    "template" TEXT NOT NULL,
    "bootstrap_key" TEXT NOT NULL,
    "warm_command_exit_code" INTEGER,
    "snapshot_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "benchmark_snapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "benchmark_product_id_started_at_idx" ON "benchmark"("product_id", "started_at");

-- CreateIndex
CREATE INDEX "benchmark_tenant_id_started_at_idx" ON "benchmark"("tenant_id", "started_at");

-- CreateIndex
CREATE INDEX "benchmark_past_run_tenant_id_idx" ON "benchmark_past_run"("tenant_id");

-- CreateIndex
CREATE INDEX "benchmark_past_run_run_id_idx" ON "benchmark_past_run"("run_id");

-- CreateIndex
CREATE UNIQUE INDEX "benchmark_past_run_benchmark_id_run_id_key" ON "benchmark_past_run"("benchmark_id", "run_id");

-- CreateIndex
CREATE INDEX "benchmark_trial_benchmark_id_status_idx" ON "benchmark_trial"("benchmark_id", "status");

-- CreateIndex
CREATE INDEX "benchmark_trial_tenant_id_idx" ON "benchmark_trial"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "benchmark_trial_past_run_id_configuration_number_key" ON "benchmark_trial"("past_run_id", "configuration", "number");

-- CreateIndex
CREATE INDEX "benchmark_snapshot_tenant_id_idx" ON "benchmark_snapshot"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "benchmark_snapshot_past_run_id_adapter_repository_url_key" ON "benchmark_snapshot"("past_run_id", "adapter", "repository_url");

-- CreateIndex
CREATE INDEX "Run_benchmark_trial_id_idx" ON "Run"("benchmark_trial_id");

-- AddForeignKey
ALTER TABLE "Run" ADD CONSTRAINT "Run_benchmark_trial_id_fkey" FOREIGN KEY ("benchmark_trial_id") REFERENCES "benchmark_trial"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benchmark" ADD CONSTRAINT "benchmark_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benchmark_past_run" ADD CONSTRAINT "benchmark_past_run_benchmark_id_fkey" FOREIGN KEY ("benchmark_id") REFERENCES "benchmark"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benchmark_past_run" ADD CONSTRAINT "benchmark_past_run_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "Run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benchmark_trial" ADD CONSTRAINT "benchmark_trial_benchmark_id_fkey" FOREIGN KEY ("benchmark_id") REFERENCES "benchmark"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benchmark_trial" ADD CONSTRAINT "benchmark_trial_past_run_id_fkey" FOREIGN KEY ("past_run_id") REFERENCES "benchmark_past_run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benchmark_snapshot" ADD CONSTRAINT "benchmark_snapshot_past_run_id_fkey" FOREIGN KEY ("past_run_id") REFERENCES "benchmark_past_run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

