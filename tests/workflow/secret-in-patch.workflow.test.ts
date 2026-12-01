import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApplicationFailure } from "@temporalio/activity";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { agentRunWorkflow } from "~/workflows/agent-run.workflow.js";
import { buildWorkflowId } from "~/temporal/workflow-id.js";
import { createWorkflowHarness } from "./support/harness.js";

let environment: TestWorkflowEnvironment;

const harness = createWorkflowHarness(() => environment);
const { completions, statusCalls, implementCalls, checkPrepareErrors, publishOutcomes, publishCalls, runtimeOverrides, input, runWorker } = harness;

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createTimeSkipping();
});

afterAll(async () => {
  await environment.teardown();
});

const startRun = async (sessionId: string) =>
  environment.client.workflow.start(agentRunWorkflow, {
    taskQueue: "test",
    workflowId: buildWorkflowId("workspace-123", sessionId),
    args: [input(sessionId)],
  });

const FINDING = ".env.test, line 2 holds the value of the secret STRIPE_TEST_KEY. Factoree does not push a secret it holds.";

/** The failure `prepareCheckSandbox` throws for a captured patch that holds a secret. */
const secretFailure = () =>
  ApplicationFailure.create({
    message: "The patch holds a secret, so Factoree checked nothing. .env.test, line 2: the secret STRIPE_TEST_KEY.",
    type: "SECRET_IN_PATCH",
    nonRetryable: true,
    details: [[FINDING]],
  });

/** docs/specs/secret-in-patch.md. A secret in the patch is a repair of the implementer, and never reaches GitHub. */
describe("a patch that adds a secret", () => {
  it("is a repair finding of the implementer, and the repaired patch publishes", async () => {
    const runId = "run-ses-secret-repair";
    checkPrepareErrors.set(runId, (activityInput) => (activityInput.attempt === 1 ? secretFailure() : null));

    const result = await runWorker(async () => (await startRun("ses-secret-repair")).result());

    expect(result.status).toBe("READY_FOR_HUMAN");
    const repairs = statusCalls.filter((entry) => entry.runId === runId && entry.status === "REPAIRING");
    expect(repairs.map((entry) => entry.repairReason)).toEqual(["SECRET"]);
    const implementsOfRun = implementCalls.filter((entry) => entry.runId === runId);
    expect(implementsOfRun).toHaveLength(2);
    expect(implementsOfRun[1]?.repairFindings).toEqual([FINDING]);
  });

  it("ends the run SECRET_IN_PATCH when the hit survives the last repair, and publishes nothing", async () => {
    const runId = "run-ses-secret-spent";
    runtimeOverrides.set(runId, { repairMaxAttempts: 1 });
    checkPrepareErrors.set(runId, () => secretFailure());

    const result = await runWorker(async () => (await startRun("ses-secret-spent")).result());

    expect(result.status).toBe("FAILED");
    const completion = completions.filter((entry) => entry.runId === runId).at(-1);
    expect(completion?.failureReason).toBe("SECRET_IN_PATCH");
    expect(completion?.failureMessage).toContain(".env.test, line 2");
    expect(implementCalls.filter((entry) => entry.runId === runId)).toHaveLength(2);
    expect(publishCalls.filter((entry) => entry.runId === runId)).toEqual([]);
  });

  it("ends the run SECRET_IN_PATCH when the publishing activity refuses the bytes it would push", async () => {
    const runId = "run-ses-secret-publish";
    publishOutcomes.set(runId, () => {
      throw ApplicationFailure.nonRetryable("The patch holds a secret, so Factoree pushed nothing. config.yaml, line 1: the secret STRIPE_TEST_KEY.", "SECRET_IN_PATCH");
    });

    const result = await runWorker(async () => (await startRun("ses-secret-publish")).result());

    expect(result.status).toBe("FAILED");
    const completion = completions.filter((entry) => entry.runId === runId).at(-1);
    expect(completion?.failureReason).toBe("SECRET_IN_PATCH");
    expect(completion?.failureMessage).toContain("config.yaml, line 1: the secret STRIPE_TEST_KEY");
    // The retry policy denies a second attempt: the same bytes hold the same secret.
    expect(publishCalls.filter((entry) => entry.runId === runId)).toHaveLength(1);
  });
});
