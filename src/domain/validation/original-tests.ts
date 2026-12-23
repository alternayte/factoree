import type { TestReport } from "~/domain/validation/test-report.js";
// The workflow bundler resolves a relative path only, so value imports do not use the `~/` alias.
import { checkDefiningFilesOf } from "../runs/check-defining-files.js";
import { baseSpriteFiles } from "./base-run.js";

/**
 * docs/specs/check-file-policy.md. The original tests run: which test files of the base a patch
 * edits or deletes, and what the run of their base version says about the patch. Pure: no I/O.
 */

/** The names of a test file that a runner collects, per stack. */
const TEST_NAME = [
  // JavaScript and TypeScript: Vitest, Jest, node:test, Deno, Jasmine, Playwright, Cypress, Nest.
  /\.(test|spec|cy|e2e|test-d)\.[cm]?[jt]sx?$/,
  /(^|[/_-])(tests?|spec)\.[cm]?[jt]sx?$/,
  /(^|\/)test-[^/]+\.[cm]?[jt]sx?$/,
  /[^/]Spec\.[cm]?[jt]sx?$/,
  // Python: pytest and Django.
  /(^|\/)(test_[^/]+|tests?)\.py$/,
  // Go, Python, Ruby, Dart, Elixir, C and C++.
  /_test\.(go|py|rb|dart|exs|c|cc|cpp|cxx)$/,
  /_spec\.rb$/,
  // Rust: a test module next to the code.
  /(^|[/_])tests?\.rs$/,
  // .NET, JVM, PHP and Swift. Surefire also takes `Test*.java`, and Codeception `*Cest.php`.
  /[^/](Tests?\d*|TestCase|IT|ITCase|Specs?|Specification|Cest|Cept)\.(cs|fs|vb|java|kt|kts|scala|groovy|php|swift)$/,
  /(^|\/)Test[A-Z][^/]*\.(java|kt)$/,
  /\.phpt$/,
  // Gherkin, Robot Framework and Bats.
  /\.(feature|robot|bats)$/,
];

/** The folders that hold tests, and the stored results a test compares with. */
const TEST_FOLDER = [
  /(^|\/)(tests?|__tests__|__snapshots__|testdata|e2e|cypress|step_definitions)\//i,
  // Such as `integration-tests/` and `functional_tests/`.
  /(^|\/)[\w-]+[-_]tests\//i,
  // The Gradle source sets, such as `src/integrationTest/` and `src/testFixtures/`.
  /(^|\/)src\/([a-z][A-Za-z0-9]*Test|test[A-Z][A-Za-z0-9]*|it)\//,
  // .NET and Xcode test projects, such as `Orders.UnitTests/`, `Orders.Tests.Api/` and `AppUITests/`.
  /(^|\/)[^/]+\.([A-Z][A-Za-z0-9]*)?(Tests?|Specs?)(\.[^/]+)*\//,
  /(^|\/)[^/]*[A-Za-z0-9]Tests\//,
  // RSpec. A bare `spec/` folder can hold an API description, so only Ruby files and test data count.
  /(^|\/)spec\/(.*\.rb$|(fixtures|cassettes|factories)\/)/,
  /\.snap$/,
  /\.(verified|approved)\.[^./]+$/,
];

/** A source file. A test renamed to anything else, such as `cart.py.disabled`, does not run. */
const SOURCE = /\.([cm]?[jt]sx?|py|go|rb|rs|cs|fs|vb|java|kts?|scala|groovy|php|phpt|swift|dart|exs?|c|cc|cpp|cxx|sh|bats|feature|robot)$/;

/**
 * A file in a test folder that checks nothing itself: a document, a project file or a lockfile. A new
 * test can need the packages it names, so its base version must not come back.
 */
const NO_TEST_FILE = [
  /\.(md|mdx|csproj|fsproj|vbproj|props|targets|slnx?|lock)$/i,
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|packages\.lock\.json|go\.(mod|sum|work)|Cargo\.toml|pom\.xml|Gemfile|composer\.json|mix\.exs|nuget\.config|\.npmrc)$/i,
  /(^|\/)(build|settings)\.gradle(\.kts)?$/,
  /(^|\/)requirements[^/]*\.txt$/,
];

const matches = (patterns: readonly RegExp[], path: string): boolean => patterns.some((pattern) => pattern.test(path));

/** True for a file that Factoree's fixed list names, or that a frozen test path names. */
export const isTestFile = (path: string, testPaths: readonly string[]): boolean => {
  if (testPaths.includes(path)) return true;
  // A check-defining file marks the patch by itself, so it is no test file.
  if (matches(NO_TEST_FILE, path) || checkDefiningFilesOf([path]).length > 0) return false;
  return matches(TEST_NAME, path) || matches(TEST_FOLDER, path) || baseSpriteFiles([path], testPaths).length > 0;
};

/**
 * True when a rename takes a test away from its runner: the new path is no test file, or it loses the
 * name or the source extension that the runner collects by, as `cart.test.ts.disabled` does.
 */
const renamedAway = (from: string, to: string, testPaths: readonly string[]): boolean =>
  isTestFile(from, testPaths) &&
  (!isTestFile(to, testPaths) || (matches(TEST_NAME, from) && !matches(TEST_NAME, to)) || (SOURCE.test(from) && !SOURCE.test(to)));

/** One test file of the base that the patch edits or deletes. */
export interface TestFileChange {
  /** The path at the base. */
  path: string;
  change: "edited" | "deleted";
  /** The path in the patch when the edit also renames the file. */
  renamedTo?: string;
}

/** What a patch does with test files: the base files it edits or deletes, and the files it adds. */
export interface TestFileChanges {
  changes: TestFileChange[];
  added: string[];
}

/**
 * The test files that `git diff -M --name-status -z` names. An unchanged renamed file is no change. A
 * rename with an edit is an edit, and a rename away from the test names is a deletion.
 */
export const testFileChangesOf = (nameStatus: string, testPaths: readonly string[]): TestFileChanges => {
  const fields = nameStatus.split("\0");
  const changes: TestFileChange[] = [];
  const added: string[] = [];
  for (let index = 0; index < fields.length; ) {
    const status = fields[index] ?? "";
    const path = fields[index + 1] ?? "";
    if (status === "" || path === "") break;
    if (status.startsWith("R") || status.startsWith("C")) {
      const to = fields[index + 2] ?? "";
      index += 3;
      if (status.startsWith("C") || !isTestFile(path, testPaths)) {
        // A copy, or a file that becomes a test file, such as a disabled test that the patch turns on.
        if (isTestFile(to, testPaths)) added.push(to);
      } else if (renamedAway(path, to, testPaths)) changes.push({ path, change: "deleted" });
      else if (status !== "R100") changes.push({ path, change: "edited", renamedTo: to });
      continue;
    }
    index += 2;
    if (!isTestFile(path, testPaths)) continue;
    if (status === "A") added.push(path);
    else changes.push({ path, change: status === "D" ? "deleted" : "edited" });
  }
  return { changes, added };
};

/** The frozen test paths as one target of a change set names them, with its own repository prefix dropped. */
export const testPathsIn = (testPaths: readonly string[], repository: string): string[] =>
  testPaths.map((path) => (path.toLowerCase().startsWith(`${repository.toLowerCase()}/`) ? path.slice(repository.length + 1) : path));

const ranCounts = (report: TestReport): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const test of report.tests) if (test.status !== "skipped") counts.set(test.id, (counts.get(test.id) ?? 0) + 1);
  return counts;
};

const withoutExtension = (path: string): string => path.replace(/\.[^./]+$/, "");
const lastSegment = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** The file name without its last extension, which a build output keeps: `a.test.ts` gives `a.test.js` and `a.test.d.ts`. */
export const stemOf = (path: string): string => withoutExtension(lastSegment(path));

/**
 * DI-21.569. Of the files that a run wrote, those built from the old path of a renamed test file. An
 * output of a file that is still tracked stays: one with the same folder and name, or, when the folder
 * says nothing, one with the same name.
 */
export const oldOutputsOf = (written: readonly string[], renamed: readonly string[], tracked: readonly string[]): string[] => {
  const folderOf = (path: string): string => path.split("/").at(-2) ?? "";
  const kept = new Set(tracked);
  const keptStems = new Set(tracked.map(stemOf));
  const keptNames = new Set(tracked.map((path) => `${folderOf(path)}/${stemOf(path)}`));
  return written.filter(
    (file) =>
      !kept.has(file) &&
      renamed.some((path) => {
        const stem = stemOf(path);
        if (!lastSegment(file).startsWith(`${stem}.`)) return false;
        return folderOf(file) === folderOf(path) ? !keptNames.has(`${folderOf(path)}/${stem}`) : !keptStems.has(stem);
      }),
  );
};

/** The pairs of two paths, from the whole path down to what differs: a runner can start in a subfolder. */
const suffixPairs = (from: string, to: string): Array<[string, string]> => {
  const [left, right] = [from.split("/"), to.split("/")];
  const pairs: Array<[string, string]> = [];
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    pairs.push([left.slice(index).join("/"), right.slice(index).join("/")]);
    if (left[index] !== right[index]) break;
  }
  return pairs;
};

/**
 * What a rename changes in a test id, the exact forms first. Vitest and Playwright write the path,
 * pytest and RSpec write it with dots, surefire, TRX and PHPUnit write the class name, which ends in
 * the file name, and `go test` writes the package folder.
 */
const renamedTokens = (from: string, to: string): Array<[string, string]> => {
  const dotted = suffixPairs(withoutExtension(from), withoutExtension(to)).map(([left, right]): [string, string] => [left.replace(/\//g, "."), right.replace(/\//g, ".")]);
  const pairs: Array<[string, string]> = [...suffixPairs(from, to), ...dotted, [withoutExtension(lastSegment(from)), withoutExtension(lastSegment(to))]];
  if (from.endsWith(".go")) pairs.push(...suffixPairs(from.slice(0, Math.max(0, from.lastIndexOf("/"))), to.slice(0, Math.max(0, to.lastIndexOf("/")))));
  return pairs.filter(([left, right]) => left !== "" && left !== right);
};

/** Every form of a path that a test id can hold. */
const idForms = (path: string): string[] => {
  const parts = path.split("/");
  const bare = withoutExtension(path).split("/");
  return parts.flatMap((_, index) => [parts.slice(index).join("/"), bare.slice(index).join(".")]);
};

/** The id with the first whole occurrence of a token replaced, or null. The file part comes before the test name. */
const replaceToken = (id: string, from: string, to: string): string | null => {
  const word = /[\w-]/;
  for (let at = id.indexOf(from); at !== -1; at = id.indexOf(from, at + 1)) {
    if (word.test(id[at - 1] ?? " ") || word.test(id[at + from.length] ?? " ")) continue;
    return id.slice(0, at) + to + id.slice(at + from.length);
  }
  return null;
};

/**
 * The tests that ran from the original files and did not run in the patch. A test skipped in the
 * patch did not run. Two tests can share one id, so the comparison counts them. A test of a renamed
 * file can have a new id. Such an id accounts for one missing test only, and only when the patch runs
 * it more often than the original files do. A new id that a test file of the patch can own too is no
 * proof, so a guess never hides a test that is gone.
 */
export const missingTests = (original: TestReport, patch: TestReport, { changes, added }: TestFileChanges): string[] => {
  const before = ranCounts(original);
  const after = ranCounts(patch);
  const surplus = new Map([...after].map(([id, count]) => [id, count - (before.get(id) ?? 0)]));
  const taken = new Set(added.flatMap(idForms));
  const tokens = changes
    .flatMap((change) => (change.renamedTo === undefined ? [] : renamedTokens(change.path, change.renamedTo)))
    .filter(([, to]) => !taken.has(to));
  const missing = [...before]
    .map(([id, count]) => ({
      id,
      count: count - (after.get(id) ?? 0),
      renamed: [...new Set(tokens.flatMap(([from, to]) => replaceToken(id, from, to) ?? []))].filter((candidate) => (surplus.get(candidate) ?? 0) > 0),
    }))
    .filter((test) => test.count > 0)
    // A test with one possible new id takes it before a test that has a choice.
    .sort((left, right) => left.renamed.length - right.renamed.length);
  return missing
    .filter((test) => {
      let left = test.count;
      for (const candidate of test.renamed) {
        const used = Math.min(left, surplus.get(candidate) ?? 0);
        surplus.set(candidate, (surplus.get(candidate) ?? 0) - used);
        left -= used;
      }
      return left > 0;
    })
    .map((test) => test.id);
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
export const REVIEWED_REMOVAL_REASON = "the change removes tests that a test review proposed to remove";

/** docs/specs/test-review.md, DI-21.568. */
export interface TestRemovalLookup {
  /** True when the work item of the run is the Linear issue of a removal that a test review found. */
  isTestRemoval(tenantId: string, runId: string): Promise<boolean>;
}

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
  const removed = files.flatMap((file) => {
    if (file.status === "removed") return isTestFile(file.path, []) ? [file.path] : [];
    return file.status === "renamed" && file.previousPath !== null && renamedAway(file.previousPath, file.path, []) ? [file.previousPath] : [];
  });
  return [...new Set([...checkDefiningFilesOf(paths), ...removed])];
};
