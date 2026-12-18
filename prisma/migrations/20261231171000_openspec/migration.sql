-- docs/specs/openspec.md. The frozen OpenSpec changes of a run, and the setup request to propose OpenSpec.
ALTER TABLE "ValidationContract" ADD COLUMN "open_spec" JSONB;
ALTER TABLE "repository_setup" ADD COLUMN "open_spec" BOOLEAN NOT NULL DEFAULT false;
