// The weekly retros of the demo workspace, with their signal results, web results and findings, and one
// test review of the shop.
import type { CheckedFinding } from "~/domain/retro/retro-finding.js";
import type { SignalSourceKind } from "~/domain/retro/signal-source.js";
import { testFindingText } from "~/domain/test-review/proposal-text.js";
import type { NewTestProposal, ProposalEvidence, TestReviewMeasurement } from "~/domain/test-review/test-review.js";
import { PrismaRetroGatewayStore, PrismaRetroSettingsStore, PrismaRetroStore } from "~/persistence/prisma/retro.prisma.js";
import { PrismaTestReviewStore } from "~/persistence/prisma/test-review.prisma.js";
import { RETRO_PROMPT_VERSION } from "~/prompts/retro.js";
import { TEST_REVIEW_PROMPT_VERSION } from "~/prompts/test-review.js";
import { DAY, HOUR, MINUTE, SECOND, ago, at } from "../clock.js";
import { sha, sha256, uuid } from "../ids.js";
import type { Products } from "./products.js";
import { issueUrl, runIdOf } from "./runs.js";
import { PEOPLE, type World } from "./world.js";

const signal = (sourceName: string, sourceKind: SignalSourceKind, queryName: string, value: unknown) => {
  const content = JSON.stringify(value, null, 2);
  return { sourceName, sourceKind, queryName, content, sha256: sha256(content), bytes: Buffer.byteLength(content) };
};

const FUNNEL = {
  funnel: "checkout",
  from: "2026-12-07",
  to: "2026-12-14",
  steps: [
    { step: "cart", sessions: 18_204, share: 1 },
    { step: "address", sessions: 9_377, share: 0.515 },
    { step: "delivery", sessions: 8_812, share: 0.484 },
    { step: "payment", sessions: 6_104, share: 0.335 },
    { step: "order placed", sessions: 5_731, share: 0.315 },
  ],
  notes: "2,708 sessions stopped at the delivery step. 61% of them saw no delivery option for their post code.",
};
const SEARCHES = {
  query: "searches_without_result",
  from: "2026-12-07",
  rows: [
    { term: "candel holder", searches: 412 },
    { term: "tea light", searches: 388 },
    { term: "tealight", searches: 301 },
    { term: "bed linnen", searches: 266 },
    { term: "gift card", searches: 254 },
    { term: "matress topper", searches: 173 },
  ],
};
const ISSUES = { query: "is:unresolved firstSeen:>2026-12-07", issues: [{ shortId: "SHOP-API-3F", title: "CartTotalException", events: 1_312, users: 48 }, { shortId: "SHOP-WEB-91", title: "RangeError: Invalid time value", events: 23, users: 11 }] };

const ARTICLE = `# How shoppers search on a phone

Search terms on a phone hold more spelling faults than search terms on a desktop computer.

## What helps

- Accept one wrong letter in a word of 5 letters or more.
- Treat "tea light" and "tealight" as one term.
- When a search has no result, show the nearest term and its results, and say that you did so.

## What does not help

A page with no result and no next step. In our sample of 1.2 million sessions, 7 of 10 visitors left the shop from that page.`;

export const seedRetros = async (world: World, { anthology, shop, payments }: Products): Promise<Record<string, string>> => {
  const { prisma, tenantId } = world;
  await new PrismaRetroSettingsStore(prisma).write(tenantId, {
    ...{ schedule: "weekly", weekday: 1, hour: 6, timeZone: "Europe/Berlin", productIds: [anthology.id, shop.id, payments.id] },
    ...{ runner: "claude", model: "claude-opus-5-6", effort: "high", costCapUsd: 10 },
  });
  const retros = new PrismaRetroStore(prisma);
  const gateway = new PrismaRetroGatewayStore(prisma);
  const products = [anthology, shop, payments];

  const open = async (key: string, start: Date, trigger: string, previous: Date | null): Promise<string> => {
    const { id } = await at(start, () => retros.start({ tenantId, workflowId: `retro-${key}`, trigger, windowStart: previous, windowEnd: start, promptVersion: RETRO_PROMPT_VERSION, productIds: products.map((product) => product.id) }));
    await prisma.retro.update({ where: { id }, data: { id: uuid(`retro-${key}`) } });
    return uuid(`retro-${key}`);
  };
  const session = (retroId: string, productId: string, runCount: number, minutes: number, costUsd: number, numbers: [firstPassRate: number, repairsPerRun: number, costPerRun: number]) =>
    retros.recordSession({
      ...{ tenantId, retroId, productId, status: "finished", runCount, runner: "claude", model: "claude-opus-5-6", effort: "high", outcome: "finished", costUsd, durationMs: minutes * MINUTE, failureMessage: null },
      metrics: { runs: runCount, firstPassRate: numbers[0], repairsPerRun: numbers[1], hungSessions: 0, costPerRun: numbers[2] },
    });
  const store = async (retroId: string, productId: string, findings: CheckedFinding[]): Promise<void> => {
    await retros.storeFindings({ tenantId, retroId, productId, findings: findings.map((finding) => ({ ...finding, duplicateOfId: null })) });
  };
  const findingId = async (title: string): Promise<string> => (await prisma.retroFinding.findFirstOrThrow({ where: { title } })).id;
  const runs = (...keys: string[]): string[] => keys.map(runIdOf);
  const none = { signalResultIds: [], webResultIds: [] };

  // Three weeks of retros on Monday morning, and one that a person started.
  const first = await open("1", ago(23 * DAY + 5 * HOUR + 24 * MINUTE), "schedule", null);
  await at(ago(23 * DAY + 5 * HOUR), async () => {
    await session(first, shop.id, 6, 7.3, 1.42, [0.67, 0.33, 3.34]);
    await session(first, anthology.id, 2, 3.1, 0.61, [0.5, 0.5, 0.14]);
    await store(first, shop.id, [
      {
        ...{ kind: "factory", title: "Add the sandbox card numbers to AGENTS.md", repositories: ["acme/shop-web"], runIds: runs("SHOP-154", "SHOP-162"), ...none },
        description: "Two runs spent 9 minutes on a search for a card number that the payment sandbox accepts. The number stands only in a wiki page that no context source reads.",
      },
    ]);
    await retros.finish(first, "succeeded", null);
    await retros.markCreated(tenantId, await findingId("Add the sandbox card numbers to AGENTS.md"), { id: uuid("issue-SHOP-166"), identifier: "SHOP-166", url: issueUrl("SHOP-166") }, PEOPLE.ada.name);
  });
  const second = await open("2", ago(16 * DAY + 5 * HOUR + 24 * MINUTE), "schedule", ago(23 * DAY + 5 * HOUR + 24 * MINUTE));
  await at(ago(16 * DAY + 5 * HOUR), async () => {
    await session(second, shop.id, 9, 8.8, 1.71, [0.44, 0.56, 4.41]);
    await session(second, payments.id, 3, 4.2, 0.92, [0.33, 0.67, 6.93]);
    await store(second, shop.id, [
      {
        ...{ kind: "factory", title: "Start the search index before the integration tests of shop-api", repositories: ["acme/shop-api"], runIds: runs("SHOP-168", "SHOP-171"), ...none },
        description: "Both runs failed verification once, because the first test ran before the index answered. A wait for `/_health` in the compose file removes the repair.",
      },
    ]);
    await retros.finish(second, "succeeded", null);
    await retros.markCreated(tenantId, await findingId("Start the search index before the integration tests of shop-api"), { id: uuid("issue-SHOP-178"), identifier: "SHOP-178", url: issueUrl("SHOP-178") }, PEOPLE.mina.name);
  });
  const failed = await open("3", ago(9 * DAY + 5 * HOUR + 24 * MINUTE), "schedule", ago(16 * DAY + 5 * HOUR + 24 * MINUTE));
  await at(ago(9 * DAY + 5 * HOUR + 20 * MINUTE), () => retros.finish(failed, "failed", "No sandbox provider had a free slot for 30 minutes. The next retro reads the same runs."));

  const start = ago(2 * DAY + 5 * HOUR + 24 * MINUTE);
  const latest = await open("4", start, "schedule", ago(16 * DAY + 5 * HOUR + 24 * MINUTE));
  let signalId = "";
  let webId = "";
  await at(new Date(start.getTime() + 19 * MINUTE), async () => {
    await session(latest, anthology.id, 5, 4.4, 0.83, [0.8, 0.2, 0.15]);
    await session(latest, shop.id, 14, 11.6, 2.37, [0.57, 0.5, 3.74]);
    await session(latest, payments.id, 5, 5.2, 1.18, [0.4, 0.6, 7.52]);
    const [funnel, searches] = await retros.storeSignalResults(tenantId, latest, shop.id, [signal("shop-analytics", "analytics", "checkout-funnel", FUNNEL), signal("shop-analytics", "analytics", "search-without-result", SEARCHES), signal("sentry", "errors", "new-issues", ISSUES)]);
    signalId = funnel!.id;
    const gatewayId = await gateway.open({ tenantId, retroId: latest, productId: shop.id, tokenSha256: sha256("retro-gateway"), webResearch: true, costLeftUsd: 6, expiresAt: ago(2 * DAY) });
    const own = { id: gatewayId, tenantId, retroId: latest, productId: shop.id };
    const live = await gateway.storeLiveSignal(own, { ...signal("shop-analytics", "analytics", "run_query", { query: "delivery_step_exits", by: "country", rows: [{ country: "IE", exits: 1_104 }, { country: "AT", exits: 377 }, { country: "DE", exits: 171 }] }), arguments: { query: "delivery_step_exits", by: "country" } });
    const page = (kind: "search" | "page", query: string | null, url: string, title: string, publishedDate: string, content: string) => ({ kind, query, url, title, publishedDate, content, sha256: sha256(content) });
    const web = await gateway.storeWebResults(own, [
      page("search", "shop search spelling mistakes no results", "https://research.usability.example/search-on-a-phone", "How shoppers search on a phone", "2026-09-18", "Search terms on a phone hold more spelling faults than search terms on a desktop computer."),
      page("page", null, "https://research.usability.example/search-on-a-phone", "How shoppers search on a phone", "2026-09-18", ARTICLE),
    ]);
    webId = web[1]!.id;
    await store(latest, shop.id, [
      {
        ...{ kind: "idea", title: "Accept one wrong letter in the product search", repositories: ["acme/shop-api"], runIds: [], signalResultIds: [searches!.id], webResultIds: [webId] },
        description:
          "**Why.** 1,794 searches had no result in 7 days, and the 6 most frequent terms are spelling variants of products that the shop sells, such as `candel holder` and `tealight`.\n\n**What.** Accept one wrong letter in a word of 5 letters or more, and join compound words. When the first search has no result, show the results of the nearest term and say so.\n\n**How to measure.** The number of searches without a result falls below 600 in 7 days.",
      },
      {
        ...{ kind: "idea", title: "Show the delivery countries before the address step", repositories: ["acme/shop-web"], runIds: [], signalResultIds: [signalId, live], webResultIds: [] },
        description: "2,708 sessions stopped at the delivery step, and 61% of them had no delivery option for their post code. 1,104 of these visitors were in Ireland, which the shop does not serve. The cart can name the 6 countries before the visitor types an address.",
      },
      {
        ...{ kind: "factory", title: "Name the public holiday service in the context of shop-web", repositories: ["acme/shop-web"], runIds: runs("SHOP-198", "SHOP-198/2", "SHOP-151"), ...none },
        description: "Two of the three runs about delivery dates needed a second attempt, because no context item names the holiday service. Add `docs/delivery-dates.md` to the architecture repository, and the refiner finds it.",
      },
    ]);
    await store(latest, payments.id, [
      {
        ...{ kind: "factory", title: "Split the contract tests of payments by partner", repositories: ["acme/payments"], runIds: runs("PAY-44", "PAY-47", "PAY-50"), ...none },
        description: "The contract tests take 11 minutes in each attempt, and each run changes one partner only. One verify command per partner lets the repair run the failed part first.",
      },
    ]);
    await retros.addEvents(latest, [
      { kind: "finding_dropped", productId: shop.id, message: "Dropped \"CartTotalException in the cart\": error watch reads the production errors of this product, so a retro proposes none." },
      { kind: "signal_skipped", productId: shop.id, message: "shop-analytics/checkout-funnel answered after 41 seconds, so Factoree did not ask it a second time for the week before." },
    ]);
    await retros.finish(latest, "succeeded", null);
  });
  // Mina and Ada read the retro after breakfast.
  await at(new Date(start.getTime() + 3 * HOUR + 40 * MINUTE), async () => {
    await retros.markCreated(tenantId, await findingId("Name the public holiday service in the context of shop-web"), { id: uuid("issue-SHOP-219"), identifier: "SHOP-219", url: issueUrl("SHOP-219") }, PEOPLE.ada.name);
    await retros.dismiss(tenantId, await findingId("Split the contract tests of payments by partner"), PEOPLE.mina.name);
  });

  return { retro: latest, signal: signalId, web: webId, testReview: await seedTestReview(world, shop.id) };
};

const seedTestReview = async ({ prisma, tenantId }: World, productId: string): Promise<string> => {
  const reviews = new PrismaTestReviewStore(prisma);
  const start = ago(5 * DAY + 2 * HOUR);
  const started = await at(start, () => reviews.start({ tenantId, productId, repositoryFullName: "acme/shop-api", trigger: "manual", retroId: null, startedBy: PEOPLE.ada.name, now: start }));
  if (started.kind !== "started") throw new Error("the demo test review did not start");
  const id = uuid("test-review-shop-api");
  await prisma.testReview.update({ where: { id: started.review.id }, data: { id } });
  const review = { ...started.review, id };
  const file = "tests/integration";
  const slow = (name: string, seconds: number) => ({ id: `${file}/${name}`, durationMs: seconds * SECOND });
  const measurement: TestReviewMeasurement = {
    command: { run: "npx vitest run --reporter=junit --outputFile=junit.xml", report: "junit.xml", source: "config" },
    beforeMs: [412_300, 405_900, 409_600],
    counts: [{ all: 1_284 }, { all: 1_284 }, { all: 1_284 }],
    format: "junit",
    times: {
      slowest: [
        slow("checkout/tax.test.ts > rounds each line for 27 countries", 48.2),
        slow("orders/export.test.ts > exports 10,000 orders", 41.7),
        slow("search/reindex.test.ts > builds the index from an empty state", 33.1),
        slow("checkout/coupon.test.ts > applies each coupon type", 18.4),
        slow("mail/render.test.ts > renders each mail in 6 languages", 12.9),
        slow("orders/history.test.ts > groups by year", 9.2),
      ],
      testsMs: 268_400,
      unexplainedMs: 141_200,
      untimed: 0,
    },
    startedFrom: null,
  };
  const patch = (path: string, before: string, after: string): string => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,4 +1,4 @@\n-${before}\n+${after}\n`;
  const proposals: NewTestProposal[] = [
    {
      ...{ kind: "speed_up", title: "Start one database for all integration tests", commands: null, dropReason: null },
      reason: "Each of the 31 test files starts its own PostgreSQL container and applies 88 migrations. One container with a template database per file gives each test the same empty state.",
      patch: patch("tests/integration/setup.ts", "const container = await new PostgreSqlContainer().start();", "const database = await cloneTemplate(process.env.TEST_DATABASE_URL);"),
    },
    {
      ...{ kind: "removal", title: "Remove 14 snapshot tests of the mail templates", commands: { candidates: { run: "npx vitest run tests/mail", coverageReport: "coverage/lcov.info" }, narrow: null, sourceFiles: ["src/mail/render.ts"] }, dropReason: null },
      reason: "`mail/render.test.ts` reads each mail in each language and compares its text. The 14 snapshot tests compare the same output a second time.",
      patch: patch("tests/mail/snapshots.test.ts", "it.each(templates)('matches the snapshot of %s', matchesSnapshot);", ""),
    },
    {
      ...{ kind: "removal", title: "Remove the old coupon tests", commands: null, dropReason: null },
      reason: "`coupon.test.ts` covers the same rules as `coupon-legacy.test.ts`.",
      patch: patch("tests/checkout/coupon-legacy.test.ts", "it('refuses a second coupon', refusesSecond);", ""),
    },
  ];
  const removed = Array.from({ length: 14 }, (_, index) => `tests/mail/snapshots.test.ts > matches the snapshot of ${["order-confirmation", "order-shipped", "invoice", "return-label", "password", "welcome", "gift-message"][index % 7]} (${index < 7 ? "en" : "de"})`);
  const fault = (line: number, kind: "comparison" | "condition" | "statement" | "constant", before: string, after: string) => ({ file: "src/mail/render.ts", line, kind, before, after });
  const evidence: ProposalEvidence[] = [
    { afterMs: [171_800, 168_200, 173_500], testsAfter: 1_284, changedFiles: ["tests/integration/setup.ts"] },
    {
      ...{ afterMs: [398_100, 401_700, 396_400], testsAfter: 1_270, removedTests: removed, changedFiles: ["tests/mail/snapshots.test.ts"] },
      inspection: { covered: null, files: ["src/mail/render.ts"], noProductCode: false, coverageNotCompared: null, command: "npx vitest run tests/mail", narrowed: true },
      faults: {
        caught: Array.from({ length: 20 }, (_, index) => [fault(31 + index, "comparison", "if (lines.length > 0) {", "if (lines.length >= 0) {"), fault(52 + index, "constant", "const MAX_LINES = 40;", "const MAX_LINES = 41;"), fault(64 + index, "statement", "html.push(footer(locale));", "")][index % 3]!),
        misses: { brokeBuild: 3, uncaught: 0, unclear: 1, notCovered: 2 },
        tried: [],
      },
    },
  ];
  await at(ago(5 * DAY + 45 * MINUTE), async () => {
    await reviews.update(id, { baseSha: sha("shop-api-main"), sandboxProviderId: "kiln", promptVersion: TEST_REVIEW_PROMPT_VERSION, runner: "claude", model: "claude-opus-5-6", effort: "high", measurement });
    await reviews.addCost(id, 2.18);
    await reviews.addProposals(id, proposals);
    const stored = await reviews.proposals(id);
    for (const [index, facts] of evidence.entries()) {
      const proposal = stored[index]!;
      await reviews.saveEvidence(proposal.id, facts);
      await reviews.stand(review, proposal.id, testFindingText({ ...proposal, evidence: facts }, measurement));
    }
    await reviews.drop(stored[2]!.id, "A fault in `src/checkout/coupon.ts:88` made the old tests fail, and the remaining tests passed. The old tests catch a fault that no other test catches.");
    await reviews.finish(id, "succeeded", null, () => "");
  });
  return id;
};
