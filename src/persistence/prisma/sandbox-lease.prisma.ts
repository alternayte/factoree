import { Prisma } from "@prisma/client";
import { TERMINAL_RUN_STATUSES } from "~/domain/runs/run-status.js";
import { isTestReviewSandboxRunId, parseTestReviewSandboxRunId } from "~/domain/test-review/test-review.js";
import { slotsFit, type RetainedSandbox, type SandboxLeaseStore, type SandboxReservation, type SlotLimits } from "~/domain/runs/sandbox-slots.js";
import type { FactoreePrismaClient } from "./client.js";
import type { CredentialBindingRecord, CredentialBindingStore } from "~/domain/runs/credential-egress.js";

/** A reservation the create never bound. Its worker stopped between the reservation and the create. */
const UNBOUND_LEASE_MS = 15 * 60_000;

/** An eviction mark whose worker stopped before the delete ended. */
const STALE_EVICTION_MS = 10 * 60_000;

/** The first part of the run id of every sandbox of a test review. */
const TEST_REVIEW = "test-review:%";

type Transaction = Prisma.TransactionClient;

const TERMINAL = Prisma.join([...TERMINAL_RUN_STATUSES]);

/**
 * DI-15.14. The leases of the live sandboxes. A transaction advisory lock per provider makes the
 * count and the grant one step for every worker. A retained sandbox is the work sandbox a
 * terminal Run still names.
 *
 * docs/specs/sandbox-provider-spillover.md. `adapter` holds the sandbox provider id. A held lease
 * is one of the slots a run takes at start. It counts while unbound, a create of the run binds it,
 * and a delete unbinds it again until the run ends.
 */
export class PrismaSandboxLeaseStore implements SandboxLeaseStore {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  private async lock(tx: Transaction, adapter: string): Promise<void> {
    const lockKey = `factoree:sandbox-lease:${adapter}`;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))::text AS "locked"`;
  }

  /** Drops stale reservations, and the unused held slots of a run that ended without its terminal write. */
  private async sweep(tx: Transaction, adapter: string, now: number): Promise<void> {
    await tx.sandboxLease.deleteMany({
      where: { adapter, held: false, sandboxId: null, createdAt: { lt: new Date(now - UNBOUND_LEASE_MS) } },
    });
    await tx.$executeRaw`
      DELETE FROM "SandboxLease" l
      USING "Run" r
      WHERE l."adapter" = ${adapter} AND l."held" AND l."sandboxId" IS NULL
        AND r."id" = l."runId" AND r."status" IN (${TERMINAL})`;
  }

  /**
   * docs/specs/sandbox-memory-and-size.md. The live leases of the provider and their memory. A lease
   * from before the memory budget counts as the provider size.
   */
  private async used(tx: Transaction, adapter: string, fallbackMemoryMb: number): Promise<{ live: number; memoryMb: number }> {
    const rows = await tx.$queryRaw<Array<{ live: bigint; memory: bigint | null }>>`
      SELECT count(*) AS "live", sum(coalesce("memory_mb", ${fallbackMemoryMb})) AS "memory"
      FROM "SandboxLease" WHERE "adapter" = ${adapter}`;
    return { live: Number(rows[0]?.live ?? 0), memoryMb: Number(rows[0]?.memory ?? 0) };
  }

  /**
   * docs/specs/test-review.md, DI-21.551. True when a test review may take one more sandbox: it still
   * runs, and no run waits for a slot. A run that waits for its provider is PREPARING with no lease.
   */
  private async reviewMayTake(tx: Transaction, runId: string): Promise<boolean> {
    const reviewId = parseTestReviewSandboxRunId(runId)?.reviewId ?? "";
    const rows = await tx.$queryRaw<Array<{ may: boolean }>>`
      SELECT EXISTS (SELECT 1 FROM "test_review" t WHERE t."id" = ${reviewId} AND t."status" = 'running' AND t."deadline_at" > ${new Date()})
        AND NOT EXISTS (
          SELECT 1 FROM "Run" r WHERE r."status" = 'PREPARING'
            AND NOT EXISTS (SELECT 1 FROM "SandboxLease" l WHERE l."runId" = r."id")
        ) AS "may"`;
    return rows[0]?.may === true;
  }

  /**
   * docs/specs/test-review.md, DI-21.551. Marks the newest sandbox of a test review for deletion, when
   * the sandboxes of all test reviews hold enough room for what the caller asks. Else null: a review
   * then loses no work for a caller that still does not fit.
   */
  private async reviewVictim(tx: Transaction, limits: { adapter: string } & SlotLimits, count: number, now: number, used: { live: number; memoryMb: number }): Promise<SandboxReservation | null> {
    const [reviews] = await tx.$queryRaw<Array<{ live: bigint; memory: bigint | null }>>`
      SELECT count(*) AS "live", sum(coalesce("memory_mb", ${limits.fallbackMemoryMb})) AS "memory"
      FROM "SandboxLease" WHERE "adapter" = ${limits.adapter} AND "runId" LIKE ${TEST_REVIEW}`;
    if (!slotsFit(limits, used.live - Number(reviews?.live ?? 0), used.memoryMb - Number(reviews?.memory ?? 0), count)) return null;
    const [victim] = await tx.$queryRaw<Array<{ leaseId: string; sandboxId: string; runId: string; tenantId: string }>>`
      SELECT l."id" AS "leaseId", l."sandboxId", l."runId", t."tenant_id" AS "tenantId"
      FROM "SandboxLease" l JOIN "test_review" t ON t."id" = split_part(l."runId", ':', 2)
      WHERE l."adapter" = ${limits.adapter} AND l."runId" LIKE ${TEST_REVIEW} AND l."sandboxId" IS NOT NULL
        AND (l."evictingSince" IS NULL OR l."evictingSince" < ${new Date(now - STALE_EVICTION_MS)})
      ORDER BY l."createdAt" DESC, l."id" DESC
      LIMIT 1`;
    if (victim === undefined) return null;
    await tx.sandboxLease.update({ where: { id: victim.leaseId }, data: { evictingSince: new Date(now) } });
    // DI-21.566. The lease goes with the sandbox, and the count stays for the activity that loses it.
    await tx.testReview.updateMany({ where: { id: parseTestReviewSandboxRunId(victim.runId)?.reviewId ?? "" }, data: { evictions: { increment: 1 } } });
    return { kind: "evict", victim: { ...victim, adapter: limits.adapter } };
  }

  /**
   * Marks the oldest retained sandbox of the provider for deletion by this caller, then a sandbox of a
   * test review, or answers full.
   */
  private async victim(tx: Transaction, input: { adapter: string; runId: string } & SlotLimits, count: number, now: number, used: { live: number; memoryMb: number }): Promise<SandboxReservation> {
    const { adapter } = input;
    const full: SandboxReservation = { kind: "full", live: used.live, memoryMb: used.memoryMb };
    // DI-21.551. A review deletes no sandbox for its own room, a retained one of a run included.
    if (isTestReviewSandboxRunId(input.runId)) return full;
    const victims = await tx.$queryRaw<Array<{ leaseId: string; sandboxId: string; runId: string; tenantId: string }>>`
      SELECT l."id" AS "leaseId", l."sandboxId", r."id" AS "runId", r."tenantId"
      FROM "SandboxLease" l
      JOIN "Run" r ON r."spriteId" = l."sandboxId" AND r."spriteAdapter" = l."adapter"
      WHERE l."adapter" = ${adapter}
        AND (l."evictingSince" IS NULL OR l."evictingSince" < ${new Date(now - STALE_EVICTION_MS)})
        AND r."status" IN (${TERMINAL})
      ORDER BY l."createdAt" ASC, l."id" ASC
      LIMIT 1`;
    const victim = victims[0];
    if (victim === undefined) return (await this.reviewVictim(tx, input, count, now, used)) ?? full;
    await tx.sandboxLease.update({ where: { id: victim.leaseId }, data: { evictingSince: new Date(now) } });
    return { kind: "evict", victim: { ...victim, adapter } };
  }

  async reserve(input: { adapter: string; runId: string } & SlotLimits): Promise<SandboxReservation> {
    return await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, input.adapter);
      const now = Date.now();
      await this.sweep(tx, input.adapter, now);
      // A held slot of the run is already counted, so the run takes it with no count.
      const held = await tx.sandboxLease.findFirst({
        where: { adapter: input.adapter, runId: input.runId, held: true, sandboxId: null },
        orderBy: { createdAt: "asc" },
      });
      if (held !== null) return { kind: "granted", leaseId: held.id };
      const used = await this.used(tx, input.adapter, input.fallbackMemoryMb);
      if (isTestReviewSandboxRunId(input.runId) && !(await this.reviewMayTake(tx, input.runId))) {
        return { kind: "full", live: used.live, memoryMb: used.memoryMb };
      }
      if (slotsFit(input, used.live, used.memoryMb, 1)) {
        const lease = await tx.sandboxLease.create({ data: { adapter: input.adapter, runId: input.runId, memoryMb: input.memoryMb } });
        return { kind: "granted", leaseId: lease.id };
      }
      return await this.victim(tx, input, 1, now, used);
    });
  }

  async hold(input: { adapter: string; runId: string; count: number } & SlotLimits): Promise<SandboxReservation> {
    return await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, input.adapter);
      const now = Date.now();
      await this.sweep(tx, input.adapter, now);
      const owned = await tx.sandboxLease.count({ where: { adapter: input.adapter, runId: input.runId } });
      const missing = input.count - owned;
      if (missing <= 0) return { kind: "granted", leaseId: "" };
      const used = await this.used(tx, input.adapter, input.fallbackMemoryMb);
      if (slotsFit(input, used.live, used.memoryMb, missing)) {
        await tx.sandboxLease.createMany({
          data: Array.from({ length: missing }, () => ({ adapter: input.adapter, runId: input.runId, held: true, memoryMb: input.memoryMb })),
        });
        return { kind: "granted", leaseId: "" };
      }
      return await this.victim(tx, input, missing, now, used);
    });
  }

  async heldProviderOf(runId: string): Promise<string | null> {
    const lease = await this.prisma.sandboxLease.findFirst({ where: { runId, held: true }, orderBy: { createdAt: "asc" } });
    return lease?.adapter ?? null;
  }

  async releaseHolds(runId: string): Promise<void> {
    await this.prisma.sandboxLease.deleteMany({ where: { runId, held: true, sandboxId: null } });
  }

  async usage(): Promise<Record<string, { live: number; retained: number }>> {
    const rows = await this.prisma.$queryRaw<Array<{ adapter: string; live: bigint; retained: bigint }>>`
      SELECT l."adapter",
             count(*) AS "live",
             count(r."id") FILTER (WHERE r."status" IN (${TERMINAL})) AS "retained"
      FROM "SandboxLease" l
      LEFT JOIN "Run" r ON r."spriteId" = l."sandboxId" AND r."spriteAdapter" = l."adapter"
      GROUP BY l."adapter"`;
    return Object.fromEntries(rows.map((row) => [row.adapter, { live: Number(row.live), retained: Number(row.retained) }]));
  }

  async bind(leaseId: string, sandboxId: string): Promise<void> {
    await this.prisma.sandboxLease.update({ where: { id: leaseId }, data: { sandboxId, bindingTenantId: null, bindingProductId: null, bindingHosts: [], bindingRepositories: [], bindingBoundAt: null } });
  }

  async abandon(leaseId: string): Promise<void> {
    // A held slot stays held when its create fails. The run gives it back when it ends.
    await this.prisma.sandboxLease.deleteMany({ where: { id: leaseId, held: false } });
  }

  async release(adapter: string, sandboxId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const lease = await tx.sandboxLease.findUnique({ where: { adapter_sandboxId: { adapter, sandboxId } } });
      if (lease === null) return;
      if (lease.held) {
        const run = await tx.run.findUnique({ where: { id: lease.runId }, select: { status: true } });
        if (run !== null && !(TERMINAL_RUN_STATUSES as readonly string[]).includes(run.status)) {
          await tx.sandboxLease.update({ where: { id: lease.id }, data: { sandboxId: null, evictingSince: null, bindingTenantId: null, bindingProductId: null, bindingHosts: [], bindingRepositories: [], bindingBoundAt: null } });
          return;
        }
      }
      await tx.sandboxLease.delete({ where: { id: lease.id } });
    });
  }

  async evicted(victim: RetainedSandbox): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.sandboxLease.deleteMany({ where: { id: victim.leaseId } }),
      // The Run forgets the sandbox the way the reaper makes it forget, so the reaper skips it.
      this.prisma.run.updateMany({
        where: { id: victim.runId, spriteId: victim.sandboxId },
        data: { spriteId: null, spriteAdapter: null, spriteRetainUntil: null },
      }),
    ]);
  }

  async evictionFailed(victim: RetainedSandbox): Promise<void> {
    await this.prisma.sandboxLease.updateMany({ where: { id: victim.leaseId }, data: { evictingSince: null } });
  }

  async destroyFailed(adapter: string, sandboxId: string): Promise<void> {
    await this.prisma.sandboxLease.updateMany({ where: { adapter, sandboxId }, data: { destroyFailedAt: new Date() } });
  }

  /**
   * docs/specs/test-review.md, DI-21.551. A sandbox of a test review that ended is one too: its worker
   * stopped before the delete, and no run names it.
   */
  async failedDestroys(limit: number): Promise<Array<{ adapter: string; sandboxId: string }>> {
    return this.prisma.$queryRaw<Array<{ adapter: string; sandboxId: string }>>`
      SELECT l."adapter", l."sandboxId" FROM "SandboxLease" l
      WHERE l."sandboxId" IS NOT NULL AND (
        l."destroy_failed_at" IS NOT NULL
        OR (l."runId" LIKE ${TEST_REVIEW} AND NOT EXISTS (
          SELECT 1 FROM "test_review" t WHERE t."id" = split_part(l."runId", ':', 2) AND t."status" = 'running'))
      )
      ORDER BY l."destroy_failed_at" ASC NULLS LAST, l."createdAt" ASC
      LIMIT ${limit}`;
  }
}

/**
 * docs/specs/host-credentials.md. The `github` binding of a live sandbox, on its lease. The worker
 * binds a new token on each sandbox whose binding is older than the rebind age.
 */
export class PrismaCredentialBindingStore implements CredentialBindingStore {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  async record(adapter: string, sandboxId: string, binding: Omit<CredentialBindingRecord, "adapter" | "sandboxId"> | null): Promise<void> {
    await this.prisma.sandboxLease.updateMany({
      where: { adapter, sandboxId },
      data:
        binding === null
          ? { bindingTenantId: null, bindingProductId: null, bindingHosts: [], bindingRepositories: [], bindingBoundAt: null }
          : {
              bindingTenantId: binding.tenantId,
              bindingProductId: binding.productId,
              bindingHosts: binding.hosts,
              bindingRepositories: binding.repositories,
              bindingBoundAt: new Date(),
            },
    });
  }

  async due(boundBefore: Date, limit: number): Promise<CredentialBindingRecord[]> {
    const rows = await this.prisma.sandboxLease.findMany({
      where: { sandboxId: { not: null }, bindingProductId: { not: null }, bindingBoundAt: { lt: boundBefore } },
      orderBy: { bindingBoundAt: "asc" },
      take: limit,
    });
    // A retained sandbox of an ended run runs no fetch, and a rebind would wake a paused E2B sandbox.
    const ended = new Set(
      (
        await this.prisma.run.findMany({
          where: { id: { in: rows.map((row) => row.runId) }, status: { in: [...TERMINAL_RUN_STATUSES] } },
          select: { id: true },
        })
      ).map((run) => run.id),
    );
    return rows.flatMap((row) =>
      ended.has(row.runId) || row.sandboxId === null || row.bindingTenantId === null || row.bindingProductId === null
        ? []
        : [
            {
              adapter: row.adapter,
              sandboxId: row.sandboxId,
              tenantId: row.bindingTenantId,
              productId: row.bindingProductId,
              hosts: row.bindingHosts,
              repositories: row.bindingRepositories,
            },
          ],
    );
  }
}
