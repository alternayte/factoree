import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { SandboxSlotUnavailableError } from "~/domain/runs/sandbox-slot-error.js";
import { testReviewWorkflow } from "~/workflows/test-review.workflow.js";

let environment: TestWorkflowEnvironment;

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createTimeSkipping();
});

afterAll(async () => {
  await environment.teardown();
});

const base = (finished: Array<{ status: string; reason: string | null }>) => ({
  prepareTestReview: () => Promise.resolve({ kind: "run", deadlineAt: new Date().toISOString(), hasReportCommand: true }),
  proposeTestReport: () => Promise.resolve(null),
  measureTests: (): Promise<unknown> => Promise.resolve("done"),
  proposeTestChanges: (): Promise<unknown> => Promise.resolve(null),
  pendingTestProposals: () => Promise.resolve([] as string[]),
  checkTestProposal: (): Promise<string> => Promise.resolve("done"),
  checkTestFaults: (): Promise<void> => Promise.resolve(),
  failTestProposal: (): Promise<void> => Promise.resolve(),
  finishTestReview: (input: { status: string; reason: string | null }) => {
    finished.push({ status: input.status, reason: input.reason });
    return Promise.resolve();
  },
});

const execute = async (activities: object): Promise<void> => {
  const taskQueue = `test-review-${randomUUID()}`;
  const worker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue,
    workflowsPath: new URL("../../src/workflows/test-review.workflow.ts", import.meta.url).pathname,
    activities,
  });
  await worker.runUntil(() => environment.client.workflow.execute(testReviewWorkflow, { taskQueue, workflowId: taskQueue, args: [{ reviewId: "review-1" }] }));
};

describe("testReviewWorkflow (docs/specs/test-review.md)", () => {
  it("waits for a slot, runs at most 3 fault checks at once, and goes on after a proposal that failed", async () => {
    const finished: Array<{ status: string; reason: string | null }> = [];
    const failed: string[] = [];
    const checked: string[] = [];
    let full = 2;
    let running = 0;
    let most = 0;
    await execute({
      ...base(finished),
      measureTests: () => (full-- > 0 ? Promise.reject(new SandboxSlotUnavailableError("a run waits")) : Promise.resolve("done")),
      pendingTestProposals: () => Promise.resolve(["broken", "a", "b", "c", "d"]),
      checkTestProposal: ({ proposalId }: { proposalId: string }) => (proposalId === "broken" ? Promise.reject(new Error("git failed")) : Promise.resolve("faults")),
      checkTestFaults: async ({ proposalId }: { proposalId: string }) => {
        running += 1;
        most = Math.max(most, running);
        await new Promise((resolve) => setTimeout(resolve, 300));
        running -= 1;
        checked.push(proposalId);
      },
      failTestProposal: ({ proposalId }: { proposalId: string }) => {
        failed.push(proposalId);
        return Promise.resolve();
      },
    });
    expect(failed).toEqual(["broken"]);
    expect(checked.sort()).toEqual(["a", "b", "c", "d"]);
    expect(most).toBe(3);
    expect(finished).toEqual([{ status: "succeeded", reason: null }]);
  });

  it("ends after 4 hours and still finishes, so its sandboxes go", async () => {
    const finished: Array<{ status: string; reason: string | null }> = [];
    await execute({ ...base(finished), measureTests: () => Promise.reject(new SandboxSlotUnavailableError("every slot is taken")) });
    expect(finished).toEqual([{ status: "succeeded", reason: expect.stringContaining("4 hours") as string }]);
  });

  it("starts a session that a run ended at most twice", async () => {
    const finished: Array<{ status: string; reason: string | null }> = [];
    let starts = 0;
    await execute({
      ...base(finished),
      proposeTestChanges: () => {
        starts += 1;
        return Promise.resolve("taken");
      },
    });
    expect(starts).toBe(2);
    expect(finished[0]?.status).toBe("failed");
  });
});
