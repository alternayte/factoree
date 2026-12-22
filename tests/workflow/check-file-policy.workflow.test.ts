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
});
