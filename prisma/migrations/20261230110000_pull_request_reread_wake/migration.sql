-- docs/specs/webhook-recovery.md, DI-21.267. The one wake-up that arms the re-read of a PR workflow from before it.
-- AlterTable
ALTER TABLE "pull_request" ADD COLUMN     "reread_woken_at" TIMESTAMP(3);
