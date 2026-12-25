// A finished benchmark of three implementer models on five past runs of the shop, and the stored checks
// of the past runs that a new benchmark can take.
import { PrismaBenchmarkStore } from "~/persistence/prisma/benchmark.prisma.js";
import { benchmarkRunId, type BenchmarkConfiguration } from "~/domain/benchmark/benchmark.js";
import { DAY, HOUR, MINUTE, ago, at } from "../clock.js";
import { RELEASE, sha256, uuid } from "../ids.js";
import type { Products } from "./products.js";
import { runIdOf, usageOf, vary } from "./runs.js";
import { PEOPLE, type World } from "./world.js";

const PAST_RUNS = ["SHOP-154", "SHOP-168", "SHOP-174", "SHOP-183", "SHOP-201"];
const CONFIGURATIONS: BenchmarkConfiguration[] = [
  { runner: "claude", model: "claude-opus-5-6", effort: "high" },
  { runner: "claude", model: "claude-sonnet-5-6", effort: "high" },
  { runner: "opencode", model: "zai/glm-5.4", effort: null },
];
/** For each configuration, the trials that failed, as "past run:number", with the check that failed. */
const FAILURES: Array<Record<string, string>> = [
  { "SHOP-183:2": "The search for \"lamp\" expected the product in stock first, and the first result has a stock of 0." },
  { "SHOP-168:1": "POST /api/cart/coupons expected status 409 for a second coupon but observed 200.", "SHOP-183:1": "GET /api/search?q=lamp returned 40 products in 2.4 seconds, expected 1 second or less.", "SHOP-183:3": "The search for \"lamp\" expected the product in stock first, and the first result has a stock of 0." },
  {
    "SHOP-154:1": "Step 6 failed: the filter \"In stock\" is not set after the visitor goes back.",
    "SHOP-154:2": "Step 6 failed: the filter \"In stock\" is not set after the visitor goes back.",
    "SHOP-168:3": "POST /api/cart/coupons expected status 409 for a second coupon but observed 500.",
    "SHOP-183:1": "\"npx vitest run\" exited with code 1, expected 0.",
    "SHOP-183:2": "The search for \"lamp\" expected the product in stock first, and the first result has a stock of 0.",
    "SHOP-201:2": "Step 5 failed: the focus is on the button, and not on the first field with an error.",
  },
];
const COST = [3.1, 1.24, 0.46];
const MINUTES = [15, 13, 19];
const patchOf = (key: string): string =>
  Buffer.from(
    key === "SHOP-168"
      ? "diff --git a/src/cart/coupons.ts b/src/cart/coupons.ts\n--- a/src/cart/coupons.ts\n+++ b/src/cart/coupons.ts\n@@ -18,6 +18,9 @@ export const addCoupon = async (cart: Cart, code: string) => {\n   const coupon = await coupons.find(code);\n   if (coupon === null) throw new NotFound(code);\n+  if (cart.coupons.length > 0) {\n+    throw new Conflict('An order takes one coupon.');\n+  }\n   return carts.update(cart.id, { coupons: [...cart.coupons, coupon] });\n };\n"
      : "diff --git a/src/search/rank.ts b/src/search/rank.ts\n--- a/src/search/rank.ts\n+++ b/src/search/rank.ts\n@@ -7,4 +7,4 @@ export const rank = (results: Result[]) =>\n-  results.sort((a, b) => b.score - a.score);\n+  results.sort((a, b) => b.score - a.score || b.stock - a.stock);\n",
  ).toString("base64");

export const seedBenchmarks = async ({ prisma, tenantId }: World, { shop }: Products): Promise<Record<string, string>> => {
  // The checks that each past run passed. A benchmark takes no run without them.
  const done = await prisma.run.findMany({ where: { productId: shop.id, status: "READY_FOR_HUMAN", validationContract: null }, select: { id: true, workItemTitle: true } });
  for (const run of done) {
    const document = `The acceptance criteria of ${run.workItemTitle ?? run.id}`;
    await prisma.validationContract.create({ data: { tenantId, runId: run.id, version: 1, sha256: sha256(document), document, workItem: run.workItemTitle ?? "", goal: run.workItemTitle ?? "", passingPlan: { entries: [] } } });
  }

  const store = new PrismaBenchmarkStore(prisma);
  const start = ago(3 * DAY + 6 * HOUR);
  const pastRuns = await Promise.all(PAST_RUNS.map(async (key) => ({ runId: runIdOf(key), costUsd: (await prisma.agentSession.aggregate({ where: { runId: runIdOf(key) }, _sum: { costUsd: true } }))._sum.costUsd })));
  const created = await at(start, () => store.create({ tenantId, productId: shop.id, configurations: CONFIGURATIONS, startedBy: PEOPLE.ada.name, pastRuns, trialsPerPair: 3, costCapUsd: 120 }));
  if (created === null || !("id" in created)) throw new Error("the demo benchmark did not start");
  const id = uuid("benchmark-shop");
  await prisma.benchmark.update({ where: { id: created.id }, data: { id } });
  let clock = start.getTime();
  for (;;) {
    const next = await store.nextTrial(id);
    if (next.kind !== "trial") break;
    const trial = await prisma.benchmarkTrial.findUniqueOrThrow({ where: { id: next.trialId }, include: { pastRun: true } });
    const key = PAST_RUNS.find((entry) => runIdOf(entry) === trial.pastRun.runId)!;
    const name = `${key}:${trial.number}`;
    const failure = FAILURES[trial.configuration]![name];
    const { runner, model, effort } = CONFIGURATIONS[trial.configuration]!;
    const runId = benchmarkRunId(uuid(`trial-${trial.configuration}-${name}`));
    const begin = new Date((clock += 90_000));
    const end = new Date(begin.getTime() + MINUTES[trial.configuration]! * vary(`${runId}-time`) * MINUTE);
    await at(begin, () => store.startTrial({ benchmarkId: id, trialId: trial.id, runId, sandboxProviderId: "kiln", build: RELEASE }));
    const cost = COST[trial.configuration]! * vary(`${runId}-cost`);
    await prisma.agentSession.create({ data: { tenantId, runId, role: "implementer", attempt: 1, runner, model, effort, outcome: "finished", ...usageOf(model!, cost * 0.8), durationMs: (end.getTime() - begin.getTime()) * 0.7, idempotencyKey: `${runId}:implementer`, createdAt: end } });
    await prisma.agentSession.create({ data: { tenantId, runId, role: "reviewer", attempt: 1, runner: "claude", model: "claude-sonnet-5-6", effort: "high", outcome: "finished", ...usageOf("claude-sonnet-5-6", 0.21), durationMs: 70_000, idempotencyKey: `${runId}:reviewer`, createdAt: end } });
    const repairs = failure !== undefined ? 2 : parseInt(sha256(runId).slice(0, 2), 16) % (trial.configuration + 2) === 1 ? 1 : 0;
    await prisma.run.update({ where: { id: runId }, data: { status: failure === undefined ? "READY_FOR_HUMAN" : "FAILED", repairCount: repairs, startedAt: begin, completedAt: end } });
    await prisma.runTarget.updateMany({ where: { runId }, data: { lastPatchBase64: patchOf(key) } });
    if (failure !== undefined) {
      const contract = await prisma.validationContract.create({ data: { tenantId, runId, version: 1, sha256: sha256(runId), document: name, workItem: key, goal: key } });
      const assertion = await prisma.validationAssertion.create({ data: { tenantId, validationContractId: contract.id, assertionKey: "AC-2", requirement: "AC-2", statement: failure, method: "browser", evidence: [], preconditions: [] } });
      await prisma.validationAssertionResult.create({ data: { tenantId, runId, validationAssertionId: assertion.id, assertionKey: "AC-2", result: "FAIL", reason: failure, attempt: 3 } });
    }
    await at(end, () => store.settle(trial.id, runId, failure === undefined ? { status: "passed", reason: null } : { status: "failed", reason: "1 of 3 stored checks failed after 2 repairs." }));
  }
  await store.finish(id, "finished", null, new Date(clock + 25 * MINUTE));
  return { benchmark: id };
};
