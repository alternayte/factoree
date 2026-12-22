-- docs/specs/check-file-policy.md. What a change to a check-defining file or a weakened test does:
-- hold, draft or allow. Every product, new or existing, starts at hold.
ALTER TABLE "Product" ADD COLUMN "check_file_policy" TEXT NOT NULL DEFAULT 'hold';
-- The files that hold auto-merge back, and the head commit they were computed for.
ALTER TABLE "pull_request" ADD COLUMN "check_files" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "pull_request" ADD COLUMN "check_files_head_sha" TEXT;
