import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { testReviewWorkflowId } from "~/domain/test-review/test-review.js";
import { retroWorkflow } from "~/workflows/retro.workflow.js";

let environment: TestWorkflowEnvironment;

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createTimeSkipping();
});

afterAll(async () => {
  await environment.teardown();
});

// docs/specs/retro-agent.md. The cost cap is the one bound on what a retro spends, so the session
// after the one that reached it must not start, and one product's fault must not end the retro.
describe("retroWorkflow (docs/specs/retro-agent.md)", () => {
  it("stops before the next product once the cap is spent, and goes on after a failed session", async () => {
    const taskQueue = `retro-${randomUUID()}`;
    const sessions: string[] = [];
    const skipped: Array<{ productId: string; status: string }> = [];
    let finished: string | null = null;
    let claimed: string[] = [];
    const ended: { reviewId: string; status: string; reason: string | null }[] = [];
    // A workflow of the first review runs already, as after a retry. It ends no other start.
    await environment.client.workflow.start(retroWorkflow, { taskQueue: "no-worker", workflowId: testReviewWorkflowId("taken"), args: [{ tenantId: "tenant-1", trigger: "manual" }] });
    const worker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue,
      workflowsPath: new URL("../../src/workflows/retro.workflow.ts", import.meta.url).pathname,
      interceptors: { workflowModules: [new URL("./support/refuse-child-start.ts", import.meta.url).pathname] },
      activities: {
        prepareRetro: () => Promise.resolve({ kind: "run", retroId: "retro-1", productIds: ["broken", "first", "second"], costCapUsd: 1 }),
        runRetroSession: (input: { productId: string }) => {
          sessions.push(input.productId);
          if (input.productId === "broken") return Promise.reject(new Error("the sandbox did not start"));
          return Promise.resolve({ costUsd: 1.5 });
        },
        skipRetroSession: (input: { productId: string; status?: string }) => {
          skipped.push({ productId: input.productId, status: input.status ?? "skipped" });
          return Promise.resolve();
        },
        claimTestReviews: (input: { productIds: string[] }) => {
          claimed = input.productIds;
          return Promise.resolve(["taken", "refused", "free"]);
        },
        finishTestReview: (input: { reviewId: string; status: string; reason: string | null }) => {
          ended.push(input);
          return Promise.resolve();
        },
        finishRetro: (input: { status: string }) => {
          finished = input.status;
          return Promise.resolve();
        },
      },
    });

    await worker.runUntil(() =>
      environment.client.workflow.execute(retroWorkflow, { taskQueue, workflowId: `retro-${randomUUID()}`, args: [{ tenantId: "tenant-1", trigger: "manual" }] }),
    );

    expect(sessions).toEqual(["broken", "first"]);
    expect(skipped).toEqual([
      { productId: "broken", status: "failed" },
      { productId: "second", status: "skipped" },
    ]);
    // docs/specs/test-review.md. The cost cap bounds the sessions, not the search for slow repositories.
    expect(claimed).toEqual(["broken", "first", "second"]);
    expect(finished).toBe("succeeded");
    expect((await environment.client.workflow.getHandle(testReviewWorkflowId("free")).describe()).type).toBe("testReviewWorkflow");
    // An open review with no workflow would block its repository, so the retro ends the one that did not start.
    expect(ended).toEqual([{ reviewId: "refused", status: "failed", reason: "The review did not start: the namespace is not found" }]);
  });
});
