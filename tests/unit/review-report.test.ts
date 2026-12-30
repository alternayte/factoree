import { describe, expect, it } from "vitest";
import { MAX_CHANGE_DESCRIPTION_CHARACTERS, MAX_TEST_EDITS, parseReviewReport, ReviewReportInvalidError, testEditsOf } from "~/domain/review/review-report.js";

const finding = {
  id: "RV-1",
  severity: "high",
  category: "correctness",
  requirement: "VAL-API-001",
  evidence: "src/auth.ts:84",
  description: "The handler returns 200 for an expired token.",
};

describe("parseReviewReport", () => {
  it("parses a pass report with no finding", () => {
    const report = parseReviewReport(JSON.stringify({ version: 1, verdict: "pass", changeDescription: "The change adds the health endpoint.", findings: [] }));
    expect(report.verdict).toBe("pass");
    expect(report.findings).toEqual([]);
  });

  it("parses a fail report with one finding", () => {
    const report = parseReviewReport(
      JSON.stringify({ version: 1, verdict: "fail", changeDescription: "The change adds the health endpoint.", findings: [finding] }),
    );
    expect(report.findings[0]?.id).toBe("RV-1");
    expect(report.findings[0]?.severity).toBe("high");
  });

  // docs/specs/check-file-policy.md. A change of many test files must not cost the run its verdict.
  it("takes any number of test edits, and no bad entry rejects the report", () => {
    const files = Array.from({ length: MAX_TEST_EDITS + 10 }, (_, index) => `tests/${String(index)}.test.ts`);
    const pass = { version: 1, verdict: "pass", changeDescription: "The change adds the health endpoint.", findings: [] };
    const edits = files.map((path) => ({ path, reason: "Serves AC-1." }));
    const report = parseReviewReport(JSON.stringify({ ...pass, testEdits: [{ path: "" }, 4, { path: "src/a.ts", reason: "No test file." }, ...edits] }));
    expect(report.verdict).toBe("pass");
    expect(testEditsOf(report.testEdits, files)).toEqual(edits.slice(0, MAX_TEST_EDITS));
    expect(parseReviewReport(JSON.stringify({ ...pass, testEdits: "none" })).testEdits).toEqual([]);
  });

  // DI-21.737. A low finding with no requirement cost a run its whole review.
  it("takes a blank requirement of a finding that cannot block, and refuses it for a high one", () => {
    const report = (severity: string) => JSON.stringify({ version: 1, verdict: "pass", changeDescription: "The change adds the health endpoint.", findings: [{ ...finding, severity, requirement: "" }] });
    expect(parseReviewReport(report("low")).findings[0]?.requirement).toBe("none named");
    expect(() => parseReviewReport(report("high"))).toThrow(/requirement: must not be blank/);
  });

  it("refuses text that is not JSON", () => {
    expect(() => parseReviewReport("not json")).toThrow(ReviewReportInvalidError);
  });

  it("refuses a severity the SDD does not list", () => {
    const bad = { ...finding, severity: "critical" };
    expect(() =>
      parseReviewReport(JSON.stringify({ version: 1, verdict: "fail", changeDescription: "The change adds the health endpoint.", findings: [bad] })),
    ).toThrow(ReviewReportInvalidError);
  });

  it("refuses a category the schema does not list", () => {
    const bad = { ...finding, category: "vibes" };
    expect(() =>
      parseReviewReport(JSON.stringify({ version: 1, verdict: "fail", changeDescription: "The change adds the health endpoint.", findings: [bad] })),
    ).toThrow(ReviewReportInvalidError);
  });

  it("refuses an unknown key", () => {
    const bad = { ...finding, extra: true };
    expect(() =>
      parseReviewReport(JSON.stringify({ version: 1, verdict: "fail", changeDescription: "The change adds the health endpoint.", findings: [bad] })),
    ).toThrow(ReviewReportInvalidError);
  });

  it("refuses two findings that share one identifier", () => {
    expect(() =>
      parseReviewReport(
        JSON.stringify({ version: 1, verdict: "fail", changeDescription: "The change adds the health endpoint.", findings: [finding, finding] }),
      ),
    ).toThrow(/more than one finding/);
  });

  it("refuses an empty description", () => {
    const bad = { ...finding, description: "   " };
    expect(() =>
      parseReviewReport(JSON.stringify({ version: 1, verdict: "fail", changeDescription: "The change adds the health endpoint.", findings: [bad] })),
    ).toThrow(ReviewReportInvalidError);
  });

  it("names the field in the message", () => {
    const bad = { ...finding, evidence: 4 };
    expect(() =>
      parseReviewReport(JSON.stringify({ version: 1, verdict: "fail", changeDescription: "The change adds the health endpoint.", findings: [bad] })),
    ).toThrow(/evidence/);
  });

  // GitHub issue 142. A long description cost a run whose checks all passed.
  describe("a change description over the limit", () => {
    const sentence = "The change adds a retry to the delivery queue so a failed message is sent again. ";
    const long = sentence.repeat(11).trim();

    it("keeps the verdict and cuts the description at the last sentence end within the limit", () => {
      expect(long.length).toBeGreaterThan(850);
      const report = parseReviewReport(JSON.stringify({ version: 1, verdict: "pass", changeDescription: long, findings: [finding] }));
      expect(report.verdict).toBe("pass");
      expect(report.findings).toHaveLength(1);
      expect(report.changeDescription.length).toBeLessThanOrEqual(MAX_CHANGE_DESCRIPTION_CHARACTERS);
      expect(report.changeDescription.endsWith(".")).toBe(true);
      expect(long.startsWith(report.changeDescription)).toBe(true);
      expect(report.changeDescriptionTrimmedFrom).toBe(long.length);
    });

    it("cuts hard at the limit when no sentence ends within it", () => {
      const report = parseReviewReport(JSON.stringify({ version: 1, verdict: "pass", changeDescription: "a".repeat(900), findings: [] }));
      expect(report.changeDescription).toBe("a".repeat(MAX_CHANGE_DESCRIPTION_CHARACTERS));
    });

    it("still refuses a broken verdict or a broken finding", () => {
      expect(() => parseReviewReport(JSON.stringify({ version: 1, verdict: "maybe", changeDescription: long, findings: [] }))).toThrow(
        ReviewReportInvalidError,
      );
      expect(() =>
        parseReviewReport(JSON.stringify({ version: 1, verdict: "fail", changeDescription: long, findings: [{ ...finding, severity: "critical" }] })),
      ).toThrow(ReviewReportInvalidError);
    });
  });
});
