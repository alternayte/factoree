import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { errorInvestigationWorkflowId } from "~/domain/error-watch/error-watch.js";
import { SandboxSlotUnavailableError } from "~/domain/runs/sandbox-slot-error.js";
import { errorInvestigationWorkflow, errorWatchWorkflow } from "~/workflows/error-watch.workflow.js";

let environment: TestWorkflowEnvironment;

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createTimeSkipping();
});

afterAll(async () => {
  await environment.teardown();
});

interface Finished {
  investigationId: string;
  status: string;
  outcome: string;
  reason: string | null;
}

/** Activities that claim each named investigation once and record what the workflow did. */
const activities = (ids: string[]) => {
  const finished: Finished[] = [];
  const issues: string[] = [];
  const waiting = [...ids];
  return {
    finished,
    issues,
    base: {
      claimErrorInvestigation: () => Promise.resolve(waiting.length === 0 ? null : { investigationId: waiting.shift()! }),
      prepareErrorInvestigation: (): Promise<unknown> => Promise.resolve(null),
      investigateError: (): Promise<unknown> => Promise.resolve({ kind: "cause", reproduction: false }),
      reproduceError: (): Promise<string> => Promise.resolve("reproduced"),
      createErrorIssue: ({ investigationId }: { investigationId: string }): Promise<void> => {
        issues.push(investigationId);
        return Promise.resolve();
      },
      finishErrorInvestigation: (end: Finished): Promise<void> => {
        finished.push(end);
        return Promise.resolve();
      },
    },
  };
};

const withWorker = async (implementation: object, work: (taskQueue: string) => Promise<unknown>): Promise<void> => {
  const taskQueue = `error-watch-${randomUUID()}`;
  const worker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue,
    workflowsPath: new URL("../../src/workflows/error-watch.workflow.ts", import.meta.url).pathname,
    activities: implementation,
  });
  await worker.runUntil(() => work(taskQueue));
};

const investigateAll = (implementation: object): Promise<void> =>
  withWorker(implementation, (taskQueue) => environment.client.workflow.execute(errorInvestigationWorkflow, { taskQueue, workflowId: taskQueue, args: [{ productId: "p1" }] }));

describe("errorInvestigationWorkflow (docs/specs/error-watch.md)", () => {
  it("waits for a slot, and goes on with the next error after one that failed", async () => {
    const { base, finished, issues } = activities(["broken", "good"]);
    let full = 2;
    await investigateAll({
      ...base,
      investigateError: ({ investigationId }: { investigationId: string }) => {
        if (investigationId === "broken") return Promise.reject(new Error("the sandbox died"));
        return full-- > 0 ? Promise.reject(new SandboxSlotUnavailableError("a run waits")) : Promise.resolve({ kind: "cause", reproduction: false });
      },
    });
    expect(finished.map(({ investigationId, status, outcome }) => [investigationId, status, outcome])).toEqual([
      ["broken", "failed", "inconclusive"],
      ["good", "finished", "cause"],
    ]);
    expect(finished[0]!.reason).toContain("the sandbox died");
    expect(issues).toEqual(["good"]);
  });

  it("creates no issue for an error that the default branch fixes, or for an inconclusive one", async () => {
    const { base, finished, issues } = activities(["fixed", "unclear"]);
    const steps = ["again", "again", "fixed_on_default_branch"];
    await investigateAll({
      ...base,
      investigateError: ({ investigationId }: { investigationId: string }) =>
        Promise.resolve(investigationId === "fixed" ? { kind: "cause", reproduction: true } : { kind: "ended", reason: "no code at fault" }),
      reproduceError: () => Promise.resolve(steps.shift()!),
    });
    expect(finished.map((end) => end.outcome)).toEqual(["fixed_on_default_branch", "inconclusive"]);
    expect(steps).toEqual([]);
    expect(issues).toEqual([]);
  });

  it("creates the issue of a cause whose reproduction could not run", async () => {
    const { base, finished, issues } = activities(["a"]);
    await investigateAll({
      ...base,
      investigateError: () => Promise.resolve({ kind: "cause", reproduction: true }),
      reproduceError: () => Promise.reject(new Error("no image")),
    });
    expect(issues).toEqual(["a"]);
    expect(finished[0]).toMatchObject({ outcome: "cause", reason: expect.stringContaining("no image") as string });
  });

  it("ends an investigation that gets no sandbox in 4 hours", async () => {
    const { base, finished, issues } = activities(["a"]);
    await investigateAll({ ...base, investigateError: () => Promise.reject(new SandboxSlotUnavailableError("full")) });
    expect(finished).toMatchObject([{ status: "failed", reason: "The investigation ended after 4 hours." }]);
    expect(issues).toEqual([]);
  });
});

describe("errorWatchWorkflow", () => {
  it("does its other steps when a tool does not answer, and starts the investigations", async () => {
    const { base, finished } = activities(["a"]);
    const steps: string[] = [];
    const step = (name: string) => () => {
      steps.push(name);
      return Promise.resolve();
    };
    const productId = randomUUID();
    await withWorker(
      { ...base, syncErrorIssues: step("sync"), readErrorSources: () => Promise.reject(new Error("503")), matchErrorRepositories: step("match"), measureErrorFixes: step("measure") },
      async (taskQueue) => {
        await environment.client.workflow.execute(errorWatchWorkflow, { taskQueue, workflowId: taskQueue, args: [{ productId }] });
        await environment.client.workflow.getHandle(errorInvestigationWorkflowId(productId)).result();
      },
    );
    expect(steps).toEqual(["sync", "match", "measure"]);
    expect(finished).toHaveLength(1);
  });
});
