import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MockActivityEnvironment } from "@temporalio/testing";
import { afterEach, describe, expect, it } from "vitest";
import { LocalProcessSandbox } from "~/adapters/sandbox/local/local-process-sandbox.js";
import { createBaseRunActivities, type BaseRunActivityDependencies, type RunBaseChecksInput, type RunBaseChecksOutput } from "~/activities/base-run.activities.js";
import { AgentRunnerRegistry, type AgentRunInput } from "~/domain/runs/agent-runner.js";
import type { BaseOutcomeRecord } from "~/domain/validation/base-run.js";
import type { ValidationAssertion } from "~/domain/validation/validation-contract.js";
import type { ValidationPlan } from "~/domain/validation/validation-plan.js";
import type { AssertionOutcome } from "~/domain/validation/validation-result.js";
import { createLogger } from "~/telemetry/logger.js";
import { Redactor } from "~/telemetry/redaction.js";
import { FakeRunner } from "../support/fake-runner.js";
import { MemoryAgentSessionStore } from "../support/memory-agent-session-store.js";
import { MemoryRunEventStore } from "../support/memory-run-event-store.js";
import { MemorySecretStore } from "../support/memory-secret-store.js";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const testAssertion = (id: string, onBase: "fails" | "passes", testPath: string): ValidationAssertion => ({
  id,
  requirement: "AC-1",
  statement: `The import keeps its result. Check: ${testPath}`,
  method: "test",
  evidence: ["test-report"],
  preconditions: [],
  onBase,
  testPath,
});

const commandEntry = (assertionId: string, run: string, setup?: string[]) => ({
  assertionId,
  kind: "command" as const,
  command: { run, expectExitCode: 0 },
  ...(setup === undefined ? {} : { setup: setup.map((command) => ({ command })) }),
});

/** A build that fails, as a compiler does, while a test file uses a function the code does not have. */
const BUILD = 'for f in $(cat tests/*.sh | sed -n "s/^use //p"); do grep -q "^$f$" functions.txt || { echo "error: $f is not defined"; exit 1; }; done';
const RUN_OLD_TEST = `${BUILD}; [ "$(cat value.txt)" = one ]`;

const BASE = { "functions.txt": "import\n", "value.txt": "one\n", "tests/old.sh": "use import\n" };

/** One real repository in a local sandbox, with the activities over it. `files` is what the sprite holds beside the base. */
const setUp = async (options: { files: Record<string, string>; staged: boolean; assertions: ValidationAssertion[]; plan: ValidationPlan; runner?: FakeRunner; secrets?: string[] }) => {
  const root = mkdtempSync(join(tmpdir(), "factoree-base-run-"));
  directories.push(root);
  const sandbox = new LocalProcessSandbox({ rootDirectory: root });
  const ref = await sandbox.create({ runId: "run-1", tenantId: "tenant-1", productId: "product-1" });
  const path = join(ref.workspacePath, "primary");
  const git = (...args: string[]): string =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-C", path, ...args], { encoding: "utf8" }).trim();
  const write = (files: Record<string, string>): void => {
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(dirname(join(path, file)), { recursive: true });
      writeFileSync(join(path, file), content);
    }
  };
  mkdirSync(path, { recursive: true });
  git("init", "-q");
  write(BASE);
  git("add", "-A");
  git("commit", "-qm", "base");
  write(options.files);
  if (options.staged) git("add", "-A");

  const redactor = new Redactor(options.secrets ?? []);
  const saved: BaseOutcomeRecord[] = [];
  const evidence: AssertionOutcome[] = [];
  const events = new MemoryRunEventStore();
  const logger = createLogger({ level: "silent", redactor });
  const plans = { passing: options.plan as unknown };
  const activities = createBaseRunActivities({
    contracts: {
      findByRun: () =>
        Promise.resolve({
          id: "contract-1",
          tenantId: "tenant-1",
          runId: "run-1",
          version: 1,
          sha256: "a".repeat(64),
          workItem: "FAC-1",
          goal: "The import reports ambiguous lines.",
          document: "{}",
          assertions: options.assertions.map((assertion) => ({ ...assertion, rowId: `row-${assertion.id}` })),
          createdAt: new Date(),
        }),
    },
    plans: {
      passingPlan: () => Promise.resolve(plans.passing),
      savePassingPlan: (_tenant: string, _run: string, plan: unknown) => {
        plans.passing = plan;
        return Promise.resolve();
      },
    },
    baseOutcomes: {
      save: (_tenant: string, _run: string, rows: readonly BaseOutcomeRecord[]) => {
        saved.push(...rows);
        return Promise.resolve();
      },
      list: () => Promise.resolve(saved),
    },
    sandbox,
    redactor,
    secrets: new MemorySecretStore(),
    logger,
    events: { store: events, redactor, logger },
    runners: new AgentRunnerRegistry(options.runner === undefined ? [] : [options.runner]),
    executions: { record: () => Promise.resolve({}), listForRun: () => Promise.resolve([]) },
    sessions: new MemoryAgentSessionStore(),
    evidencePersistence: {
      persistAssertionOutcome: ({ outcome }: { outcome: AssertionOutcome }) => {
        evidence.push(outcome);
        return Promise.resolve();
      },
      persistBasePictures: () => Promise.resolve(),
    },
  } as unknown as BaseRunActivityDependencies);
  const sprite = {
    spriteId: ref.id,
    adapter: ref.adapter,
    workspacePath: ref.workspacePath,
    primaryPath: path,
    preview: null,
    accounts: [],
    verifyCommands: [{ name: "build", run: BUILD }],
  };
  return { activities, sprite, path, git, saved, evidence, events, plans };
};

const IDENTITY = { tenantId: "tenant-1", runId: "run-1", productId: "product-1", probes: [], attempt: 1, timeoutMs: 20_000 };

/** docs/specs/proof-without-a-page.md, "Base run". */
describe("runBaseChecks when the old code does not build with the new test files", { timeout: 30_000 }, () => {
  const run = async (entries: ValidationPlan["entries"], assertions: ValidationAssertion[], files: Record<string, string>) => {
    const held = await setUp({ files, staged: false, assertions, plan: { version: 1, entries } });
    const input: RunBaseChecksInput = { ...IDENTITY, sprite: held.sprite, round: 1, testFiles: Object.keys(files) };
    const output: RunBaseChecksOutput = await new MockActivityEnvironment().run((value: RunBaseChecksInput) => held.activities.runBaseChecks(value), input);
    return { ...held, outcomes: Object.fromEntries(output.results.map((result) => [result.assertionId, result])) };
  };
  const NEW_TEST = { "tests/new.sh": "use ambiguousLines\n" };

  it("runs a check that must pass there again without them, and leaves a check that must fail there alone", async () => {
    const { outcomes, saved, path } = await run(
      [commandEntry("VAL-NEW", BUILD), commandEntry("VAL-OLD", RUN_OLD_TEST)],
      [testAssertion("VAL-NEW", "fails", "tests/new.sh"), testAssertion("VAL-OLD", "passes", "tests/old.sh")],
      NEW_TEST,
    );
    expect(outcomes["VAL-NEW"]?.outcome).toBe("did_not_build_on_base");
    expect(outcomes["VAL-OLD"]?.outcome).toBe("passes_on_base");
    expect(outcomes["VAL-OLD"]?.reason).toContain("so Factoree ran the check again on base without them");
    expect(saved.find((row) => row.assertionKey === "VAL-OLD")?.evidence).toMatchObject({ result: "PASS", setAside: ["tests/new.sh"], withTestFiles: { result: "FAIL" } });
    // A second attempt of the activity finds the base sprite as the first one did.
    expect(readFileSync(join(path, "tests/new.sh"), "utf8")).toBe(NEW_TEST["tests/new.sh"]);
  });

  it("keeps the result of a check that also fails without them", async () => {
    const { outcomes } = await run([commandEntry("VAL-OLD", `${RUN_OLD_TEST} && false`)], [testAssertion("VAL-OLD", "passes", "tests/old.sh")], NEW_TEST);
    expect(outcomes["VAL-OLD"]?.outcome).toBe("did_not_build_on_base");
  });

  it("does not run a check without its own test file, which could then run no test and pass", async () => {
    const files = { "tests/old.sh": "use import\nuse ambiguousLines\n" };
    const { outcomes, path } = await run([commandEntry("VAL-OLD", BUILD)], [testAssertion("VAL-OLD", "passes", "tests/old.sh")], files);
    expect(outcomes["VAL-OLD"]?.outcome).toBe("did_not_build_on_base");
    expect(readFileSync(join(path, "tests/old.sh"), "utf8")).toBe(files["tests/old.sh"]);
  });
});

/** DI-21.729. `dotnet test --no-build` runs what the verify command `build` wrote. */
describe("runBaseChecks of a check that needs the output of the build", { timeout: 30_000 }, () => {
  const BUILD_TO_FILE = `rm -f built.txt; ${BUILD}; cat tests/*.sh > built.txt`;
  const RUN_BUILT = "grep -q '^use import$' built.txt";
  const run = async (assertion: ValidationAssertion, files: Record<string, string>) => {
    const held = await setUp({ files, staged: false, assertions: [assertion], plan: { version: 1, entries: [commandEntry(assertion.id, RUN_BUILT)] } });
    const input: RunBaseChecksInput = { ...IDENTITY, sprite: { ...held.sprite, verifyCommands: [{ name: "build", run: BUILD_TO_FILE }] }, round: 1, testFiles: Object.keys(files) };
    const output: RunBaseChecksOutput = await new MockActivityEnvironment().run((value: RunBaseChecksInput) => held.activities.runBaseChecks(value), input);
    return output.results[0]?.outcome;
  };

  it("builds the old code first, as the check sprite does", async () => {
    const assertion: ValidationAssertion = { id: "VAL-CMD", requirement: "AC-1", statement: "The import passes.", method: "command", evidence: ["command-output"], preconditions: [], onBase: "passes" };
    expect(await run(assertion, {})).toBe("passes_on_base");
  });

  it("builds it again without the new test files that stop the build", async () => {
    expect(await run(testAssertion("VAL-OLD", "passes", "tests/old.sh"), { "tests/new.sh": "use ambiguousLines\n" })).toBe("passes_on_base");
  });
});

/** DI-21.731. `go test ./rates` runs each test file of the package, so an edited one fails on base for a new one too. */
describe("runBaseChecks of a test beside another edited test", { timeout: 30_000 }, () => {
  const RUN_ALL = 'use() { :; }; for t in tests/*.sh; do . "./$t" || exit 1; done';
  const NEEDS_CHANGE = '[ "$(cat value.txt)" = two ]\n';
  const run = async (own: string, other: string) => {
    const files = { "tests/new.sh": own, "tests/old.sh": other };
    const held = await setUp({ files, staged: false, assertions: [testAssertion("VAL-NEW", "fails", "tests/new.sh")], plan: { version: 1, entries: [commandEntry("VAL-NEW", RUN_ALL)] } });
    const input: RunBaseChecksInput = { ...IDENTITY, sprite: { ...held.sprite, verifyCommands: [] }, round: 1, testFiles: Object.keys(files) };
    const output: RunBaseChecksOutput = await new MockActivityEnvironment().run((value: RunBaseChecksInput) => held.activities.runBaseChecks(value), input);
    expect(readFileSync(join(held.path, "tests/old.sh"), "utf8")).toBe(other);
    return { result: output.results[0], saved: held.saved[0] };
  };

  it("takes no failure of the other test for a proof", async () => {
    const { result, saved } = await run("true\n", NEEDS_CHANGE);
    expect(result?.outcome).toBe("passes_on_base");
    expect(result?.reason).toContain("tests/old.sh");
    expect(saved?.evidence).toMatchObject({ result: "PASS", setAside: ["tests/old.sh"], withTestFiles: { result: "FAIL" } });
  });

  it("keeps the proof of a test that also fails with its own file only", async () => {
    expect((await run(NEEDS_CHANGE, NEEDS_CHANGE)).result?.outcome).toBe("fails_on_base");
  });
});

/** DI-21.733. The agents write bash, and Debian's `sh` stops at `set -o pipefail`. */
it("runs a check that is written in bash", { timeout: 30_000 }, async () => {
  const assertion: ValidationAssertion = { id: "VAL-CMD", requirement: "AC-1", statement: "The import works.", method: "command", evidence: ["command-output"], preconditions: [], onBase: "passes" };
  const held = await setUp({ files: {}, staged: false, assertions: [assertion], plan: { version: 1, entries: [commandEntry("VAL-CMD", "set -euo pipefail; read -r name < <(cat functions.txt); [[ $name == import ]]")] } });
  const input: RunBaseChecksInput = { ...IDENTITY, sprite: held.sprite, round: 1, testFiles: [] };
  const output: RunBaseChecksOutput = await new MockActivityEnvironment().run((value: RunBaseChecksInput) => held.activities.runBaseChecks(value), input);
  expect(output.results[0]).toMatchObject({ outcome: "passes_on_base" });
});

/** docs/specs/proof-without-a-page.md, "Base run". DI-21.696. */
describe("runBaseChecks when the base sprite holds the whole change", { timeout: 30_000 }, () => {
  const TWO_LINES = 'test "$(wc -l < tests/old.sh)" -eq 2';
  const reads = (onBase: "fails" | "passes"): ValidationAssertion => ({
    id: "VAL-READS",
    requirement: "AC-1",
    statement: "The test file has two lines.",
    method: "command",
    evidence: ["command-output"],
    preconditions: [],
    onBase,
  });
  const run = async (command: string, assertion: ValidationAssertion, patchHasOnlyTestFiles: boolean) => {
    const files = { "tests/old.sh": "use import\nuse import\n" };
    const held = await setUp({ files, staged: false, assertions: [assertion], plan: { version: 1, entries: [commandEntry("VAL-READS", command)] } });
    const input: RunBaseChecksInput = { ...IDENTITY, sprite: held.sprite, round: 1, testFiles: Object.keys(files), patchHasOnlyTestFiles };
    const output: RunBaseChecksOutput = await new MockActivityEnvironment().run((value: RunBaseChecksInput) => held.activities.runBaseChecks(value), input);
    expect(readFileSync(join(held.path, "tests/old.sh"), "utf8")).toBe(files["tests/old.sh"]);
    return { result: output.results[0], saved: held.saved[0] };
  };

  it("reads the base version of the test file for a command that must fail there", async () => {
    const { result, saved } = await run(TWO_LINES, reads("fails"), true);
    expect(result?.outcome).toBe("fails_on_base");
    expect(result?.reason).toContain("changes only test files");
    expect(saved?.evidence).toMatchObject({ result: "FAIL", setAside: ["tests/old.sh"], withTestFiles: { result: "PASS" } });
  });

  it("keeps a pass that does not depend on the change", async () => {
    expect((await run("true", reads("fails"), true)).result?.outcome).toBe("passes_on_base");
  });

  it("does not set the files aside when the change holds other files", async () => {
    expect((await run(TWO_LINES, reads("fails"), false)).result?.outcome).toBe("passes_on_base");
  });
});

/** docs/specs/proof-without-a-page.md, "Not proven". */
describe("notProvenRound", { timeout: 30_000 }, () => {
  const PATCH = { "functions.txt": "import\nambiguousLines\n", "tests/new.sh": "use ambiguousLines\n" };
  const plan: ValidationPlan = { version: 1, entries: [commandEntry("VAL-OLD", RUN_OLD_TEST)] };

  const round = async (rewritten: ValidationPlan["entries"], session?: (path: string) => void) => {
    const runner = new (class extends FakeRunner {
      override async run(input: AgentRunInput) {
        writeFileSync(join(input.workingDirectory, "not-proven-plan.json"), JSON.stringify({ version: 1, entries: rewritten }));
        session?.(input.repositoryPath ?? "");
        return await super.run(input);
      }
    })();
    const held = await setUp({ files: PATCH, staged: true, assertions: [testAssertion("VAL-OLD", "passes", "tests/old.sh")], plan, runner, secrets: ["s3cr3t-value"] });
    const verified = held.git("write-tree");
    const input = {
      ...IDENTITY,
      sprite: held.sprite,
      runnerName: runner.name,
      goal: "The import reports ambiguous lines.",
      notProven: [{ assertionId: "VAL-OLD", onChange: "PASS", onBase: "did not build on base" }],
    };
    const output = await new MockActivityEnvironment().run((value: typeof input) => held.activities.notProvenRound(value), input);
    held.git("add", "-A");
    return { ...held, output, sameTree: held.git("write-tree") === verified };
  };

  it("rejects a check that changes the files of the change, and puts them back", async () => {
    const { output, sameTree, path, plans, events, evidence } = await round([commandEntry("VAL-OLD", RUN_OLD_TEST, ["rm tests/new.sh && echo two > other.txt"])]);
    expect(output).toMatchObject({ kind: "rejected" });
    expect((output as { problem: string }).problem).toContain("other.txt, tests/new.sh");
    expect(sameTree).toBe(true);
    expect(existsSync(join(path, "other.txt"))).toBe(false);
    expect(plans.passing).toEqual(plan);
    expect(events.events.at(-1)?.message).toContain("tests/new.sh");
    // The commands that did it stay readable.
    expect(evidence[0]?.artifacts[0]?.metadata).toMatchObject({ setupCommands: ["rm tests/new.sh && echo two > other.txt"] });
  });

  it("puts back a file that the session itself changed, also when it wrote no usable plan", async () => {
    const { output, sameTree } = await round([], (path) => rmSync(join(path, "tests/new.sh")));
    expect(output).toMatchObject({ kind: "rejected" });
    expect(sameTree).toBe(true);
  });

  it("keeps a check that leaves the files alone, and stores its setup commands redacted", async () => {
    const { output, sameTree, evidence, plans } = await round([commandEntry("VAL-OLD", RUN_OLD_TEST, ["echo s3cr3t-value > /dev/null"])]);
    expect(output).toMatchObject({ kind: "ran", results: [{ assertionId: "VAL-OLD", result: "PASS" }], failures: [] });
    expect(sameTree).toBe(true);
    expect(plans.passing).not.toEqual(plan);
    const stored = evidence[0]?.artifacts[0];
    expect((stored?.metadata["setupCommands"] as string[])[0]).toMatch(/^echo .+ > \/dev\/null$/);
    expect(JSON.stringify(stored?.metadata)).not.toContain("s3cr3t-value");
    expect(Buffer.from(stored!.bytes).toString("utf8")).not.toContain("s3cr3t-value");
  });
});
