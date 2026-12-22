-- docs/specs/test-review.md. Test reviews, their proposals, the product switch, and findings of kind test.
-- A finding of a test review that a person started belongs to no retro, so retro_id may be null.
-- AlterTable
ALTER TABLE "Product" ADD COLUMN "automatic_test_reviews" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "retro_finding" ADD COLUMN "test_review_proposal_id" TEXT,
ALTER COLUMN "retro_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "test_review" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "repository_full_name" TEXT NOT NULL,
    "retro_id" TEXT,
    "trigger" TEXT NOT NULL,
    "started_by" TEXT,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "base_sha" TEXT,
    "sandbox_provider_id" TEXT,
    "prompt_version" TEXT,
    "runner" TEXT,
    "model" TEXT,
    "effort" TEXT,
    "cost_usd" DOUBLE PRECISION,
    "evictions" INTEGER NOT NULL DEFAULT 0,
    "measurement" JSONB,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deadline_at" TIMESTAMP(3),
    "ended_at" TIMESTAMP(3),

    CONSTRAINT "test_review_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "test_review_proposal" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "review_id" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "patch" TEXT NOT NULL,
    "commands" JSONB,
    "status" TEXT NOT NULL,
    "drop_reason" TEXT,
    "evidence" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "test_review_proposal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "test_review_tenant_id_started_at_idx" ON "test_review"("tenant_id", "started_at");

-- CreateIndex
CREATE INDEX "test_review_product_id_repository_full_name_started_at_idx" ON "test_review"("product_id", "repository_full_name", "started_at");

-- CreateIndex
CREATE UNIQUE INDEX "test_review_proposal_review_id_ordinal_key" ON "test_review_proposal"("review_id", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "retro_finding_test_review_proposal_id_key" ON "retro_finding"("test_review_proposal_id");

-- AddForeignKey
ALTER TABLE "retro_finding" ADD CONSTRAINT "retro_finding_test_review_proposal_id_fkey" FOREIGN KEY ("test_review_proposal_id") REFERENCES "test_review_proposal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "test_review" ADD CONSTRAINT "test_review_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "test_review" ADD CONSTRAINT "test_review_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "test_review" ADD CONSTRAINT "test_review_retro_id_fkey" FOREIGN KEY ("retro_id") REFERENCES "retro"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "test_review_proposal" ADD CONSTRAINT "test_review_proposal_review_id_fkey" FOREIGN KEY ("review_id") REFERENCES "test_review"("id") ON DELETE CASCADE ON UPDATE CASCADE;

