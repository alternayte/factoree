-- docs/specs/proof-without-a-page.md. The base prediction and the test path of a frozen assertion.
-- Nullable: a contract frozen before this release has neither, and its base outcomes judge nothing.
ALTER TABLE "ValidationAssertion" ADD COLUMN "on_base" TEXT,
ADD COLUMN "test_path" TEXT;
