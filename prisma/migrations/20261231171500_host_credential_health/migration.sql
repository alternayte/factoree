-- docs/specs/host-credential-health.md. The last test of each host credential, and since when its host refuses it.
-- AlterTable
ALTER TABLE "host_credential" ADD COLUMN "refused_at" TIMESTAMP(3),
ADD COLUMN "test_answer" TEXT,
ADD COLUMN "test_result" TEXT,
ADD COLUMN "tested_at" TIMESTAMP(3);
