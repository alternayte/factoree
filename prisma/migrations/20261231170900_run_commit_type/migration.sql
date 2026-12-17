-- docs/specs/commit-format.md. The change type that the refiner froze for the commit subject of a
-- run. Expand only: an older run has none.
ALTER TABLE "Run" ADD COLUMN "commit_type" TEXT;
