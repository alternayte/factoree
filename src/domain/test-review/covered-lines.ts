import { isSourceFile, reportLinesOf, type CoverageReport } from "~/domain/validation/coverage.js";

/** docs/specs/test-review.md. Coverage of the product code, by repository path. Pure: no I/O. */
export interface ProductCoverage {
  /** The product files the report holds data for. */
  files: string[];
  /** The covered lines of each file that has some. */
  covered: Record<string, number[]>;
}

export const productCoverageOf = (report: CoverageReport, repositoryFiles: readonly string[], isTestPath: (path: string) => boolean): ProductCoverage => {
  const product = repositoryFiles.filter((path) => isSourceFile(path) && !isTestPath(path));
  const lines = reportLinesOf(report, product);
  const covered: Record<string, number[]> = {};
  for (const [path, entry] of lines) if (entry.covered.size > 0) covered[path] = [...entry.covered].sort((a, b) => a - b);
  // A file with no executable line says nothing about what the tests reach.
  return { files: [...lines.entries()].filter(([, entry]) => entry.executable.size > 0).map(([path]) => path).sort(), covered };
};

/** The lines that `before` covers and `after` does not, as `path:line`. */
export const lostLinesOf = (before: ProductCoverage, after: ProductCoverage): string[] =>
  Object.entries(before.covered).flatMap(([path, lines]) => {
    const kept = new Set(after.covered[path] ?? []);
    return lines.filter((line) => !kept.has(line)).map((line) => `${path}:${String(line)}`);
  });

/**
 * docs/specs/test-review.md, DI-21.560. True only when the candidate run measured the whole product code
 * and ran none of it. A Go profile without `-coverpkg` counts only the package under test, and a report
 * that lacks files of the full report measured less, so zero lines there prove nothing.
 */
export const runsNoProductCode = (candidates: { report: CoverageReport; coverage: ProductCoverage; command: string }, all: ProductCoverage | null): boolean => {
  if (all === null || all.files.length === 0 || Object.keys(all.covered).length === 0) return false;
  if (candidates.report.format === "go" && !candidates.command.includes("-coverpkg")) return false;
  const measured = new Set(candidates.coverage.files);
  return all.files.every((path) => measured.has(path)) && Object.keys(candidates.coverage.covered).length === 0;
};
