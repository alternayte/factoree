-- docs/specs/proof-without-a-page.md. The result of each assertion's check in a base sprite.
CREATE TABLE "validation_base_outcome" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "validation_assertion_id" TEXT NOT NULL,
    "assertion_key" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "round" INTEGER NOT NULL,
    "outcome" TEXT NOT NULL,
    "build_not_checked" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT NOT NULL,
    "evidence" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "validation_base_outcome_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "validation_base_outcome_tenant_id_run_id_idx" ON "validation_base_outcome"("tenant_id", "run_id");

CREATE UNIQUE INDEX "validation_base_outcome_run_id_validation_assertion_id_atte_key" ON "validation_base_outcome"("run_id", "validation_assertion_id", "attempt", "round");

ALTER TABLE "validation_base_outcome" ADD CONSTRAINT "validation_base_outcome_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "Run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "validation_base_outcome" ADD CONSTRAINT "validation_base_outcome_validation_assertion_id_fkey" FOREIGN KEY ("validation_assertion_id") REFERENCES "ValidationAssertion"("id") ON DELETE CASCADE ON UPDATE CASCADE;
