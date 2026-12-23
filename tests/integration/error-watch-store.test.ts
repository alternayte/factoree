import { describe, expect, it } from "vitest";
import type { ToolError } from "~/domain/error-watch/error-tool.js";
import { ALERT_INTERVAL_MS, DAY_MS, HOUR_MS } from "~/domain/error-watch/error-watch.js";
import type { ErrorSourceInput } from "~/domain/error-watch/source-settings.js";
import type { FactoreePrismaClient } from "~/persistence/prisma/client.js";
import { PrismaErrorWatchStore } from "~/persistence/prisma/error-watch.prisma.js";
import { seedTenantProjectAndRun, withDatabase } from "./support/database.js";

const NOW = new Date("2026-12-23T12:30:00Z");
const HOUR = new Date("2026-12-23T12:00:00Z");
const SETTINGS = { minEvents: 10, dailyIssueCap: 1, dailyCostCapUsd: 20 };
const SOURCE: ErrorSourceInput = {
  name: "Production",
  tool: "sentry",
  settings: { url: "https://us.sentry.io", organization: "acme" },
  secrets: { token: "SENTRY_TOKEN" },
  environments: ["production"],
  serviceRules: [],
  enabled: true,
};

const toolError = (id: string, change: Partial<ToolError> = {}): ToolError => ({
  id,
  errorClass: "TypeError",
  message: "x is null",
  service: "api",
  url: null,
  users: 1,
  events: 12,
  firstSeenAt: NOW,
  lastSeenAt: NOW,
  ...change,
});

const setUp = async (prisma: FactoreePrismaClient) => {
  const ids = await seedTenantProjectAndRun(prisma);
  const store = new PrismaErrorWatchStore(prisma);
  const source = (await store.createSource(ids.tenantId, ids.productId, SOURCE))!;
  const read = async (errors: ToolError[], now = NOW, hour = HOUR) =>
    store.applyRead({ source: (await store.source(ids.tenantId, source.id))!, reads: [{ range: { from: hour, to: now }, errors }], minEvents: SETTINGS.minEvents, now });
  const match = async () => {
    for (const error of await store.toMatch(ids.productId)) await store.setMatch(error.id, { repository: "acme/shop", match: "link" }, NOW);
  };
  const claim = async (now = NOW, settings = SETTINGS) => {
    const claimed = await store.claimNext(ids.productId, settings, now);
    if (claimed.kind !== "started") throw new Error(claimed.kind);
    return claimed.investigation;
  };
  return { ...ids, store, source, read, match, claim };
};

/** docs/specs/error-watch.md, against PostgreSQL. */
describe("the error watch store", () => {
  it("counts an hour once when it reads it twice, and gives one error one issue", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, store, read, match, claim } = await setUp(prisma);
      expect((await read([toolError("1", { events: 6 })])).chosen).toBe(0);
      expect((await read([toolError("1", { events: 6 })])).chosen).toBe(0);
      expect((await read([toolError("1")])).chosen).toBe(1);
      await match();
      const investigation = await claim();
      await store.recordIssue(investigation.id, { id: "issue-1", identifier: "FAC-1", url: "https://linear.invalid/FAC-1", createdBy: null, delegated: true }, NOW);
      await store.finish(investigation.id, { status: "finished", outcome: "cause", reason: null }, NOW);
      expect((await read([toolError("1", { events: 9_000 })])).chosen).toBe(0);
      const { errors, total } = await store.list(tenantId, { limit: 50, offset: 0 });
      expect(total).toBe(1);
      expect(errors[0]).toMatchObject({ state: "issue", events: 9_000 });
    });
  });

  it("investigates one error at a time, new before old, and holds the next one at the daily issue cap", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId, store, read, match, claim } = await setUp(prisma);
      const old = new Date(Date.now() - 30 * DAY_MS);
      await read([toolError("old", { users: 500, firstSeenAt: old }), toolError("new", { firstSeenAt: new Date(Date.now() + HOUR_MS) })]);
      expect((await store.claimNext(productId, SETTINGS, NOW)).kind).toBe("none");
      await match();
      const [first, second] = await Promise.all([store.claimNext(productId, SETTINGS, NOW), store.claimNext(productId, SETTINGS, NOW)]);
      expect([first.kind, second.kind].sort()).toEqual(["none", "started"]);
      const started = first.kind === "started" ? first : second;
      if (started.kind !== "started") throw new Error(started.kind);
      const { error } = (await store.investigation(started.investigation.id))!;
      expect(error.toolErrorId).toBe("new");
      await store.recordIssue(started.investigation.id, { id: "issue-1", identifier: "FAC-1", url: "https://linear.invalid/FAC-1", createdBy: null, delegated: false }, NOW);
      await store.finish(started.investigation.id, { status: "finished", outcome: "cause", reason: null }, NOW);
      expect((await store.claimNext(productId, SETTINGS, NOW)).kind).toBe("waiting");
      const waiting = (await store.list(tenantId, { states: ["waiting"], limit: 50, offset: 0 })).errors[0]!;
      expect(waiting.waitReason).toContain("1 error issues of today");
      const next = await claim(new Date(NOW.getTime() + DAY_MS));
      expect(next.errorId).toBe(waiting.id);
      // The cost cap holds an investigation too.
      await store.addCost(next.id, 25);
      await store.finish(next.id, { status: "finished", outcome: "inconclusive", reason: "r" }, NOW);
      expect(await store.leftToday(productId, SETTINGS.dailyCostCapUsd, new Date(NOW.getTime() + DAY_MS))).toBeLessThanOrEqual(0);
    });
  });

  it("asks a person for a repository, and reads the choice of another tenant as no error", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId, store, read } = await setUp(prisma);
      const other = await seedTenantProjectAndRun(prisma);
      await read([toolError("1")]);
      const [error] = await store.toMatch(productId);
      await store.setMatch(error!.id, null, NOW);
      expect((await store.claimNext(productId, SETTINGS, NOW)).kind).toBe("none");
      expect(await store.view(other.tenantId, error!.id)).toBeNull();
      expect(await store.chooseRepository(other.tenantId, error!.id, "acme/shop", NOW)).toBe(false);
      expect(await store.dismiss(other.tenantId, error!.id, "someone", NOW)).toBe(false);
      expect(await store.chooseRepository(tenantId, error!.id, "acme/shop", NOW)).toBe(true);
      expect((await store.claimNext(productId, SETTINGS, NOW)).kind).toBe("started");
    });
  });

  it("starts one check in 5 minutes from an alert, and none with a wrong token", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId, store, source } = await setUp(prisma);
      const at = (ms: number) => new Date(NOW.getTime() + ms);
      expect((await store.claimAlert(source.id, "a".repeat(64), NOW)).kind).toBe("unauthorized");
      await store.setAlertToken(tenantId, source.id, "a".repeat(64));
      expect((await store.claimAlert(source.id, "b".repeat(64), NOW)).kind).toBe("unauthorized");
      expect((await store.claimAlert("not-a-uuid", "a".repeat(64), NOW)).kind).toBe("unauthorized");
      expect(await store.claimAlert(source.id, "a".repeat(64), NOW)).toEqual({ kind: "claimed", productId });
      expect((await store.claimAlert(source.id, "a".repeat(64), at(ALERT_INTERVAL_MS - 1_000))).kind).toBe("limited");
      expect((await store.claimAlert(source.id, "a".repeat(64), at(ALERT_INTERVAL_MS + 1_000))).kind).toBe("claimed");
    });
  });
});
