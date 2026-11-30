-- docs/specs/agent-reattach.md. A session row names the last process of the session and its
-- sandbox, and a running session has no duration yet. Both changes only expand the schema.
-- AlterTable
ALTER TABLE "AgentSession" ADD COLUMN "process_id" TEXT,
ADD COLUMN "sandbox_id" TEXT,
ALTER COLUMN "duration_ms" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "AgentSession_run_id_outcome_idx" ON "AgentSession"("run_id", "outcome");
