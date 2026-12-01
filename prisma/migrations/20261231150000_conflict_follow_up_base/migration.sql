-- DI-21.304, DI-21.308. The base, the head and the workflow id of the last PR follow-up run of a
-- bring-current conflict, and the base and head whose "Needs your attention" post went out.
-- Nullable columns only expand the schema.
-- AlterTable
ALTER TABLE "pull_request" ADD COLUMN "base_follow_up_base_sha" TEXT,
ADD COLUMN "base_follow_up_head_sha" TEXT,
ADD COLUMN "base_follow_up_workflow_id" TEXT,
ADD COLUMN "conflict_notice_key" TEXT;
