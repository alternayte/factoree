// A run of the Shop product that needed one repair: its first attempt compares the search text with the
// case of the name. The docs show a repair, a review finding and a context search with it.
import { HOUR, MINUTE, ago } from "../clock.js";
import { sha, sha256 } from "../ids.js";
import type { DetailedRun } from "./detailed-run.js";

const FILE = "src/orders/find-orders.ts";
const baseSha = sha("shop-api-main");
const OPUS = { role: "implementer", model: "claude-opus-5-6", effort: "high" } as const;
const SONNET = { role: "reviewer", model: "claude-sonnet-5-6", effort: "high" } as const;
const HAIKU = { role: "validator", model: "claude-haiku-5-5", effort: "low" } as const;

const page = (sourceId: string, ref: string, title: string, reason: string, authority: "product_documentation" | "accepted_adr") => ({ reference: { sourceId, ref, repository: null, sha: null, path: null }, title, reason, authority });
const orders = page("handbook", "https://handbook.acme.example/orders/history", "Order history", "The page says what a customer finds in the order history.", "product_documentation");
const returns = page("handbook", "https://handbook.acme.example/orders/returns", "Returns", "The page names the order history, but not its search.", "product_documentation");
const search = page("architecture", "https://github.com/acme/architecture/blob/main/docs/adr/0014-search-in-postgres.md", "ADR 14: Search in PostgreSQL", "The decision covers each search over the data of one customer.", "accepted_adr");

export const REPAIRED_RUN: DetailedRun = {
  key: "SHOP-224",
  title: "Search the order history by product name",
  repository: "acme/shop-api",
  start: ago(3 * HOUR + 4 * MINUTE),
  autonomy: "L4",
  baseSha,
  commitSha: sha("SHOP-224-commit"),
  patch: `diff --git a/${FILE} b/${FILE}\n--- a/${FILE}\n+++ b/${FILE}\n@@ -18,4 +18,5 @@ export const findOrders = (query: OrderQuery) =>\n     .where(eq(orders.customerId, query.customerId))\n+    .where(query.product ? ilike(orderLines.productName, contains(query.product)) : undefined)\n     .orderBy(desc(orders.createdAt))\n`,
  goal: "A customer finds an order by a part of the name of a product in it.",
  assertions: [
    { id: "VAL-API-001", requirement: "AC-R1", statement: "GET /api/orders?product=lamp returns the orders that hold a product with \"lamp\" in its name, and no other order.", method: "http", evidence: ["request-response"], preconditions: ["The customer has 5 orders. Two of them hold a lamp."], onBase: "fails" },
    { id: "VAL-API-002", requirement: "AC-R2", statement: "GET /api/orders?product=LAMP returns the same orders as product=lamp.", method: "http", evidence: ["request-response"], preconditions: ["The customer has 5 orders. Two of them hold a lamp."], onBase: "fails" },
    { id: "VAL-API-003", requirement: "AC-R3", statement: "GET /api/orders with no product returns every order of the customer, newest first.", method: "http", evidence: ["request-response"], preconditions: ["The customer has 5 orders."], onBase: "passes" },
  ],
  results: [
    { attempt: 1, key: "VAL-API-001", result: "PASS", reason: "The response holds the 2 orders with a lamp." },
    { attempt: 1, key: "VAL-API-002", result: "FAIL", reason: "The response holds 0 orders. The check expects the 2 orders with a lamp." },
    { attempt: 1, key: "VAL-API-003", result: "PASS", reason: "The response holds all 5 orders, newest first." },
    { attempt: 2, key: "VAL-API-001", result: "PASS", reason: "The response holds the 2 orders with a lamp." },
    { attempt: 2, key: "VAL-API-002", result: "PASS", reason: "The response holds the 2 orders with a lamp." },
    { attempt: 2, key: "VAL-API-003", result: "PASS", reason: "The response holds all 5 orders, newest first." },
  ],
  base: [
    { key: "VAL-API-001", outcome: "fails_on_base", reason: "The response holds all 5 orders." },
    { key: "VAL-API-002", outcome: "fails_on_base", reason: "The response holds all 5 orders." },
    { key: "VAL-API-003", outcome: "passes_on_base", reason: "The response holds all 5 orders, newest first." },
  ],
  findings: [
    {
      ...{ id: "RV-1", attempt: 2, severity: "low", category: "maintainability", requirement: "VAL-API-001", evidence: `${FILE}:20` },
      description: "The search reads the name that the order line stored at the time of the order. A product with a new name is still found by its old name. The ticket does not say which name counts, and the order page shows the stored name too.",
      ...{ blocking: false, decision: "A low finding outside the frozen criteria does not block." },
    },
  ],
  context: [
    {
      reference: { sourceId: "repository", ref: `repository:acme/shop-api:${FILE}`, repository: "acme/shop-api", sha: baseSha, path: FILE },
      ...{ sourceVersion: baseSha, authority: "source_code", reason: "The file reads the orders of a customer.", classification: "required", topics: ["orders"], contentSha256: sha256(FILE) },
    },
    {
      reference: search.reference,
      ...{ sourceVersion: sha("architecture-main"), authority: "accepted_adr", reason: search.reason, classification: "required", topics: ["orders"], contentSha256: sha256("adr-14") },
    },
  ],
  search: [
    { query: null, hits: [orders] },
    { query: "order history search", hits: [orders, search] },
    { read: search, bytes: 4_806, contentSha256: sha256("adr-14"), version: sha("architecture-main") },
    { read: orders, bytes: 2_931, contentSha256: sha256("order-history"), version: sha256("order-history-9") },
    { query: "renamed product in an old order", hits: [returns] },
    { query: "product name letter case", hits: [] },
  ],
  steps: [
    { status: "PREPARING", stage: "prepare_sandbox", attempt: 1, seconds: 31 },
    { status: "REFINING", stage: "refiner", attempt: 1, seconds: 214, session: { role: "refiner", model: "claude-sonnet-5-6", effort: "medium", input: 16_902, output: 7_310, cacheRead: 214_800, cacheWrite: 48_120, costUsd: 0.27, turns: 12, modelSeconds: 171, toolSeconds: 26 } },
    { status: "RESOLVING_CONTEXT", attempt: 1, seconds: 5 },
    { status: "BUILDING_VALIDATION_CONTRACT", attempt: 1, seconds: 2 },
    { status: "IMPLEMENTING", stage: "implementer", attempt: 1, seconds: 646, session: { ...OPUS, input: 38_770, output: 34_190, cacheRead: 1_604_000, cacheWrite: 114_400, costUsd: 2.05, turns: 31, modelSeconds: 448, toolSeconds: 171 } },
    { status: "IMPLEMENTING", stage: "prepare_check_sprite", attempt: 1, seconds: 17 },
    { status: "VERIFYING", stage: "verify", attempt: 1, seconds: 96 },
    { status: "VERIFYING", stage: "prepare_check_sprite", attempt: 1, beside: true, seconds: 19 },
    { status: "USER_VALIDATING", stage: "validator", attempt: 1, seconds: 71, session: { ...HAIKU, input: 21_300, output: 5_204, cacheRead: 188_000, cacheWrite: 31_200, costUsd: 0.01, turns: 10, modelSeconds: 49, toolSeconds: 17 } },
    // The repair waits for the reviewer, so that one repair answers both.
    {
      ...{ status: "USER_VALIDATING", stage: "reviewer", attempt: 1, beside: true, seconds: 118 },
      session: { ...SONNET, input: 22_400, output: 9_870, cacheRead: 366_000, cacheWrite: 48_300, costUsd: 0.34, turns: 11, modelSeconds: 91, toolSeconds: 18 },
      events: [{ kind: "repair_started", stage: "REPAIRING", message: "Factoree starts repair 1 after the validation stage failed.", detail: { repair: 1, reason: "VALIDATION" } }],
    },
    { status: "REPAIRING", stage: "implementer", attempt: 2, seconds: 288, session: { ...OPUS, input: 14_210, output: 13_480, cacheRead: 902_300, cacheWrite: 61_800, costUsd: 1, turns: 14, modelSeconds: 187, toolSeconds: 82 } },
    { status: "REPAIRING", stage: "prepare_check_sprite", attempt: 2, seconds: 16 },
    { status: "VERIFYING", stage: "verify", attempt: 2, seconds: 94 },
    { status: "VERIFYING", stage: "prepare_check_sprite", attempt: 2, beside: true, seconds: 18 },
    { status: "USER_VALIDATING", stage: "validator", attempt: 2, seconds: 58, session: { ...HAIKU, input: 18_900, output: 4_106, cacheRead: 151_000, cacheWrite: 24_600, costUsd: 0.01, turns: 8, modelSeconds: 41, toolSeconds: 13 } },
    {
      ...{ status: "USER_VALIDATING", stage: "reviewer", attempt: 2, beside: true, seconds: 132 },
      session: { ...SONNET, input: 24_800, output: 11_640, cacheRead: 402_000, cacheWrite: 55_100, costUsd: 0.38, turns: 13, modelSeconds: 104, toolSeconds: 19 },
    },
    { status: "REVIEWING", attempt: 2, seconds: 1 },
    {
      ...{ status: "REVIEWING", stage: "base_run", attempt: 2, seconds: 88 },
      events: [{ kind: "base_run", stage: "USER_VALIDATING", message: "Factoree ran the checks of attempt 2 at the base commit.", detail: { ran: true, reason: null, round: 1 } }],
    },
    { status: "PUBLISHING", stage: "publish", attempt: 2, seconds: 9 },
  ],
  end: { status: "READY_FOR_HUMAN", lastStatus: "PUBLISHING" },
  repairs: 1,
  repairLimit: 2,
  artifacts: [],
  pullRequest: { number: 439, title: "Search the order history by product name (SHOP-224)" },
};
