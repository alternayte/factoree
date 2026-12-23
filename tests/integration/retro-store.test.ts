import { describe, expect, it } from "vitest";
import type { ObjectStore } from "~/adapters/s3/s3-object-store.js";
import { PrismaRetroGatewayStore, PrismaRetroStore, PrismaSignalSourceStore, PrismaTranscriptStore } from "~/persistence/prisma/retro.prisma.js";
import { withDatabase, seedTenantProjectAndRun } from "./support/database.js";
import { retroReadStartOf } from "~/domain/retro/retro-export.js";

/** docs/specs/retro-agent.md. The retro store: the run window, title dedupe and retention. */
describe("retro store", () => {
  it("reads the bearer secret of an earlier release as a header, and keeps it for its pods (DI-21.597)", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId } = await seedTenantProjectAndRun(prisma);
      const store = new PrismaSignalSourceStore(prisma);
      const row = await prisma.signalSource.create({ data: { tenantId, productId, name: "sentry", kind: "errors", endpoint: "https://mcp.test/mcp", secretName: "SENTRY_TOKEN" } });
      const [source] = await store.list(tenantId, productId);
      expect(source!.headers).toEqual([{ name: "Authorization", value: "Bearer {secret:SENTRY_TOKEN}" }]);

      const input = { name: "sentry", kind: "errors" as const, endpoint: "https://mcp.test/mcp", enabled: true, queries: [], tickedTools: [] };
      await store.update(tenantId, productId, row.id, { ...input, headers: source!.headers });
      expect((await prisma.signalSource.findUniqueOrThrow({ where: { id: row.id } })).secretName).toBe("SENTRY_TOKEN");
      // No header left means no credential: the old column must not bring the bearer back.
      expect((await store.update(tenantId, productId, row.id, { ...input, headers: [] }))!.headers).toEqual([]);
    });
  });

  it("exports only the ended runs of the product inside the window", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId, runId } = await seedTenantProjectAndRun(prisma);
      const windowStart = new Date("2026-11-18T09:00:00Z");
      const windowEnd = new Date("2026-11-25T09:00:00Z");
      await prisma.run.update({ where: { id: runId }, data: { status: "FAILED", completedAt: new Date("2026-11-20T09:00:00Z"), followUpReply: "use the staging seed" } });
      const store = new PrismaRetroStore(prisma);
      const inside = await store.exportRuns(tenantId, productId, windowStart, windowEnd, 200);
      expect(inside.map((run) => [run.id, run.followUpReply])).toEqual([[runId, "use the staging seed"]]);
      // A run that ended at the start of the window belongs to the retro before it.
      await prisma.run.update({ where: { id: runId }, data: { completedAt: windowStart } });
      expect(await store.exportRuns(tenantId, productId, windowStart, windowEnd, 200)).toEqual([]);
      // A run still open is no retro input.
      await prisma.run.update({ where: { id: runId }, data: { status: "IMPLEMENTING", completedAt: new Date("2026-11-20T09:00:00Z") } });
      expect(await store.exportRuns(tenantId, productId, windowStart, windowEnd, 200)).toEqual([]);
    });
  });

  it("bounds a first retro to 7 days and exports the release of each run (GitHub issue 182, DI-21.410, DI-21.411)", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId, runId } = await seedTenantProjectAndRun(prisma);
      const windowEnd = new Date("2026-11-25T09:00:00Z");
      await prisma.run.update({
        where: { id: runId },
        data: { status: "FAILED", completedAt: new Date("2026-11-20T09:00:00Z"), factoreeVersion: "0.35.0", factoreeCommit: "abc1234" },
      });
      const old = await prisma.run.create({
        data: { tenantId, productId, linearAgentSessionId: `old-${runId}`, temporalWorkflowId: `old-${runId}`, status: "FAILED", autonomyLevel: "L2", completedAt: new Date("2026-11-17T09:00:00Z") },
      });
      const store = new PrismaRetroStore(prisma);
      const first = await store.exportRuns(tenantId, productId, retroReadStartOf(null, windowEnd), windowEnd, 200);
      expect(first.map((run) => [run.id, run.factoreeVersion, run.factoreeCommit])).toEqual([[runId, "0.35.0", "abc1234"]]);
      // A later retro with a window start still reads every run after it, with no release on an old run.
      const later = await store.exportRuns(tenantId, productId, new Date("2026-11-10T09:00:00Z"), windowEnd, 200);
      expect(later.map((run) => [run.id, run.factoreeVersion])).toEqual([
        [runId, "0.35.0"],
        [old.id, null],
      ]);
    });
  });

  it("shows the release range of the cited runs on a finding (GitHub issue 182, DI-21.412)", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId, runId } = await seedTenantProjectAndRun(prisma);
      await prisma.run.update({ where: { id: runId }, data: { factoreeVersion: "0.36.0" } });
      const older = await prisma.run.create({
        data: { tenantId, productId, linearAgentSessionId: `a-${runId}`, temporalWorkflowId: `a-${runId}`, status: "FAILED", autonomyLevel: "L2", factoreeVersion: "0.35.10" },
      });
      // A build with no FACTOREE_VERSION records `dev`, which is no release and no older than one.
      const dev = await prisma.run.create({
        data: { tenantId, productId, linearAgentSessionId: `c-${runId}`, temporalWorkflowId: `c-${runId}`, status: "FAILED", autonomyLevel: "L2", factoreeVersion: "dev" },
      });
      const unknown = await prisma.run.create({
        data: { tenantId, productId, linearAgentSessionId: `b-${runId}`, temporalWorkflowId: `b-${runId}`, status: "FAILED", autonomyLevel: "L2" },
      });
      const store = new PrismaRetroStore(prisma);
      const retro = await store.start({ tenantId, workflowId: `retro-v-${runId}`, trigger: "manual", windowStart: null, windowEnd: new Date(), promptVersion: "retro@3", productIds: [productId] });
      const finding = { description: "d", signalResultIds: [], webResultIds: [], repositories: [], duplicateOfId: null };
      await store.storeFindings({
        tenantId,
        retroId: retro.id,
        productId,
        findings: [
          { ...finding, kind: "factory" as const, title: "cites four runs", runIds: [runId, older.id, unknown.id, dev.id] },
          { ...finding, kind: "idea" as const, title: "cites no run", runIds: [] },
        ],
      });
      const detail = await store.detail(tenantId, retro.id);
      const ranges = new Map(detail?.findings.map((entry) => [entry.title, entry.runVersionRange]));
      // 0.35.10 is older than 0.36.0: releases sort by number, not by text.
      expect(ranges.get("cites four runs")).toEqual({ oldest: "0.35.10", newest: "0.36.0", unknownRuns: 1, unknownBuilds: 1 });
      expect(ranges.get("cites no run")).toBeNull();
    });
  });

  it("stores a finding whose title an open finding holds as already proposed", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId } = await seedTenantProjectAndRun(prisma);
      const store = new PrismaRetroStore(prisma);
      const start = (workflowId: string) =>
        store.start({ tenantId, workflowId, trigger: "manual", windowStart: null, windowEnd: new Date(), promptVersion: "retro@1", productIds: [productId] });
      const finding = { kind: "factory" as const, title: "The seed  step times out", description: "d", runIds: [], signalResultIds: [], webResultIds: [], repositories: [] };
      const first = await start("retro-a");
      await store.storeFindings({ tenantId, retroId: first.id, productId, findings: [{ ...finding, duplicateOfId: null }] });
      const open = await store.openFindingsByTitle(tenantId, productId);
      const original = open.get("the seed step times out");
      expect(original).toBeDefined();
      const second = await start("retro-b");
      await store.storeFindings({ tenantId, retroId: second.id, productId, findings: [{ ...finding, title: "the seed step times out", duplicateOfId: original! }] });
      const detail = await store.detail(tenantId, second.id);
      expect(detail?.findings.map((entry) => [entry.status, entry.duplicateOfId, entry.duplicateOfRetroId])).toEqual([
        ["already_proposed", original, first.id],
      ]);
      // A start with the same workflow id reads the same retro.
      expect((await start("retro-a")).id).toBe(first.id);
    });
  });

  it("pages the retros newest first by cursor", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId } = await seedTenantProjectAndRun(prisma);
      const store = new PrismaRetroStore(prisma);
      const ids: string[] = [];
      for (const [index, workflowId] of ["retro-1", "retro-2", "retro-3"].entries()) {
        const retro = await store.start({ tenantId, workflowId, trigger: "manual", windowStart: null, windowEnd: new Date(), promptVersion: "retro@1", productIds: [productId] });
        await prisma.retro.update({ where: { id: retro.id }, data: { startedAt: new Date(Date.UTC(2026, 10, 20 + index)) } });
        ids.push(retro.id);
      }
      const first = await store.list(tenantId, 2);
      expect(first.items.map((retro) => retro.id)).toEqual([ids[2], ids[1]]);
      const second = await store.list(tenantId, 2, first.nextCursor!);
      expect(second).toEqual({ items: [expect.objectContaining({ id: ids[0] })], nextCursor: null });
      // A cursor of another tenant's retro reads nothing.
      expect(await store.list("another-tenant", 2, ids[0])).toEqual({ items: [], nextCursor: null });
    });
  });

  // docs/specs/retro-web-research.md. One statement takes a call and its cost, so a limit and the
  // cost cap hold, and an ended session takes nothing.
  it("reserves gateway calls up to the limit and the cost cap", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId } = await seedTenantProjectAndRun(prisma);
      const retro = await new PrismaRetroStore(prisma).start({ tenantId, workflowId: "retro-g", trigger: "manual", windowStart: null, windowEnd: new Date(), promptVersion: "retro@2", productIds: [productId] });
      const store = new PrismaRetroGatewayStore(prisma);
      const now = new Date();
      const id = await store.open({ tenantId, retroId: retro.id, productId, tokenSha256: "sha-1", webResearch: true, costLeftUsd: 0.02, expiresAt: new Date(now.getTime() + 60_000) });
      expect(await store.reserve(id, "searches", 2, 0.007, now)).toBe(true);
      expect(await store.reserve(id, "searches", 2, 0.007, now)).toBe(true);
      // The limit of 2 searches holds.
      expect(await store.reserve(id, "searches", 2, 0.007, now)).toBe(false);
      // 0.014 spent: one more 0.007 page passes the 0.02 cap.
      expect(await store.reserve(id, "pages", 40, 0.007, now)).toBe(false);
      expect(await store.reserve(id, "pages", 40, 0.001, now)).toBe(true);
      const [session] = await store.storeWebResults({ id, tenantId, retroId: retro.id, productId }, [
        { kind: "search", query: "q", url: "https://example.com/a", title: "A", publishedDate: null, content: "snippet", sha256: "x" },
      ]);
      expect(await store.searched(id, "https://example.com/a")).toBe(true);
      expect(await store.searched(id, "https://example.com/b")).toBe(false);
      const evidence = await store.evidence(id);
      expect(evidence.webResultIds).toEqual([session!.id]);
      expect(evidence.spentUsd).toBeCloseTo(0.015);
      await store.end(id, now);
      expect(await store.reserve(id, "signalCalls", 50, 0, now)).toBe(false);
    });
  });

  it("deletes kept transcripts and signal results past the product's retention", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId, runId } = await seedTenantProjectAndRun(prisma);
      await prisma.product.update({ where: { id: productId }, data: { retroRetentionDays: 7 } });
      const transcripts = new PrismaTranscriptStore(prisma, () => Promise.resolve(null));
      await transcripts.keep({ tenantId, productId, runId, role: "implementer", text: "old output", idempotencyKey: "old" });
      await transcripts.keep({ tenantId, productId, runId, role: "implementer", text: "new output", idempotencyKey: "new" });
      const now = new Date();
      await prisma.agentTranscript.updateMany({ where: { idempotencyKey: "old" }, data: { createdAt: new Date(now.getTime() - 8 * 24 * 60 * 60_000) } });
      const store = new PrismaRetroStore(prisma);
      const retro = await store.start({ tenantId, workflowId: "retro-c", trigger: "manual", windowStart: null, windowEnd: now, promptVersion: "retro@1", productIds: [productId] });
      await store.storeSignalResults(tenantId, retro.id, productId, [
        { sourceName: "sentry", sourceKind: "errors", queryName: "new-issues", content: "TypeError", sha256: "x", bytes: 9 },
      ]);
      await prisma.signalResult.updateMany({ data: { createdAt: new Date(now.getTime() - 8 * 24 * 60 * 60_000) } });

      expect(await store.deleteExpired(now, null)).toEqual({ transcripts: 1, signalResults: 1, webResults: 0 });
      expect((await transcripts.forRun(tenantId, runId)).map((entry) => entry.text)).toEqual(["new output"]);
    });
  });

  // DI-21.591. An older release stored a count, so two rows can hold the same pair.
  it("never moves the number of a kept transcript, and never gives it to a later one", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId, runId } = await seedTenantProjectAndRun(prisma);
      const transcripts = new PrismaTranscriptStore(prisma, () => Promise.resolve(null));
      const keep = (text: string) => transcripts.keep({ tenantId, productId, runId, role: "reviewer", text, idempotencyKey: text });
      const kept = async () => (await transcripts.forRun(tenantId, runId)).map((entry) => [entry.text, entry.attempt]);
      await Promise.all(["a", "b", "c"].map(keep));
      expect((await kept()).map(([, attempt]) => attempt).sort()).toEqual([1, 2, 3]);

      await prisma.agentTranscript.deleteMany({ where: { idempotencyKey: "c" } });
      await prisma.agentTranscript.updateMany({ data: { attempt: 1 } });
      await prisma.agentTranscript.updateMany({ where: { idempotencyKey: "a" }, data: { createdAt: new Date(0) } });
      await prisma.run.updateMany({ data: { transcriptNumbers: {} } });
      expect(await kept()).toEqual([["a", 1], ["b", 2]]);
      await prisma.agentTranscript.deleteMany({ where: { idempotencyKey: "a" } });
      expect(await kept()).toEqual([["b", 2]]);
      await prisma.agentTranscript.deleteMany({});
      await keep("d");
      expect(await kept()).toEqual([["d", 3]]);
    });
  });

  // DI-21.591. The bytes of a large transcript must not depend on the lock or on a transaction limit.
  it("stores the bytes while another session holds the number lock, and numbers the row later", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId, runId } = await seedTenantProjectAndRun(prisma);
      const transcripts = new PrismaTranscriptStore(prisma, () => Promise.resolve(null));
      let keeping: Promise<void> = Promise.resolve();
      await prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`agent-transcript:${runId}`}))::text AS "locked"`;
          keeping = transcripts.keep({ tenantId, productId, runId, role: "reviewer", text: "output", idempotencyKey: "one" });
          await expect.poll(() => tx.agentTranscript.count({ where: { attempt: 0, gzip: { not: null } } }), { timeout: 10_000 }).toBe(1);
        },
        { timeout: 20_000 },
      );
      await keeping;
      // A worker that stops before the numbering leaves this row. The next read gives the number.
      await prisma.agentTranscript.updateMany({ data: { attempt: 0 } });
      expect((await transcripts.list(tenantId, runId)).map((entry) => entry.attempt)).toEqual([2]);
      expect(await transcripts.read(tenantId, runId, "reviewer", 2)).toMatchObject({ status: "read", text: "output" });
    });
  });

  it("says that the object of a kept transcript is gone, and tells that from a store that does not answer", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId, runId } = await seedTenantProjectAndRun(prisma);
      const objects = new Map<string, Buffer>();
      let down = false;
      const bucket: ObjectStore = {
        put: (key, body) => (objects.set(key, body), Promise.resolve()),
        get: (key) => (down ? Promise.reject(new Error("503 SlowDown")) : Promise.resolve(objects.get(key) ?? null)),
        delete: (key) => (objects.delete(key), Promise.resolve()),
      };
      const transcripts = new PrismaTranscriptStore(prisma, () => Promise.resolve(bucket));
      const keep = () => transcripts.keep({ tenantId, productId, runId, role: "reviewer", text: "output", idempotencyKey: "one" });
      await keep();
      await keep();
      // The second write of one invocation leaves no object behind.
      expect(objects.size).toBe(1);
      expect(await transcripts.read(tenantId, runId, "reviewer", 1)).toMatchObject({ status: "read", text: "output", cut: false });
      expect(await transcripts.read("another-tenant", runId, "reviewer", 1)).toEqual({ status: "unknown" });
      down = true;
      expect(await transcripts.read(tenantId, runId, "reviewer", 1)).toEqual({ status: "unavailable", reason: "503 SlowDown" });
      down = false;
      objects.clear();
      expect(await transcripts.read(tenantId, runId, "reviewer", 1)).toEqual({ status: "gone" });
    });
  });
});
