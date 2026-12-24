import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startDatabase } from "./support/database.js";
import { createPrismaClient, type FactoreePrismaClient } from "~/persistence/prisma/client.js";
import { PrismaRunRepository } from "~/persistence/prisma/run-repository.prisma.js";
import { PrismaRunStopLog } from "~/persistence/prisma/run-stop.prisma.js";
import { PrismaWebhookLog } from "~/persistence/prisma/webhook-log.prisma.js";
import {
  PrismaProductRegistry,
  PrismaRepositoryRegistry,
  PrismaSecretStore,
  PrismaTenantRegistry,
} from "~/persistence/prisma/product-registry.prisma.js";
import { DelegationService } from "~/domain/runs/delegation-service.js";
import { DiscoveryService } from "~/domain/products/discovery-service.js";
import type { RepositoryDiscoveryClient } from "~/adapters/github/repository-discovery-client.js";
import type { LinearTeamLookup } from "~/adapters/linear/team-lookup.js";
import { buildServer } from "~/http/server.js";
import { createLogger } from "~/telemetry/logger.js";
import { Redactor } from "~/telemetry/redaction.js";
import { seedAdminKey, testAuth, testServerEnv, TEST_MASTER_KEY, unusedSetupCalls } from "./support/admin-access.js";

/**
 * docs/specs/results-page.md. GET /admin/results on seeded rows: each number, and the list behind
 * each number holds exactly the rows it counts. Each scenario sits in its own product, so the
 * product filter isolates its numbers.
 */

const WORKSPACE = "ws-results";
const STRANGER_WORKSPACE = "ws-results-stranger";
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

let prisma: FactoreePrismaClient;
let stop: () => Promise<void>;
let app: ReturnType<typeof buildServer>;
let auth: { authorization: string };
let strangerAuth: { authorization: string };
let tenantId: string;
let otherProductId: string;
const now = Date.now();
const ago = (ms: number) => new Date(now - ms);

const logger = createLogger({ level: "error", redactor: new Redactor(), sink: () => undefined });
const teams: LinearTeamLookup = {
  resolveTeamKey: (_tenantId, teamKey) => Promise.resolve({ id: `team-${teamKey.toLowerCase()}`, key: teamKey }),
  resolveTeamId: (_tenantId, teamId) => Promise.resolve({ id: teamId, key: teamId.toUpperCase() }),
};

const product = async (tenant: string, name: string) => {
  const created = await prisma.product.create({
    data: { tenantId: tenant, slug: name, name, linearTeamKey: name.toUpperCase(), linearTeamId: `team-${name}-${randomUUID()}` },
  });
  const repository = await prisma.repository.create({
    data: { tenantId: tenant, productId: created.id, fullName: `acme/${name}`, defaultBranch: "main", configSha: "a", githubInstallationId: "1" },
  });
  return { productId: created.id, repositoryId: repository.id };
};

const run = async (input: {
  productId: string;
  issue: string | null;
  session?: string;
  status: string;
  createdAt: Date;
  completedAt: Date | null;
  workflow?: string;
  failureCategory?: string;
  repairCount?: number;
  waitedMs?: number;
  followUpReply?: string;
  stopRequestedAt?: Date;
  draftRequestedAt?: Date;
}) =>
  (
    await prisma.run.create({
      data: {
        tenantId,
        productId: input.productId,
        linearIssueId: input.issue,
        linearAgentSessionId: input.session ?? `session-${input.issue ?? randomUUID()}`,
        temporalWorkflowId: input.workflow ?? `linear:${WORKSPACE}:${randomUUID()}`,
        status: input.status,
        autonomyLevel: "L2",
        createdAt: input.createdAt,
        completedAt: input.completedAt,
        failureCategory: input.failureCategory ?? null,
        repairCount: input.repairCount ?? 0,
        waitedMs: input.waitedMs ?? 0,
        followUpReply: input.followUpReply ?? null,
        stopRequestedAt: input.stopRequestedAt ?? null,
        draftRequestedAt: input.draftRequestedAt ?? null,
      },
    })
  ).id;

const session = async (runId: string, costUsd: number | null, createdAt: Date) =>
  prisma.agentSession.create({
    data: { tenantId, runId, role: "implementer", attempt: 1, runner: "claude", outcome: "finished", costUsd, idempotencyKey: randomUUID(), createdAt },
  });

let pullNumber = 0;
const pullRequest = async (input: { repositoryId: string; originRunId: string; state: string; createdAt: Date; closedAt: Date | null }) => {
  pullNumber += 1;
  return (
    await prisma.pullRequest.create({
      data: {
        tenantId,
        repositoryId: input.repositoryId,
        number: pullNumber,
        url: `https://github.com/acme/app/pull/${String(pullNumber)}`,
        headBranch: `b${String(pullNumber)}`,
        headSha: "s",
        baseBranch: "main",
        originRunId: input.originRunId,
        workflowId: `pr-${String(pullNumber)}`,
        state: input.state,
        createdAt: input.createdAt,
        closedAt: input.closedAt,
      },
    })
  ).id;
};

const event = (pullRequestId: string, kind: string, payload: Record<string, unknown>, receivedAt: Date) =>
  prisma.pullRequestEvent.create({
    data: { tenantId, pullRequestId, deliveryId: randomUUID(), kind, payload: { kind, ...payload }, receivedAt },
  });

const statusChanges = (runId: string, changes: Array<[string | null, string, Date]>) =>
  prisma.runStatusChange.createMany({
    data: changes.map(([fromStatus, toStatus, createdAt]) => ({ tenantId, runId, fromStatus, toStatus, createdAt })),
  });

const ids: Record<string, string> = {};

beforeAll(async () => {
  const database = await startDatabase();
  stop = database.stop;
  prisma = createPrismaClient(database.url);
  const access = testAuth(prisma, logger);
  auth = { authorization: `Bearer ${(await seedAdminKey(prisma, access.auth, { workspaces: [WORKSPACE] })).key}` };
  strangerAuth = {
    authorization: `Bearer ${(await seedAdminKey(prisma, access.auth, { workspaces: [STRANGER_WORKSPACE], admin: false })).key}`,
  };
  const tenants = new PrismaTenantRegistry(prisma, TEST_MASTER_KEY);
  tenantId = (await prisma.tenant.findUniqueOrThrow({ where: { linearWorkspaceId: WORKSPACE } })).id;
  const stranger = await prisma.tenant.findUniqueOrThrow({ where: { linearWorkspaceId: STRANGER_WORKSPACE } });
  otherProductId = (await prisma.product.create({
    data: { tenantId: stranger.id, slug: "other", name: "other", linearTeamKey: "OTHER", linearTeamId: "team-other" },
  })).id;

  // The seed writes its own status history, so the trigger stays off while it runs.
  await prisma.$executeRaw`ALTER TABLE "Run" DISABLE TRIGGER "run_status_change_trigger"`;

  // Merge rate: 6 merged and 2 closed unmerged, then 3 merged and 1 closed unmerged.
  const rate = await product(tenantId, "rate");
  ids.rate = rate.productId;
  const rateRun = await run({ productId: rate.productId, issue: "rate-1", status: "READY_FOR_HUMAN", createdAt: ago(20 * DAY), completedAt: ago(20 * DAY - HOUR) });
  for (let index = 0; index < 8; index += 1) {
    await pullRequest({
      repositoryId: rate.repositoryId,
      originRunId: rateRun,
      state: index < 6 ? "merged" : "closed",
      createdAt: ago(20 * DAY - 2 * HOUR),
      closedAt: ago((10 - index) * DAY),
    });
  }
  const few = await product(tenantId, "few");
  ids.few = few.productId;
  const fewRun = await run({ productId: few.productId, issue: "few-1", status: "READY_FOR_HUMAN", createdAt: ago(20 * DAY), completedAt: ago(20 * DAY - HOUR) });
  for (let index = 0; index < 4; index += 1) {
    await pullRequest({ repositoryId: few.repositoryId, originRunId: fewRun, state: index < 3 ? "merged" : "closed", createdAt: ago(20 * DAY - 2 * HOUR), closedAt: ago((10 - index) * DAY) });
  }

  // Cost: a failed run, its follow-up run and a merged pull request; and a run whose pull request
  // closed unmerged. A bring-current run with no session is no work.
  const cost = await product(tenantId, "cost");
  ids.cost = cost.productId;
  const failed = await run({
    productId: cost.productId,
    issue: "cost-1",
    status: "FAILED",
    failureCategory: "VERIFICATION",
    repairCount: 2,
    createdAt: ago(12 * DAY),
    completedAt: ago(10 * DAY),
  });
  await session(failed, 1, ago(11 * DAY));
  await session(failed, 0.5, ago(11 * DAY));
  const followUp = await run({
    productId: cost.productId,
    issue: "cost-1",
    status: "READY_FOR_HUMAN",
    createdAt: ago(9 * DAY),
    completedAt: ago(8 * DAY),
    followUpReply: "Use the other endpoint.",
    workflow: `linear:${WORKSPACE}:session-cost-1:follow-up:${failed}`,
  });
  await session(followUp, 2, ago(9 * DAY));
  await session(followUp, null, ago(9 * DAY));
  const merged = await pullRequest({ repositoryId: cost.repositoryId, originRunId: followUp, state: "merged", createdAt: ago(8 * DAY), closedAt: ago(5 * DAY) });
  ids.merged = merged;
  await run({
    productId: cost.productId,
    issue: "cost-1",
    status: "READY_FOR_HUMAN",
    createdAt: ago(6 * DAY),
    completedAt: ago(6 * DAY - HOUR),
    workflow: `linear:${WORKSPACE}:session-cost-1:pr-follow-up:bringcurrent`,
  });
  const unmerged = await run({ productId: cost.productId, issue: "cost-2", status: "READY_FOR_HUMAN", createdAt: ago(7 * DAY), completedAt: ago(6 * DAY) });
  ids.unmerged = unmerged;
  await session(unmerged, 4, ago(7 * DAY));
  await pullRequest({ repositoryId: cost.repositoryId, originRunId: unmerged, state: "closed", createdAt: ago(6 * DAY), closedAt: ago(3 * DAY) });

  // Human touches and human time: one question answered after 2 hours, then a "request changes"
  // review. An approval, a bot review and a plain comment are no touch.
  const touch = await product(tenantId, "touch");
  ids.touch = touch.productId;
  const t0 = now - 6 * DAY;
  const at = (minutes: number) => new Date(t0 + minutes * 60_000);
  const asked = await run({
    productId: touch.productId,
    issue: "touch-1",
    status: "READY_FOR_HUMAN",
    createdAt: at(0),
    completedAt: at(180),
    // docs/specs/unattended-runs.md, DI-21.515. 5 minutes for a slot, and the 2 hours of the question.
    waitedMs: 125 * 60_000,
  });
  ids.asked = asked;
  await statusChanges(asked, [
    [null, "RECEIVED", at(0)],
    ["RECEIVED", "REFINING", at(1)],
    ["REFINING", "WAITING_FOR_INPUT", at(2)],
    ["WAITING_FOR_INPUT", "REFINING", at(122)],
    ["REFINING", "PUBLISHING", at(160)],
    ["PUBLISHING", "READY_FOR_HUMAN", at(180)],
  ]);
  await session(asked, 1, at(130));
  const reviewed = await pullRequest({ repositoryId: touch.repositoryId, originRunId: asked, state: "open", createdAt: at(170), closedAt: null });
  const review = { action: "submitted", reviewId: 1, commitSha: "s", authorAssociation: "MEMBER", body: "no" };
  await event(reviewed, "review", { ...review, state: "changes_requested", reviewerLogin: "ann", reviewerType: "User" }, at(300));
  await event(reviewed, "review", { ...review, state: "changes_requested", reviewerLogin: "bot", reviewerType: "Bot" }, at(301));
  await event(reviewed, "review", { ...review, state: "approved", reviewerLogin: "bob", reviewerType: "User" }, at(302));
  await event(reviewed, "comment", { commentId: 1, authorLogin: "ann", authorType: "User", body: "nice", mentions: false, url: null }, at(303));
  // A PR follow-up run with a session counts; it ran after the pull request opened.
  const prFollowUp = await run({
    productId: touch.productId,
    issue: "touch-1",
    status: "ANSWERED",
    createdAt: at(310),
    completedAt: at(340),
    workflow: `linear:${WORKSPACE}:session-touch-1:pr-follow-up:abc`,
  });
  await session(prFollowUp, 0.25, at(311));
  ids.prFollowUp = prFollowUp;

  // docs/specs/unattended-runs.md. A recovery run that delivered, one that failed, and one a reply cancelled before its start.
  const recovery = await product(tenantId, "recovery");
  ids.recovery = recovery.productId;
  for (const [status, startedAt] of [["READY_FOR_HUMAN", ago(3 * DAY)], ["FAILED", ago(3 * DAY)], ["CANCELLED", null]] as const) {
    const first = await run({ productId: recovery.productId, issue: `recovery-${status}`, status: "FAILED", createdAt: ago(4 * DAY), completedAt: ago(4 * DAY - HOUR) });
    const second = await run({ productId: recovery.productId, issue: `recovery-${status}`, status, createdAt: ago(3 * DAY), completedAt: ago(3 * DAY - HOUR) });
    await prisma.run.update({ where: { id: second }, data: { recoveryOfRunId: first, startedAt } });
  }

  await prisma.$executeRaw`ALTER TABLE "Run" ENABLE TRIGGER "run_status_change_trigger"`;

  const products = new PrismaProductRegistry(prisma);
  app = buildServer({
    env: testServerEnv,
    version: "test",
    logger,
    prisma,
    settings: access.settings,
    auth: access.auth,
    setup: unusedSetupCalls,
    tenants,
    products,
    repositories: new PrismaRepositoryRegistry(prisma),
    linearTeams: teams,
    secrets: new PrismaSecretStore(prisma, TEST_MASTER_KEY),
    runs: new PrismaRunRepository(prisma),
    delegation: new DelegationService({
      tenants,
      products,
      repositories: new PrismaRepositoryRegistry(prisma),
      webhookLog: new PrismaWebhookLog(prisma),
      starter: {
        start: vi.fn(() => Promise.resolve(undefined)),
        signalStop: vi.fn(() => Promise.resolve(true)),
        signalHumanInput: vi.fn(() => Promise.resolve(true)),
        startDraft: vi.fn(() => Promise.resolve(true)),
      },
      stops: new PrismaRunStopLog(prisma),
      refusalNotifier: { postFailure: () => Promise.resolve(undefined), postResponse: () => Promise.resolve(undefined) },
      logger,
      repositoryBaseUrl: () => Promise.resolve("https://github.com"),
    }),
    discovery: new DiscoveryService(
      { listInstallationRepositories: () => Promise.reject(new Error("unused")), readConfig: () => Promise.reject(new Error("unused")), listFiles: () => Promise.reject(new Error("unused")) } satisfies RepositoryDiscoveryClient,
      products,
      new PrismaRepositoryRegistry(prisma),
      teams,
      logger,
    ),
    startInstallationSync: () => Promise.reject(new Error("unused")),
    recordPullRequestPreview: () => Promise.reject(new Error("unused")),
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
  await stop();
});

interface ListFilter {
  list: "runs" | "pullRequests";
  metric: string;
  productId: string | null;
  from: string;
  to: string;
  status?: string;
  failureCategory?: string;
}
interface NumberJson {
  value: number | null;
  count: number;
  list: ListFilter;
  weeks: Array<{ from: string; to: string; value: number | null; count: number; list: ListFilter }>;
}
type Results = Record<string, Record<string, NumberJson | Array<{ key: string; number: NumberJson }> | number>> & { weeks: unknown[] };

const results = async (productId?: string, days = 30): Promise<Results> => {
  const response = await app.inject({
    method: "GET",
    url: `/admin/results?linearWorkspaceId=${WORKSPACE}&days=${String(days)}${productId === undefined ? "" : `&productId=${productId}`}`,
    headers: auth,
  });
  expect(response.statusCode).toBe(200);
  return response.json<Results>();
};

const numberOf = (body: Results, group: string, key: string): NumberJson => body[group]![key] as NumberJson;

/** Every row of the list behind a filter, over every page. */
const listOf = async (filter: ListFilter): Promise<{ ids: string[]; total: number; items: Array<Record<string, unknown>> }> => {
  const items: Array<Record<string, unknown>> = [];
  let cursor: string | null = null;
  let total = -1;
  do {
    const query = new URLSearchParams({ linearWorkspaceId: WORKSPACE, metric: filter.metric, from: filter.from, to: filter.to, limit: "100" });
    if (filter.productId !== null) query.set("productId", filter.productId);
    if (filter.status !== undefined) query.set("status", filter.status);
    if (filter.failureCategory !== undefined) query.set("failureCategory", filter.failureCategory);
    if (cursor !== null) query.set("cursor", cursor);
    const path = filter.list === "runs" ? "/admin/runs" : "/admin/pull-requests";
    const response = await app.inject({ method: "GET", url: `${path}?${query.toString()}`, headers: auth });
    expect(response.statusCode).toBe(200);
    const page = response.json<{ items: Array<Record<string, unknown>>; nextCursor: string | null; total: number }>();
    items.push(...page.items);
    total = page.total;
    cursor = page.nextCursor;
  } while (cursor !== null);
  return { ids: items.map((item) => item.id as string), total, items };
};

const everyNumber = (body: Results): Array<[string, NumberJson]> =>
  ["throughput", "time", "quality", "cost", "humanTouches"].flatMap((group) =>
    Object.entries(body[group]!).flatMap(([key, value]): Array<[string, NumberJson]> => {
      if (typeof value === "number") return [];
      if (Array.isArray(value)) return value.map((part) => [`${group}.${key}.${part.key}`, part.number]);
      return [[`${group}.${key}`, value]];
    }),
  );

describe("GET /admin/results", () => {
  it("shows 4 pull requests and no merge rate under 5, and 75% over 6 merged and 2 closed unmerged", async () => {
    const few = await results(ids.few);
    expect(numberOf(few, "throughput", "mergeRate")).toMatchObject({ value: null, count: 4 });
    expect(numberOf(few, "throughput", "pullRequestsMerged").value).toBe(3);
    expect(numberOf(few, "throughput", "pullRequestsClosedUnmerged").value).toBe(1);

    const rate = await results(ids.rate);
    const mergeRate = numberOf(rate, "throughput", "mergeRate");
    expect(mergeRate).toMatchObject({ value: 0.75, count: 8 });
    // A week with fewer than 5 closed pull requests shows its count and no rate.
    expect(mergeRate.weeks.every((week) => week.count >= 5 || week.value === null)).toBe(true);
    expect(mergeRate.weeks.reduce((sum, week) => sum + week.count, 0)).toBe(8);
    // The merge rate opens the Pull requests list with those 8 pull requests.
    expect(mergeRate.list).toMatchObject({ list: "pullRequests", metric: "closed", productId: ids.rate });
    const list = await listOf(mergeRate.list);
    expect(list.total).toBe(8);
    expect(list.ids).toHaveLength(8);
  });

  it("counts the session cost of a failed run and its follow-up run under cost per merged pull request", async () => {
    const body = await results(ids.cost);
    expect(numberOf(body, "cost", "costPerMergedPullRequestUsd")).toMatchObject({ value: 3.5, count: 1 });
    const list = await listOf(numberOf(body, "cost", "costPerMergedPullRequestUsd").list);
    expect(list.ids).toEqual([ids.merged]);
    expect(list.items[0]?.costUsd).toBe(3.5);
    // The session with no cost adds nothing and is named.
    expect(body.cost!.sessionsWithoutCost).toBe(1);
  });

  it("counts a READY_FOR_HUMAN run whose pull request closed unmerged under closed unmerged and under work that did not merge", async () => {
    const body = await results(ids.cost);
    expect(numberOf(body, "throughput", "pullRequestsClosedUnmerged").value).toBe(1);
    const spent = numberOf(body, "cost", "spentOnUnmergedWorkUsd");
    expect(spent).toMatchObject({ value: 4, count: 1 });
    const list = await listOf(spent.list);
    expect(list.ids).toEqual([ids.unmerged]);
    expect(list.items[0]?.costUsd).toBe(4);
  });

  it("leaves a bring-current run with no session out of the counted runs, and keeps the run numbers of retroMetricsOf", async () => {
    const body = await results(ids.cost);
    expect(numberOf(body, "throughput", "runsEnded").value).toBe(3);
    expect(numberOf(body, "throughput", "workItemsDelegated").value).toBe(2);
    expect(numberOf(body, "quality", "firstPassRate")).toMatchObject({ value: null, count: 3 });
    expect(numberOf(body, "quality", "repairsPerRun").value).toBeCloseTo(2 / 3);
    expect(numberOf(body, "quality", "failedRuns").value).toBe(1);
    const byCategory = body.quality!.failedRunsByCategory as Array<{ key: string; number: NumberJson }>;
    expect(byCategory.map((part) => [part.key, part.number.value])).toEqual([["VERIFICATION", 1]]);
    expect(numberOf(body, "cost", "costPerRunUsd").value).toBeCloseTo((1.5 + 2 + 4) / 3);
    const byStatus = body.throughput!.runsByEndState as Array<{ key: string; number: NumberJson }>;
    expect(byStatus.map((part) => [part.key, part.number.value])).toEqual([
      ["FAILED", 1],
      ["READY_FOR_HUMAN", 2],
    ]);
  });

  it("counts an answer and a request-changes review as 2 human touches", async () => {
    const body = await results(ids.touch);
    expect(numberOf(body, "humanTouches", "touches")).toMatchObject({ value: 2, count: 1 });
    const list = await listOf(numberOf(body, "humanTouches", "touches").list);
    expect(list.ids).toEqual([ids.asked]);
    expect(list.items[0]?.humanTouches).toBe(2);
    // Two counted runs: the run that asked and its PR follow-up run.
    expect(numberOf(body, "humanTouches", "touchesPerRun")).toMatchObject({ value: 1, count: 2 });
    expect(numberOf(body, "quality", "prFollowUpRuns")).toMatchObject({ value: 1, count: 1 });
    expect((await listOf(numberOf(body, "quality", "prFollowUpRuns").list)).ids).toEqual([ids.prFollowUp]);
  });

  it("shows the 2 hours a run waited for an answer as human time, not as factory time", async () => {
    const body = await results(ids.touch);
    expect(numberOf(body, "time", "delegationToPullRequestMedianMs")).toMatchObject({ value: 170 * 60_000, count: 1 });
    expect(numberOf(body, "time", "humanMs").value).toBe(2 * HOUR);
    expect(numberOf(body, "time", "slotMs").value).toBe(5 * 60_000);
    expect(numberOf(body, "time", "blockerMs").value).toBe(0);
    expect(numberOf(body, "time", "factoryMs").value).toBe(45 * 60_000);
    const list = await listOf(numberOf(body, "time", "humanMs").list);
    expect(list.items[0]?.delegation).toEqual({ totalMs: 170 * 60_000, factoryMs: 45 * 60_000, humanMs: 2 * HOUR, slotMs: 5 * 60_000, blockerMs: 0, settled: true });
  });

  it("counts the recovery runs that started and how many of them succeeded", async () => {
    const body = await results(ids.recovery);
    expect(numberOf(body, "quality", "recoveryRuns").value).toBe(2);
    expect(numberOf(body, "quality", "recoveryRunsSucceeded").value).toBe(1);
  });

  it("gives a list for each number, and each week, whose count equals the count of the number", async () => {
    for (const productId of [undefined, ids.rate, ids.cost, ids.touch]) {
      for (const days of [7, 30, 90]) {
        const body = await results(productId, days);
        for (const [name, number] of everyNumber(body)) {
          const list = await listOf(number.list);
          expect({ name, total: list.total, rows: list.ids.length }).toEqual({ name, total: number.count, rows: number.count });
          for (const week of number.weeks) {
            expect({ name, week: week.from, total: (await listOf(week.list)).total }).toEqual({ name, week: week.from, total: week.count });
          }
        }
      }
    }
  });

  it("splits the period into UTC weeks from Monday", async () => {
    const body = await results(undefined, 30);
    const weeks = body.weeks as Array<{ from: string; to: string }>;
    expect(weeks[0]?.from).toBe(body.from as unknown as string);
    expect(weeks.at(-1)?.to).toBe(body.to as unknown as string);
    for (const week of weeks.slice(1)) {
      const start = new Date(week.from);
      expect([start.getUTCDay(), start.getUTCHours(), start.getUTCMinutes()]).toEqual([1, 0, 0]);
    }
  });

  it("answers 403 to a member of another workspace, and 404 for a product of another workspace", async () => {
    const stranger = await app.inject({ method: "GET", url: `/admin/results?linearWorkspaceId=${WORKSPACE}`, headers: strangerAuth });
    expect(stranger.statusCode).toBe(403);
    const pulls = await app.inject({ method: "GET", url: `/admin/pull-requests?linearWorkspaceId=${WORKSPACE}`, headers: strangerAuth });
    expect(pulls.statusCode).toBe(403);
    const foreign = await app.inject({ method: "GET", url: `/admin/results?linearWorkspaceId=${WORKSPACE}&productId=${otherProductId}`, headers: auth });
    expect(foreign.statusCode).toBe(404);
    const window = `from=${ago(DAY).toISOString()}&to=${ago(0).toISOString()}`;
    const foreignPulls = await app.inject({ method: "GET", url: `/admin/pull-requests?linearWorkspaceId=${WORKSPACE}&productId=${otherProductId}`, headers: auth });
    expect(foreignPulls.statusCode).toBe(404);
    const foreignRuns = await app.inject({
      method: "GET",
      url: `/admin/runs?linearWorkspaceId=${WORKSPACE}&productId=${otherProductId}&metric=counted&${window}`,
      headers: auth,
    });
    expect(foreignRuns.statusCode).toBe(404);
    const anonymous = await app.inject({ method: "GET", url: `/admin/results?linearWorkspaceId=${WORKSPACE}` });
    expect(anonymous.statusCode).toBe(401);
  });

  it("shows the same numbers and the same Runs list with a trial of a benchmark in the product", async () => {
    // docs/specs/benchmark.md. A trial is a run of the product, and no list or number counts it.
    const read = async () => {
      const runs = await app.inject({ method: "GET", url: `/admin/runs?linearWorkspaceId=${WORKSPACE}&productId=${ids.cost!}`, headers: auth });
      return { body: JSON.stringify(await results(ids.cost)).replace(/"(from|to)":"[^"]*"/g, ""), runs: runs.json<unknown>() };
    };
    const before = await read();
    const past = await prisma.run.findFirstOrThrow({ where: { productId: ids.cost! } });
    const benchmark = await prisma.benchmark.create({ data: { tenantId, productId: ids.cost!, role: "implementer", status: "running", configurations: [], trialsPerPair: 1, costCapUsd: 1, startedBy: "T" } });
    const pastRun = await prisma.benchmarkPastRun.create({ data: { tenantId, benchmarkId: benchmark.id, runId: past.id, position: 0 } });
    const trial = await prisma.benchmarkTrial.create({ data: { tenantId, benchmarkId: benchmark.id, pastRunId: pastRun.id, configuration: 0, number: 1, judgedBy: "stored_checks", status: "passed" } });
    for (const status of ["READY_FOR_HUMAN", "FAILED", "IMPLEMENTING"]) {
      const id = await run({ productId: ids.cost!, issue: null, status, createdAt: ago(DAY), completedAt: status === "IMPLEMENTING" ? null : ago(HOUR), repairCount: 2 });
      await prisma.run.update({ where: { id }, data: { benchmarkTrialId: trial.id } });
      await session(id, 9, ago(HOUR));
    }
    expect(await read()).toEqual(before);
  });

  it("refuses a period other than 7, 30 or 90 days and a metric with no window", async () => {
    expect((await app.inject({ method: "GET", url: `/admin/results?linearWorkspaceId=${WORKSPACE}&days=14`, headers: auth })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: `/admin/runs?linearWorkspaceId=${WORKSPACE}&metric=counted`, headers: auth })).statusCode).toBe(400);
  });
});
