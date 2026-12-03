import { Prisma } from "@prisma/client";
import {
  REGISTRY_MAPPING_KINDS,
  type RegistryMapping,
  type RegistryMappingKind,
  type RegistryMappingSource,
  type RegistryMappingStore,
  usableMappings,
} from "~/domain/products/registry-mappings.js";
import type { FactoreePrismaClient } from "./client.js";

const kindOf = (value: string): RegistryMappingKind =>
  (REGISTRY_MAPPING_KINDS as readonly string[]).includes(value) ? (value as RegistryMappingKind) : "url";

/** The stored list of a run, or null when the value is no list of mappings. */
const frozenOf = (value: Prisma.JsonValue | null): RegistryMapping[] | null => {
  if (!Array.isArray(value)) return null;
  const mappings: RegistryMapping[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return null;
    const { kind, source, target } = entry as Record<string, unknown>;
    if (typeof kind !== "string" || typeof source !== "string" || typeof target !== "string") return null;
    mappings.push({ kind: kindOf(kind), source, target });
  }
  return mappings;
};

/** docs/specs/registry-mapping.md. The registry mappings of each product, in the order the operator set. */
export class PrismaRegistryMappingStore implements RegistryMappingStore, RegistryMappingSource {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  async list(tenantId: string, productId: string): Promise<RegistryMapping[]> {
    const rows = await this.prisma.registryMapping.findMany({ where: { tenantId, productId }, orderBy: { position: "asc" } });
    return rows.map((row) => ({ kind: kindOf(row.kind), source: row.source, target: row.target }));
  }

  /** DI-21.387. Stores the product's list on the run once, where the run holds none, and reads it back. */
  async forRun(tenantId: string, productId: string, runId: string): Promise<RegistryMapping[]> {
    const run = await this.prisma.run.findFirst({ where: { id: runId, tenantId }, select: { registryMappings: true } });
    if (run === null) return this.usable(tenantId, productId);
    const stored = frozenOf(run.registryMappings);
    if (stored !== null) return usableMappings(stored);
    const current = await this.usable(tenantId, productId);
    await this.prisma.run.updateMany({
      where: { id: runId, tenantId, registryMappings: { equals: Prisma.DbNull } },
      data: { registryMappings: current.map((mapping) => ({ kind: mapping.kind, source: mapping.source, target: mapping.target })) },
    });
    const winner = await this.prisma.run.findFirst({ where: { id: runId, tenantId }, select: { registryMappings: true } });
    return usableMappings(frozenOf(winner?.registryMappings ?? null) ?? current);
  }

  /** DI-21.392. The product's current list for a sandbox, which fails on a list the save refuses. */
  async usable(tenantId: string, productId: string): Promise<RegistryMapping[]> {
    return usableMappings(await this.list(tenantId, productId));
  }

  /** DI-21.392. The reader every sandbox uses: the run's frozen list, or the product's usable list. */
  forSandboxes(): RegistryMappingSource {
    return { list: (tenantId, productId) => this.usable(tenantId, productId), forRun: (tenantId, productId, runId) => this.forRun(tenantId, productId, runId) };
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
