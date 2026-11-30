-- docs/specs/webhook-recovery.md. The webhook health of each source and the GitHub redeliveries.
-- CreateTable
CREATE TABLE "webhook_source" (
    "source" TEXT NOT NULL,
    "last_accepted_at" TIMESTAMP(3),
    "last_unauthorized_at" TIMESTAMP(3),
    "redelivery_mark" TIMESTAMP(3),
    "last_pass_at" TIMESTAMP(3),
    "deliveries_not_read_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "webhook_source_pkey" PRIMARY KEY ("source")
);

-- CreateTable
CREATE TABLE "webhook_redelivery" (
    "guid" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "action" TEXT,
    "failed_at" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_status" INTEGER NOT NULL,
    "last_status_at" TIMESTAMP(3) NOT NULL,
    "last_attempt_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "webhook_redelivery_pkey" PRIMARY KEY ("guid")
);

-- CreateIndex
CREATE INDEX "webhook_redelivery_failed_at_idx" ON "webhook_redelivery"("failed_at");

-- CreateIndex
CREATE INDEX "webhook_redelivery_last_attempt_at_idx" ON "webhook_redelivery"("last_attempt_at");
