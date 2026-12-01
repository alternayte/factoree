import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { createWorkflowHarness } from "./support/harness.js";

let environment: TestWorkflowEnvironment;

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createLocal();
}, 120_000);

afterAll(async () => {
  await environment?.teardown();
});

/**
 * docs/specs/cost-limits.md. Before each agent session the run reads its spend and the cap of its
 * product. At the cap, and when a runner's own spend limit stops a session, the Run ends
 * COST_CAP_REACHED, spends no repair and offers its last patch as a draft.
 */
describe("the cost cap of a run", () => {
  const harness = createWorkflowHarness(() => environment);
  const failureOf = (runId: string) => harness.completions.filter((entry) => entry.runId === runId).at(-1);

  it("checks the spend before every agent session and runs as before with no cap", async () => {
    const result = await harness.runWorker(async () => (await harness.start("cost-none")).result());

    expect(result.status).toBe("READY_FOR_HUMAN");
    // The refiner, the implementer, the validator and the reviewer each start after one check.
    expect(harness.readRunCostCalls.filter((runId) => runId === "run-cost-none")).toHaveLength(4);
    expect(harness.describeCostCapCalls.filter((call) => call.runId === "run-cost-none")).toEqual([]);
  });

  it("starts no Implementer session once the spend reaches the cap, and ends COST_CAP_REACHED", async () => {
    // The refiner's check passes, and the refiner spent the cap.
    harness.runCosts.set("run-cost-before", (calls) => ({ capUsd: 0.5, spentUsd: calls === 1 ? 0 : 0.52 }));

    const result = await harness.runWorker(async () => (await harness.start("cost-before")).result());

    expect(result.status).toBe("FAILED");
    expect(failureOf("run-cost-before")).toMatchObject({ failureReason: "COST_CAP_REACHED" });
    expect(harness.implementCalls.filter((call) => call.runId === "run-cost-before")).toEqual([]);
    expect(harness.describeCostCapCalls.filter((call) => call.runId === "run-cost-before")).toEqual([
      { tenantId: expect.any(String) as string, runId: "run-cost-before", stage: "IMPLEMENTING", role: "implementer", attempt: 1, inSession: false },
    ]);
    expect(harness.postedErrors.at(-1)).toContain("The run spent its cost cap in the IMPLEMENTING stage");
  });

  it("ends COST_CAP_REACHED with no repair when the runner's spend limit stops the Implementer", async () => {
    harness.runCosts.set("run-cost-in-session", () => ({ capUsd: 0.5, spentUsd: 0.1 }));
    harness.implementCostCaps.add("run-cost-in-session");

    const result = await harness.runWorker(async () => (await harness.start("cost-in-session")).result());

    expect(result.status).toBe("FAILED");
    expect(failureOf("run-cost-in-session")).toMatchObject({ failureReason: "COST_CAP_REACHED" });
    expect(harness.implementCalls.filter((call) => call.runId === "run-cost-in-session")).toHaveLength(1);
    expect(harness.statusesOf("run-cost-in-session")).not.toContain("REPAIRING");
    expect(harness.describeCostCapCalls.filter((call) => call.runId === "run-cost-in-session").map((call) => call.inSession)).toEqual([true]);
  });
});
