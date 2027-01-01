import { Prisma } from "@prisma/client";
import { TERMINAL_RUN_STATUSES } from "~/domain/runs/run-status.js";
import { INVESTIGATION_DURATION_MS, parseErrorSandboxRunId } from "~/domain/error-watch/error-watch.js";
import { parseQaSandboxRunId, RECHECK_DURATION_MS, SWEEP_DURATION_MS } from "~/domain/qa-sweep/qa-sweep.js";
import { isBackgroundRunId } from "~/domain/runs/background-run.js";
import { isBackgroundSandboxRunId } from "~/domain/runs/background-sandbox.js";
import { parseTestReviewSandboxRunId } from "~/domain/test-review/test-review.js";
import type { BackgroundLeases } from "~/domain/runs/background-sandbox.js";
import { slotsFit, type RetainedSandbox, type SandboxLeaseStore, type SandboxReservation, type SlotLimits } from "~/domain/runs/sandbox-slots.js";
import { RUN_HELD_SLOTS } from "~/domain/runs/provider-selection.js";
import type { FactoreePrismaClient } from "./client.js";
import type { CredentialBindingRecord, CredentialBindingStore } from "~/domain/runs/credential-egress.js";
import { BACKGROUND_RUN, isNoBackgroundRun } from "./background-run.js";

/** A reservation the create never bound. Its worker stopped between the reservation and the create. */
const UNBOUND_LEASE_MS = 15 * 60_000;

/** An eviction mark whose worker stopped before the delete ended. */
const STALE_EVICTION_MS = 10 * 60_000;

/** DI-21.730. A run asks for its slots every 30 seconds. One that is silent this long asks no more. */
const SLOT_WAIT_MS = 90_000;

/** The first part of the run id of every sandbox of a test review. */
const TEST_REVIEW = "test-review:%";
/** The first part of the run id of every sandbox of an error investigation. */
const ERROR_WATCH = "error-watch:%";
/** The first part of the run id of every sandbox of a QA sweep. */
const QA_SWEEP = "qa-sweep:%";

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
    // docs/specs/benchmark.md. A trial or a PR proof holds its slots just before its run exists. These stayed with none.
    await tx.$executeRaw`
      DELETE FROM "SandboxLease" l
      WHERE l."adapter" = ${adapter} AND l."held" AND l."sandboxId" IS NULL AND l."runId" LIKE ${BACKGROUND_RUN}
        AND l."createdAt" < ${new Date(now - UNBOUND_LEASE_MS)}
        AND NOT EXISTS (SELECT 1 FROM "Run" r WHERE r."id" = l."runId")`;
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
   * docs/specs/test-review.md, DI-21.551. True when a test review, an error investigation or a QA sweep may take one
   * more sandbox: it still runs, and no run waits for a slot. A re-check of a QA finding carries the id of the finding.
   */
  private async backgroundMayTake(tx: Transaction, runId: string): Promise<boolean> {
    const reviewId = parseTestReviewSandboxRunId(runId)?.reviewId ?? "";
    const investigationId = parseErrorSandboxRunId(runId)?.investigationId ?? "";
    const sweepId = parseQaSandboxRunId(runId)?.sweepId ?? "";
    const rows = await tx.$queryRaw<Array<{ may: boolean }>>`
      SELECT (EXISTS (SELECT 1 FROM "test_review" t WHERE t."id" = ${reviewId} AND t."status" = 'running' AND t."deadline_at" > ${new Date()})
          OR EXISTS (SELECT 1 FROM "error_investigation" e WHERE e."id" = ${investigationId} AND e."status" = 'running'
            AND e."started_at" > ${new Date(Date.now() - INVESTIGATION_DURATION_MS)})
          OR EXISTS (SELECT 1 FROM "qa_sweep" q WHERE q."id" = ${sweepId} AND q."status" = 'running'
            AND q."started_at" > ${new Date(Date.now() - SWEEP_DURATION_MS)})
          OR EXISTS (SELECT 1 FROM "qa_finding" f WHERE f."id" = ${sweepId} AND f."recheck_started_at" > ${new Date(Date.now() - RECHECK_DURATION_MS)})) AS "may"`;
    return rows[0]?.may === true && !(await this.runWaits(tx));
  }

  /** True when a run waits for its provider: it is PREPARING with no lease, or with only the sprite it kept during a question. A trial or a PR proof whose slots a run took is no such run. */
  private async runWaits(tx: Transaction): Promise<boolean> {
    const rows = await tx.$queryRaw<Array<{ waits: boolean }>>`
      SELECT EXISTS (
        SELECT 1 FROM "Run" r WHERE r."status" = 'PREPARING' AND ${isNoBackgroundRun("r")}
          AND (r."slots_returned_at" IS NOT NULL OR NOT EXISTS (SELECT 1 FROM "SandboxLease" l WHERE l."runId" = r."id"))
      ) AS "waits"`;
    return rows[0]?.waits !== false;
  }

  /**
   * docs/specs/benchmark.md. True when a trial or a PR proof may hold `count` slots: no run waits, the slots are free now,
   * and a full run still fits beside it. A run deletes a retained sandbox or the work sprite of a
   * waiting run for its room, so those count as free for that run. Background work deletes none.
   */
  private async backgroundRunFits(tx: Transaction, input: { adapter: string } & SlotLimits, count: number, used: { live: number; memoryMb: number }): Promise<boolean> {
    if (!slotsFit(input, used.live, used.memoryMb, count) || (await this.runWaits(tx))) return false;
    const [retained] = await tx.$queryRaw<Array<{ live: bigint; memory: bigint | null }>>`
      SELECT count(*) AS "live", sum(coalesce(l."memory_mb", ${input.fallbackMemoryMb})) AS "memory"
      FROM "SandboxLease" l
      JOIN "Run" r ON r."spriteId" = l."sandboxId" AND r."spriteAdapter" = l."adapter"
      WHERE l."adapter" = ${input.adapter} AND (r."status" IN (${TERMINAL}) OR r."slots_returned_at" IS NOT NULL)`;
    return slotsFit(input, used.live - Number(retained?.live ?? 0), used.memoryMb - Number(retained?.memory ?? 0), count + RUN_HELD_SLOTS);
  }

  /**
   * docs/specs/benchmark.md. A run takes the room of a trial or a PR proof as a whole, because one that lost a
   * sandbox cannot go on. Its unused slots go now, and its sandboxes go one at a time.
   */
  private async takeRun(tx: Transaction, adapter: string, runId: string): Promise<void> {
    await tx.sandboxLease.deleteMany({ where: { adapter, runId, sandboxId: null } });
    await tx.sandboxLease.updateMany({ where: { adapter, runId }, data: { held: false } });
    await tx.benchmarkTrial.updateMany({ where: { runs: { some: { id: runId } } }, data: { takenRunId: runId } });
    await tx.prProof.updateMany({ where: { runs: { some: { id: runId } } }, data: { takenRunId: runId } });
  }

  /**
   * docs/specs/test-review.md, DI-21.551. Marks the newest sandbox of a test review, an error
   * investigation, a QA sweep or a trial for deletion, when all these sandboxes hold enough room for what the caller asks.
   * Else null: the work is then not lost for a caller that still does not fit. "freed" when the unused
   * slots of a trial were room enough.
   */
  private async backgroundVictim(tx: Transaction, limits: { adapter: string } & SlotLimits, count: number, now: number, used: { live: number; memoryMb: number }): Promise<SandboxReservation | "freed" | null> {
    const [background] = await tx.$queryRaw<Array<{ live: bigint; memory: bigint | null }>>`
      SELECT count(*) AS "live", sum(coalesce("memory_mb", ${limits.fallbackMemoryMb})) AS "memory"
      FROM "SandboxLease" WHERE "adapter" = ${limits.adapter} AND ("runId" LIKE ${TEST_REVIEW} OR "runId" LIKE ${ERROR_WATCH} OR "runId" LIKE ${QA_SWEEP} OR "runId" LIKE ${BACKGROUND_RUN})`;
    if (!slotsFit(limits, used.live - Number(background?.live ?? 0), used.memoryMb - Number(background?.memory ?? 0), count)) return null;
    // The rest of a trial that a run already took goes first, then the newest.
    const [victim] = await tx.$queryRaw<Array<{ leaseId: string; sandboxId: string | null; runId: string; tenantId: string }>>`
      SELECT l."id" AS "leaseId", l."sandboxId", l."runId", coalesce(t."tenant_id", e."tenant_id", q."tenant_id", f."tenant_id", r."tenantId", '') AS "tenantId"
      FROM "SandboxLease" l
      LEFT JOIN "test_review" t ON l."runId" LIKE ${TEST_REVIEW} AND t."id" = split_part(l."runId", ':', 2)
      LEFT JOIN "error_investigation" e ON l."runId" LIKE ${ERROR_WATCH} AND e."id" = split_part(l."runId", ':', 2)
      LEFT JOIN "qa_sweep" q ON l."runId" LIKE ${QA_SWEEP} AND q."id" = split_part(l."runId", ':', 2)
      LEFT JOIN "qa_finding" f ON l."runId" LIKE ${QA_SWEEP} AND f."id" = split_part(l."runId", ':', 2)
      LEFT JOIN "Run" r ON l."runId" LIKE ${BACKGROUND_RUN} AND r."id" = l."runId"
      WHERE l."adapter" = ${limits.adapter}
        AND (l."runId" LIKE ${BACKGROUND_RUN} OR (l."sandboxId" IS NOT NULL AND (t."id" IS NOT NULL OR e."id" IS NOT NULL OR q."id" IS NOT NULL OR f."id" IS NOT NULL)))
        AND (l."evictingSince" IS NULL OR l."evictingSince" < ${new Date(now - STALE_EVICTION_MS)})
      ORDER BY (l."runId" LIKE ${BACKGROUND_RUN} AND NOT l."held") DESC, l."createdAt" DESC, l."id" DESC
      LIMIT 1`;
    if (victim === undefined) return null;
    if (isBackgroundRunId(victim.runId)) {
      await this.takeRun(tx, limits.adapter, victim.runId);
      const left = await this.used(tx, limits.adapter, limits.fallbackMemoryMb);
      if (slotsFit(limits, left.live, left.memoryMb, count)) return "freed";
      // The unused slot is gone, so the next victim is another sandbox of the trial, or other work.
      if (victim.sandboxId === null) return this.backgroundVictim(tx, limits, count, now, left);
    }
    if (victim.sandboxId === null) return null;
    await tx.sandboxLease.update({ where: { id: victim.leaseId }, data: { evictingSince: new Date(now) } });
    // DI-21.566. The lease goes with the sandbox, and the count stays for the activity that loses it.
    await tx.testReview.updateMany({ where: { id: parseTestReviewSandboxRunId(victim.runId)?.reviewId ?? "" }, data: { evictions: { increment: 1 } } });
    await tx.errorInvestigation.updateMany({ where: { id: parseErrorSandboxRunId(victim.runId)?.investigationId ?? "" }, data: { evictions: { increment: 1 } } });
    await tx.qaSweep.updateMany({ where: { id: parseQaSandboxRunId(victim.runId)?.sweepId ?? "" }, data: { evictions: { increment: 1 } } });
    await tx.qaFinding.updateMany({ where: { id: parseQaSandboxRunId(victim.runId)?.sweepId ?? "" }, data: { recheckEvictions: { increment: 1 } } });
    return { kind: "evict", victim: { ...victim, sandboxId: victim.sandboxId, adapter: limits.adapter } };
  }

  /**
   * docs/specs/waiting-slot.md. Marks the oldest work sprite of a run that waits for an answer for
   * deletion, when these sprites and the background work hold enough room for what the caller asks. Only
   * a run takes one. The waiting run forgets its sprite now, so its answer finds none, and the lease is
   * marked for the reaper, which deletes the sandbox when this worker stops before it does.
   */
  private async waitingVictim(tx: Transaction, limits: { adapter: string; runId: string } & SlotLimits, count: number, now: number, used: { live: number; memoryMb: number }): Promise<SandboxReservation | null> {
    if ((await tx.run.count({ where: { id: limits.runId } })) === 0) return null;
    const waiting = await tx.$queryRaw<Array<{ leaseId: string; sandboxId: string; runId: string; tenantId: string; memoryMb: number }>>`
      SELECT l."id" AS "leaseId", l."sandboxId", r."id" AS "runId", r."tenantId", coalesce(l."memory_mb", ${limits.fallbackMemoryMb})::int AS "memoryMb"
      FROM "SandboxLease" l
      JOIN "Run" r ON r."spriteId" = l."sandboxId" AND r."spriteAdapter" = l."adapter"
      WHERE l."adapter" = ${limits.adapter} AND r."slots_returned_at" IS NOT NULL AND r."status" NOT IN (${TERMINAL})
        AND r."id" <> ${limits.runId} AND l."evictingSince" IS NULL
      ORDER BY r."slots_returned_at" ASC, l."id" ASC`;
    const [victim] = waiting;
    if (victim === undefined) return null;
    const [background] = await tx.$queryRaw<Array<{ live: bigint; memory: bigint | null }>>`
      SELECT count(*) AS "live", sum(coalesce("memory_mb", ${limits.fallbackMemoryMb})) AS "memory"
      FROM "SandboxLease" WHERE "adapter" = ${limits.adapter} AND ("runId" LIKE ${TEST_REVIEW} OR "runId" LIKE ${ERROR_WATCH} OR "runId" LIKE ${QA_SWEEP} OR "runId" LIKE ${BACKGROUND_RUN})`;
    const live = used.live - waiting.length - Number(background?.live ?? 0);
    const memoryMb = used.memoryMb - waiting.reduce((sum, row) => sum + row.memoryMb, 0) - Number(background?.memory ?? 0);
    if (!slotsFit(limits, live, memoryMb, count)) return null;
    await tx.sandboxLease.update({ where: { id: victim.leaseId }, data: { evictingSince: new Date(now), destroyFailedAt: new Date(now) } });
    await tx.run.update({ where: { id: victim.runId }, data: { spriteId: null, spriteAdapter: null, spriteRetainUntil: null } });
    return { kind: "evict", victim: { leaseId: victim.leaseId, sandboxId: victim.sandboxId, runId: victim.runId, tenantId: victim.tenantId, adapter: limits.adapter, waiting: true } };
  }

  /**
   * Marks the oldest retained sandbox of the provider for deletion by this caller, then the work sprite
   * of a run that waits for an answer, then a sandbox of a test review, of an error investigation, of a QA sweep or of a trial, or answers full. "freed": the
   * room is there now, with no sandbox to delete.
   */
  private async victim(tx: Transaction, input: { adapter: string; runId: string } & SlotLimits, count: number, now: number, used: { live: number; memoryMb: number }): Promise<SandboxReservation | "freed"> {
    const { adapter } = input;
    const full: SandboxReservation = { kind: "full", live: used.live, memoryMb: used.memoryMb };
    // DI-21.551. Background work deletes no sandbox for their own room, a retained one of a run included.
    if (isBackgroundSandboxRunId(input.runId)) return full;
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
    if (victim === undefined) return (await this.waitingVictim(tx, input, count, now, used)) ?? (await this.backgroundVictim(tx, input, count, now, used)) ?? full;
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
      // A trial or a PR proof uses only the slots that it held at its start.
      if (isBackgroundRunId(input.runId) || (isBackgroundSandboxRunId(input.runId) && !(await this.backgroundMayTake(tx, input.runId)))) {
        return { kind: "full", live: used.live, memoryMb: used.memoryMb };
      }
      const next = slotsFit(input, used.live, used.memoryMb, 1) ? "freed" : await this.victim(tx, input, 1, now, used);
      if (next !== "freed") return next;
      const lease = await tx.sandboxLease.create({ data: { adapter: input.adapter, runId: input.runId, memoryMb: input.memoryMb } });
      return { kind: "granted", leaseId: lease.id };
    });
  }

  /**
   * DI-21.730. True when a run that was delegated earlier still asks this provider for its slots. The
   * free slots are for that run: without this, a run that starts just after a slot is free takes it first.
   */
  private async olderRunAsks(tx: Transaction, input: { adapter: string; runId: string }, now: number): Promise<boolean> {
    const rows = await tx.$queryRaw<Array<{ asks: boolean }>>`
      SELECT EXISTS (
        SELECT 1 FROM "sandbox_slot_wait" w
        JOIN "Run" older ON older."id" = w."runId"
        JOIN "Run" mine ON mine."id" = ${input.runId}
        WHERE w."adapter" = ${input.adapter} AND w."runId" <> mine."id" AND w."asked_at" > ${new Date(now - SLOT_WAIT_MS)}
          AND older."status" NOT IN (${TERMINAL})
          AND (older."createdAt", older."id") < (mine."createdAt", mine."id")
      ) AS "asks"`;
    return rows[0]?.asks === true;
  }

  /** DI-21.730. Notes that the run asked and holds no slots yet. Background work gives way to each run already. */
  private async noteAsk(tx: Transaction, input: { adapter: string; runId: string }, now: number): Promise<void> {
    if (isBackgroundSandboxRunId(input.runId)) return;
    await tx.$executeRaw`
      INSERT INTO "sandbox_slot_wait" ("tenant_id", "runId", "adapter", "asked_at")
      SELECT "tenantId", "id", ${input.adapter}, ${new Date(now)} FROM "Run" WHERE "id" = ${input.runId}
      ON CONFLICT ("runId", "adapter") DO UPDATE SET "asked_at" = EXCLUDED."asked_at"`;
  }

  async hold(input: { adapter: string; runId: string; count: number } & SlotLimits): Promise<SandboxReservation> {
    return await this.prisma.$transaction(async (tx) => {
      const answer = await this.tryHold(tx, input);
      // An eviction ends before the run asks again, and no later run may take the freed slot in between.
      if (answer.kind === "granted") await tx.sandboxSlotWait.deleteMany({ where: { runId: input.runId } });
      else await this.noteAsk(tx, input, Date.now());
      return answer;
    });
  }

  private async tryHold(tx: Transaction, input: { adapter: string; runId: string; count: number } & SlotLimits): Promise<SandboxReservation> {
    await this.lock(tx, input.adapter);
    const now = Date.now();
    await this.sweep(tx, input.adapter, now);
    // docs/specs/waiting-slot.md. A sprite that another run took during a question is no slot of this run.
    const owned = await tx.sandboxLease.count({ where: { adapter: input.adapter, runId: input.runId, evictingSince: null } });
    const missing = input.count - owned;
    if (missing <= 0) return { kind: "granted", leaseId: "" };
    const used = await this.used(tx, input.adapter, input.fallbackMemoryMb);
    if (isBackgroundRunId(input.runId) && !(await this.backgroundRunFits(tx, input, missing, used))) return { kind: "full", live: used.live, memoryMb: used.memoryMb };
    // DI-21.730. No victim either: the older run deletes what it needs.
    if (await this.olderRunAsks(tx, input, now)) return { kind: "full", live: used.live, memoryMb: used.memoryMb };
    const next = slotsFit(input, used.live, used.memoryMb, missing) ? "freed" : await this.victim(tx, input, missing, now, used);
    if (next !== "freed") return next;
    await tx.sandboxLease.createMany({
      data: Array.from({ length: missing }, () => ({ adapter: input.adapter, runId: input.runId, held: true, memoryMb: input.memoryMb })),
    });
    // docs/specs/waiting-slot.md. The run holds its slots again, so no other run can take its sprite.
    const { count: resumed } = await tx.run.updateMany({ where: { id: input.runId, slotsReturnedAt: { not: null } }, data: { slotsReturnedAt: null } });
    if (resumed > 0) await tx.sandboxLease.updateMany({ where: { adapter: input.adapter, runId: input.runId, sandboxId: { not: null }, evictingSince: null }, data: { held: true } });
    return { kind: "granted", leaseId: "" };
  }

  async heldProviderOf(runId: string): Promise<string | null> {
    const lease = await this.prisma.sandboxLease.findFirst({ where: { runId, held: true }, orderBy: { createdAt: "asc" } });
    return lease?.adapter ?? null;
  }

  async waitingProviderOf(runId: string): Promise<string | null> {
    const run = await this.prisma.run.findUnique({ where: { id: runId }, select: { slotsReturnedAt: true, spriteId: true, spriteAdapter: true } });
    return run === null || run.slotsReturnedAt === null || run.spriteId === null ? null : run.spriteAdapter;
  }

  async releaseHolds(runId: string): Promise<void> {
    await this.prisma.sandboxLease.deleteMany({ where: { runId, held: true, sandboxId: null } });
  }

  async usage(): Promise<Record<string, { live: number; retained: number }>> {
    const rows = await this.prisma.$queryRaw<Array<{ adapter: string; live: bigint; retained: bigint }>>`
      SELECT l."adapter",
             count(*) AS "live",
             count(r."id") FILTER (WHERE r."status" IN (${TERMINAL}) OR r."slots_returned_at" IS NOT NULL) AS "retained"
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
   * docs/specs/test-review.md, DI-21.551. A sandbox of background work that ended is
   * one too: its worker stopped before the delete, and no run names it.
   */
  async failedDestroys(limit: number): Promise<Array<{ adapter: string; sandboxId: string }>> {
    return this.prisma.$queryRaw<Array<{ adapter: string; sandboxId: string }>>`
      SELECT l."adapter", l."sandboxId" FROM "SandboxLease" l
      WHERE l."sandboxId" IS NOT NULL AND (
        l."destroy_failed_at" IS NOT NULL
        OR (l."runId" LIKE ${TEST_REVIEW} AND NOT EXISTS (
          SELECT 1 FROM "test_review" t WHERE t."id" = split_part(l."runId", ':', 2) AND t."status" = 'running'))
        OR (l."runId" LIKE ${ERROR_WATCH} AND NOT EXISTS (
          SELECT 1 FROM "error_investigation" e WHERE e."id" = split_part(l."runId", ':', 2) AND e."status" = 'running'))
        OR (l."runId" LIKE ${QA_SWEEP} AND NOT EXISTS (
          SELECT 1 FROM "qa_sweep" q WHERE q."id" = split_part(l."runId", ':', 2) AND q."status" = 'running')
          AND NOT EXISTS (SELECT 1 FROM "qa_finding" f WHERE f."id" = split_part(l."runId", ':', 2) AND f."recheck_started_at" IS NOT NULL))
        OR (l."runId" LIKE ${BACKGROUND_RUN} AND NOT EXISTS (
          SELECT 1 FROM "Run" r WHERE r."id" = l."runId" AND r."status" NOT IN (${TERMINAL})))
      )
      ORDER BY l."destroy_failed_at" ASC NULLS LAST, l."createdAt" ASC
      LIMIT ${limit}`;
  }
}

/** docs/specs/error-watch.md and docs/specs/qa-sweep.md. The live sandboxes of background work. */
export class PrismaBackgroundLeases implements BackgroundLeases {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  async sandboxesOf(prefix: string): Promise<Array<{ adapter: string; sandboxId: string }>> {
    const rows = await this.prisma.sandboxLease.findMany({ where: { runId: { startsWith: prefix }, sandboxId: { not: null } }, select: { adapter: true, sandboxId: true } });
    return rows.map((row) => ({ adapter: row.adapter, sandboxId: row.sandboxId! }));
  }

  async holdsSandbox(adapter: string, sandboxId: string): Promise<boolean> {
    return (await this.prisma.sandboxLease.count({ where: { adapter, sandboxId, evictingSince: null } })) > 0;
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
