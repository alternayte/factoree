import type { TestReport } from "~/domain/validation/test-report.js";
// The workflow bundler resolves a relative path only, so value imports do not use the `~/` alias.
import { checkDefiningFilesOf } from "../runs/check-defining-files.js";
import { baseSpriteFiles } from "./base-run.js";

/**
 * docs/specs/check-file-policy.md. The original tests run: which test files of the base a patch
 * edits or deletes, and what the run of their base version says about the patch. Pure: no I/O.
 */

/** The names of a test file, and the folders that hold tests, in the languages Factoree runs. */
const TEST_FILE = [
  /(^|\/)(tests?|__tests__|__snapshots__|testdata)\//i,
  // A .NET test project, such as `Orders.Tests/`.
  /(^|\/)[^/]+\.(Unit|Integration)?Tests?\//,
  /\.(test|spec)\.[cm]?[jt]sx?$/,
  /\.snap$/,
  /_test\.(go|py|rb|dart|exs)$/,
  /(^|\/)test_[^/]+\.py$/,
  /_spec\.rb$/,
  /[^/](Test|Tests|TestCase|IT|Spec)\.(cs|fs|vb|java|kt|kts|scala|groovy|php|swift)$/,
];

/**
 * A file in a test folder that checks nothing itself: a document, a project file or a lockfile. A new
 * test can need the packages it names, so its base version must not come back.
 */
const NO_TEST_FILE = [
  /\.(md|mdx|csproj|fsproj|vbproj|props|targets|slnx?|lock)$/i,
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|packages\.lock\.json|go\.(mod|sum|work)|Cargo\.toml|pom\.xml|Gemfile|composer\.json|nuget\.config|\.npmrc)$/i,
  /(^|\/)(build|settings)\.gradle(\.kts)?$/,
  /(^|\/)requirements[^/]*\.txt$/,
];

/** True for a file that Factoree's fixed list names, or that a frozen test path names. */
export const isTestFile = (path: string, testPaths: readonly string[]): boolean => {
  if (testPaths.includes(path)) return true;
  // A check-defining file marks the patch by itself, so it is no test file.
  if (NO_TEST_FILE.some((pattern) => pattern.test(path)) || checkDefiningFilesOf([path]).length > 0) return false;
  return TEST_FILE.some((pattern) => pattern.test(path)) || baseSpriteFiles([path], testPaths).length > 0;
};

/** One test file of the base that the patch edits or deletes. */
export interface TestFileChange {
  /** The path at the base. */
  path: string;
  change: "edited" | "deleted";
  /** The path in the patch when the edit also renames the file. */
  renamedTo?: string;
}

/**
 * The test files of the base that `git diff -M --name-status -z` names as edited or deleted. A new
 * file and an unchanged renamed file are neither. A rename with an edit is an edit.
 */
export const testFileChangesOf = (nameStatus: string, testPaths: readonly string[]): TestFileChange[] => {
  const fields = nameStatus.split("\0");
  const changes: TestFileChange[] = [];
  for (let index = 0; index < fields.length; ) {
    const status = fields[index] ?? "";
    const path = fields[index + 1] ?? "";
    if (status === "" || path === "") break;
    if (status.startsWith("R") || status.startsWith("C")) {
      const to = fields[index + 2] ?? "";
      index += 3;
      if (status.startsWith("R") && status !== "R100" && isTestFile(path, testPaths)) changes.push({ path, change: "edited", renamedTo: to });
      continue;
    }
    index += 2;
    if (status === "A" || !isTestFile(path, testPaths)) continue;
    changes.push({ path, change: status === "D" ? "deleted" : "edited" });
  }
  return changes;
};

/** The frozen test paths as one target of a change set names them, with its own repository prefix dropped. */
export const testPathsIn = (testPaths: readonly string[], repository: string): string[] =>
  testPaths.map((path) => (path.toLowerCase().startsWith(`${repository.toLowerCase()}/`) ? path.slice(repository.length + 1) : path));

const ranCounts = (report: TestReport, rename: (id: string) => string): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const test of report.tests) {
    if (test.status === "skipped") continue;
    const id = rename(test.id);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
};

/**
 * The tests that ran from the original files and did not run in the patch. A test skipped in the
 * patch did not run. Two tests can share one id, so the comparison counts them. Some reporters put
 * the file path in the id, so an id of a renamed file reads with its new path.
 */
export const missingTests = (original: TestReport, patch: TestReport, changes: readonly TestFileChange[]): string[] => {
  const rename = (id: string): string =>
    changes.reduce((text, change) => (change.renamedTo === undefined ? text : text.split(change.path).join(change.renamedTo)), id);
  const kept = ranCounts(patch, (id) => id);
  return [...ranCounts(original, rename)].filter(([id, count]) => (kept.get(id) ?? 0) < count).map(([id]) => id);
};

/**
 * docs/specs/check-file-policy.md. Why the patch weakens test files that the base holds. The
 * check-file policy of the product decides what it does.
 */
export interface WeakenedTests {
  /** The files at the base, as `<owner/repo>/<path>` in a change set. */
  files: string[];
  /** One sentence without its last period. */
  reason: string;
  /** The redacted output tail, or the names of the missing tests. */
  output: string | null;
}

export const DELETED_TESTS_REASON = "the change deletes the test file";

/** Every file a policy looks at: the check-defining files and the weakened test files, each once. */
export const heldFilesOf = (checkDefiningFiles: readonly string[], weakened: readonly WeakenedTests[]): string[] => [
  ...new Set([...checkDefiningFiles, ...weakened.flatMap((item) => item.files)]),
];

/**
 * The files a policy looks at on a head that Factoree did not check, from the file list of the pull
 * request alone: no original tests run says more about a commit that a person pushed.
 */
export const heldFilesOfPullRequest = (files: ReadonlyArray<{ path: string; status: string; previousPath: string | null }>): string[] => {
  const paths = files.flatMap((file) => [file.path, ...(file.previousPath === null ? [] : [file.previousPath])]);
  const removed = files.filter((file) => file.status === "removed" && isTestFile(file.path, [])).map((file) => file.path);
  return [...new Set([...checkDefiningFilesOf(paths), ...removed])];
};
