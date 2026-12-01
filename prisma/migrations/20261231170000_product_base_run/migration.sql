-- docs/specs/proof-without-a-page.md. The base run is a Product setting, on by default.
ALTER TABLE "Product" ADD COLUMN "base_run" BOOLEAN NOT NULL DEFAULT true;
