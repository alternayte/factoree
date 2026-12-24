import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startDatabase } from "./support/database.js";
import { CAP_REASON, type BenchmarkConfiguration } from "~/domain/benchmark/benchmark.js";
import { PrismaBenchmarkStore } from "~/persistence/prisma/benchmark.prisma.js";
import { createPrismaClient, type FactoreePrismaClient } from "~/persistence/prisma/client.js";

// docs/specs/benchmark.md, against PostgreSQL. The order, the cap, the second start and the end of the
// trials, and which past runs the database alone refuses.

const HOUR = 60 * 60_000;
const SHA = "a".repeat(40);
const CONFIGURATIONS: BenchmarkConfiguration[] = [
  { runner: "claude", model: "one", effort: null },
  { runner: "opencode", model: "two", effort: "high" },
];
const build = { version: "test", commit: SHA };

let prisma: FactoreePrismaClient;
let stop: () => Promise<void>;
let store: PrismaBenchmarkStore;
let tenantId: string;
let sequence = 0;

beforeAll(async () => {
  const database = await startDatabase();
  stop = database.stop;
  prisma = createPrismaClient(database.url);
  store = new PrismaBenchmarkStore(prisma);
  tenantId = (await prisma.tenant.create({ data: { linearWorkspaceId: "ws-benchmark", name: "T" } })).id;
});

afterAll(async () => {
  await prisma.$disconnect();
  await stop();
});

const product = async (): Promise<{ productId: string; repositoryId: string }> => {
  sequence += 1;
  const { id: productId } = await prisma.product.create({ data: { tenantId, slug: `p-${String(sequence)}`, name: "P", linearTeamKey: `B${String(sequence)}`, linearTeamId: `team-${String(sequence)}` } });
  const { id: repositoryId } = await prisma.repository.create({ data: { tenantId, productId, fullName: `acme/app-${String(sequence)}`, defaultBranch: "main", configSha: "a", githubInstallationId: "1" } });
  return { productId, repositoryId };
};

const pastRun = async (input: { productId: string; repositoryId: string; issue?: string; hoursAgo?: number; humanMessages?: number }): Promise<string> => {
  const run = await prisma.run.create({
    data: {
      tenantId,
      productId: input.productId,
      linearIssueId: input.issue ?? randomUUID(),
      linearAgentSessionId: randomUUID(),
      temporalWorkflowId: `linear:ws:${randomUUID()}`,
      status: "READY_FOR_HUMAN",
      autonomyLevel: "L2",
      contextContractVersion: "c",
      humanMessages: input.humanMessages ?? 0,
      createdAt: new Date(Date.now() - (input.hoursAgo ?? 5) * HOUR),
      targets: { create: { tenantId, repositoryId: input.repositoryId, baseSha: SHA, selectionReason: "r" } },
      validationContract: { create: { tenantId, version: 1, sha256: "v", document: "d", workItem: "w", goal: "g", passingPlan: {} } },
    },
  });
  return run.id;
};

const spend = (runId: string, costUsd: number) =>
  prisma.agentSession.create({ data: { tenantId, runId, role: "implementer", attempt: 1, runner: "claude", outcome: "finished", costUsd, idempotencyKey: randomUUID() } });

/** Starts the trial that the store names next, past its preparation, and answers its ids. */
const startNext = async (benchmarkId: string): Promise<{ trialId: string; runId: string }> => {
  const next = await store.nextTrial(benchmarkId);
  if (next.kind !== "trial") throw new Error(`the store answered ${next.kind}`);
  const runId = `benchmark:${randomUUID()}`;
  expect(await store.startTrial({ benchmarkId, trialId: next.trialId, runId, sandboxProviderId: null, build })).toBe(true);
  return { trialId: next.trialId, runId };
};
const work = (runId: string) => prisma.run.update({ where: { id: runId }, data: { status: "IMPLEMENTING" } });

const benchmark = async (pastRuns: number, over: { costCapUsd?: number; trialsPerPair?: number } = {}) => {
  const target = await product();
  const runs: Array<{ runId: string; costUsd: number | null }> = [];
  for (let index = 0; index < pastRuns; index += 1) runs.push({ runId: await pastRun(target), costUsd: 1 });
  const record = await store.create({ tenantId, productId: target.productId, configurations: CONFIGURATIONS, trialsPerPair: over.trialsPerPair ?? 1, costCapUsd: over.costCapUsd ?? 100, startedBy: "Ada", pastRuns: runs });
  return { ...target, id: record!.id, runs };
};

describe("the past runs of a benchmark", () => {
  it("refuses a run with a message of a person, a second run of a work item, and names the reason", async () => {
    const target = await product();
    const issue = randomUUID();
    const first = await pastRun({ ...target, issue, hoursAgo: 9 });
    const second = await pastRun({ ...target, issue, hoursAgo: 8 });
    const messaged = await pastRun({ ...target, hoursAgo: 7, humanMessages: 1 });
    const answered = await pastRun({ ...target, hoursAgo: 6 });
    await prisma.runStatusChange.create({ data: { tenantId, runId: answered, fromStatus: "REFINING", toStatus: "WAITING_FOR_INPUT" } });
    const refusals = new Map((await store.candidates(tenantId, target.productId, new Date())).map((run) => [run.runId, run.refusal]));
    expect(refusals).toEqual(
      new Map([
        [answered, "A person answered a question of the run."],
        [messaged, "A person sent a message to the run."],
        [second, "The run is not the first run of its work item."],
        [first, null],
      ]),
    );
  });
});

describe("the trials of a benchmark", () => {
  it("runs one benchmark of a product at a time", async () => {
    const { productId, runs } = await benchmark(1);
    expect(await store.create({ tenantId, productId, configurations: CONFIGURATIONS, trialsPerPair: 1, costCapUsd: 1, startedBy: "Ada", pastRuns: runs })).toBeNull();
  });

  it("lets the first trial of a past run prepare alone, and gives the next past run in the meantime", async () => {
    const { id } = await benchmark(2);
    const first = await startNext(id);
    const second = await startNext(id);
    const runs = await Promise.all([first, second].map(async ({ runId }) => (await store.trialOfRun(runId))!));
    expect(runs[0]!.sourceRunId).not.toBe(runs[1]!.sourceRunId);
    expect(await store.nextTrial(id)).toEqual({ kind: "wait" });
    await work(first.runId);
    const third = await startNext(id);
    expect(await store.trialOfRun(third.runId)).toMatchObject({ sourceRunId: runs[0]!.sourceRunId, configuration: CONFIGURATIONS[1] });
  });

  it("starts a taken trial again, and the end of its first start does not settle the second", async () => {
    const { id } = await benchmark(1);
    const first = await startNext(id);
    await spend(first.runId, 2);
    await store.markTaken(first.runId);
    expect(await store.endOf(first.runId)).toMatchObject({ taken: true, starts: 1 });
    await prisma.run.update({ where: { id: first.runId }, data: { status: "CANCELLED" } });
    await store.settle(first.trialId, first.runId, { status: "open", reason: null });
    const second = await startNext(id);
    expect(second.trialId).toBe(first.trialId);
    await store.settle(first.trialId, first.runId, { status: "failed", reason: "late" });
    await store.settle(second.trialId, second.runId, { status: "passed", reason: null });
    // The cost of both starts counts.
    expect((await store.view(tenantId, id))!.trials.find((trial) => trial.id === first.trialId)).toMatchObject({ status: "passed", starts: 2, costUsd: 2, lastRunId: second.runId });
  });

  it("ends at the cost cap once no trial runs, keeps the finished numbers, and retires the snapshots", async () => {
    const { id } = await benchmark(1, { costCapUsd: 3, trialsPerPair: 2 });
    const first = await startNext(id);
    await work(first.runId);
    await spend(first.runId, 3);
    expect(await store.nextTrial(id)).toEqual({ kind: "wait" });
    await store.settle(first.trialId, first.runId, { status: "failed", reason: "A check failed." });
    expect(await store.nextTrial(id)).toEqual({ kind: "end", reason: CAP_REASON });

    const { pastRunId } = (await store.trialOfRun(first.runId))!;
    await prisma.benchmarkSnapshot.create({ data: { tenantId, pastRunId, adapter: "kiln", repositoryUrl: "u", template: "t", bootstrapKey: "k", snapshotId: `snap-${id}` } });
    await store.finish(id, "finished", CAP_REASON, new Date());
    const view = (await store.view(tenantId, id))!;
    expect(view).toMatchObject({ status: "finished", reason: CAP_REASON, spentUsd: 3 });
    expect(view.trials.map((trial) => trial.status).toSorted()).toEqual(["failed", "not_run", "not_run", "not_run"]);
    expect(await prisma.benchmarkSnapshot.count({ where: { pastRunId } })).toBe(0);
    expect(await prisma.retiredWarmSnapshot.count({ where: { snapshotId: `snap-${id}` } })).toBe(1);
  });
});
