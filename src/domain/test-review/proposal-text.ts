import { changePercentOf, medianOf } from "./measurement.js";
import { FAULTS_NEEDED, type FaultCheckState, type TestReviewMeasurement, type TestReviewProposal } from "./test-review.js";

/** docs/specs/test-review.md, "Result". What a person reads before they decide on a proposal. */

export const formatSeconds = (milliseconds: number): string => {
  const seconds = milliseconds / 1_000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const whole = Math.round(seconds);
  return `${String(Math.floor(whole / 60))}m ${String(whole % 60)}s`;
};

const times = (values: readonly number[]): string => values.map(formatSeconds).join(", ");
const plural = (count: number, one: string, many = `${one}s`): string => `${String(count)} ${count === 1 ? one : many}`;

const MAX_LISTED = 50;
const listed = (values: readonly string[]): string[] => [
  ...values.slice(0, MAX_LISTED).map((value) => `- \`${value}\``),
  ...(values.length > MAX_LISTED ? [`- and ${String(values.length - MAX_LISTED)} more`] : []),
];

/** "20 of 20 faults caught in 3 files", with each reason why a tried fault did not count. */
export const faultCheckLine = (check: FaultCheckState): string => {
  const files = new Set(check.caught.map((fault) => fault.file)).size;
  const skipped = [
    [check.misses.brokeBuild, "broke the build"],
    [check.misses.uncaught, "caught by no test"],
    [check.misses.unclear, "gave no clear result"],
    [check.misses.notCovered, "not caught by the candidate tests"],
  ] as const;
  const rest = skipped.filter(([count]) => count > 0).map(([count, reason]) => `${String(count)} ${reason}`);
  return `${String(check.caught.length)} of ${String(FAULTS_NEEDED)} faults caught in ${plural(files, "file")}${rest.length === 0 ? "" : `. Not counted: ${rest.join(", ")}`}`;
};

/** docs/specs/test-review.md. A study of real failed builds found faults that this kind of proof missed. */
export const FAULT_CHECK_LIMIT = "A fault check lowers the risk of this removal. It does not end it: in a study of real failed builds, this kind of proof still missed faults.";
export const NO_PRODUCT_CODE = "These tests run no line of the product code that coverage measures, so no fault check ran and no saving is needed. Coverage does not see code in another process.";

/** The description of the finding of a proposal that stands. The page and the Linear issue show it. */
export const testFindingText = (proposal: Pick<TestReviewProposal, "kind" | "title" | "reason" | "evidence">, measurement: TestReviewMeasurement): { title: string; description: string } => {
  const { evidence } = proposal;
  const after = evidence.afterMs ?? [];
  const change = changePercentOf(measurement.beforeMs, after);
  const lines = [proposal.reason, "", "Factoree measured:"];
  lines.push(`- Before: ${times(measurement.beforeMs)} (median ${formatSeconds(medianOf(measurement.beforeMs))})`);
  lines.push(`- After: ${times(after)} (median ${formatSeconds(medianOf(after))}, ${change > 0 ? "+" : ""}${String(change)}%)`);
  const before = Object.values(measurement.counts.at(-1) ?? {}).reduce((sum, count) => sum + count, 0);
  lines.push(`- Tests: ${String(before)} before, ${String(evidence.testsAfter ?? 0)} after`);
  if (proposal.kind === "removal") {
    const inspection = evidence.inspection;
    if (inspection?.noProductCode !== true && evidence.faults !== undefined) lines.push(`- Fault check: ${faultCheckLine(evidence.faults)}`);
    lines.push(`- Line coverage: ${inspection === undefined || inspection.coverageNotCompared !== null ? `not compared. ${inspection?.coverageNotCompared ?? ""}`.trim() : "unchanged"}`);
    lines.push("", inspection?.noProductCode === true ? NO_PRODUCT_CODE : FAULT_CHECK_LIMIT);
    lines.push("", "Removed tests:", ...listed(evidence.removedTests ?? []));
  }
  return { title: proposal.title, description: lines.join("\n") };
};

/** A fence longer than any run of backticks in the text, so the patch cannot close it. */
const fenceOf = (text: string): string => "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((match) => match[0].length + 1)));

/**
 * docs/specs/test-review.md. The Linear issue of a finding of kind `test`. The patch is a reference:
 * the run makes the change itself and passes every check.
 */
export const testFindingIssueText = (
  finding: { title: string; description: string; repositories: readonly string[] },
  patch: string,
  reviewUrl: string,
): { title: string; description: string } => {
  const fence = fenceOf(patch);
  return {
    title: finding.title,
    description: [
      finding.description,
      "",
      `Repository: ${finding.repositories.join(", ")}`,
      `Measured by a Factoree test review: ${reviewUrl}`,
      "",
      "Make the change of this patch. It is a reference against the commit that the review measured, so adapt it when the code moved on. Change nothing else.",
      "",
      `${fence}diff`,
      patch.replace(/\n$/, ""),
      fence,
    ].join("\n"),
  };
};
