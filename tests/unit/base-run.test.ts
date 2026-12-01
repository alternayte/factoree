import { describe, expect, it } from "vitest";
import {
  ALREADY_HELD,
  baseOutcomeOf,
  baseSpriteFiles,
  isNotProven,
  latestBaseOutcomes,
  proofLabelOf,
  type BaseOutcomeRecord,
} from "~/domain/validation/base-run.js";
import { buildValidationContract } from "~/domain/validation/validation-contract-builder.js";
import { buildProofPackDocument, renderProofPack, type ProofPackAssertion, type ProofPackInput } from "~/domain/evidence/proof-pack.js";

describe("the base outcome of a check (docs/specs/proof-without-a-page.md)", () => {
  it("tells a test that did not build from one that failed, and never reads BLOCKED as a failure", () => {
    expect(baseOutcomeOf("PASS", "http", null)).toBe("passes_on_base");
    expect(baseOutcomeOf("FAIL", "http", null)).toBe("fails_on_base");
    expect(baseOutcomeOf("FAIL", "test", true)).toBe("did_not_build_on_base");
    expect(baseOutcomeOf("FAIL", "test", false)).toBe("fails_on_base");
    // No build command: the test fails on base, and the line says the build was not checked.
    expect(baseOutcomeOf("FAIL", "test", null)).toBe("fails_on_base");
    expect(baseOutcomeOf("BLOCKED", "http", null)).toBe("base_did_not_run");
    expect(baseOutcomeOf("UNSTABLE", "browser", null)).toBe("base_did_not_run");
  });

  it("gives base did not run for a test whose frozen test file is not in the base sprite (DI-21.345)", () => {
    // It fails on base only because the file is absent, so it must not read Proven.
    expect(baseOutcomeOf("FAIL", "test", null, false)).toBe("base_did_not_run");
    expect(baseOutcomeOf("FAIL", "test", true, false)).toBe("base_did_not_run");
    expect(proofLabelOf("fails", baseOutcomeOf("FAIL", "test", null, false), "PASS")).toBe("Base did not run");
    expect(baseOutcomeOf("FAIL", "test", null, true)).toBe("fails_on_base");
  });
});

describe("the label of a check (docs/specs/proof-without-a-page.md)", () => {
  it("labels each pairing of the prediction and the base outcome", () => {
    expect(proofLabelOf("fails", "fails_on_base", "PASS")).toBe("Proven");
    // A test that cannot compile without the change still depends on it.
    expect(proofLabelOf("fails", "did_not_build_on_base", "PASS")).toBe("Proven");
    expect(proofLabelOf("fails", "passes_on_base", "PASS")).toBe("Not proven");
    expect(proofLabelOf("passes", "passes_on_base", "PASS")).toBe("Holds");
    expect(proofLabelOf("passes", "fails_on_base", "PASS")).toBe("Not proven");
    expect(proofLabelOf("passes", "did_not_build_on_base", "PASS")).toBe("Not proven");
    expect(proofLabelOf("fails", "base_did_not_run", "PASS")).toBe("Base did not run");
    expect(proofLabelOf("fails", undefined, "PASS")).toBe("Base did not run");
  });

  it("gives a contract with no prediction no label and judges nothing", () => {
    expect(proofLabelOf(undefined, "passes_on_base", "PASS")).toBeNull();
    expect(proofLabelOf(undefined, "fails_on_base", "PASS")).toBeNull();
    expect(isNotProven(undefined, "passes_on_base")).toBe(false);
    // A base that did not run judges nothing either.
    expect(isNotProven("fails", "base_did_not_run")).toBe(false);
  });

  it("keeps the newest attempt and its newest round", () => {
    const row = (assertionKey: string, attempt: number, round: number, outcome: BaseOutcomeRecord["outcome"]): BaseOutcomeRecord => ({
      assertionKey,
      validationAssertionId: `row-${assertionKey}`,
      attempt,
      round,
      outcome,
      buildNotChecked: false,
      reason: "",
      evidence: {},
    });
    const latest = latestBaseOutcomes([
      row("VAL-API-001", 1, 1, "passes_on_base"),
      row("VAL-API-001", 2, 1, "passes_on_base"),
      row("VAL-API-001", 2, 2, "fails_on_base"),
      row("VAL-CMD-001", 1, 1, "fails_on_base"),
    ]);
    expect(latest.get("VAL-API-001")?.outcome).toBe("fails_on_base");
    // A row of a repaired attempt describes a patch the repair replaced.
    expect(latest.has("VAL-CMD-001")).toBe(false);
  });
});

describe("the files of the base sprite (docs/specs/proof-without-a-page.md)", () => {
  it("takes only the changed files that a frozen test path names, or that lie under a test directory", () => {
    const changed = ["src/orders.ts", "src/orders.test.ts", "tests/api/orders_test.go", "tests/apiary.go", "README.md", "tests/api/fixtures/one.json"];
    expect(baseSpriteFiles(changed, ["src/orders.test.ts", "./tests/api/", "../escape.ts"])).toEqual([
      "src/orders.test.ts",
      "tests/api/fixtures/one.json",
      "tests/api/orders_test.go",
    ]);
    expect(baseSpriteFiles(changed, [])).toEqual([]);
    // An existing test the patch does not change is already in the base.
    expect(baseSpriteFiles(changed, ["src/other.test.ts"])).toEqual([]);
  });
});

describe("a contract from before the base run (docs/specs/proof-without-a-page.md)", () => {
  it("freezes the prediction and the test path as data, and a criterion with no prediction freezes neither", () => {
    const built = buildValidationContract({
      runId: "run-1",
      workItem: "FAC-1",
      goal: "Fix the status code.",
      acceptanceCriteria: [
        { id: "AC-R1", statement: "GET /orders/9 returns 404.", source: "ticket:quote", method: "http", target: "GET /orders/9", onBase: "fails" },
        { id: "AC-R2", statement: "The order test passes.", source: "ticket:quote", method: "test", target: "src/orders.test.ts", onBase: "passes" },
        { id: "AC-R3", statement: "The export test passes.", source: "ticket:quote", method: "test", target: "src/export.test.ts" },
      ],
      humanAssertions: [],
    });
    const [http, test, legacy] = built.contract.assertions;
    expect(http).toMatchObject({ onBase: "fails" });
    expect(http?.testPath).toBeUndefined();
    expect(test).toMatchObject({ onBase: "passes", testPath: "src/orders.test.ts" });
    expect(legacy?.onBase).toBeUndefined();
  });

  it("shows the base outcome of a check with no prediction, and no label", () => {
    const assertion = (overrides: Partial<ProofPackAssertion>): ProofPackAssertion => ({
      id: "VAL-API-001",
      requirement: "AC-1",
      statement: "GET /orders/9 returns 404.",
      method: "http",
      requiredEvidence: ["request-response"],
      result: "PASS",
      reason: "GET /orders/9 returned 404.",
      evidence: [],
      base: { outcome: "passes_on_base", reason: "GET /orders/9 returned 404.", buildNotChecked: false, evidence: {} },
      observed: { base: "404", change: "404" },
      ...overrides,
    });
    const input = (assertions: ProofPackAssertion[]): ProofPackInput => ({
      runId: "run-1",
      workItem: { title: "Fix the status code", url: null },
      pullRequestUrl: "https://github.com/acme/fixture/pull/1",
      assertions,
      checks: [],
      reviewVerdict: "pass",
      reviewPasses: 1,
      findings: [],
      contextItems: [],
      discoverableItemCount: 0,
      conflicts: [],
      changedFiles: ["src/orders.ts"],
      patchByteLength: 10,
      checkPreviewUrl: null,
      changeDescription: "",
      visualEvidenceGap: null,
      baseSha: "f".repeat(40),
      patchSha256: "e".repeat(64),
      commitSha: "1".repeat(40),
      repairCount: 0,
      repairLimit: 2,
    });

    const legacy = renderProofPack(input([assertion({})]), null);
    expect(legacy).toContain("- PASS VAL-API-001: GET /orders/9 returns 404. (404 on base, 404 on the change)");
    expect(legacy).not.toContain("Not proven");

    const predicted = input([
      assertion({ onBase: "fails" }),
      assertion({
        id: "VAL-API-002",
        onBase: "fails",
        base: { outcome: "fails_on_base", reason: "", buildNotChecked: false, evidence: {} },
        observed: { base: "500", change: "200" },
      }),
    ]);
    const body = renderProofPack(predicted, null);
    expect(body).toContain("- Proven VAL-API-002: GET /orders/9 returns 404. (500 on base, 200 on the change)");
    expect(body).toContain(`- Not proven VAL-API-001: GET /orders/9 returns 404. (404 on base, 404 on the change; ${ALREADY_HELD})`);
    // The Not proven criterion comes first under "Needs your attention".
    expect(buildProofPackDocument(predicted).needsAttention[0]).toMatch(/^VAL-API-001 is Not proven/);
  });
});
