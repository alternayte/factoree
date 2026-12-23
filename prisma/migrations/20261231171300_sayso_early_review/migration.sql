-- docs/specs/sayso-early-review.md. The Sayso connection of the install, and the product switch.
-- The service key is cipher text under the master key. The switch is on for every product, and it
-- does nothing until the install has a connection.
ALTER TABLE "InstallSettings" ADD COLUMN "sayso_url" TEXT;
ALTER TABLE "InstallSettings" ADD COLUMN "sayso_service_key_cipher" TEXT;
ALTER TABLE "Product" ADD COLUMN "early_sayso_review" BOOLEAN NOT NULL DEFAULT true;
-- DI-21.540. The GitHub App of the Sayso, read from its first check. A new URL clears it.
ALTER TABLE "InstallSettings" ADD COLUMN "sayso_app_slug" TEXT;
-- DI-21.541. The open confirmed majors of the published patch, and the head they belong to. They hold L4.
ALTER TABLE "pull_request" ADD COLUMN "open_majors" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "pull_request" ADD COLUMN "open_majors_head_sha" TEXT;
-- DI-21.543. Who reported a stored review finding: the reviewer session, or Sayso.
ALTER TABLE "ReviewFinding" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'reviewer';
