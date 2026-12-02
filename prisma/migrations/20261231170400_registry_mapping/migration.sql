-- docs/specs/registry-mapping.md. The registry mappings of a product: a private package source and
-- the reachable target that every sandbox of the product uses in its place. Expand only.
CREATE TABLE "registry_mapping" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "registry_mapping_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "registry_mapping_product_id_kind_source_key" ON "registry_mapping"("product_id", "kind", "source");
CREATE INDEX "registry_mapping_tenant_id_idx" ON "registry_mapping"("tenant_id");
ALTER TABLE "registry_mapping" ADD CONSTRAINT "registry_mapping_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- DI-21.387. The registry mappings a run stored at its first read, so every sandbox and capture of
-- the run uses one list. Null until the first read.
ALTER TABLE "Run" ADD COLUMN "registry_mappings" JSONB;
