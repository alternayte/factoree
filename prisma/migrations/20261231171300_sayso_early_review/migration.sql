-- docs/specs/sayso-early-review.md. The Sayso connection of the install, and the product switch.
-- The service key is cipher text under the master key. The switch is on for every product, and it
-- does nothing until the install has a connection.
ALTER TABLE "InstallSettings" ADD COLUMN "sayso_url" TEXT;
ALTER TABLE "InstallSettings" ADD COLUMN "sayso_service_key_cipher" TEXT;
ALTER TABLE "Product" ADD COLUMN "early_sayso_review" BOOLEAN NOT NULL DEFAULT true;
