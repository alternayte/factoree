-- docs/specs/sayso-integration.md, DI-21.676. The key of each Sayso finding that a run contested on the
-- pull request, so a finding is contested once per pull request.
ALTER TABLE "pull_request" ADD COLUMN "contested_findings" TEXT[] DEFAULT ARRAY[]::TEXT[];
