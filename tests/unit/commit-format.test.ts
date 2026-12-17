import { describe, expect, it } from "vitest";
import {
  breakingOf,
  breakingParagraph,
  choreSubjectOf,
  commitFormatOfText,
  commitsSchema,
  renderSubject,
  scopeOf,
  type CommitFormat,
} from "~/domain/publishing/commit-format.js";
import { parseFactoreeConfig } from "~/domain/products/factoree-config.js";
import { gateCommitType } from "~/domain/refinement/refiner-proposal.js";
import { parseReviewReport } from "~/domain/review/review-report.js";

const format = (over: Partial<CommitFormat> & { subject: string }): CommitFormat => commitsSchema.parse(over);
const url = "https://linear.app/t/issue/FAC-73/name";
const facts = { type: "feat" as const, breaking: false, workItemTitle: "name what the configs page is loading", workItemUrl: url, changedFiles: ["src/a.ts"] };

describe("the commit subject (docs/specs/commit-format.md)", () => {
  it("writes conventional, gitmoji and key-prefix subjects from the template", () => {
    expect(renderSubject(format({ subject: "{type}: {title} ({key})" }), facts)).toBe("feat: name what the configs page is loading (FAC-73)");
    expect(renderSubject(format({ subject: "{type} {title}", types: { feat: "✨" } }), facts)).toBe("✨ name what the configs page is loading");
    expect(renderSubject(format({ subject: "[{key}] {title}" }), facts)).toBe("[FAC-73] name what the configs page is loading");
  });

  it("drops the empty brackets of a missing scope and a missing key", () => {
    const scoped = format({ subject: "{type}({scope}): {title} ({key})", scopes: { "packages/api/**": "api" } });
    expect(renderSubject(scoped, { ...facts, workItemUrl: null })).toBe("feat: name what the configs page is loading");
    expect(renderSubject(scoped, { ...facts, changedFiles: ["packages/api/src/x.ts"] })).toBe("feat(api): name what the configs page is loading (FAC-73)");
  });

  it("puts the breaking mark after the scope, as conventional commits read it", () => {
    const scoped = format({ subject: "{type}({scope}): {title} ({key})", scopes: { "packages/api/**": "api" } });
    expect(renderSubject(scoped, { ...facts, breaking: true, changedFiles: ["packages/api/x.ts"] })).toBe("feat(api)!: name what the configs page is loading (FAC-73)");
    expect(renderSubject(scoped, { ...facts, breaking: true })).toBe("feat!: name what the configs page is loading (FAC-73)");
  });

  it("cuts the title first, so the subject and its suffix stay within maxLength", () => {
    const subject = renderSubject(format({ subject: "{type}: {title} ({key})", maxLength: 50 }), {
      ...facts,
      workItemTitle: "x".repeat(200),
      suffix: " (contract revision 2)",
    });
    expect(subject.length).toBe(50);
    expect(subject.startsWith("feat: x")).toBe(true);
    expect(subject.endsWith("… (FAC-73) (contract revision 2)")).toBe(true);
  });

  it("falls back to the default subject when the run froze no type", () => {
    expect(renderSubject(format({ subject: "{type}: {title} ({key})" }), { ...facts, type: null })).toBe("name what the configs page is loading (FAC-73)");
  });

  it("gives a setup, a skill proposal and a merge commit chore only when the template names a type", () => {
    expect(choreSubjectOf(format({ subject: "{type}: {title} ({key})" }), "Factoree setup")).toBe("chore: Factoree setup");
    expect(choreSubjectOf(format({ subject: "[{key}] {title}" }), "Factoree setup")).toBe("Factoree setup");
    expect(choreSubjectOf(null, "Factoree setup")).toBe("Factoree setup");
  });

  it("sets a scope only when every changed file matches the same one", () => {
    const scopes = { "packages/api/**": "api", "packages/web/**": "web" };
    expect(scopeOf(scopes, ["packages/api/a.ts", "packages/api/b.ts"])).toBe("api");
    expect(scopeOf(scopes, ["packages/api/a.ts", "packages/web/b.ts"])).toBeNull();
    expect(scopeOf(scopes, ["packages/api/a.ts", "README.md"])).toBeNull();
  });
});

describe("the commits key", () => {
  const minimum = `version: 1
identity:
  product: c-dash
  linear:
    teamKey: FAC
verify:
  commands:
    - name: test
      run: npm test
`;

  it("refuses an unknown placeholder and a template with no title at config load", () => {
    expect(() => parseFactoreeConfig(`${minimum}commits:\n  subject: "{kind}: {title}"\n`)).toThrow(/\{kind\}/);
    expect(() => parseFactoreeConfig(`${minimum}commits:\n  subject: "{type}: fixed"\n`)).toThrow(/no \{title\}/);
    expect(parseFactoreeConfig(minimum).commits).toBeNull();
    expect(parseFactoreeConfig(`${minimum}commits:\n  subject: "{type}: {title}"\n`).commits?.maxLength).toBe(120);
  });

  it("reads only the commits key from a config text, so another invalid key does not lose the format", () => {
    expect(commitFormatOfText('commits:\n  subject: "{type}: {title}"\nunknown: 1\n')?.subject).toBe("{type}: {title}");
    expect(commitFormatOfText("version: 1\n")).toBeNull();
    expect(commitFormatOfText('commits:\n  subject: "{kind}"\n')).toBeNull();
  });
});

describe("the frozen change type", () => {
  const ticket = "Fix the export\n\nThe CSV export drops the header row.";

  it("takes a label rule before the refiner's sentence", () => {
    const gated = gateCommitType({ type: "feat", quote: "The CSV export drops the header row." }, ["Bug"], ticket);
    expect(gated.type).toBe("fix");
    expect(gated.decision.reason).toBe('the Linear issue has the label "Bug"');
  });

  it("takes the refiner's type only with a sentence the ticket holds, and chore otherwise", () => {
    expect(gateCommitType({ type: "fix", quote: "the csv export drops the header row." }, [], ticket).type).toBe("fix");
    const uncited = gateCommitType({ type: "feat", quote: "Add a PDF export." }, [], ticket);
    expect(uncited.type).toBe("chore");
    expect(uncited.decision.reason).toMatch(/does not hold the sentence/);
    expect(gateCommitType(null, [], ticket).type).toBe("chore");
  });
});

describe("the breaking mark", () => {
  it("keeps the breaking entries of one repository, by its own path or its change set path", () => {
    const breaking = [
      { path: "acme/api/src/routes.ts", startLine: 4, endLine: 9, reason: "GET /orders is gone." },
      { path: "src/client.ts", startLine: null, endLine: null, reason: "fetchOrders takes a page." },
    ];
    expect(breakingOf(breaking, "acme/api", ["src/routes.ts"]).map((entry) => entry.reason)).toEqual(["GET /orders is gone."]);
    expect(breakingOf(breaking, "acme/web", ["src/client.ts"]).map((entry) => entry.reason)).toEqual(["fetchOrders takes a page."]);
    expect(breakingParagraph(["GET /orders is gone."])).toBe("BREAKING CHANGE: GET /orders is gone.");
    expect(breakingParagraph([])).toBeNull();
  });

  it("reads a review report with no breaking list as none", () => {
    const report = parseReviewReport(JSON.stringify({ version: 1, verdict: "pass", changeDescription: "It works.", findings: [] }));
    expect(report.breaking).toEqual([]);
  });
});
