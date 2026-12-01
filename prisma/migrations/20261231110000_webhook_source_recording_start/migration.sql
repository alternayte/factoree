-- DI-21.267. When the install started to record webhook health. The Linear warning counts its
-- 24 hours from the later of this time and the last accepted Linear delivery, so an install just
-- upgraded does not warn at once. Additive: a new column with a default, and seeded rows.
-- AlterTable
ALTER TABLE "webhook_source" ADD COLUMN "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Each source has its row from the start of the recording.
INSERT INTO "webhook_source" ("source", "updated_at") VALUES ('github', CURRENT_TIMESTAMP), ('linear', CURRENT_TIMESTAMP)
ON CONFLICT ("source") DO NOTHING;

-- The recording started when the migration that brought webhook health finished.
UPDATE "webhook_source" SET "created_at" = m."finished_at"
FROM "_prisma_migrations" m
WHERE m."migration_name" = '20261230100000_webhook_recovery' AND m."finished_at" IS NOT NULL;
