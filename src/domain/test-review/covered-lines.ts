import { checkDefiningFilesOf } from "~/domain/runs/check-defining-files.js";
import { isTestFile } from "~/domain/validation/original-tests.js";
import { isSourceFile, reportLinesOf, type CoverageReport } from "~/domain/validation/coverage.js";

/** docs/specs/test-review.md. Coverage of the product code, by repository path. Pure: no I/O. */
export interface ProductCoverage {
  /** The product files the report holds data for. */
  files: string[];
  /** The covered lines of each file that has some. */
  covered: Record<string, number[]>;
}

/**
 * True for a source file that is no test and defines no check. A `conftest.py` or a test runner config
 * is no product code, so a test that runs only such a file covers none.
 */
export const isProductFile = (path: string): boolean => isSourceFile(path) && !isTestFile(path, []) && checkDefiningFilesOf([path]).length === 0;

export const productCoverageOf = (report: CoverageReport, repositoryFiles: readonly string[]): ProductCoverage => {
  const product = repositoryFiles.filter(isProductFile);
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
