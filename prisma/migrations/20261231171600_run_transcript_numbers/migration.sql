-- docs/specs/read-transcripts.md, DI-21.591. The highest transcript number that each role of a run
-- ever had, so no later transcript takes the address of one that retention deleted.
-- AlterTable
ALTER TABLE "Run" ADD COLUMN "transcript_numbers" JSONB NOT NULL DEFAULT '{}';
