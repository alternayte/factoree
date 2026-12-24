import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApplicationFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { benchmarkWorkflow, stopBenchmarkSignal } from "~/workflows/benchmark.workflow.js";

let environment: TestWorkflowEnvironment;

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createTimeSkipping();
});

afterAll(async () => {
  await environment.teardown();
});

/** A benchmark whose store holds the given trials. Each trial ends in its `open` step unless a test says otherwise. */
const base = (trials: string[]) => {
  const open = [...trials];
  const trialOf = new Map<string, string>();
  const log: string[] = [];
  const ends: Array<{ status: string; reason: string | null }> = [];
  let live = 0;
  const peak = { live: 0 };
  return {
    open,
    log,
    ends,
    peak,
    trialOf,
    activities: {
      readBenchmark: (): Promise<object> => Promise.resolve({ tenantId: "t1", pastRuns: [] }),
      checkPastRun: ({ runId }: { runId: string }): Promise<object> => Promise.resolve({ runId, qualifies: true, messagesRecorded: true }),
      refusePastRun: ({ pastRunId, reason }: { pastRunId: string; reason: string }) => Promise.resolve(void log.push(`refused ${pastRunId}: ${reason}`)),
      startBenchmarkTrial: ({ runId }: { runId: string }): Promise<object> => {
        const next = open.shift();
        if (next === undefined) return Promise.resolve({ kind: "none" });
        trialOf.set(runId, next);
        live += 1;
        peak.live = Math.max(peak.live, live);
        return Promise.resolve({ kind: "started" });
      },
      openBenchmarkTrial: (): Promise<object> => Promise.resolve({ kind: "refused", tenantId: "t1", reason: "the ticket changed" }),
      completeRun: () => Promise.resolve(),
      finishBenchmarkTrial: ({ runId, fault }: { runId: string; fault: string | null }): Promise<void> => {
        live -= 1;
        log.push(`${trialOf.get(runId)!}${fault === null ? "" : " fault"}`);
        return Promise.resolve();
      },
      finishBenchmark: ({ status, reason }: { status: string; reason: string | null }) => Promise.resolve(void ends.push({ status, reason })),
    },
  };
};

const benchmark = async (activities: object, during?: (workflowId: string) => Promise<void>): Promise<void> => {
  const taskQueue = `benchmark-${randomUUID()}`;
  const worker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue,
    workflowsPath: new URL("../../src/workflows/benchmark.workflow.ts", import.meta.url).pathname,
    activities,
  });
  await worker.runUntil(async () => {
    const handle = await environment.client.workflow.start(benchmarkWorkflow, { taskQueue, workflowId: taskQueue, args: [{ benchmarkId: "b1" }] });
    await during?.(taskQueue);
    await handle.result();
  });
};

describe("benchmarkWorkflow (docs/specs/benchmark.md)", () => {
  it("runs every trial with at most 3 at once, and starts one again after a run took its sandbox", async () => {
    const { activities, open, log, ends, peak, trialOf } = base(["a", "b", "c", "d", "e"]);
    let taken = false;
    await benchmark({
      ...activities,
      finishBenchmarkTrial: async (input: { runId: string; fault: string | null }) => {
        await activities.finishBenchmarkTrial(input);
        // The last trial that ends loses its sandbox once, when no other trial is left to wake the loop.
        if (trialOf.get(input.runId) === "e" && !taken) {
          taken = true;
          open.push("e");
        }
      },
    });
    expect(log.toSorted()).toEqual(["a", "b", "c", "d", "e", "e"]);
    expect(peak.live).toBeLessThanOrEqual(3);
    expect(ends).toEqual([{ status: "finished", reason: null }]);
  });

  it("drops a past run that no longer qualifies before the first trial, one it cannot read included", async () => {
    const { activities, log } = base(["a"]);
    await benchmark({
      ...activities,
      readBenchmark: () => Promise.resolve({ tenantId: "t1", pastRuns: [{ id: "p1", runId: "r1" }, { id: "p2", runId: "r2" }, { id: "p3", runId: "r3" }] }),
      checkPastRun: ({ runId }: { runId: string }) =>
        runId === "r1" ? Promise.resolve({ runId, qualifies: false, reason: "The ticket changed." }) : runId === "r2" ? Promise.reject(ApplicationFailure.nonRetryable("Linear is down")) : activities.checkPastRun({ runId }),
    });
    expect(log.slice(0, 2).toSorted()).toEqual(["refused p1: The ticket changed.", expect.stringMatching(/^refused p2: .*Linear is down/)]);
    expect(log.slice(2)).toEqual(["a"]);
  });

  it("waits for room, and ends with the reason of the store when the cap is reached", async () => {
    const { activities, ends } = base(["a"]);
    let calls = 0;
    await benchmark({
      ...activities,
      startBenchmarkTrial: (input: { runId: string }) => {
        calls += 1;
        return calls <= 2 ? Promise.resolve({ kind: "wait" }) : calls === 3 ? activities.startBenchmarkTrial(input) : Promise.resolve({ kind: "end", reason: "The cap." });
      },
    });
    expect(calls).toBe(4);
    expect(ends).toEqual([{ status: "finished", reason: "The cap." }]);
  });

  it("ends as failed when the result of a trial cannot be stored, and waits for no trial that never ends", async () => {
    const { activities, ends } = base(["a"]);
    await benchmark({
      ...activities,
      finishBenchmarkTrial: () => Promise.reject(ApplicationFailure.nonRetryable("the database is gone")),
      startBenchmarkTrial: async (input: { runId: string }) => {
        const next = (await activities.startBenchmarkTrial(input)) as { kind: string };
        return next.kind === "started" ? next : { kind: "wait" };
      },
    });
    expect(ends).toEqual([{ status: "failed", reason: expect.stringContaining("could not store the result of a trial") as string }]);
  });

  it("stops while it waits for room, and one trial that breaks stops no other", async () => {
    const { activities, log, ends } = base(["a", "b"]);
    let waited = false;
    await benchmark(
      {
        ...activities,
        openBenchmarkTrial: () => (log.length === 0 ? Promise.reject(ApplicationFailure.nonRetryable("broken")) : activities.openBenchmarkTrial()),
        startBenchmarkTrial: async (input: { runId: string }) => {
          const next = (await activities.startBenchmarkTrial(input)) as { kind: string };
          if (next.kind === "started") return next;
          waited = true;
          return { kind: "wait" };
        },
      },
      async (workflowId) => {
        while (!waited) await new Promise((resolve) => setTimeout(resolve, 20));
        await environment.client.workflow.getHandle(workflowId).signal(stopBenchmarkSignal);
      },
    );
    expect(log).toHaveLength(2);
    expect(log.some((line) => line.endsWith(" fault"))).toBe(true);
    expect(ends).toEqual([{ status: "stopped", reason: null }]);
  });
});
