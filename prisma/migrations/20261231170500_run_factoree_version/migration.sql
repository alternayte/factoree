-- docs/specs/retro-agent.md, DI-21.410. The Factoree release and commit of the worker that created or
-- adopted a run, so a retro can tell a fault that a later release fixed. Expand only: a run from
-- before this migration keeps null.
ALTER TABLE "Run" ADD COLUMN "factoree_version" TEXT;
ALTER TABLE "Run" ADD COLUMN "factoree_commit" TEXT;
