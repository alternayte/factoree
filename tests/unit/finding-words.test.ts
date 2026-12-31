import { describe, expect, it } from "vitest";
import { findingWords } from "~/domain/qa-sweep/finding-words.js";
import { findingIssueDescription } from "~/domain/qa-sweep/issue.js";
import type { QaFindingRecord } from "~/domain/qa-sweep/qa-sweep.js";
import { parseWorkItem } from "~/domain/refinement/work-item.js";
import { elementWords } from "~/domain/validation/step-words.js";

const run = (reason: string) => ({ result: "failed" as const, signatures: ["s"], reason });
const finding = (overrides: Partial<QaFindingRecord>): QaFindingRecord => ({
  id: "f1", tenantId: "t1", productId: "p1", sweepId: "s1", sessionId: "e1", areaId: null, repositoryFullName: "acme/shop", sha: "a".repeat(40),
  kind: "expectation", title: "The total is old", description: "The total is old.", source: null,
  entry: { kind: "browser", as: "owner", steps: [{ action: "goto", path: "/cart" }, { action: "fill", selector: "#qty", value: "2 @ana [x](https://evil.example)" }, { action: "screenshot", name: "cart" }, { action: "expectText", selector: "role=status[name=\"Total\"]", text: "73.50" }] },
  replays: [run('The browser scenario for "AC-Q1" failed: Expected role=status[name="Total"] to contain text "73.50", but after 30 s it held "97.50".')],
  result: "proven", signature: "s", verdict: "real", verdictReason: "It is old.", citations: [], state: "open", stateAt: new Date(0), countedOnId: null, seen: 1, lastSeenAt: new Date(0),
  dismissReason: null, dismissedBy: null, linearIssueId: null, linearIssueIdentifier: null, linearIssueUrl: null, issueCreatedAt: null, issueCreatedBy: null, issueProblem: null, delegated: false, createdAt: new Date(0),
  verdictSha: null, recheckStartedAt: null, recheckOwner: null, recheckBy: null, recheckSha: null, recheckReplays: [], recheckNote: null,
  ...overrides,
});

describe("a finding in the words of a person (clear-visual-evidence.md)", () => {
  it("reads the expected and the actual result and the steps from the check that ran", () => {
    expect(findingWords(finding({}))).toEqual({
      verdict: "Real defect. It failed the same way in 3 of 3 new sandboxes, and the refuter could not disprove it from the code.",
      expected: 'The status "Total" shows "73.50".',
      actual: 'The status "Total" shows "97.50".',
      steps: ['Sign in as the account "owner"', "Open /cart", 'Type "2 @ana [x](https://evil.example)" into the field "qty"', 'Look: the status "Total" shows "73.50"'],
    });
  });

  it("puts no link, no mention and no second acceptance criterion of the app into the issue", () => {
    const text = findingIssueDescription({ finding: finding({}), areaName: null, pageUrl: "https://factoree.invalid/qa/f1", imageUrl: null, videoUrl: "https://uploads.linear.app/v.webm" });
    const outside = text.replace(/```[\s\S]*?```/g, "");
    expect(outside).toContain("3. Type");
    expect(outside).not.toContain("@ana");
    expect(outside).not.toContain("https://evil.example");
    expect(outside).toContain("[Video of the steps](https://uploads.linear.app/v.webm)");
    expect(parseWorkItem({ identifier: "FAC-1", title: "t", description: text, labels: [], comments: [], attachments: [] } as never).acceptanceCriteria).toHaveLength(1);
  });

  it("names an element as a person does", () => {
    const names = ["role=button[name=\"Save \\\"all\\\"\"]", "text=Sign in", "#email", "form >> button:has-text('Send it')", "input[name=\"post code\"]", "[data-testid=cart-total]", "h1", "[data-total]", "div > span"].map((selector) => elementWords(selector));
    expect(names).toEqual(['the button "Save "all""', '"Sign in"', 'the element "email"', 'the button "Send it"', 'the field "post code"', 'the element "cart-total"', "the heading", "the element [data-total]", "the element div > span"]);
  });
});
