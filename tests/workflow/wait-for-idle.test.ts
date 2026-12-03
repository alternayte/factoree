/* eslint-disable @typescript-eslint/require-await -- test activity doubles intentionally return immediately */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { pullRequestEventSignal, pullRequestStateQuery, pullRequestWorkflow } from "~/workflows/pr.workflow.js";
import type { PullRequestEvent } from "~/domain/pull-requests/pull-request-event.js";
import { expectTimeSkips, waitFor, waitForIdle } from "./support/harness.js";

let environment: TestWorkflowEnvironment;

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createTimeSkipping();
});

afterAll(async () => {
  await environment.teardown();
});

/** Resolves to "busy" when `waitForIdle` has not returned after a second. */
const idleWithin = async (wait: Promise<void>): Promise<"idle" | "busy"> =>
  Promise.race([wait.then(() => "idle" as const), new Promise<"busy">((resolve) => setTimeout(() => resolve("busy"), 1_000))]);

/**
 * DI-21.379. The time-skipping test server never fills `pendingWorkflowTask` in `describe`, so the
 * helper reads the history. A terminate during a scheduled or running workflow task stops the time
 * skipping of every later test in the file.
 */
it("waits for a scheduled workflow task and a running activity before it calls the workflow idle", async () => {
  const taskQueue = `idle-${randomUUID()}`;
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started = false;
  const edited: PullRequestEvent = { kind: "edited", deliveryId: "github:edit-idle", headSha: "head-1", baseBranch: "main", baseChanged: false, mergeable: true, mergeableState: "clean" };

  // No worker polls yet, so the first workflow task stays scheduled.
  const handle = await environment.client.workflow.signalWithStart(pullRequestWorkflow, {
    taskQueue,
    workflowId: `pr:tenant-1:acme/api#${randomUUID()}`,
    args: [{ tenantId: "tenant-1", pullRequestId: "pr-idle" }],
    signal: pullRequestEventSignal,
    signalArgs: [edited],
  });
  const whileScheduled = waitForIdle(handle);
  expect(await idleWithin(whileScheduled)).toBe("busy");

  const worker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue,
    workflowsPath: new URL("../../src/workflows/pr.workflow.ts", import.meta.url).pathname,
    activities: {
      takePullRequestEvent: async () => {
        started = true;
        await held;
        return { isNew: true, state: "open", headSha: "head-1", mergedAt: null };
      },
      // docs/specs/pr-live-state.md. The state check is information, and these tests read none.
      writeStateCheck: async () => ({ written: false }),
      steerAutoMerge: async () => ({ state: "off" }),
      readPullRequestMergeability: async () => ({ mergeability: "clean" }),
    },
  });
  await worker.runUntil(async () => {
    await waitFor(() => started, "the held activity");
    expect(await idleWithin(waitForIdle(handle))).toBe("busy");
    release();
    await waitForIdle(handle);
    await whileScheduled;
    expect((await handle.query(pullRequestStateQuery)).taken).toBe(1);
    await handle.terminate("test done");
  });
  await expectTimeSkips(environment);
});

/**
 * Issue #192. A leak holds the time-skipping lock, so `environment.sleep` runs at wall-clock speed.
 * The guard fails within seconds, not at the hook timeout, so the test file can replace the server.
 */
it("fails the time-skip guard within seconds when the time skipping is locked", async () => {
  const testService = environment.connection.testService;
  if (testService === undefined) throw new Error("the time-skipping environment has no test service");
  await testService.lockTimeSkipping({});
  const started = Date.now();
  try {
    await expect(expectTimeSkips(environment)).rejects.toThrow("the time skipping broke");
    expect(Date.now() - started).toBeLessThan(10_000);
  } finally {
    await testService.unlockTimeSkipping({});
  }
  await expectTimeSkips(environment);
}, 30_000);
