import { describe, expect, it } from "vitest";
import { linkedIssue } from "~/domain/pr-proof/linked-issue.js";
import { asksForProof, type ProofIssue } from "~/domain/pr-proof/pr-proof.js";
import { proofCheck, proofComment, type PrProofView } from "~/domain/pr-proof/proof-comment.js";
import { conclusionOf, criteriaWithoutCheck, criterionOf, type CheckedCriterion, type CriterionResult } from "~/domain/pr-proof/proof-result.js";

const link = (fields: { title?: string; branch?: string; description?: string }) => linkedIssue({ title: "Show the total", branch: "feature", description: "", repository: "acme/shop", ...fields }, { teamKeys: ["FAC"], repositories: ["acme/shop", "acme/api"] });

describe("linkedIssue", () => {
  it.each([
    [{ description: "Fixes #12" }, { tracker: "github", repository: "acme/shop", number: 12, whole: true }],
    [{ description: "Part of acme/api#3" }, { tracker: "github", repository: "acme/api", number: 3, whole: false }],
    [{ description: "refs https://github.com/acme/api/issues/3" }, { tracker: "github", repository: "acme/api", number: 3, whole: false }],
    [{ title: "FAC-12: show the total" }, { tracker: "workspace", reference: "FAC-12", whole: true }],
    [{ branch: "someone/fac-12-show-total" }, { tracker: "workspace", reference: "FAC-12", whole: true }],
    [{ title: "FAC-12 total", description: "Part of FAC-12" }, { tracker: "workspace", reference: "FAC-12", whole: false }],
    [{ description: "Closes other/org#7. Part of #12" }, { tracker: "github", repository: "acme/shop", number: 12, whole: false }],
    [{ description: "Part of #4. Closes #5" }, { tracker: "github", repository: "acme/shop", number: 5, whole: true }],
  ])("reads %j", (fields, expected) => {
    expect(link(fields)).toEqual(expected);
  });

  it.each([
    { description: "See #12 for the discussion" },
    { description: "```\nFixes #12\n```" },
    { description: "> Fixes #12" },
    { description: "<!-- Fixes #12 -->" },
    { title: "Read UTF-8 files" },
    { title: "OPS-3: another team" },
    { description: "Fixes other/org#7" },
  ])("finds no promise in %j", (fields) => {
    expect(link(fields)).toBeNull();
  });
});

it("asks for a proof only with the word check after the mention, outside a quote and code", () => {
  expect(asksForProof("@factoree check", "factoree")).toBe(true);
  expect(asksForProof("Please, @Factoree check this", "factoree")).toBe(true);
  expect(asksForProof("@factoree fix the tests", "factoree")).toBe(false);
  expect(asksForProof("> @factoree check", "factoree")).toBe(false);
  expect(asksForProof("`@factoree check`", "factoree")).toBe(false);
  expect(asksForProof("@factoree-dev check", "factoree")).toBe(false);
});

const checked = (fields: Partial<CheckedCriterion>): CheckedCriterion => ({
  statement: "The page shows the total.",
  onBase: "fails",
  base: { outcome: "fails_on_base", reason: "No total." },
  change: { result: "PASS", reason: "" },
  steps: ["Open `/cart`"],
  evidence: [],
  ...fields,
});
const FAIL = { result: "FAIL", reason: "No total." } as const;

describe("criterionOf", () => {
  it.each([
    ["Proven", checked({}), true],
    ["Holds", checked({ onBase: "passes", base: { outcome: "passes_on_base", reason: "" } }), true],
    ["Not proven", checked({ base: { outcome: "passes_on_base", reason: "" } }), true],
    ["Failed", checked({ change: FAIL }), true],
    ["Not in this pull request", checked({ change: FAIL }), false],
    // The pull request breaks what the old code did, so a part of the issue is no excuse.
    ["Failed", checked({ change: FAIL, base: { outcome: "passes_on_base", reason: "" } }), false],
    ["Not checked", checked({ change: FAIL, base: undefined }), false],
    ["Not checked", checked({ change: FAIL, base: { outcome: "did_not_build_on_base", reason: "" } }), false],
    ["Not checked", checked({ change: { result: "UNSTABLE", reason: "Two answers." } }), true],
    ["Not checked", checked({ base: { outcome: "base_did_not_run", reason: "No sandbox." } }), true],
  ])("reads %s", (label, check, whole) => {
    expect(criterionOf(check, whole).label).toBe(label);
  });
});

describe("conclusionOf", () => {
  const of = (label: CriterionResult["label"]): CriterionResult => ({ statement: "", label, oldCode: "", newCode: "", reason: "", steps: [], evidence: [] });

  it("is green only when every criterion is proven or holds", () => {
    expect(conclusionOf([of("Proven"), of("Holds")], true).conclusion).toBe("success");
    expect(conclusionOf([], true).conclusion).toBe("neutral");
  });

  it("is red only for a failed criterion with the switch on", () => {
    expect(conclusionOf([of("Proven"), of("Failed")], false).conclusion).toBe("neutral");
    expect(conclusionOf([of("Proven"), of("Failed")], true)).toEqual({ conclusion: "failure", title: "1 of 2 requirements proven: 1 failed" });
    for (const label of ["Not in this pull request", "Not proven", "Not checked", "Unclear", "Needs a person"] as const) expect(conclusionOf([of(label)], true).conclusion).toBe("neutral");
  });
});

it("writes a comment that mentions nobody and links no other issue from the text of an issue", () => {
  const issue: ProofIssue = { tracker: "github", reference: "acme/shop#12", url: "https://github.com/acme/shop/issues/12", title: "Ask @someone about #4 and evil/repo#12 | now", author: "writer", editedAt: "2027-01-01T10:00:00.000Z", sha256: "0", whole: true };
  const criteria = [
    criterionOf(checked({ statement: "Tell @someone | <b>now</b>", change: { result: "FAIL", reason: "``` no total" } }), true),
    ...criteriaWithoutCheck({ unclear: [{ question: "Which currency?", quote: "Show the total" }], forYourEye: [{ id: "E-1", statement: "See [the page](https://evil.example/x)", route: "/" }], unchecked: [], notes: [] }, new Map()),
  ];
  const { conclusion, title } = conclusionOf(criteria, true);
  const view: PrProofView = { kind: "finished", headSha: "d".repeat(40), mergeBaseSha: "a".repeat(40), issue, issueEdited: true, conclusion, title, report: { criteria, testFiles: { files: ["tests/cart.test.ts"], weakened: [] }, notes: [] } };
  const comment = proofComment(view, "@factoree");
  expect(comment).not.toContain("@someone");
  expect(comment).not.toContain("<b>");
  expect(comment).not.toContain("](https://evil.example");
  expect(comment).not.toContain("repo#12");
  expect(comment).not.toMatch(/^```/m);
  expect(title).toBe("0 of 3 requirements proven: 1 failed, 1 unclear, 1 needs a person");
  expect(comment).toContain("| Failed | Tell @\u200bsomeone \\| &lt;b>now&lt;/b> | fails | fails |");
  expect(comment).toContain("1. Open `/cart`");
  expect(comment).toContain("**Unclear: Show the total**");
  expect(comment).toContain("- `tests/cart.test.ts`");
  expect(comment).toContain("froze new requirements");
  expect(proofCheck(view, "@factoree")).toMatchObject({ status: "completed", conclusion: "failure" });
});
