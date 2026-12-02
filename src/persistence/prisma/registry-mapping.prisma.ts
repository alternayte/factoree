import { REGISTRY_MAPPING_KINDS, type RegistryMapping, type RegistryMappingKind, type RegistryMappingStore } from "~/domain/products/registry-mappings.js";
import type { FactoreePrismaClient } from "./client.js";

const kindOf = (value: string): RegistryMappingKind =>
  (REGISTRY_MAPPING_KINDS as readonly string[]).includes(value) ? (value as RegistryMappingKind) : "url";

/** docs/specs/registry-mapping.md. The registry mappings of each product, in the order the operator set. */
export class PrismaRegistryMappingStore implements RegistryMappingStore {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  async list(tenantId: string, productId: string): Promise<RegistryMapping[]> {
    const rows = await this.prisma.registryMapping.findMany({ where: { tenantId, productId }, orderBy: { position: "asc" } });
    return rows.map((row) => ({ kind: kindOf(row.kind), source: row.source, target: row.target }));
  }

  async replace(tenantId: string, productId: string, mappings: readonly RegistryMapping[]): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.registryMapping.deleteMany({ where: { tenantId, productId } }),
      this.prisma.registryMapping.createMany({
        data: mappings.map((mapping, position) => ({ tenantId, productId, position, kind: mapping.kind, source: mapping.source, target: mapping.target })),
      }),
    ]);
  }
}
