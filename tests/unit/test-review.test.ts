import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LocalProcessSandbox } from "~/adapters/sandbox/local/local-process-sandbox.js";
import { lostLinesOf, productCoverageOf, runsNoProductCode, unmatchedLine } from "~/domain/test-review/covered-lines.js";
import { checkFaults, tooManyFilesLine } from "~/domain/test-review/fault-check.js";
import { applyFault, faultsOf } from "~/domain/test-review/faults.js";
import { baselineTestsOf, differenceOf, savesEnough } from "~/domain/test-review/measurement.js";
import { changedFilesProblem } from "~/domain/test-review/proposal.js";
import { emptyFaultCheck } from "~/domain/test-review/test-review.js";
import type { CoverageFile, CoverageReport } from "~/domain/validation/coverage.js";
import { Redactor } from "~/telemetry/redaction.js";

const allLines = (content: string): Set<number> => new Set(content.split("\n").map((_, index) => index + 1));
const edits = (file: string, content: string): string[] =>
  faultsOf(file, content, allLines(content))
    .map((fault) => `${String(fault.line)} ${fault.kind}: ${fault.after}`)
    .sort();

// docs/specs/test-review.md, "Fault check".
describe("faultsOf", () => {
  it("edits code only, never a comment or a string", () => {
    const content = ['// if (a == 1) { b(); }', 'const text = "a == 1 && true";', "/* total = 5;", " * 7 > 3 */", "const limit = 5;"].join("\n");
    expect(edits("src/a.ts", content)).toEqual(["5 constant: const limit = 6;"]);
  });

  it("makes one fault of each kind, and none of a type argument or an arrow", () => {
    const content = ["if (a.b > 3 && ready) {", "  total += price;", "}", "const map = new Map<string, number>();", "list.map((x) => x);"].join("\n");
    expect(edits("src/a.ts", content)).toEqual([
      "1 comparison: if (a.b <= 3 && ready) {",
      "1 condition: if (!(a.b > 3 && ready)) {",
      "1 constant: if (a.b > 4 && ready) {",
      "2 statement: ",
      "5 statement: ",
    ]);
  });

  it("gives back the exact file when the edit is taken out", () => {
    const content = "if x == 1:\r\n    y = f(2)\r\n";
    for (const fault of faultsOf("a.py", content, allLines(content))) {
      const changed = applyFault(content, fault);
      expect(changed).not.toBe(content);
      expect(changed.slice(0, fault.offset) + content.slice(fault.offset, fault.offset + fault.length) + changed.slice(fault.offset + fault.text.length)).toBe(content);
    }
  });
});

describe("the measured tests", () => {
  it("compares counted ids, and leaves out an id that changes between the runs with no change", () => {
    const before = baselineTestsOf([
      { a: 2, b: 1, "random-1": 1 },
      { a: 2, b: 1, "random-2": 1 },
    ]);
    expect(differenceOf(before, { a: 1, b: 1, "random-3": 1 }).missing).toEqual(["a"]);
    expect(differenceOf(before, { a: 2, b: 1, "random-3": 1 }).missing).toEqual([]);
  });

  it("needs a median at least 10% lower", () => {
    expect(savesEnough([100, 100, 100], [90, 90, 500])).toBe(true);
    expect(savesEnough([100, 100, 100], [91, 91, 10])).toBe(false);
  });

  it("refuses a removal that touches more than test files, and any change of .factoree", () => {
    expect(changedFilesProblem("removal", ["src/a.test.ts"])).toBeNull();
    expect(changedFilesProblem("removal", ["src/a.test.ts", "src/a.ts"])).toContain("src/a.ts");
    expect(changedFilesProblem("speed_up", [".factoree/config.yaml"])).toContain(".factoree");
  });
});

// A wrong "covers no product code" here lets a test go with no fault check.
describe("the coverage of the candidate tests", () => {
  const file = (path: string, covered: number[]): CoverageFile => ({ path, executable: [1, 2, 3], covered });
  const report = (format: CoverageReport["format"], ...files: CoverageFile[]): CoverageReport => ({ format, files });
  const noProductCode = (candidates: CoverageReport, all: CoverageReport, files: string[]): boolean =>
    runsNoProductCode({ report: candidates, coverage: productCoverageOf(candidates, files), command: "go test -coverpkg=./... ./..." }, productCoverageOf(all, files));

  it("counts a product file that only its name shows to be a test", () => {
    const files = ["src/main/java/jobs/JobSpec.java", "src/main/java/jobs/Job.java", "src/audit/AUDIT.cs", "lab/tests/models.py", "src/test/java/jobs/JobTest.java", "Shop.Tests/CartTests.cs", "tests/helpers.py", "src/a.test.ts"];
    const covered = productCoverageOf(report("cobertura", ...files.map((path) => file(path, [1]))), files).covered;
    expect(Object.keys(covered).sort()).toEqual(["lab/tests/models.py", "src/audit/AUDIT.cs", "src/main/java/jobs/Job.java", "src/main/java/jobs/JobSpec.java"]);
    const all = report("jacoco", file("jobs/JobSpec.java", [1]), file("jobs/Job.java", [1]));
    expect(noProductCode(report("jacoco", file("jobs/JobSpec.java", [1]), file("jobs/Job.java", [])), all, files)).toBe(false);
    expect(noProductCode(report("jacoco", file("jobs/JobSpec.java", []), file("jobs/Job.java", [])), all, files)).toBe(true);
  });

  it("gives a report path to the root file and not to its namesake in a folder", () => {
    const js = ["index.js", "src/index.js", "src/cart.js"];
    const all = report("lcov", file("index.js", [1, 2]), file("src/cart.js", [1]));
    expect(productCoverageOf(all, js).covered).toEqual({ "index.js": [1, 2], "src/cart.js": [1] });
    expect(noProductCode(report("lcov", file("index.js", [1]), file("src/cart.js", [])), all, js)).toBe(false);
    expect(lostLinesOf(productCoverageOf(all, js), productCoverageOf(report("lcov", file("index.js", [1]), file("src/cart.js", [1])), js))).toEqual(["index.js:2"]);
    const go = productCoverageOf(report("go", file("example.com/shop/util.go", [1]), file("example.com/shop/sub/util.go", [2])), ["util.go", "sub/util.go"]);
    expect(go).toMatchObject({ covered: { "util.go": [1], "sub/util.go": [2] }, unknown: [], ambiguous: [] });
  });

  it("claims nothing when a covered line fits no file or two files of the repository", () => {
    const files = ["a/src/main/java/shop/Cart.java", "b/src/main/java/shop/Cart.java", "a/src/main/java/shop/Price.java"];
    const all = report("jacoco", file("shop/Price.java", [1]), file("shop/Cart.java", [1]));
    expect(productCoverageOf(all, files).ambiguous).toEqual(["shop/Cart.java"]);
    expect(unmatchedLine(productCoverageOf(all, files))).toContain("shop/Cart.java");
    const generated = report("jacoco", file("shop/Price.java", []), file("shop/gen/Codes.java", [1]));
    expect(noProductCode(generated, report("jacoco", file("shop/Price.java", [1])), files)).toBe(false);
  });

  it("refuses a fault check that covers more files than it may try faults", () => {
    const names = Array.from({ length: 101 }, (_, index) => `src/${String(index)}.ts`);
    expect(tooManyFilesLine(names)).toContain("101 product files");
    expect(tooManyFilesLine(names.slice(1))).toBeNull();
  });
});

// The proof that lets a person delete a test. A wrong "stands" here removes a test that is needed.
describe("checkFaults", () => {
  let root = "";
  afterEach(async () => rm(root, { recursive: true, force: true }));

  const PRODUCT = [
    "exports.grade = (score) => {",
    ...Array.from({ length: 24 }, (_, index) => `  if (score === ${String(index + 1)}) return ${String(1000 + index)};`),
    "  return 0;",
    "};",
  ].join("\n");
  // Each test file holds one function. The runner writes a JUnit report and exits 1 on a failure.
  const RUNNER = [
    'const fs = require("node:fs");',
    'const files = fs.readdirSync("test").filter((name) => name.endsWith(".test.js") && name.includes(process.argv[2] ?? ""));',
    "let failed = false;",
    "const cases = files.map((name) => {",
    '  try { require("./test/" + name)(); return `<testcase name="${name}" time="0"/>`; }',
    '  catch { failed = true; return `<testcase name="${name}" time="0"><failure/></testcase>`; }',
    "});",
    'fs.writeFileSync("report.xml", `<testsuites><testsuite name="all">${cases.join("")}</testsuite></testsuites>`);',
    "process.exit(failed ? 1 : 0);",
  ].join("\n");
  const testOf = (from: number, to: number): string =>
    `const { grade } = require("../src/grade.js");\nmodule.exports = () => {\n  for (let n = ${String(from)}; n <= ${String(to)}; n += 1) if (grade(n) !== 999 + n) throw new Error(String(n));\n  if (grade(99) !== 0) throw new Error("99");\n};\n`;

  const check = async (kept: string) => {
    root = await mkdtemp(join(tmpdir(), "test-review-"));
    const sandbox = new LocalProcessSandbox({ rootDirectory: root });
    const ref = await sandbox.create({ runId: "run", tenantId: "tenant", productId: "product" });
    const path = join(ref.workspacePath, "primary");
    await mkdir(join(path, "src"), { recursive: true });
    await mkdir(join(path, "test"));
    await writeFile(join(path, "src/grade.js"), PRODUCT);
    await writeFile(join(path, "run.js"), RUNNER);
    await writeFile(join(path, "test/kept.test.js"), kept);
    await writeFile(join(path, "test/copy.test.js"), testOf(1, 24));
    const git = (...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: path, encoding: "utf8" });
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "base");
    git("rm", "-q", "test/copy.test.js");
    const patch = git("diff", "--cached");
    git("reset", "-q", "--hard");
    const state = emptyFaultCheck();
    const verdict = await checkFaults({
      target: { sandbox, ref, path, environment: {}, redactor: new Redactor(), stillHeld: () => Promise.resolve(true) },
      patch,
      removedIds: ["copy.test.js"],
      covered: { "src/grade.js": Array.from({ length: 26 }, (_, index) => index + 1) },
      files: ["src/grade.js"],
      command: "node run.js",
      report: "report.xml",
      build: "node --check src/grade.js",
      candidateCommand: "node run.js copy",
      state,
      save: () => Promise.resolve(),
    });
    return { verdict, state, clean: git("status", "--porcelain", "--", "src") === "" };
  };

  it("lets a copied test go after 20 caught faults, and leaves the source as it was", async () => {
    const { verdict, state, clean } = await check(testOf(1, 24));
    expect(verdict).toEqual({ stands: true });
    expect(state.caught.length).toBe(20);
    expect(clean).toBe(true);
  }, 120_000);

  it("ends at the first fault that only the candidate catches, and names it", async () => {
    const { verdict, clean } = await check(testOf(1, 2));
    expect(verdict.stands).toBe(false);
    expect("reason" in verdict && verdict.reason).toMatch(/no test catches a fault at src\/grade\.js:\d+/);
    expect(clean).toBe(true);
  }, 120_000);
});
