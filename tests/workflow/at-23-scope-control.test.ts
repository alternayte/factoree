import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { agentRunWorkflow } from "~/workflows/agent-run.workflow.js";
import { buildWorkflowId } from "~/temporal/workflow-id.js";
import { createWorkflowHarness } from "./support/harness.js";

let environment: TestWorkflowEnvironment;

const harness = createWorkflowHarness(() => environment);
const { statusCalls, reviewCalls, reviewReports, reviewDecisions, input, runWorker } = harness;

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

/**
 * AT-23, SDD section 64: "A style-only medium finding does not block." SDD section 41: a style
 * finding does not block at any severity, so this file proves the medium case and the blocker
 * case both. DI-8.6 owns the second case.
 */
describe("AT-23 — a style-only finding never blocks the Run", () => {
  it.each([
    { sessionId: "ses-at23-medium", severity: "medium" as const },
    { sessionId: "ses-at23-blocker", severity: "blocker" as const },
  ])("a $severity style finding does not enter REPAIRING", async ({ sessionId, severity }) => {
    const runId = `run-${sessionId}`;
    reviewReports.set(runId, () => ({
      text: JSON.stringify({
        version: 1,
        verdict: "fail",
        changeDescription: "The change adds the health endpoint.",
        findings: [
          {
            id: "RV-1",
            severity,
            category: "style",
            requirement: "VAL-API-001",
            evidence: "src/auth.ts:84",
            description: "Prefer const over let here.",
          },
        ],
      }),
      changedFiles: ["src/auth.ts"],
    }));

    await runWorker(async () => {
      // The Run ends by itself: a stop while sibling activities complete can race the time-skipping
      // test server into ACTIVITY_UNKNOWN, as in review.workflow.test.ts.
      expect((await (await startRun(sessionId)).result()).status).toBe("READY_FOR_HUMAN");
    });
    expect(reviewCalls.filter((call) => call.runId === runId)).toHaveLength(1);

    const repairs = statusCalls.filter((entry) => entry.runId === runId && entry.status === "REPAIRING");
    expect(repairs).toHaveLength(0);

    const decisions = reviewDecisions.get(runId) ?? [];
    expect(decisions).toHaveLength(1);
    expect(decisions[0]?.decisions).toHaveLength(1);
    expect(decisions[0]?.decisions[0]?.blocking).toBe(false);
    expect(decisions[0]?.decisions[0]?.reason).toContain("SDD section 41");
    // A medium finding never reaches the category check: its severity alone already does not
    // block. A blocker finding does reach the category check, and the style category is what
    // stops it there. DI-8.6 is this second case.
    if (severity === "blocker") {
      expect(decisions[0]?.decisions[0]?.reason).toContain("style");
    } else {
      expect(decisions[0]?.decisions[0]?.reason).toContain("medium");
    }
    expect(decisions[0]?.passed).toBe(true);
  });
});
