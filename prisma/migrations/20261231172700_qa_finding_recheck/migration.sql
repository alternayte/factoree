-- docs/specs/qa-finding-recheck.md. The re-check of a proven QA finding on the default branch.
ALTER TABLE "qa_finding" ADD COLUMN "verdict_sha" TEXT,
ADD COLUMN "recheck_started_at" TIMESTAMP(3),
ADD COLUMN "recheck_owner" TEXT,
ADD COLUMN "recheck_by" TEXT,
ADD COLUMN "recheck_sha" TEXT,
ADD COLUMN "recheck_replays" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN "recheck_note" TEXT,
ADD COLUMN "recheck_evictions" INTEGER NOT NULL DEFAULT 0;
