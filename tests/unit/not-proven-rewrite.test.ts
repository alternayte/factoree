import { describe, expect, it } from "vitest";
import type { ValidationContract } from "~/domain/validation/validation-contract.js";
import { checkNotProvenRewrite, type ValidationPlan } from "~/domain/validation/validation-plan.js";

const contract: ValidationContract = {
  version: 1,
  runId: "run-1",
  workItem: "FAC-1",
  goal: "Fix the order status code.",
  assertions: [
    { id: "VAL-API-001", requirement: "AC-R1", statement: "GET /orders/9 returns 404.", method: "http", evidence: ["request-response"], preconditions: [], onBase: "fails" },
    { id: "VAL-TEST-001", requirement: "AC-R2", statement: "The order test passes.", method: "test", evidence: ["test-report"], preconditions: [], onBase: "fails" },
  ],
};

const request = (expectStatus: number, expectBodyContains: string | null = null) => ({
  method: "GET" as const,
  path: "/orders/9",
  headers: {},
  body: null,
  expectStatus,
  expectBodyContains,
});

const stored: ValidationPlan = {
  version: 1,
  entries: [
    { assertionId: "VAL-API-001", kind: "http", request: request(404) },
    { assertionId: "VAL-TEST-001", kind: "command", command: { run: "npm test -- orders", expectExitCode: 0 } },
  ],
};

const rules = { accounts: [], verifyCommands: [], probes: ["db"] };

const text = (entries: unknown[]): string => JSON.stringify({ version: 1, entries });

describe("the plan of the Not proven round (docs/specs/proof-without-a-page.md)", () => {
  it("takes a rewrite of the Not proven entry, to another kind the frozen method allows", () => {
    const rewritten = { assertionId: "VAL-TEST-001", kind: "probe", probe: "db", input: "SELECT status FROM orders", expectOutputContains: "404" };
    const checked = checkNotProvenRewrite(stored, text([{ ...stored.entries[0], requests: [request(404)], request: undefined }, rewritten]), contract, ["VAL-TEST-001"], rules);
    expect("problem" in checked).toBe(false);
    if ("problem" in checked) return;
    expect(checked.rewritten.map((entry) => entry.assertionId)).toEqual(["VAL-TEST-001"]);
    expect(checked.plan.entries[1]).toMatchObject({ kind: "probe", probe: "db" });
    // The entry that already proved its criterion stays as stored.
    expect(checked.plan.entries[0]).toEqual(stored.entries[0]);
  });

  it("rejects a change to an entry that is not Not proven", () => {
    const checked = checkNotProvenRewrite(
      stored,
      text([{ assertionId: "VAL-API-001", kind: "http", request: request(404, "not found") }, { ...stored.entries[1], command: { run: "npm test -- orders", expectExitCode: 0, expectOutputContains: "1 passed" } }]),
      contract,
      ["VAL-TEST-001"],
      rules,
    );
    expect("problem" in checked ? checked.problem : "").toContain('"VAL-API-001"');
  });

  it("rejects a kind the frozen method does not allow, a dropped entry and a round that rewrites nothing", () => {
    const browser = { assertionId: "VAL-TEST-001", kind: "browser", steps: [{ action: "goto", path: "/" }, { action: "expectVisible", selector: "text=Order" }] };
    const problemOf = (candidate: string): string => {
      const checked = checkNotProvenRewrite(stored, candidate, contract, ["VAL-TEST-001"], rules);
      return "problem" in checked ? checked.problem : "";
    };
    expect(problemOf(text([stored.entries[0], browser]))).toContain('requires a "command" check');
    expect(problemOf(text([stored.entries[0]]))).toContain("Keep each assertionId");
    expect(checkNotProvenRewrite(stored, text(stored.entries), contract, ["VAL-TEST-001"], rules)).toEqual({ problem: "the plan rewrites no Not proven entry" });
  });
});
