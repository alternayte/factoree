import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MockActivityEnvironment } from "@temporalio/testing";
import { afterEach, describe, expect, it } from "vitest";
import { LocalProcessSandbox } from "~/adapters/sandbox/local/local-process-sandbox.js";
import { createOriginalTestsActivities, type RunOriginalTestsInput, type RunOriginalTestsOutput } from "~/activities/original-tests.activities.js";
import type { CommandResult } from "~/domain/runs/sandbox.js";
import type { SandboxFaultSink } from "~/domain/runs/sandbox-fault.js";
import type { RunStageSpan } from "~/domain/runs/run-stage.js";
import type { TestReportConfig } from "~/domain/runs/project-runtime-config.js";
import { checkFileHoldLine } from "~/domain/pull-requests/auto-merge.js";
import { changedFilesProblem } from "~/domain/test-review/proposal.js";
import { heldFilesOf, heldFilesOfPullRequest, isTestFile, missingTests, oldOutputsOf, testFileChangesOf } from "~/domain/validation/original-tests.js";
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

interface CheckOptions {
  testReport?: TestReportConfig;
  commands?: { name: string; run: string }[];
  timeoutMs?: number;
  base?: Record<string, string>;
  /** Replaces the sandbox call of one shell command. Null runs it. */
  shell?: (run: string) => CommandResult | null;
  kernelLog?: string[];
  onSandboxFault?: SandboxFaultSink;
  /** The stored finding says that the run makes a removal of a test review. */
  isTestRemoval?: () => Promise<boolean>;
}

/** Runs the activity in real repositories, one per target. `patch` maps a path to its new content, or to null for a deletion. */
const checkTargets = async (
  targets: { repository: string | null; patch: Record<string, string | null> }[],
  options: CheckOptions = {},
): Promise<RunOriginalTestsOutput & { stages: string[]; worktree: () => string }> => {
  const root = mkdtempSync(join(tmpdir(), "factoree-original-tests-"));
  directories.push(root);
  const local = new LocalProcessSandbox({ rootDirectory: root });
  const ref = await local.create({ runId: "run-1", tenantId: "tenant-1", productId: "product-1" });
  const sandbox = new Proxy(local, {
    get: (target, key) => {
      if (key === "exec") {
        return async (...args: Parameters<LocalProcessSandbox["exec"]>) => {
          const [, command] = args;
          const replaced = command.file === "sh" && command.args[0] === "-c" ? (options.shell?.(command.args[1] ?? "") ?? null) : null;
          return replaced ?? (await target.exec(...args));
        };
      }
      if (key === "kernelLog" && options.kernelLog !== undefined) return () => Promise.resolve(options.kernelLog);
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? (value.bind(target) as unknown) : value;
    },
  });
  const git = (path: string, ...args: string[]): string =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-C", path, ...args], { encoding: "utf8" }).trim();
  const checkouts = targets.map(({ repository, patch }, index) => {
    const path = join(ref.workspacePath, `target-${String(index)}`);
    mkdirSync(path, { recursive: true });
    const write = (files: Record<string, string | null>): void => {
      for (const [file, content] of Object.entries(files)) {
        mkdirSync(dirname(join(path, file)), { recursive: true });
        if (content === null) rmSync(join(path, file));
        else writeFileSync(join(path, file), content);
      }
    };
    git(path, "init", "-q");
    write(options.base ?? BASE);
    git(path, "add", "-A");
    git(path, "commit", "-qm", "base");
    const baseSha = git(path, "rev-parse", "HEAD");
    write(patch);
    git(path, "add", "-A");
    const prefix = repository === null ? "" : `${repository}: `;
    return {
      repository,
      path,
      baseSha,
      treeSha: git(path, "write-tree"),
      commands: (options.commands ?? [{ name: "test", run: RUN_TESTS }]).map((command) => ({ name: `${prefix}${command.name}`, run: command.run, workingDirectory: path })),
      testReport: options.testReport ?? null,
      environment: {},
      services: null,
    };
  });
  const stages: string[] = [];
  const activities = createOriginalTestsActivities({
    contracts: { findByRun: () => Promise.resolve(null) } as never,
    testRemovals: { isTestRemoval: options.isTestRemoval ?? (() => Promise.resolve(false)) },
    sandbox,
    redactor: new Redactor(),
    secrets: new MemorySecretStore(),
    logger: createLogger({ level: "silent", redactor: new Redactor() }),
    onSandboxFault: options.onSandboxFault,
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
    targets: checkouts,
  };
  const result: RunOriginalTestsOutput = await new MockActivityEnvironment().run((activityInput: RunOriginalTestsInput) => activities.runOriginalTests(activityInput), input);
  return { ...result, stages, worktree: () => checkouts.map(({ path }) => git(path, "status", "--porcelain", "--untracked-files=no").replace(/^[AMDR]  .*$/gm, "").trim()).join("") };
};

const check = (patch: Record<string, string | null>, options: CheckOptions = {}) => checkTargets([{ repository: null, patch }], options);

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

  // docs/specs/test-review.md, "Result". The run of a removal issue makes a change that a test review
  // let through, so each such change must keep an L4 pull request open for a person.
  it("marks each removal that a test review accepts, and holds its merge", async () => {
    const base = { ...BASE, "tests/pair.sh": BASE["tests/value.sh"], "tests/__snapshots__/value.snap": "one\n" };
    const removals: Record<string, string | null>[] = [
      { "tests/other.sh": null },
      { "tests/other.sh": null, "tests/__snapshots__/value.snap": null },
      { "tests/pair.sh": "echo SKIP\n" },
    ];
    for (const patch of removals) {
      const files = Object.keys(patch);
      expect(changedFilesProblem("removal", files)).toBeNull();
      const { weakened } = await check(patch, { base, testReport: REPORT });
      const held = heldFilesOf([], weakened);
      expect([...held].sort()).toEqual([...files].sort());
      expect(checkFileHoldLine({ files: held, listCut: false })).toContain(files[0]);
    }
    // What the policy does not know as a test file, a removal may not change.
    expect(changedFilesProblem("removal", ["tests/other.sh", "tests/conftest.py"])).toContain("tests/conftest.py");
  });

  // DI-21.568. Without `verify.testReport` no comparison shows that a test is gone.
  it("holds a test taken from a file that stays in the run of a removal issue, and not in an ordinary run", async () => {
    const patch = { "tests/value.sh": "echo SKIP\n" };
    expect((await check(patch)).weakened).toEqual([]);
    const isTestRemoval = () => Promise.resolve(true);
    const reason = "the change removes tests that a test review proposed to remove";
    const { weakened } = await check(patch, { isTestRemoval });
    expect(weakened).toEqual([{ files: ["tests/value.sh"], reason, output: null }]);
    expect(checkFileHoldLine({ files: heldFilesOf([], weakened), listCut: false })).toContain("tests/value.sh");
    // A file with a mark of its own gets no second one.
    expect((await check({ ...patch, "tests/other.sh": null }, { isTestRemoval })).weakened.map((item) => [item.files, item.reason])).toEqual([
      [["tests/other.sh"], "the change deletes the test file"],
      [["tests/value.sh"], reason],
    ]);
    // The activity fails for its retry. After the last one the workflow marks the files as not checked.
    await expect(check(patch, { isTestRemoval: () => Promise.reject(new Error("the database is away")) })).rejects.toThrow("the database is away");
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

  // DI-21.569. `test` runs what `build` writes, so a build left from another version gives a wrong answer.
  describe("with a test command that needs the output of the command before it", () => {
    const build = { name: "build", run: "rm -rf out && mkdir out && cp -R tests value.txt out" };
    const test = { name: "test", run: `[ -d out ] || { echo "no build" >&2; exit 1; }; cd out && { ${RUN_TESTS.replace("exit $out", "cp report.xml ..; exit $out")}; }` };
    const after = { name: "after", run: "exit 1" };
    const commands = [build, test, after];

    it("marks nothing for a harmless edit, and runs no command after it", async () => {
      expect((await check({ "tests/other.sh": "echo fine\n" }, { commands })).weakened).toEqual([]);
    });

    it("builds the files of the patch again before it compares the tests", async () => {
      const gone = [{ files: ["tests/value.sh"], reason: "1 test that runs from the original test files does not run in this change", output: "tests/value.sh" }];
      const patch = { "tests/value.sh": "echo SKIP\n" };
      expect((await check(patch, { commands, testReport: REPORT })).weakened).toEqual(gone);
      expect((await check(patch, { commands, testReport: { run: test.run, report: "report.xml" } })).weakened).toEqual(gone);
    });

    // The code review of PR 253. `tsc` keeps the output of a source that is gone.
    it("finds a test that is gone from a renamed file, when the build keeps old output", async () => {
      const keeps = { name: "build", run: "mkdir -p out && cp -R tests value.txt out" };
      const text = "# the first line of a test\n# the second line of a test\necho ok\n";
      const base = { ...BASE, "tests/pair.sh": text };
      const options = { base, commands: [keeps, test], testReport: REPORT };
      const { weakened } = await check({ "tests/pair.sh": null, "tests/both.sh": text.replace("ok", "SKIP") }, options);
      expect(weakened.map((item) => item.output)).toEqual(["tests/pair.sh"]);
      expect((await check({ "tests/pair.sh": null, "tests/both.sh": text.replace("ok", "fine") }, options)).weakened).toEqual([]);
    });

    it("shows a command that reads git the same clean tree as verify does", async () => {
      const text = "# the first line of a test\n# the second line of a test\necho ok\n";
      const patch = { "tests/pair.sh": null, "tests/both.sh": text.replace("ok", "fine"), "tests/added.sh": "echo new\n" };
      const tree = { name: "tree", run: "git diff --exit-code" };
      expect((await check(patch, { base: { ...BASE, "tests/pair.sh": text }, commands: [tree, build, test], testReport: REPORT })).weakened).toEqual([]);
    });

    it("marks the files when the original ones do not build", async () => {
      const { weakened } = await check({ "tests/other.sh": "echo fine\n" }, { commands: [{ name: "build", run: "echo broken >&2; exit 2" }, test] });
      expect(weakened).toHaveLength(1);
      expect(weakened[0]?.reason).toBe("the original test files do not pass on this change: the verify command build failed with exit code 2");
      expect(weakened[0]?.output).toContain("broken");
    });
  });

  // The code review of PR 245, finding 7. The new test needs the new helper, and the original run holds the old one.
  it("keeps a test file the patch adds out of the original run, and puts it back", async () => {
    const base = { ...BASE, "tests/lib/helper": "old\n" };
    const { weakened, worktree } = await check({ "tests/lib/helper": "new\n", "tests/added.sh": '[ "$(cat tests/lib/helper)" = new ]\n' }, { base });
    expect(weakened).toEqual([]);
    expect(worktree()).toBe("");
  });

  // Finding 4. The second report run is the only proof that the tests of the patch still run.
  it("marks the files when the report run on the files of the patch stops before its end", async () => {
    let runs = 0;
    const reported = await check(
      { "tests/value.sh": "echo SKIP\n" },
      {
        testReport: REPORT,
        shell: (run) => (run === RUN_TESTS && (runs += 1) === 2 ? { exitCode: 143, stdout: "", stderr: "Terminated", timedOut: false, durationMs: 1 } : null),
      },
    );
    expect(reported.weakened.map((item) => [item.files, item.reason])).toEqual([
      [["tests/value.sh"], "Factoree could not compare the tests of this change with the original ones: the verify command test was stopped with exit code 143"],
    ]);
    expect(reported.weakened[0]?.output).toContain("Terminated");
  });

  // Finding 10.
  it("fails the activity, for its retry, when the sandbox call itself fails", async () => {
    const lost = check({ "tests/other.sh": "echo fine\n" }, {
      shell: () => {
        throw new Error("socket hang up");
      },
    });
    await expect(lost).rejects.toThrow(/the sandbox did not run the verify command test: .*socket hang up/s);
  });

  it("says that the kernel stopped the tests out of memory, and not that a test failed", async () => {
    const faults: string[] = [];
    const { weakened } = await check(
      { "tests/other.sh": "echo fine\n" },
      {
        shell: () => ({ exitCode: 137, stdout: "", stderr: "Killed", timedOut: false, durationMs: 1 }),
        onSandboxFault: (fault) => {
          faults.push(fault.kind);
          return Promise.resolve();
        },
        kernelLog: ["Out of memory: Killed process 42 (node) total-vm:1kB"],
      },
    );
    expect(weakened[0]?.reason).toBe(
      "the original test files did not run to the end on this change: the kernel stopped the verify command test out of memory: it killed node (pid 42)",
    );
    expect(faults).toEqual(["sandbox_out_of_memory"]);
  });

  // docs/specs/check-file-policy.md. One weak target weakens the set.
  it("checks each target of a change set that edits a test file, and names the files with their repository", async () => {
    const { weakened, stages, worktree } = await checkTargets(
      [
        { repository: "acme/api", patch: { "value.txt": "two\n", "tests/value.sh": "echo SKIP\n" } },
        { repository: "acme/web", patch: { "tests/other.sh": "echo fine\n" } },
        { repository: "acme/docs", patch: { "value.txt": "three\n" } },
      ],
      { testReport: REPORT },
    );
    expect(weakened.map((item) => item.files)).toEqual([["acme/api/tests/value.sh"]]);
    expect(weakened[0]?.reason).toContain("the verify command test failed with exit code 1");
    expect(stages).toEqual(["original_tests"]);
    expect(worktree()).toBe("");
  });
});

describe("the test files of a change", () => {
  it("reads edits, deletions and renames with an edit from the name status of git", () => {
    const status = ["M", "src/a.test.ts", "A", "src/new.test.ts", "D", "api/orders_test.go", "R100", "tests/a.py", "tests/b.py", "R080", "tests/c.py", "tests/d.py", "M", "src/a.ts", ""].join("\0");
    expect(testFileChangesOf(status, [])).toEqual({
      changes: [
        { path: "src/a.test.ts", change: "edited" },
        { path: "api/orders_test.go", change: "deleted" },
        { path: "tests/c.py", change: "edited", renamedTo: "tests/d.py" },
      ],
      added: ["src/new.test.ts"],
    });
  });

  // Finding 2.
  it("reads a rename away from the test names as a deletion", () => {
    for (const [from, to, status] of [
      ["cart.test.ts", "cart.test.ts.disabled", "R100"],
      ["tests/test_cart.py", "tests/test_cart.py.off", "R100"],
      ["tests/test_cart.py", "tests/cart.py", "R090"],
      ["src/__tests__/cart.js", "src/cart.js", "R080"],
    ] as const) {
      expect(testFileChangesOf([status, from, to, ""].join("\0"), []).changes, from).toEqual([{ path: from, change: "deleted" }]);
    }
    expect(testFileChangesOf(["R100", "cart.test.js", "basket.spec.ts", ""].join("\0"), [])).toEqual({ changes: [], added: [] });
    // The other way turns a test on, which adds one.
    expect(testFileChangesOf(["R100", "cart.test.ts.disabled", "cart.test.ts", ""].join("\0"), [])).toEqual({ changes: [], added: ["cart.test.ts"] });
  });

  it("knows the test files of each language, a frozen test path, and no project file", () => {
    for (const path of ["Orders.Tests/OrderTests.cs", "src/test/java/OrderTest.java", "app/x_spec.rb", "web/__snapshots__/a.snap", "pkg/a_test.go",
      // Finding 3.
      "shop/tests.py", "web/login.cy.tsx", "e2e/login.ts", "cypress/support/commands.js", "test/app.e2e-spec.ts", "src/cart-test.mjs", "src/cartSpec.js",
      "Orders.UnitTests/Cart.cs", "Orders.Tests.Api/Cart.cs", "AppUITests/Login.swift", "src/integrationTest/java/Cart.java", "src/main/TestCart.java",
      "spec/support/login.rb", "src/cart/tests.rs", "tests/cart.rs", "tests/CartCest.php", "test/cart_test.exs", "features/cart.feature", "Cart.Total.verified.txt",
    ]) expect(isTestFile(path, []), path).toBe(true);
    for (const path of ["src/latest.ts", "Orders.Tests/Orders.Tests.csproj", "tests/README.md", "package.json", "src/contest/a.ts", "src/latest.py", "spec/openapi.yaml", "src/Contest.cs", "src/spectrum.ts", "src/AbTestAssignment.cs", "tests/mix.exs"]) expect(isTestFile(path, []), path).toBe(false);
    expect(isTestFile("checks/orders.http", ["checks/orders.http"])).toBe(true);
  });

  const report = (...tests: [string, TestCase["status"]][]): TestReport => ({ format: "junit", tests: tests.map(([id, status]) => ({ id, status, file: null, durationMs: null })) });
  const renamed = (path: string, renamedTo: string, added: string[] = []) => ({ changes: [{ path, change: "edited" as const, renamedTo }], added });

  it("counts tests that share one id, and a skipped test did not run", () => {
    const files = { changes: [{ path: "a.test.ts", change: "edited" as const }], added: [] };
    const original = report(["a.test.ts.rows", "passed"], ["a.test.ts.rows", "passed"], ["other", "skipped"]);
    expect(missingTests(original, report(["a.test.ts.rows", "passed"], ["a.test.ts.rows", "failed"]), files)).toEqual([]);
    expect(missingTests(original, report(["a.test.ts.rows", "passed"], ["a.test.ts.rows", "skipped"]), files)).toEqual(["a.test.ts.rows"]);
  });

  // Finding 8. Each id is as the runner writes it and the report reader reads it.
  it.each([
    ["Vitest", "tests/unit/cart.test.ts", "tests/unit/basket.test.ts", "tests/unit/cart.test.ts.cart > adds", "tests/unit/basket.test.ts.cart > adds"],
    ["Playwright", "web/e2e/cart.spec.ts", "web/e2e/basket.spec.ts", "cart.spec.ts.cart › adds", "basket.spec.ts.cart › adds"],
    ["pytest", "tests/test_c.py", "tests/test_d.py", "tests.test_c.test_a[1]", "tests.test_d.test_a[1]"],
    ["pytest, moved", "tests/test_c.py", "tests/unit/test_c.py", "tests.test_c.TestC.test_b", "tests.unit.test_c.TestC.test_b"],
    ["pytest in a subfolder", "api/tests/test_c.py", "api/tests/test_d.py", "tests.test_c.test_a", "tests.test_d.test_a"],
    ["surefire", "src/test/java/com/acme/CartTest.java", "src/test/java/com/acme/BasketTest.java", "com.acme.CartTest.adds", "com.acme.BasketTest.adds"],
    ["surefire, moved", "src/test/java/com/acme/CartTest.java", "src/test/java/com/shop/CartTest.java", "com.acme.CartTest.adds", "com.shop.CartTest.adds"],
    ["TRX", "test/Shop.Tests/CartTests.cs", "test/Shop.Tests/BasketTests.cs", "Shop.Tests.CartTests.Rows(value: 2)", "Shop.Tests.BasketTests.Rows(value: 2)"],
    ["PHPUnit", "tests/Unit/CartTest.php", "tests/Unit/BasketTest.php", "Tests.Unit.CartTest.testAdds", "Tests.Unit.BasketTest.testAdds"],
    ["go test", "pkg/cart/cart_test.go", "pkg/basket/cart_test.go", "example.com/m/pkg/cart.TestAdds/one_two", "example.com/m/pkg/basket.TestAdds/one_two"],
  ])("follows a renamed and edited file in the ids of %s, and still marks a test that is gone", (_runner, from, to, before, after) => {
    const kept = `${before}_kept`;
    const original = report([before, "passed"], [kept, "passed"]);
    expect(missingTests(original, report([after, "passed"], [`${after}_kept`, "passed"]), renamed(from, to))).toEqual([]);
    expect(missingTests(original, report([after, "skipped"], [`${after}_kept`, "passed"]), renamed(from, to))).toEqual([before]);
  });

  it("marks a missing test when the new id is ambiguous", () => {
    // Two files share the id form of a runner that starts in their folder. One of them lost the test.
    const both = {
      changes: [...renamed("a/test_c.py", "a/test_d.py").changes, ...renamed("b/test_c.py", "b/test_e.py").changes],
      added: [],
    };
    const original = report(["test_c.test_x", "passed"], ["test_c.test_x", "passed"]);
    expect(missingTests(original, report(["test_d.test_x", "passed"], ["test_e.test_x", "passed"]), both)).toEqual([]);
    expect(missingTests(original, report(["test_d.test_x", "passed"], ["test_e.test_x", "skipped"]), both)).toEqual(["test_c.test_x"]);
    // A new test file owns the same new id, so the id proves nothing about the renamed file.
    expect(missingTests(report(["test_c.test_x", "passed"]), report(["test_d.test_x", "passed"]), renamed("a/test_c.py", "a/test_d.py", ["b/test_d.py"]))).toEqual(["test_c.test_x"]);
    // The name of the test equals the name of the file. Only the file part changes.
    expect(missingTests(report(["test_c.test_c", "passed"]), report(["test_d.test_d", "passed"]), renamed("test_c.py", "test_d.py"))).toEqual(["test_c.test_c"]);
  });

  it("takes only the output of a renamed test file for old output", () => {
    const tracked = ["src/index.ts", "tests/b.test.ts", "src/test/java/com/shop/CartTest.java"];
    const written = ["dist/a.test.js", "dist/a.test.d.ts", "dist/index.js", "dist/tests/index.js", "target/com/acme/CartTest.class", "target/com/shop/CartTest.class", "dist/b.test.js"];
    expect(oldOutputsOf(written, ["tests/a.test.ts", "tests/index.ts", "src/test/java/com/acme/CartTest.java"], tracked)).toEqual([
      "dist/a.test.js",
      "dist/a.test.d.ts",
      "dist/tests/index.js",
      "target/com/acme/CartTest.class",
    ]);
  });

  it("names the check-defining files and the removed test files of a head from GitHub", () => {
    const file = (path: string, status: string, previousPath: string | null = null) => ({ path, status, previousPath });
    expect(
      heldFilesOfPullRequest([file("package.json", "modified"), file("a.test.ts", "removed"), file("b.test.ts", "modified"), file("old.yml", "renamed", ".github/workflows/ci.yml"), file("c.test.ts.disabled", "renamed", "c.test.ts"), file("e.test.ts", "renamed", "d.test.ts")]),
    ).toEqual(["package.json", ".github/workflows/ci.yml", "a.test.ts", "c.test.ts"]);
  });
});
