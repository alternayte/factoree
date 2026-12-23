import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { agentRunWorkflow, stopSignal } from "~/workflows/agent-run.workflow.js";
import { buildWorkflowId } from "~/temporal/workflow-id.js";
import { VERIFY_FAILURE_TEXT, createWorkflowHarness, hold, waitFor } from "./support/harness.js";

let environment: TestWorkflowEnvironment;

const harness = createWorkflowHarness(() => environment);
const {
  completions,
  statusesOf,
  implementCalls,
  verifyCalls,
  userValidateCalls,
  reviewCalls,
  runtimeOverrides,
  verifyOutcomes,
  heldReviews,
  cancelledLiveReviews,
  input,
  runWorker,
} = harness;

/** One recorded activity call. The run id is absent on the two session-scoped activities. */
interface ActivityCall {
  name: string;
  runId: string | undefined;
}

const activityCalls: ActivityCall[] = [];

/**
 * The activity names that publish work outside the sandbox. SDD sections 44 to 47 place them in
 * a later phase, so a Phase 3 Run must call none of them. The test asserts the absence by name,
 * so a later phase that adds one of these activities to this path fails this test.
 */
const PUBLISHING_ACTIVITY_NAMES = [
  "publish",
  "publishChange",
  "pushBranch",
  "openPullRequest",
  "createPullRequest",
  "mergePullRequest",
];

const isPublishingName = (name: string): boolean =>
  PUBLISHING_ACTIVITY_NAMES.includes(name) || name.toLowerCase().includes("publish");

/**
 * Wraps every activity double of the harness, so the test records the name of each call. The
 * wrapper delegates immediately and keeps the Temporal activity context of the caller.
 */
const recordActivityCalls = (): void => {
  const doubles = harness.activities as unknown as Record<string, (value: unknown) => unknown>;
  for (const name of Object.keys(doubles)) {
    const original = doubles[name];
    if (original === undefined) continue;
    doubles[name] = (value: unknown): unknown => {
      const fields = typeof value === "object" && value !== null ? (value as { runId?: unknown; expectedPatchSha256?: unknown; spriteId?: unknown }) : {};
      const runId = fields.runId;
      // docs/specs/early-review-sprite.md. The reviewer's check sprite builds beside verify, so
      // its calls carry their own name and leave the fixed order below.
      const reviewer =
        (name === "prepareCheckSandbox" && fields.expectedPatchSha256 !== undefined) ||
        (name === "releaseCheckSandbox" && typeof fields.spriteId === "string" && fields.spriteId.endsWith("-review"));
      activityCalls.push({ name: reviewer ? `${name}:review` : name, runId: typeof runId === "string" ? runId : undefined });
      return original(value);
    };
  }
};

const allNamesFor = (runId: string): string[] =>
  activityCalls.filter((entry) => entry.runId === runId).map((entry) => entry.name);
/** The calls of the Run in their fixed order, without the reviewer's check sprite. */
const namesFor = (runId: string): string[] => allNamesFor(runId).filter((name) => !name.endsWith(":review"));

const implementsOf = (runId: string) => implementCalls.filter((entry) => entry.runId === runId);
const verifiesOf = (runId: string) => verifyCalls.filter((entry) => entry.runId === runId);
const userValidatesOf = (runId: string) => userValidateCalls.filter((entry) => entry.runId === runId);
const reviewsOf = (runId: string) => reviewCalls.filter((entry) => entry.runId === runId);
const completionsOf = (runId: string) => completions.filter((entry) => entry.runId === runId);

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createTimeSkipping();
  recordActivityCalls();
});

afterAll(async () => {
  await environment.teardown();
});

/** Starts one Run of the default fixture Work Item and Project, and returns its handle. */
const startRun = async (sessionId: string) =>
  environment.client.workflow.start(agentRunWorkflow, {
    taskQueue: "test",
    workflowId: buildWorkflowId("workspace-123", sessionId),
    args: [input(sessionId)],
  });

describe("AT-16 — a failing deterministic command blocks publication and triggers repair", () => {
  it("enters repair while budget remains", async () => {
    // The first verification fails, and the second one passes. SDD section 42.
    runtimeOverrides.set("run-ses-at16a", { repairMaxAttempts: 2 });
    verifyOutcomes.set("run-ses-at16a", (attempt) => attempt >= 2);

    // The review pass stays open until this test releases it. The stop therefore arrives while
    // the Run is still inside the review, so the Run never reaches the publication path. A stop
    // sent after the review returns can race that path and make this test flake.
    const releaseReview = hold(heldReviews, "run-ses-at16a");

    const result = await runWorker(async () => {
      const handle = await startRun("ses-at16a");
      await waitFor(() => verifiesOf("run-ses-at16a").length === 2, "the second verification");
      // The second verification passes, so the Run enters USER_VALIDATING and then REVIEWING.
      await waitFor(
        () => userValidatesOf("run-ses-at16a").length === 1,
        "the user validation of ses-at16a",
      );
      await waitFor(() => reviewsOf("run-ses-at16a").length === 1, "the review of ses-at16a");
      // docs/specs/run-speed.md. The review runs beside user validation, so the Run waits in
      // REVIEWING for it once validation passed.
      await waitFor(() => statusesOf("run-ses-at16a").includes("REVIEWING"), "REVIEWING of ses-at16a");
      await handle.signal(stopSignal);
      // The stop must reach the live Reviewer session before the test releases the pass.
      await waitFor(
        () => cancelledLiveReviews.includes("run-ses-at16a"),
        "the live cancellation of ses-at16a",
      );
      releaseReview();
      return handle.result();
    });
    heldReviews.delete("run-ses-at16a");

    // The status sequence holds REPAIRING between the failed check and the repair attempt.
    const sequence = statusesOf("run-ses-at16a");
    expect(sequence).toContain("REPAIRING");
    expect(sequence.indexOf("REPAIRING")).toBeGreaterThan(sequence.indexOf("VERIFYING"));

    // The second implement call received the failing check text.
    const attempts = implementsOf("run-ses-at16a");
    expect(attempts).toHaveLength(2);
    expect(attempts[1]?.repairFindings).toEqual([VERIFY_FAILURE_TEXT]);

    // docs/specs/check-isolation.md. The Implementer wrote in the work sprite. Every check of an
    // attempt ran in that attempt's own check sprite, the repair deleted the first check sprite,
    // and the end of the Run deleted the second.
    expect(verifiesOf("run-ses-at16a").map((entry) => entry.spriteId)).toEqual([
      "check-run-ses-at16a-1",
      "check-run-ses-at16a-2",
    ]);
    expect(attempts.every((entry) => entry.spriteId === "sprite-run-ses-at16a")).toBe(true);
    const prepared = harness.checkPrepared.filter((entry) => entry.runId === "run-ses-at16a");
    const checks = prepared.filter((entry) => entry.expectedPatchSha256 === undefined);
    expect(checks.map((entry) => entry.previous?.spriteId ?? null)).toEqual([null, "check-run-ses-at16a-1"]);
    expect(prepared.every((entry) => entry.work.spriteId === "sprite-run-ses-at16a")).toBe(true);
    expect(harness.releasedChecks).toContain("check-run-ses-at16a-2");
    // docs/specs/early-review-sprite.md. Each attempt built a reviewer's check sprite beside
    // verify, with the patch of its first check sprite. The failed verify deleted the sprite of
    // attempt 1, so attempt 2 had no earlier reviewer's sprite to delete, and the end of the Run
    // deleted the sprite of attempt 2.
    const reviewers = prepared.filter((entry) => entry.expectedPatchSha256 !== undefined);
    expect(reviewers.map((entry) => [entry.attempt, entry.expectedPatchSha256, entry.previous])).toEqual([
      [1, "d".repeat(64), null],
      [2, "d".repeat(64), null],
    ]);
    expect(harness.releasedChecks).toContain("check-run-ses-at16a-1-review");
    expect(harness.releasedChecks).toContain("check-run-ses-at16a-2-review");
    expect(allNamesFor("run-ses-at16a").filter((name) => name.endsWith(":review"))).toEqual([
      "prepareCheckSandbox:review",
      "releaseCheckSandbox:review",
      "prepareCheckSandbox:review",
      "releaseCheckSandbox:review",
    ]);

    // Nothing was published. The Run invoked exactly these activities, in this order. A new
    // activity on this path changes the list, so the reader must judge it again.
    const names = namesFor("run-ses-at16a");
    const secondVerify = names.lastIndexOf("verify");
    expect(names.slice(0, secondVerify + 1)).toEqual([
      "setRunStatus",
      // docs/specs/egress-honesty-and-issue-status.md. The issue moves to started.
      "startIssueWork",
      // docs/specs/work-item-images-and-links.md. The comments, the images and the links.
      "readWorkItemContent",
      "setRunStatus",
      "refine",
      "setRunAutonomyLevel",
      "recordRunTarget",
      "setRunStatus",
      "resolveContext",
      "verifyTargetIdentity",
      "recordRunTargetFacts",
      "claimRunSlot",
      "setRunStatus",
      // docs/specs/sandbox-provider-spillover.md. The run picks its provider before the work sprite.
      "selectSandboxProvider",
      "prepareSandbox",
      "setRunStatus",
      // docs/specs/cost-limits.md. The spend check before each agent session.
      "readRunCost",
      "proposeRefinement",
      "setRunStatus",
      "buildValidationContract",
      "setRunStatus",
      "readRunCost",
      "implement",
      "prepareCheckSandbox",
      "setRunStatus",
      "verify",
      "setRunStatus",
      "setRunStatus",
      "readRunCost",
      "implement",
      "prepareCheckSandbox",
      "setRunStatus",
      "verify",
    ]);
    // docs/specs/run-speed.md, docs/specs/sayso-early-review.md. The review and the early review
    // request run beside user validation, so their order is not fixed.
    expect(names.slice(secondVerify + 1, -3).sort()).toEqual(
      ["readRunCost", "readRunCost", "requestEarlyReview", "review", "setRunStatus", "setRunStatus", "userValidate"].sort(),
    );
    // docs/specs/egress-honesty-and-issue-status.md. A run with no pull request moves its issue back.
    expect(names.slice(-3)).toEqual(["releaseCheckSandbox", "completeRun", "restoreIssueStatus"]);
    expect(namesFor("run-ses-at16a").filter(isPublishingName)).toEqual([]);
    expect(result.status).toBe("CANCELLED");
  });

  it("blocks the Run when the repair budget is spent (AT-24)", async () => {
    // Every verification fails, so the Run spends the whole repair budget.
    runtimeOverrides.set("run-ses-at16b", { repairMaxAttempts: 2 });
    verifyOutcomes.set("run-ses-at16b", () => false);

    const result = await runWorker(async () => {
      const handle = await startRun("ses-at16b");
      return handle.result();
    });

    // SDD section 42. One first attempt plus two repairs, and no third repair.
    expect(implementsOf("run-ses-at16b")).toHaveLength(3);
    expect(result.status).toBe("FAILED");
    const completion = completionsOf("run-ses-at16b").at(-1);
    expect(completion?.status).toBe("FAILED");
    expect(completion?.failureReason).toBe("VERIFICATION_FAILED");

    // Nothing was published. The Run invoked exactly these activities, in this order. Three
    // implement calls and three verify calls appear, and no publishing activity appears.
    expect(namesFor("run-ses-at16b")).toEqual([
      "setRunStatus",
      // docs/specs/egress-honesty-and-issue-status.md. The issue moves to started.
      "startIssueWork",
      // docs/specs/work-item-images-and-links.md. The comments, the images and the links.
      "readWorkItemContent",
      "setRunStatus",
      "refine",
      "setRunAutonomyLevel",
      "recordRunTarget",
      "setRunStatus",
      "resolveContext",
      "verifyTargetIdentity",
      "recordRunTargetFacts",
      "claimRunSlot",
      "setRunStatus",
      // docs/specs/sandbox-provider-spillover.md. The run picks its provider before the work sprite.
      "selectSandboxProvider",
      "prepareSandbox",
      "setRunStatus",
      // docs/specs/cost-limits.md. The spend check before each agent session.
      "readRunCost",
      "proposeRefinement",
      "setRunStatus",
      "buildValidationContract",
      "setRunStatus",
      "readRunCost",
      "implement",
      "prepareCheckSandbox",
      "setRunStatus",
      "verify",
      "setRunStatus",
      "setRunStatus",
      "readRunCost",
      "implement",
      "prepareCheckSandbox",
      "setRunStatus",
      "verify",
      "setRunStatus",
      "setRunStatus",
      "readRunCost",
      "implement",
      "prepareCheckSandbox",
      "setRunStatus",
      "verify",
      "releaseCheckSandbox",
      "completeRun",
      // docs/specs/egress-honesty-and-issue-status.md. A run with no pull request moves its issue back.
      "restoreIssueStatus",
      // docs/specs/run-recovery.md. The failure post reads the recorded facts.
      "describeRunFailure",
      // docs/specs/draft-of-failed-run.md. After the failure post, the offer of a draft.
      "offerDraft",
    ]);
    expect(namesFor("run-ses-at16b").filter(isPublishingName)).toEqual([]);
    // docs/specs/early-review-sprite.md. Every failed verify deleted the reviewer's check sprite
    // of its attempt.
    expect(allNamesFor("run-ses-at16b").filter((name) => name.endsWith(":review"))).toEqual([
      "prepareCheckSandbox:review",
      "releaseCheckSandbox:review",
      "prepareCheckSandbox:review",
      "releaseCheckSandbox:review",
      "prepareCheckSandbox:review",
      "releaseCheckSandbox:review",
    ]);
  });
});
