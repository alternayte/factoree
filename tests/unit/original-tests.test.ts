import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MockActivityEnvironment } from "@temporalio/testing";
import { afterEach, describe, expect, it } from "vitest";
import { LocalProcessSandbox } from "~/adapters/sandbox/local/local-process-sandbox.js";
import { createOriginalTestsActivities, type RunOriginalTestsInput, type RunOriginalTestsOutput } from "~/activities/original-tests.activities.js";
import type { RunStageSpan } from "~/domain/runs/run-stage.js";
import type { TestReportConfig } from "~/domain/runs/project-runtime-config.js";
import { heldFilesOfPullRequest, isTestFile, missingTests, testFileChangesOf } from "~/domain/validation/original-tests.js";
import type { TestCase, TestReport } from "~/domain/validation/test-report.js";
import { createLogger } from "~/telemetry/logger.js";
import { Redactor } from "~/telemetry/redaction.js";
import { MemorySecretStore } from "../support/memory-secret-store.js";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** Runs every `tests/*.sh`. A test that prints SKIP is skipped, and the JUnit report says so. */
const RUN_TESTS = `out=0; { echo '<testsuite>'; for f in tests/*.sh; do [ -e "$f" ] || continue
if r=$(sh "$f"); then case "$r" in SKIP) echo "<testcase name=\\"$f\\"><skipped/></testcase>";; *) echo "<testcase name=\\"$f\\"/>";; esac
else out=1; echo "$f failed: $r" >&2; echo "<testcase name=\\"$f\\"><failure/></testcase>"; fi; done; echo '</testsuite>'; } > report.xml; exit $out`;

const BASE = {
  "value.txt": "one\n",
  "tests/value.sh": 'v=$(cat value.txt); echo "read $v"; [ "$v" = one ]\n',
  "tests/other.sh": "echo ok\n",
};

/** Runs the activity in a real repository: `patch` maps a path to its new content, or to null for a deletion. */
const check = async (
  patch: Record<string, string | null>,
  options: { testReport?: TestReportConfig; command?: string; commands?: { name: string; run: string }[]; timeoutMs?: number } = {},
): Promise<RunOriginalTestsOutput & { stages: string[]; worktree: () => string }> => {
  const root = mkdtempSync(join(tmpdir(), "factoree-original-tests-"));
  directories.push(root);
  const sandbox = new LocalProcessSandbox({ rootDirectory: root });
  const ref = await sandbox.create({ runId: "run-1", tenantId: "tenant-1", productId: "product-1" });
  const path = join(ref.workspacePath, "primary");
  mkdirSync(path, { recursive: true });
  const git = (...args: string[]): string =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-C", path, ...args], { encoding: "utf8" }).trim();
  const write = (files: Record<string, string | null>): void => {
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(dirname(join(path, file)), { recursive: true });
      if (content === null) rmSync(join(path, file));
      else writeFileSync(join(path, file), content);
    }
  };
  git("init", "-q");
  write(BASE);
  git("add", "-A");
  git("commit", "-qm", "base");
  const baseSha = git("rev-parse", "HEAD");
  write(patch);
  git("add", "-A");
  const treeSha = git("write-tree");
  const stages: string[] = [];
  const activities = createOriginalTestsActivities({
    contracts: { findByRun: () => Promise.resolve(null) } as never,
    sandbox,
    redactor: new Redactor(),
    secrets: new MemorySecretStore(),
    logger: createLogger({ level: "silent", redactor: new Redactor() }),
    stages: {
      record: (stage: RunStageSpan) => {
        stages.push(stage.stage);
        return Promise.resolve();
      },
    } as never,
  });
  const input: RunOriginalTestsInput = {
    tenantId: "tenant-1",
    runId: "run-1",
    productId: "product-1",
    spriteId: ref.id,
    adapter: ref.adapter,
    workspacePath: ref.workspacePath,
    attempt: 1,
    timeoutMs: options.timeoutMs ?? 20_000,
    targets: [
      {
        repository: null,
        path,
        baseSha,
        treeSha,
        commands: (options.commands ?? [{ name: "test", run: options.command ?? RUN_TESTS }]).map((command) => ({ ...command, workingDirectory: path })),
        testReport: options.testReport ?? null,
        environment: {},
        services: null,
      },
    ],
  };
  const result: RunOriginalTestsOutput = await new MockActivityEnvironment().run((activityInput: RunOriginalTestsInput) => activities.runOriginalTests(activityInput), input);
  return { ...result, stages, worktree: () => git("diff", "--name-only") };
};

/** docs/specs/check-file-policy.md, "Weakened tests". */
describe("runOriginalTests", { timeout: 30_000 }, () => {
  const REPORT: TestReportConfig = { run: null, report: "report.xml" };

  it("marks a skip marker that hides a failing test, and shows the failure of the original file", async () => {
    const { weakened, stages } = await check({ "value.txt": "two\n", "tests/value.sh": "echo SKIP\n" });
    expect(weakened).toHaveLength(1);
    expect(weakened[0]?.files).toEqual(["tests/value.sh"]);
    expect(weakened[0]?.reason).toContain("the verify command test failed with exit code 1");
    expect(weakened[0]?.output).toContain("tests/value.sh failed: read two");
    expect(stages).toEqual(["original_tests"]);
  });

  it("marks nothing for a reformatted test file, also with a test report", async () => {
    const { weakened } = await check({ "tests/value.sh": 'v=$(cat value.txt)\n\n[ "$v" = one ]\n' }, { testReport: REPORT });
    expect(weakened).toEqual([]);
  });

  it("marks a deleted test file whose original version passes", async () => {
    const { weakened } = await check({ "tests/other.sh": null });
    expect(weakened).toEqual([{ files: ["tests/other.sh"], reason: "the change deletes the test file", output: null }]);
  });

  it("marks a test that the report shows as gone, although the original file passes", async () => {
    const { weakened, worktree } = await check({ "tests/value.sh": "echo SKIP\n" }, { testReport: REPORT });
    expect(weakened).toEqual([
      { files: ["tests/value.sh"], reason: "1 test that runs from the original test files does not run in this change", output: "tests/value.sh" },
    ]);
    // The comparison ran the files of the patch again, so the worktree equals the staged patch.
    expect(worktree()).toBe("");
  });

  it("runs nothing and writes no stage row for a new test file and an unchanged renamed one", async () => {
    const { weakened, stages } = await check({ "tests/new.sh": "exit 1\n", "tests/other.sh": null, "tests/moved.sh": BASE["tests/other.sh"] });
    expect(weakened).toEqual([]);
    expect(stages).toEqual([]);
  });

  it("runs every verify command when none is named test, and marks a timeout", async () => {
    const { weakened } = await check({ "tests/other.sh": "echo fine\n" }, { commands: [{ name: "unit", run: "true" }, { name: "slow", run: "sleep 20" }], timeoutMs: 1_500 });
    expect(weakened[0]?.reason).toContain("the verify command slow ran out of time");
  });
});

describe("the test files of a change", () => {
  it("reads edits, deletions and renames with an edit from the name status of git", () => {
    const status = ["M", "src/a.test.ts", "A", "src/new.test.ts", "D", "api/orders_test.go", "R100", "tests/a.py", "tests/b.py", "R080", "tests/c.py", "tests/d.py", "M", "src/a.ts", ""].join("\0");
    expect(testFileChangesOf(status, [])).toEqual([
      { path: "src/a.test.ts", change: "edited" },
      { path: "api/orders_test.go", change: "deleted" },
      { path: "tests/c.py", change: "edited", renamedTo: "tests/d.py" },
    ]);
  });

  it("knows the test files of each language, a frozen test path, and no project file", () => {
    for (const path of ["Orders.Tests/OrderTests.cs", "src/test/java/OrderTest.java", "app/x_spec.rb", "web/__snapshots__/a.snap", "pkg/a_test.go"]) expect(isTestFile(path, []), path).toBe(true);
    for (const path of ["src/latest.ts", "Orders.Tests/Orders.Tests.csproj", "tests/README.md", "package.json", "src/contest/a.ts"]) expect(isTestFile(path, []), path).toBe(false);
    expect(isTestFile("checks/orders.http", ["checks/orders.http"])).toBe(true);
  });

  it("counts tests that share one id, and reads a renamed file under its new path", () => {
    const report = (...tests: [string, TestCase["status"]][]): TestReport => ({ format: "junit", tests: tests.map(([id, status]) => ({ id, status, file: null, durationMs: null })) });
    const original = report(["tests/c.py.rows", "passed"], ["tests/c.py.rows", "passed"], ["other", "skipped"]);
    const renamed = [{ path: "tests/c.py", change: "edited" as const, renamedTo: "tests/d.py" }];
    expect(missingTests(original, report(["tests/d.py.rows", "passed"], ["tests/d.py.rows", "failed"]), renamed)).toEqual([]);
    expect(missingTests(original, report(["tests/d.py.rows", "passed"], ["tests/d.py.rows", "skipped"]), renamed)).toEqual(["tests/d.py.rows"]);
  });

  it("names the check-defining files and the removed test files of a head from GitHub", () => {
    const file = (path: string, status: string, previousPath: string | null = null) => ({ path, status, previousPath });
    expect(
      heldFilesOfPullRequest([file("package.json", "modified"), file("a.test.ts", "removed"), file("b.test.ts", "modified"), file("old.yml", "renamed", ".github/workflows/ci.yml")]),
    ).toEqual(["package.json", ".github/workflows/ci.yml", "a.test.ts"]);
  });
});
