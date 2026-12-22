import { checkDefiningFilesOf } from "~/domain/runs/check-defining-files.js";
import { isSourceFile, type CoverageReport } from "~/domain/validation/coverage.js";

/** docs/specs/test-review.md. Coverage of the product code, by repository path. Pure: no I/O. */
export interface ProductCoverage {
  /** The product files the report holds data for. */
  files: string[];
  /** The covered lines of each file that has some. */
  covered: Record<string, number[]>;
  /** The report paths with covered lines that are no file of the repository, such as generated code. */
  unknown: string[];
  /** The report paths with covered lines that fit two repository files equally well. */
  ambiguous: string[];
}

/**
 * DI-21.565. Strong evidence that a file is a test: its folder is the test root of the stack, or the
 * runner of the stack collects each file with such a name. `isTestFile` of the check file policy knows
 * more names, such as `JobSpec.java`. A wrong match costs a look there, and hides product code here.
 */
const CERTAIN_TEST = [
  // The test root of the repository or of one workspace package.
  /^((packages|apps|services|libs|modules|crates|plugins)\/[^/]+\/)?(tests?|e2e|cypress)\//i,
  // Maven and Gradle source sets, such as `src/test/java/`.
  /(^|\/)src\/(test|it|[a-z][A-Za-z0-9]*Test|test[A-Z][A-Za-z0-9]*)\/(java|kotlin|scala|groovy|resources)\//,
  // .NET test projects, such as `Orders.Tests/` and `Orders.UnitTests/`.
  /(^|\/)[^/]+\.([A-Z][A-Za-z0-9]*)?Tests\//,
  // Jest collects each file here, and Go builds none there.
  /(^|\/)(__tests__|__snapshots__|testdata)\//,
  /\.(test|spec|cy|e2e|test-d)\.[cm]?[jt]sx?$/,
  /(^|\/)test_[^/]+\.py$/,
  /_test\.(go|py|rb|exs|dart)$/,
  /_spec\.rb$/,
];

/**
 * True for a source file that can be product code. A file that only looks like a test by its name
 * counts, and a file that defines a check, such as `conftest.py`, does not.
 */
export const isProductFile = (path: string): boolean => isSourceFile(path) && !CERTAIN_TEST.some((pattern) => pattern.test(path)) && checkDefiningFilesOf([path]).length === 0;

const segmentsOf = (path: string): string[] => path.split("/").filter((segment) => segment !== "" && segment !== ".");

/** The count of equal trailing segments when one whole path is the end of the other, else 0. */
const overlapOf = (a: readonly string[], b: readonly string[]): number => {
  const shorter = Math.min(a.length, b.length);
  for (let index = 1; index <= shorter; index += 1) if (a[a.length - index] !== b[b.length - index]) return 0;
  return shorter;
};

interface Lines {
  executable: Set<number>;
  covered: Set<number>;
}

/**
 * Maps each report file to the repository file that its path names best: the same path, else the
 * longest match. It compares with every file of the repository, so `example.com/shop/sub/util.go` takes
 * `sub/util.go` and leaves the root `util.go` to `example.com/shop/util.go`.
 */
const mapReport = (report: CoverageReport, repositoryFiles: readonly string[]): { lines: Map<string, Lines>; unknown: string[]; ambiguous: string[] } => {
  const byName = new Map<string, Array<{ path: string; segments: string[] }>>();
  for (const path of repositoryFiles) {
    const segments = segmentsOf(path);
    const name = segments.at(-1) ?? "";
    const entry = byName.get(name);
    if (entry === undefined) byName.set(name, [{ path, segments }]);
    else entry.push({ path, segments });
  }
  const unknown = new Set<string>();
  const ambiguous = new Set<string>();
  const claims = new Map<string, Array<{ file: CoverageReport["files"][number]; overlap: number; exact: boolean }>>();
  for (const file of report.files) {
    const segments = segmentsOf(file.path);
    let best: Array<{ path: string; overlap: number; exact: boolean }> = [];
    for (const candidate of byName.get(segments.at(-1) ?? "") ?? []) {
      const overlap = overlapOf(segments, candidate.segments);
      if (overlap === 0 || overlap < (best[0]?.overlap ?? 0)) continue;
      if (overlap > (best[0]?.overlap ?? 0)) best = [];
      best.push({ path: candidate.path, overlap, exact: segments.length === candidate.segments.length });
    }
    const exact = best.filter((entry) => entry.exact);
    if (exact.length === 1) best = exact;
    if (best.length === 1) claims.set(best[0]!.path, [...(claims.get(best[0]!.path) ?? []), { file, ...best[0]! }]);
    else if (file.covered.length > 0) (best.length === 0 ? unknown : ambiguous).add(file.path);
  }
  const lines = new Map<string, Lines>();
  for (const [path, all] of claims) {
    // Two report files for one repository file: the better match names it, and the other is foreign.
    const overlap = Math.max(...all.map((entry) => entry.overlap));
    const nearest = all.filter((entry) => entry.overlap === overlap);
    const chosen = nearest.length === 1 ? nearest : nearest.filter((entry) => entry.exact);
    for (const entry of all) if (!chosen.includes(entry) && entry.file.covered.length > 0) (nearest.includes(entry) && chosen.length === 0 ? ambiguous : unknown).add(entry.file.path);
    if (chosen.length === 1) lines.set(path, { executable: new Set(chosen[0]!.file.executable), covered: new Set(chosen[0]!.file.covered) });
  }
  return { lines, unknown: [...unknown].sort(), ambiguous: [...ambiguous].sort() };
};

export const productCoverageOf = (report: CoverageReport, repositoryFiles: readonly string[]): ProductCoverage => {
  const { lines, unknown, ambiguous } = mapReport(report, repositoryFiles);
  const product = [...lines.entries()].filter(([path]) => isProductFile(path));
  const covered: Record<string, number[]> = {};
  for (const [path, entry] of product) if (entry.covered.size > 0) covered[path] = [...entry.covered].sort((a, b) => a - b);
  // A file with no executable line says nothing about what the tests reach.
  return { files: product.filter(([, entry]) => entry.executable.size > 0).map(([path]) => path).sort(), covered, unknown, ambiguous };
};

/** The lines that `before` covers and `after` does not, as `path:line`. */
export const lostLinesOf = (before: ProductCoverage, after: ProductCoverage): string[] =>
  Object.entries(before.covered).flatMap(([path, lines]) => {
    const kept = new Set(after.covered[path] ?? []);
    return lines.filter((line) => !kept.has(line)).map((line) => `${path}:${String(line)}`);
  });

/** Why the coverage of the whole suite does not show each covered line, or null when it does. */
export const unmatchedLine = ({ unknown, ambiguous }: ProductCoverage): string | null => {
  const [first] = [...ambiguous, ...unknown];
  return first === undefined ? null : `the coverage report holds covered lines of ${first}, which Factoree cannot match to one file of the repository`;
};

/**
 * docs/specs/test-review.md, DI-21.560. True only when the candidate run measured the whole product code
 * and ran none of it. A Go profile without `-coverpkg` counts only the package under test, and a report
 * that lacks files of the full report measured less, so zero lines there prove nothing. Covered lines
 * that match no repository file can be product code.
 */
export const runsNoProductCode = (candidates: { report: CoverageReport; coverage: ProductCoverage; command: string }, all: ProductCoverage | null): boolean => {
  if (all === null || all.files.length === 0 || Object.keys(all.covered).length === 0) return false;
  if (unmatchedLine(all) !== null || unmatchedLine(candidates.coverage) !== null) return false;
  if (candidates.report.format === "go" && !candidates.command.includes("-coverpkg")) return false;
  const measured = new Set(candidates.coverage.files);
  return all.files.every((path) => measured.has(path)) && Object.keys(candidates.coverage.covered).length === 0;
};
