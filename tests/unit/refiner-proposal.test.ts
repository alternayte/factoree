import { describe, expect, it } from "vitest";
import {
  gateDecisionAnswers,
  gateTargetProposals,
  gateRefinerProposal,
  overLimitMessage,
  parseRefinerProposal,
  proposalOverLimitOf,
  RefinerProposalError,
  refinementDecisions,
} from "~/domain/refinement/refiner-proposal.js";
import { describeDecision } from "~/domain/runs/factoree-decision.js";

const TICKET =
  "Retry failed notifications\n\n## Goal\n\nA failed notification delivery is never retried. Users lose messages.\n";

const proposal = (criteria: unknown[], questions: unknown[] = []) =>
  JSON.stringify({ criteria, questions, patterns: ["src/notify/retry.ts"] });

describe("parseRefinerProposal", () => {
  it("refuses text that is not JSON, and a document with an unknown field", () => {
    expect(() => parseRefinerProposal("not json")).toThrow(RefinerProposalError);
    expect(() => parseRefinerProposal(JSON.stringify({ criteria: [], questions: [], patterns: [], extra: 1 }))).toThrow(
      RefinerProposalError,
    );
  });

  // Issue #39, DI-21.66. The Product sets the criteria cap, and only a cap fault is over-limit.
  const criterion = (index: number) => ({
    statement: `Criterion ${String(index)}.`,
    origin: "stated",
    quote: "A failed notification delivery is never retried.",
    method: "test",
    target: "tests/retry.test.ts",
  });
  const criteria = (count: number) => Array.from({ length: count }, (_, index) => criterion(index));
  const question = { question: "Which?", proposal: "This.", reason: "Because." };

  it("caps the criteria at the limit it is given, 20 by default", () => {
    expect(parseRefinerProposal(proposal(criteria(20))).criteria).toHaveLength(20);
    expect(() => parseRefinerProposal(proposal(criteria(21)))).toThrow(RefinerProposalError);
    expect(parseRefinerProposal(proposal(criteria(30)), 30).criteria).toHaveLength(30);
    expect(proposalOverLimitOf(proposal(criteria(31)), 30)).toEqual({ criteria: { count: 31, limit: 30 }, questions: null });
  });

  it("reports too many questions, and both lists together", () => {
    const six = Array.from({ length: 6 }, () => question);
    expect(proposalOverLimitOf(proposal(criteria(1), six), 20)).toEqual({ criteria: null, questions: { count: 6, limit: 5 } });
    expect(proposalOverLimitOf(proposal(criteria(3), six), 2)).toEqual({
      criteria: { count: 3, limit: 2 },
      questions: { count: 6, limit: 5 },
    });
  });

  it("is not over-limit when another schema fault comes with the cap, or when the proposal parses", () => {
    // Zod checks an array's length before its items, so the sibling fault is the one that shows.
    const extra = JSON.stringify({ criteria: criteria(3), questions: [], patterns: [], extra: 1 });
    expect(proposalOverLimitOf(extra, 2)).toBeNull();
    expect(proposalOverLimitOf(JSON.stringify({ criteria: criteria(1), questions: [], patterns: Array(21).fill("p") }), 20)).toBeNull();
    expect(proposalOverLimitOf(proposal(criteria(2)), 20)).toBeNull();
    expect(proposalOverLimitOf("not json", 20)).toBeNull();
  });

  it("names the limit and the way out, not the schema", () => {
    const message = overLimitMessage({ criteria: { count: 24, limit: 20 }, questions: null });
    expect(message).toBe(
      "The Work Item needs more than 20 acceptance criteria, the limit of this product. Split it into smaller issues, " +
        "or raise the refiner criteria limit on the product page. Factoree published nothing.",
    );
  });
});

const NO_PREVIEW = { previewConfigured: false };
const WITH_PREVIEW = { previewConfigured: true };

describe("gateRefinerProposal (docs/specs/refiner-agent.md, own-proposals-and-parallel-runs.md)", () => {
  it("accepts a stated criterion that quotes the ticket, with its runnable check", () => {
    const gated = gateRefinerProposal(
      parseRefinerProposal(
        proposal([
          {
            statement: "A failed delivery is retried until it succeeds.",
            origin: "stated",
            quote: "A failed notification delivery is never retried.",
            method: "test",
            target: "tests/notify/retry.test.ts",
          },
        ]),
      ),
      TICKET,
      NO_PREVIEW,
    );
    expect(gated.accepted).toEqual([
      {
        id: "AC-R1",
        statement: "A failed delivery is retried until it succeeds.",
        source: "ticket:quote",
        method: "test",
        target: "tests/notify/retry.test.ts",
      },
    ]);
    expect(gated.implied).toEqual([]);
    expect(refinementDecisions(gated)).toEqual([]);
  });

  // DI-21.717. FAC-172 lost its stated criterion, and the pull request said "Not built".
  it.each([
    ["bold", "**Expected:** POST /api/register answers 400.", "Expected: POST /api/register answers 400."],
    ["bold before a comma", "With **no password**, the answer is 400.", "With no password, the answer is 400."],
    ["code", "`POST /api/register` answers `400`.", "POST /api/register answers 400."],
    ["a link", "The [register page](<https://app.test/register>) shows an error.", "The register page shows an error."],
    ["an escape and a hidden character", "The field user\\_name is\u200b required.", "The field user_name is required."],
  ])("freezes a stated criterion whose quote leaves out the Markdown of the ticket: %s", (_, sentence, quote) => {
    const criterion = { statement: "It answers 400.", origin: "stated", quote, method: "test", target: "t.test.ts" };
    const gated = gateRefinerProposal(parseRefinerProposal(proposal([criterion])), `## Goal\n\n${sentence}\n`, NO_PREVIEW);
    expect(gated.accepted).toHaveLength(1);
    expect(gated.notBuilt).toEqual([]);
  });

  it("does not freeze a criterion whose quote is only Markdown marks", () => {
    const criterion = { statement: "It answers 400.", origin: "stated", quote: "**", method: "test", target: "t.test.ts" };
    expect(gateRefinerProposal(parseRefinerProposal(proposal([criterion])), TICKET, NO_PREVIEW).notBuilt).toEqual(["It answers 400."]);
  });

  it("freezes an implied criterion with its cited sentence, and Factoree decides it without a question", () => {
    const gated = gateRefinerProposal(
      parseRefinerProposal(
        proposal([
          {
            statement: "A retried delivery keeps its original message.",
            origin: "implied",
            quote: "Users lose messages.",
            method: "test",
            target: "t.test.ts",
          },
        ]),
      ),
      TICKET,
      NO_PREVIEW,
    );
    expect(gated.accepted[0]?.source).toBe("implied by: Users lose messages.");
    expect(gated.implied).toHaveLength(1);
    expect(refinementDecisions(gated).map(describeDecision)).toEqual([
      'Factoree added the implied criterion "A retried delivery keeps its original message", because the ticket says "Users lose messages".',
    ]);
  });

  it("does not build a new criterion, or one whose quote the ticket does not hold, and asks nobody (§7)", () => {
    const gated = gateRefinerProposal(
      parseRefinerProposal(
        proposal([
          { statement: "Also email the admin.", origin: "new", quote: null, method: "test", target: "t.test.ts" },
          { statement: "Retries stop after five attempts.", origin: "implied", quote: "five attempts", method: "test", target: "t.test.ts" },
        ]),
      ),
      TICKET,
      NO_PREVIEW,
    );
    expect(gated.accepted).toEqual([]);
    expect(gated.notBuilt).toEqual(["Also email the admin.", "Retries stop after five attempts."]);
    expect(refinementDecisions(gated).every((decision) => decision.kind === "not_built")).toBe(true);
  });

  it("drops a criterion with no automated check (FAC-42 live run)", () => {
    // FAC-42 froze a code_review criterion, and the workflow ends every Run that holds one.
    const gated = gateRefinerProposal(
      parseRefinerProposal(
        proposal([
          { statement: "The API answers.", origin: "stated", quote: "Users lose messages.", method: "http", target: "the api" },
          { statement: "The page shows it.", origin: "stated", quote: "Users lose messages.", method: "browser", target: null },
          { statement: "The code reads the version.", origin: "stated", quote: "Users lose messages.", method: "code_review", target: "src/a.ts" },
          { statement: "GET works.", origin: "stated", quote: "Users lose messages.", method: "http", target: "GET /health" },
        ]),
      ),
      TICKET,
      NO_PREVIEW,
    );
    expect(gated.accepted.map((criterion) => criterion.statement)).toEqual(["GET works."]);
    expect(gated.unverifiable).toEqual(["The API answers.", "The page shows it.", "The code reads the version."]);
    expect(refinementDecisions(gated).filter((decision) => decision.kind === "dropped")).toHaveLength(3);
  });

  it("takes the refiner's proposed answer, with one period at the end of each sentence", () => {
    const gated = gateRefinerProposal(
      parseRefinerProposal(proposal([], [{ question: "Which version?", proposal: "Add 0.1.0.", reason: "None is declared." }])),
      TICKET,
      NO_PREVIEW,
    );
    expect(refinementDecisions(gated).map(describeDecision)).toEqual([
      'Factoree answered "Which version?" with "Add 0.1.0", because None is declared.',
    ]);
  });

  it("needs no visual evidence decision when a visible criterion has a browser route", () => {
    const gated = gateRefinerProposal(
      parseRefinerProposal(
        proposal([
          { statement: "The footer shows the version.", origin: "stated", quote: "Users lose messages.", method: "browser", target: "/", visible: true },
        ]),
      ),
      TICKET,
      WITH_PREVIEW,
    );
    expect(gated.visualEvidenceGap).toBeNull();
    expect(refinementDecisions(gated)).toEqual([]);
  });

  it("proceeds with no screenshot when a visible criterion has no browser check (proof-pack-and-visual-evidence.md)", () => {
    const visible = { statement: "The footer shows the version.", origin: "stated", quote: "Users lose messages.", method: "test", target: "t.test.ts", visible: true };
    const withPreview = gateRefinerProposal(parseRefinerProposal(proposal([visible])), TICKET, WITH_PREVIEW);
    expect(withPreview.visualEvidenceGap).toBe('No visual evidence for "The footer shows the version.": no browser check proves it.');

    const withoutPreview = gateRefinerProposal(parseRefinerProposal(proposal([visible])), TICKET, NO_PREVIEW);
    expect(withoutPreview.visualEvidenceGap).toBe(
      'No visual evidence for "The footer shows the version.": the repository has no preview.',
    );
    expect(refinementDecisions(withoutPreview).map((decision) => decision.statement)).toEqual(["proceeded with no screenshot"]);
  });
});

describe("by-eye criteria (docs/specs/by-eye-criteria-and-selector-recheck.md)", () => {
  const byEye = {
    statement: "The page follows the screenshot's colours.",
    origin: "stated",
    quote: "Users lose messages.",
    method: "manual",
    target: "/events",
    visible: true,
  };

  it("records a manual visible criterion with a route as for your eye: not frozen, not dropped, no gap", () => {
    const gated = gateRefinerProposal(parseRefinerProposal(proposal([byEye])), TICKET, NO_PREVIEW);
    expect(gated.forYourEye).toEqual([{ id: "AC-R1", statement: "The page follows the screenshot's colours.", route: "/events" }]);
    expect(gated.accepted).toEqual([]);
    expect(gated.unverifiable).toEqual([]);
    expect(gated.unchecked).toEqual(gated.forYourEye.map((criterion) => criterion.statement));
    expect(gated.visualEvidenceGap).toBeNull();
    expect(refinementDecisions(gated)).toEqual([]);
  });

  it("drops a manual criterion that is not visible, or has no page route, and does not build an uncited one", () => {
    const gated = gateRefinerProposal(
      parseRefinerProposal(
        proposal([
          { ...byEye, statement: "Not visible.", visible: false },
          { ...byEye, statement: "No route.", target: null },
          { ...byEye, statement: "Foreign route.", target: "//evil.example/" },
          { ...byEye, statement: "Uncited.", quote: "The ticket never says this." },
        ]),
      ),
      TICKET,
      NO_PREVIEW,
    );
    expect(gated.forYourEye).toEqual([]);
    expect(gated.unverifiable).toEqual(["Not visible.", "No route.", "Foreign route."]);
    // requirements-without-a-check.md. The agents get what the ticket says, and never an uncited one.
    expect(gated.unchecked).toEqual(gated.unverifiable);
    expect(gated.notBuilt).toEqual(["Uncited."]);
  });
});

describe("gateTargetProposals (docs/specs/change-sets.md, DI-21.139)", () => {
  const SHA = "0123456789abcdef0123456789abcdef01234567";
  const lines: Record<string, string> = { "acme/web\nsrc/api.ts\n12": "fetch('/v1/orders')", "acme/api\nsrc/routes.ts\n4": "router.get('/v1/orders')" };
  const context = {
    targets: ["acme/api"],
    siblings: [{ repository: "acme/web", commitSha: SHA }],
    cited: (repository: string, file: string, line: number) => lines[`${repository}\n${file}\n${String(line)}`] ?? null,
  };

  it("adds a cited sibling as a determined target at the SHA it read, and records the cited edge", () => {
    const gated = gateTargetProposals(
      {
        targets: [{ repository: "Acme/Web", file: "src/api.ts", line: 12, reason: "it calls the renamed endpoint." }],
        edges: [{ provider: "acme/api", consumer: "acme/web", file: "src/api.ts", line: 12 }],
      },
      context,
    );
    expect(gated.added.map((target) => [target.repository, target.commitSha, target.decision.kind, target.decision.statement])).toEqual([
      ["acme/web", SHA, "target", "added acme/web as a target at 0123456"],
    ]);
    expect(gated.added[0]?.decision.reason).toContain("src/api.ts line 12");
    expect(gated.edges).toEqual([{ provider: "acme/api", consumer: "acme/web", file: "src/api.ts", line: 12 }]);
    expect(gated.refused).toEqual([]);
  });

  it("refuses a target with no such line, a repository it did not read, and an edge outside the set", () => {
    const gated = gateTargetProposals(
      {
        targets: [
          { repository: "acme/web", file: "src/api.ts", line: 99, reason: "x" },
          { repository: "other/repo", file: "a.ts", line: 1, reason: "x" },
        ],
        edges: [{ provider: "acme/api", consumer: "acme/web", file: "src/api.ts", line: 12 }],
      },
      context,
    );
    expect(gated.added).toEqual([]);
    expect(gated.edges).toEqual([]);
    expect(gated.refused.map((decision) => decision.statement)).toEqual([
      "did not add acme/web as a target",
      "did not add other/repo as a target",
      "did not record the edge from acme/api to acme/web",
    ]);
  });
});

/** docs/specs/pr-feedback-loop.md, DI-21.215. The refiner reads each human decision as a change or a question. */
describe("the decision answers of a refiner proposal", () => {
  it("parses the answers, and an older proposal holds none", () => {
    expect(parseRefinerProposal(proposal([])).decisionAnswers).toEqual([]);
    const parsed = parseRefinerProposal(
      JSON.stringify({ criteria: [], questions: [], patterns: [], decisionAnswers: [{ key: "comment-1", changeRequested: false, answer: "See src/a.ts:3." }] }),
    );
    expect(parsed.decisionAnswers).toEqual([{ key: "comment-1", changeRequested: false, answer: "See src/a.ts:3." }]);
  });

  it("keeps one answer per decision in decision order, and reads a missing or empty answer as a change request", () => {
    const gated = gateDecisionAnswers(
      [
        { key: "b", changeRequested: false, answer: "  Because src/b.ts:9 caches it. " },
        { key: "b", changeRequested: true, answer: "" },
        { key: "c", changeRequested: false, answer: "   " },
        { key: "x", changeRequested: false, answer: "Not a decision of the run." },
      ],
      ["a", "b", "c"],
    );
    expect(gated).toEqual([
      { key: "a", changeRequested: true, answer: "" },
      { key: "b", changeRequested: false, answer: "Because src/b.ts:9 caches it." },
      { key: "c", changeRequested: true, answer: "" },
    ]);
  });
});

// docs/specs/pr-comments.md, DI-21.454. A criterion names the human decisions it comes from, as data.
describe("the decision keys of a criterion", () => {
  it("freezes the keys with a cited criterion, and reports the fate of each criterion that names a decision", () => {
    const gated = gateRefinerProposal(
      parseRefinerProposal(
        proposal([
          {
            statement: "A failed delivery is retried until it succeeds.",
            origin: "stated",
            quote: "A failed notification delivery is never retried.",
            method: "test",
            target: "tests/notify/retry.test.ts",
            decisions: ["issue-comment-1"],
          },
          { statement: "The retry shows a toast.", origin: "new", quote: null, method: "browser", target: "/", decisions: ["issue-comment-2"] },
        ]),
      ),
      TICKET,
      NO_PREVIEW,
    );
    expect(gated.accepted[0]?.decisions).toEqual(["issue-comment-1"]);
    expect(gated.decisionCriteria).toEqual([
      { statement: "A failed delivery is retried until it succeeds.", decisions: ["issue-comment-1"], fate: "frozen" },
      { statement: "The retry shows a toast.", decisions: ["issue-comment-2"], fate: "not_built" },
    ]);
  });
});
