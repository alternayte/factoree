import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { HEARTBEAT_ACTIVITIES } from "~/activities/index.js";
import { withHeartbeats } from "~/activities/heartbeat.js";
import { waitFor } from "./support/harness.js";
import { slowSandboxStepWorkflow, type SlowSandboxStep } from "./support/slow-sandbox-step.workflows.js";

let environment: TestWorkflowEnvironment;

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createLocal();
}, 120_000);

afterAll(async () => {
  await environment?.teardown();
});

/** Longer than the two minutes of the heartbeat timeout of `buildSandboxActivities`. */
const STEP_MS = 130_000;

/**
 * GitHub issue 225. A PR follow-up run failed with `activity Heartbeat timeout` when its triage
 * sandbox took longer than the two minutes of the proxy's heartbeat timeout, because the activity
 * sent no heartbeat. The worker wraps the activities as `createActivities` does, with the production
 * interval. Time skipping stops while an activity runs, so the test waits in real time, and the
 * three steps run at once.
 */
describe("a sandbox step that outlasts the heartbeat timeout", () => {
  it("completes the triage, bring-current and context delivery steps in one attempt each", async () => {
    const steps = ["prepareTriageSandbox", "prepareBringCurrentSandbox", "deliverContextFiles"] as const satisfies SlowSandboxStep[];
    const attempts = new Map<SlowSandboxStep, number>();
    let release = (): void => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = (step: SlowSandboxStep) => async () => {
      attempts.set(step, (attempts.get(step) ?? 0) + 1);
      await released;
      return step;
    };
    const activities = { prepareTriageSandbox: slow("prepareTriageSandbox"), prepareBringCurrentSandbox: slow("prepareBringCurrentSandbox"), deliverContextFiles: slow("deliverContextFiles") };
    const taskQueue = `heartbeat-${randomUUID()}`;
    const worker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue,
      workflowsPath: new URL("./support/slow-sandbox-step.workflows.ts", import.meta.url).pathname,
      activities: withHeartbeats(activities, HEARTBEAT_ACTIVITIES.filter((name): name is SlowSandboxStep => name in activities)),
    });

    const results = await worker.runUntil(async () => {
      const handles = await Promise.all(
        steps.map((step) => environment.client.workflow.start(slowSandboxStepWorkflow, { taskQueue, workflowId: `heartbeat-${step}-${randomUUID()}`, args: [step] })),
      );
      await waitFor(() => steps.every((step) => attempts.get(step) === 1), "the start of each step");
      await new Promise((resolve) => setTimeout(resolve, STEP_MS));
      release();
      return await Promise.all(handles.map((handle) => handle.result()));
    });

    expect(results).toEqual(steps);
    expect(Object.fromEntries(attempts)).toEqual({ prepareTriageSandbox: 1, prepareBringCurrentSandbox: 1, deliverContextFiles: 1 });
  }, STEP_MS + 60_000);
});
