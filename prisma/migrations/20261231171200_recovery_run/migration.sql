-- docs/specs/unattended-runs.md. One recovery run per failed run, its start time, and the state of
-- the failure post that the recovery run holds back.
ALTER TABLE "Run" ADD COLUMN "recovery_of_run_id" TEXT;
ALTER TABLE "Run" ADD COLUMN "recovery_due_at" TIMESTAMP(3);
ALTER TABLE "Run" ADD COLUMN "recovery_state" TEXT;
CREATE UNIQUE INDEX "Run_recovery_of_run_id_key" ON "Run"("recovery_of_run_id");
CREATE INDEX "Run_recovery_state_idx" ON "Run"("recovery_state");
ALTER TABLE "Run" ADD CONSTRAINT "Run_recovery_of_run_id_fkey" FOREIGN KEY ("recovery_of_run_id") REFERENCES "Run"("id") ON DELETE SET NULL ON UPDATE CASCADE;
