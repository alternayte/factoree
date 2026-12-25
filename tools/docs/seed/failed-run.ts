// A run that failed and that a person can read: the integration tests need a host that no allow list
// holds. Its patch is complete, so the run page also offers the draft pull request.
import { DAY, HOUR, MINUTE, ago } from "../clock.js";
import { sha, sha256 } from "../ids.js";
import type { DetailedEvent, DetailedRun } from "./detailed-run.js";

const baseSha = sha("shop-api-main");
const COMMAND = "npm run test:integration";
const HOST = "search.staging.acme.example";

const LOG = ` RUN  v4.1.2 /workspace/shop-api

 ✓ tests/integration/orders.test.ts (14 tests) 3120ms
 ✓ tests/integration/stock.test.ts (9 tests) 1874ms
 ❯ tests/integration/search-index.test.ts (6 tests | 2 failed) 10412ms
   × writes the stock level of a product to the index 5008ms
     → connect ETIMEDOUT ${HOST}:443
   × removes a product with no stock from the index 5004ms
     → connect ETIMEDOUT ${HOST}:443

 Test Files  1 failed | 2 passed (3)
      Tests  2 failed | 27 passed (29)
   Duration  17.32s`;

const failure = (): DetailedEvent => ({
  kind: "command_failed",
  message: `The verify command integration failed with exit code 1. The egress log denied ${HOST}.`,
  detail: { step: "verify", command: COMMAND, exitCode: 1, durationMs: 21_400, log: LOG, egress: "recorded", deniedHosts: [HOST], hostHints: [HOST] },
});
const repair = (number: number): DetailedEvent => ({
  kind: "repair_started",
  stage: "REPAIRING",
  message: `Factoree starts repair ${number} after the verification stage failed.`,
  detail: { repair: number, reason: "VERIFICATION" },
});

const OPUS = { role: "implementer", model: "claude-opus-5-6", effort: "high" } as const;

export const FAILED_RUN: DetailedRun = {
  key: "SHOP-221",
  title: "Write the stock level to the search index",
  repository: "acme/shop-api",
  start: ago(DAY - 5 * HOUR - 18 * MINUTE),
  autonomy: "L4",
  baseSha,
  commitSha: null,
  patch: "diff --git a/src/search/index-product.ts b/src/search/index-product.ts\n--- a/src/search/index-product.ts\n+++ b/src/search/index-product.ts\n@@ -12,6 +12,7 @@\n     title: product.title,\n     price: product.price,\n+    stock: product.stock,\n   });\n",
  goal: "The search index holds the stock level of each product.",
  assertions: [
    { id: "VAL-API-001", requirement: "AC-R1", statement: "GET /search?q=lamp returns the stock level of each product.", method: "http", evidence: ["request-response"], preconditions: [], onBase: "fails" },
    { id: "VAL-API-002", requirement: "AC-R2", statement: "GET /search?q=lamp does not return a product with a stock of 0.", method: "http", evidence: ["request-response"], preconditions: [], onBase: "fails" },
  ],
  results: [],
  base: [],
  findings: [],
  context: [
    {
      reference: { sourceId: "repository", ref: "repository:acme/shop-api:src/search/index-product.ts", repository: "acme/shop-api", sha: baseSha, path: "src/search/index-product.ts" },
      ...{ sourceVersion: baseSha, authority: "source_code", reason: "The file writes a product to the search index.", classification: "required", topics: ["search"], contentSha256: sha256("index-product.ts") },
    },
    {
      reference: { sourceId: "catalog", ref: "component:default/shop-api", repository: null, sha: null, path: null },
      ...{ sourceVersion: sha256("catalog-shop-api"), authority: "declarative_catalog", reason: "The entry names the search index as a dependency of the service.", classification: "reference", topics: ["search"], contentSha256: sha256("catalog-shop-api") },
    },
    {
      reference: { sourceId: "handbook", ref: "https://handbook.acme.example/search/results", repository: null, sha: null, path: null },
      ...{ sourceVersion: sha256("search-results-4"), authority: "product_documentation", reason: "The page says which products the search shows.", classification: "required", topics: ["search"], contentSha256: sha256("search-results") },
    },
  ],
  search: [],
  // The check sprite of the reviewer builds beside each verification, and a failed one ends before the
  // reviewer starts. The build has no stop, so its stage stays.
  steps: [
    { status: "PREPARING", stage: "prepare_sandbox", attempt: 1, seconds: 26 },
    { status: "REFINING", stage: "refiner", attempt: 1, seconds: 142, session: { role: "refiner", model: "claude-sonnet-5-6", effort: "medium", input: 14_210, output: 6_044, cacheRead: 182_400, cacheWrite: 41_020, costUsd: 0.23, turns: 9, modelSeconds: 118, toolSeconds: 14 } },
    { status: "RESOLVING_CONTEXT", attempt: 1, seconds: 5 },
    { status: "BUILDING_VALIDATION_CONTRACT", attempt: 1, seconds: 2 },
    { status: "IMPLEMENTING", stage: "implementer", attempt: 1, seconds: 388, session: { ...OPUS, input: 31_044, output: 21_870, cacheRead: 911_300, cacheWrite: 96_200, costUsd: 1.41, turns: 26, modelSeconds: 271, toolSeconds: 98 } },
    { status: "IMPLEMENTING", stage: "prepare_check_sprite", attempt: 1, seconds: 17 },
    { status: "VERIFYING", stage: "verify", attempt: 1, seconds: 74, events: [failure(), repair(1)] },
    { status: "VERIFYING", stage: "prepare_check_sprite", attempt: 1, beside: true, seconds: 19 },
    { status: "REPAIRING", stage: "implementer", attempt: 2, seconds: 176, session: { ...OPUS, input: 12_310, output: 8_920, cacheRead: 604_200, cacheWrite: 33_800, costUsd: 0.64, turns: 12, modelSeconds: 109, toolSeconds: 58 } },
    { status: "REPAIRING", stage: "prepare_check_sprite", attempt: 2, seconds: 16 },
    { status: "VERIFYING", stage: "verify", attempt: 2, seconds: 71, events: [failure(), repair(2)] },
    { status: "VERIFYING", stage: "prepare_check_sprite", attempt: 2, beside: true, seconds: 18 },
    { status: "REPAIRING", stage: "implementer", attempt: 3, seconds: 131, session: { ...OPUS, input: 9_840, output: 6_105, cacheRead: 588_000, cacheWrite: 21_400, costUsd: 0.5, turns: 9, modelSeconds: 82, toolSeconds: 41 } },
    { status: "REPAIRING", stage: "prepare_check_sprite", attempt: 3, seconds: 16 },
    { status: "VERIFYING", stage: "verify", attempt: 3, seconds: 72, events: [failure()] },
    { status: "VERIFYING", stage: "prepare_check_sprite", attempt: 3, beside: true, seconds: 18 },
  ],
  end: {
    status: "FAILED",
    reason: "VERIFICATION_FAILED",
    lastStatus: "VERIFYING",
    message: `The verify command integration failed in 3 attempts, and the run spent its 2 repairs. The tests call ${HOST}, which the allow list of the product does not hold.`,
  },
  repairs: 2,
  repairLimit: 2,
  artifacts: [],
};
