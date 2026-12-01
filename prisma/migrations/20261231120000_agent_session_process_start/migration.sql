-- docs/specs/agent-reattach.md, DI-21.272. A session row names the start time of its last process,
-- so an attempt that takes the process over counts its duration from that process alone. The
-- column is nullable, so the change only expands the schema.
-- AlterTable
ALTER TABLE "AgentSession" ADD COLUMN "process_started_at" TIMESTAMP(3);
