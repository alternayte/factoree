import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { qaIssuesWorkflowId, qaRecheckWorkflowId } from "~/domain/qa-sweep/qa-sweep.js";
import { SandboxSlotUnavailableError } from "~/domain/runs/sandbox-slot-error.js";
import { qaIssuesWorkflow, qaRecheckWorkflow, qaSweepWorkflow } from "~/workflows/qa-sweep.workflow.js";

let environment: TestWorkflowEnvironment;

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createTimeSkipping();
});

afterAll(async () => {
  await environment.teardown();
});

/** A sweep with the given explorer sessions. Every finding is proven and real unless a test says otherwise. */
const base = (sessions: string[]) => {
  const log: string[] = [];
  const finished: Array<{ status: string; reason: string | null }> = [];
  const waiting = [...sessions];
  return {
    log,
    finished,
    activities: {
      claimQaSweep: () => Promise.resolve({ sweepId: "s1" }),
      syncQaIssues: () => Promise.resolve(),
      prepareQaSweep: (): Promise<{ findingIds: string[] }> => Promise.resolve({ findingIds: [] }),
      nextQaWork: (): Promise<object> => Promise.resolve(waiting.length === 0 ? { kind: "none", reason: "The cap is used." } : { kind: "explore", sessionId: waiting.shift()! }),
      startQaSessionAgain: ({ sessionId }: { sessionId: string }): Promise<string | null> => Promise.resolve(`${sessionId}-again`),
      mapQaAreas: () => Promise.resolve("ended"),
      exploreQaArea: ({ sessionId }: { sessionId: string }): Promise<unknown> => Promise.resolve({ findingIds: [`f-${sessionId}`] }),
      replayQaFinding: ({ findingId }: { findingId: string }): Promise<string> => {
        log.push(`replay ${findingId}`);
        return Promise.resolve("refute");
      },
      failQaFinding: ({ findingId }: { findingId: string }) => Promise.resolve(void log.push(`failed ${findingId}`)),
      failQaSession: ({ sessionId }: { sessionId: string }) => Promise.resolve(void log.push(`lost ${sessionId}`)),
      claimQaRefuter: ({ findingId }: { findingId: string }): Promise<unknown> => Promise.resolve({ sessionId: `r-${findingId}` }),
      refuteQaFinding: () => Promise.resolve("ended"),
      createQaIssue: ({ findingId }: { findingId: string }): Promise<string> => {
        log.push(`issue ${findingId}`);
        return Promise.resolve("created");
      },
      waitingQaIssues: (): Promise<string[]> => Promise.resolve([]),
      finishQaSweep: (end: { status: string; reason: string | null }) => Promise.resolve(void finished.push(end)),
    },
  };
};

const withWorker = async (activities: object, work: (taskQueue: string) => Promise<unknown>): Promise<void> => {
  const taskQueue = `qa-sweep-${randomUUID()}`;
  const worker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue,
    workflowsPath: new URL("../../src/workflows/qa-sweep.workflow.ts", import.meta.url).pathname,
    activities,
  });
  await worker.runUntil(() => work(taskQueue));
};
const sweep = (activities: object): Promise<void> =>
  withWorker(activities, (taskQueue) => environment.client.workflow.execute(qaSweepWorkflow, { taskQueue, workflowId: taskQueue, args: [{ tenantId: "t1", productId: "p1", trigger: "manual" }] }));

describe("qaSweepWorkflow (docs/specs/qa-sweep.md)", () => {
  it("starts a session again when a run took its sandbox, and goes on after one that failed", async () => {
    const { activities, log, finished } = base(["a", "b"]);
    await sweep({
      ...activities,
      exploreQaArea: ({ sessionId }: { sessionId: string }) => (sessionId === "a" ? Promise.resolve("taken") : sessionId === "b" ? Promise.reject(new Error("the worker stopped")) : activities.exploreQaArea({ sessionId })),
    });
    expect(log.toSorted()).toEqual(["issue f-a-again", "lost b", "replay f-a-again"]);
    expect(finished).toMatchObject([{ status: "finished", reason: "The cap is used." }]);
  });

  it("settles the findings of an earlier sweep, and one that could not run stops no other", async () => {
    const { activities, log } = base([]);
    let full = 2;
    await sweep({
      ...activities,
      prepareQaSweep: () => Promise.resolve({ findingIds: ["broken", "good"] }),
      replayQaFinding: ({ findingId }: { findingId: string }) => {
        if (findingId === "broken") return Promise.reject(new Error("no image"));
        return full-- > 0 ? Promise.reject(new SandboxSlotUnavailableError("a run waits")) : activities.replayQaFinding({ findingId });
      },
    });
    expect(log.toSorted()).toEqual(["failed broken", "issue good", "replay good"]);
  });

  it("ends a sweep that gets no sandbox in 12 hours", async () => {
    const { activities, finished } = base(["a"]);
    await sweep({ ...activities, exploreQaArea: () => Promise.reject(new SandboxSlotUnavailableError("full")) });
    expect(finished).toMatchObject([{ status: "finished", reason: expect.stringContaining("12 hours") as string }]);
  });

  // docs/specs/qa-finding-recheck.md.
  it("repeats a finding on the moved branch before its issue, and gives its place back when it ends without one", async () => {
    const recheck = async (runs: Array<"again" | "issue" | "ended" | Error>, by?: string): Promise<{ log: string[]; ends: Array<string | null> }> => {
      const { activities } = base([]);
      const log: string[] = [];
      const ends: Array<string | null> = [];
      let open = true;
      await withWorker(
        {
          ...activities,
          waitingQaIssues: () => Promise.resolve(open ? ["f"] : []),
          createQaIssue: ({ checked, by: person }: { checked?: boolean; by?: string }) => {
            if (checked !== true) return Promise.resolve("recheck");
            log.push(`issue ${person ?? "Factoree"}`);
            open = false;
            return Promise.resolve("created");
          },
          recheckQaFinding: () => {
            const next = runs.shift()!;
            log.push(next instanceof Error ? "full" : next);
            if (next === "ended") open = false;
            return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
          },
          endQaRecheck: ({ reason }: { reason: string | null }) => Promise.resolve(void ends.push(reason)),
        },
        (taskQueue) =>
          by === undefined
            ? environment.client.workflow.execute(qaIssuesWorkflow, { taskQueue, workflowId: qaIssuesWorkflowId(taskQueue), args: [{ productId: "p1" }] })
            : environment.client.workflow.execute(qaRecheckWorkflow, { taskQueue, workflowId: qaRecheckWorkflowId(taskQueue), args: [{ findingId: "f", by }] }),
      );
      return { log, ends };
    };
    expect(await recheck(["again", new SandboxSlotUnavailableError("a run waits"), "again", "issue"])).toEqual({ log: ["again", "full", "again", "issue", "issue Factoree"], ends: [] });
    expect(await recheck(["again", "again", "ended"])).toEqual({ log: ["again", "again", "ended"], ends: [] });
    expect((await recheck(["issue"], "Ana")).log).toEqual(["issue", "issue Ana"]);
    // No sandbox for 12 hours ends the re-check of a person with its reason.
    const { ends } = await recheck(Array.from({ length: 2_000 }, () => new SandboxSlotUnavailableError("full")), "Ana");
    expect(ends[0]).toContain("12 hours");
  });

  it("creates the issues over the daily cap on the next day", async () => {
    const { activities } = base([]);
    const open = ["one", "two"];
    const created: Array<[string, string]> = [];
    let [day, used] = ["", 0];
    await withWorker(
      {
        ...activities,
        waitingQaIssues: () => Promise.resolve([...open]),
        createQaIssue: async ({ findingId }: { findingId: string }) => {
          const today = new Date(await environment.currentTimeMs()).toISOString().slice(0, 10);
          if (today !== day) [day, used] = [today, 0];
          if (used >= 1) return "waiting";
          used += 1;
          open.splice(open.indexOf(findingId), 1);
          created.push([findingId, today]);
          return "created";
        },
      },
      (taskQueue) => environment.client.workflow.execute(qaIssuesWorkflow, { taskQueue, workflowId: qaIssuesWorkflowId(taskQueue), args: [{ productId: "p1" }] }),
    );
    expect(created.map(([id]) => id)).toEqual(["one", "two"]);
    expect(created[0]![1]).not.toBe(created[1]![1]);
  });
});
