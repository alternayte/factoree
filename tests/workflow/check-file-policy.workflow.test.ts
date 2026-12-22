import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import type { CheckFilePolicy } from "~/domain/products/check-file-policy.js";
import type { WeakenedTests } from "~/domain/validation/original-tests.js";
import { createWorkflowHarness } from "./support/harness.js";

let environment: TestWorkflowEnvironment;

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createLocal();
}, 120_000);

afterAll(async () => {
  await environment?.teardown();
});

/** docs/specs/check-file-policy.md. What the policy of the product does with a run. */
describe("the check-file policy of a run", () => {
  const harness = createWorkflowHarness(() => environment);
  const runIdOf = (session: string) => `run-${session}`;
  const weakened: WeakenedTests[] = [
    { files: ["tests/a.test.ts"], reason: "the original test files do not pass on this change", output: "expected 1 to be 2" },
  ];

  const run = async (session: string, checkFilePolicy: CheckFilePolicy | undefined) =>
    harness.runWorker(async () => {
      const handle = await harness.start(session, {
        product: { ...harness.productInput, defaultAutonomy: "L3", ...(checkFilePolicy === undefined ? {} : { checkFilePolicy }) },
      });
      return handle.result();
    });
  const publishOf = (session: string) => harness.publishCalls.find((entry) => entry.runId === runIdOf(session));
  const recordOf = (session: string) => harness.recordPullRequestCalls.find((entry) => entry.runId === runIdOf(session));
  const proofPackOf = (session: string) => harness.proofPackCalls.find((entry) => entry.runId === runIdOf(session));

  it("opens a ready pull request under hold and allow, and a draft under draft and in an older input", async () => {
    for (const [session, policy, draft] of [
      ["cfp-hold", "hold", false],
      ["cfp-allow", "allow", false],
      ["cfp-draft", "draft", true],
      ["cfp-old", undefined, true],
    ] as const) {
      harness.checkDefiningFiles.set(runIdOf(session), ["package.json"]);
      expect((await run(session, policy)).status).toBe("READY_FOR_HUMAN");
      expect(publishOf(session)?.draft, session).toBe(draft);
      expect(recordOf(session)?.checkFiles, session).toEqual(["package.json"]);
      expect(proofPackOf(session)?.checkFilePolicy, session).toBe(policy);
    }
    // No test file of the base changed, so no original tests run started.
    expect(harness.originalTestsCalls).toEqual([]);
  });

  it("runs the original tests in the reviewer's check sprite, spends no repair, and applies the policy", async () => {
    for (const [session, policy, draft] of [
      ["cfp-weak-hold", "hold", false],
      ["cfp-weak-draft", "draft", true],
    ] as const) {
      const runId = runIdOf(session);
      harness.reviewOutcomes.set(runId, () => ({ testFiles: ["tests/a.test.ts"] }));
      harness.originalTestsOutcomes.set(runId, () => ({ weakened }));
      expect((await run(session, policy)).status).toBe("READY_FOR_HUMAN");
      expect(harness.originalTestsCalls.filter((entry) => entry.runId === runId).map((entry) => entry.spriteId)).toEqual([`check-${runId}-1-review`]);
      expect(harness.implementCalls.filter((entry) => entry.runId === runId)).toHaveLength(1);
      expect(publishOf(session)?.draft, session).toBe(draft);
      expect(recordOf(session)?.checkFiles, session).toEqual(["tests/a.test.ts"]);
      expect(proofPackOf(session)?.weakenedTests, session).toEqual(weakened);
    }
  });

  it("marks the files when the original tests run fails, and still publishes", async () => {
    const runId = runIdOf("cfp-broken");
    harness.reviewOutcomes.set(runId, () => ({ testFiles: ["tests/a.test.ts"] }));
    harness.originalTestsOutcomes.set(runId, () => Promise.reject(new Error("the sandbox is gone")));
    expect((await run("cfp-broken", "hold")).status).toBe("READY_FOR_HUMAN");
    expect(proofPackOf("cfp-broken")?.weakenedTests).toEqual([
      { files: ["tests/a.test.ts"], reason: "the original test files did not run on this change: the sandbox is gone", output: null },
    ]);
  });

  it("cancels the original tests run when user validation fails, and runs it again for the repaired change", async () => {
    const session = "cfp-cancel";
    const runId = runIdOf(session);
    let started = (): void => undefined;
    const originalTestsStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    harness.runtimeOverrides.set(runId, { repairMaxAttempts: 2 });
    harness.reviewOutcomes.set(runId, () => ({ testFiles: ["tests/a.test.ts"] }));
    harness.heldUserValidations.set(runId, originalTestsStarted);
    harness.userValidationOutcomes.set(runId, (attempt) => ({
      passed: attempt > 1,
      results: [{ assertionId: "VAL-API-002", result: attempt > 1 ? "PASS" : "FAIL", reason: "The page shows the name, or not." }],
      hasFailure: attempt === 1,
      hasManual: false,
      hasBlocked: false,
      summary: "User validation ran.",
      failures: attempt > 1 ? [] : ["VAL-API-002: the name is gone."],
      sessionId: "ses_fake_validator",
      previewUrl: null,
      hang: null,
    }));
    // The first run would mark the change, but it ends only after the repair replaced that change.
    let release = (): void => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    harness.originalTestsOutcomes.set(runId, async (attempt) => {
      started();
      if (attempt > 1) {
        release();
        return { weakened: [] };
      }
      await released;
      return { weakened };
    });
    expect((await run(session, "hold")).status).toBe("READY_FOR_HUMAN");
    expect(harness.originalTestsCalls.filter((entry) => entry.runId === runId).map((entry) => entry.attempt)).toEqual([1, 2]);
    expect(recordOf(session)?.checkFiles).toEqual([]);
    expect(proofPackOf(session)?.weakenedTests).toBeUndefined();
  });

  // A bring-current run checks the merge with no agent, in its one check sprite.
  describe("of a bring-current run", () => {
    const repositories = ["primary", "web"].map((name, index) => ({
      ...harness.productInput.repositories[0]!,
      id: `repository-${String(index + 1)}`,
      fullName: `acme/${name}`,
    }));
    const member = (index: number, state: "open" | "merged" = "open") => ({
      pullRequestId: `pr-${String(index + 1)}`,
      repositoryId: `repository-${String(index + 1)}`,
      repositoryFullName: repositories[index]?.fullName ?? "",
      number: index + 1,
      url: `https://github.com/${repositories[index]?.fullName ?? ""}/pull/${String(index + 1)}`,
      headBranch: "factoree/run-0",
      headSha: String(index + 1).repeat(40),
      baseSha: "9".repeat(40),
      baseBranch: "main",
      state,
      contractRevision: 1,
      autonomyLevel: "L4",
    });
    const bring = async (session: string, members?: ReturnType<typeof member>[]) => {
      // The record of the merge commit answers. The run itself starts no PR workflow.
      harness.pullRequestWorkflowRuns.add(runIdOf(session));
      return harness.runWorker(async () => {
        const handle = await harness.start(session, {
          autonomyLevel: "L4",
          product: { ...harness.productInput, repositories, checkFilePolicy: "hold" },
          bringCurrent: {
            ...member(0),
            contractRunId: "run-0",
            reason: "up_to_date",
            ...(members === undefined ? {} : { changeSet: { members, edges: [] } }),
          },
        });
        return handle.result();
      });
    };

    it("marks only the test files that the sandbox step names, when the original tests run fails", async () => {
      const session = "cfp-bring-one";
      const runId = runIdOf(session);
      harness.bringCurrentSprites.set(runId, { changedFiles: ["src/a.ts", "tests/a.test.ts", "tests/new.test.ts"], testFiles: ["tests/a.test.ts"] });
      harness.originalTestsOutcomes.set(runId, () => Promise.reject(new Error("the sandbox is gone")));
      expect((await bring(session)).bringCurrent).toMatchObject({ kind: "pushed" });
      expect(harness.bringCurrentPrepared.find((entry) => entry.runId === runId)?.testPaths).toEqual(["checks/total.sh"]);
      expect(recordOf(session)?.checkFiles).toEqual(["tests/a.test.ts"]);
      expect(harness.recordCheckFilesCalls).toEqual([]);

      // A merge that only adds a test file has nothing to compare.
      const added = "cfp-bring-added";
      harness.bringCurrentSprites.set(runIdOf(added), { changedFiles: ["tests/new.test.ts"], testFiles: [] });
      expect((await bring(added)).bringCurrent).toMatchObject({ kind: "pushed" });
      expect(harness.originalTestsCalls.filter((entry) => entry.runId === runIdOf(added))).toEqual([]);
      expect(recordOf(added)?.checkFiles).toEqual([]);
    });

    it("runs each target of a change set, and writes the files of the set to each other open pull request", async () => {
      const session = "cfp-bring-set";
      const runId = runIdOf(session);
      const stack = { file: ".factoree/compose.yaml", up: "docker compose up -d", down: "docker compose down" } as never;
      const targets = repositories.map(({ fullName }, index) => ({
        repository: fullName,
        path: `/workspace/${fullName}`,
        baseSha: String(index + 5).repeat(40),
      }));
      harness.checkDefiningFiles.set(runId, ["acme/primary/package.json"]);
      harness.bringCurrentSprites.set(runId, {
        testFiles: ["acme/web/tests/a.test.ts"],
        checkedTargets: targets.map((target, index) => ({ ...target, patchSha256: "d".repeat(64), treeSha: String(index + 7).repeat(40), changedFiles: [] })),
        setCheck: {
          targets: targets.map((target) => ({
            ...target,
            services: stack,
            preview: null,
            accounts: [],
            environment: { MISE_CONFIG_FILE: `${target.path}/mise.toml` },
            fakes: [],
            bootstrapCommand: null,
            verifyCommands: [{ name: `${target.repository}: test`, run: "npm test", workingDirectory: target.path }],
            testReport: null,
          })),
          pairs: [],
          alone: [],
        },
      });
      const webWeakened: WeakenedTests[] = [{ files: ["acme/web/tests/a.test.ts"], reason: "the original test files do not pass on this change", output: null }];
      harness.originalTestsOutcomes.set(runId, () => ({ weakened: webWeakened }));
      const third = { ...member(1, "merged"), pullRequestId: "pr-merged" };
      expect((await bring(session, [member(0), member(1), third])).bringCurrent).toMatchObject({ kind: "pushed" });

      const [call] = harness.originalTestsCalls.filter((entry) => entry.runId === runId);
      expect(call?.targets).toEqual(
        targets.map((target, index) => ({
          ...target,
          treeSha: String(index + 7).repeat(40),
          commands: [{ name: `${target.repository}: test`, run: "npm test", workingDirectory: target.path }],
          testReport: null,
          environment: { MISE_CONFIG_FILE: `${target.path}/mise.toml` },
          services: stack,
        })),
      );
      const checkFiles = ["acme/primary/package.json", "acme/web/tests/a.test.ts"];
      expect(recordOf(session)?.checkFiles).toEqual(checkFiles);
      // The merged member has no head to hold, and the brought one has its own record.
      expect(harness.recordCheckFilesCalls).toEqual([{ tenantId: "tenant-1", pullRequestId: "pr-2", headSha: "2".repeat(40), checkFiles }]);
    });
  });
});
