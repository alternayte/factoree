import { describe, expect, it } from "vitest";
import { createRecoveryActivities } from "~/activities/recovery.activities.js";
import type { AgentRunWorkflowInput } from "~/workflows/agent-run.workflow.js";
import { createRunActivities } from "~/activities/run.activities.js";
import type { RunRecord, RunRepository, RunStatusPatch } from "~/domain/runs/run-repository.js";
import type { RunStatus } from "~/domain/runs/run-status.js";
import { metrics } from "~/telemetry/metrics.js";
import { Redactor } from "~/telemetry/redaction.js";
import { createLogger } from "~/telemetry/logger.js";

const record = (status: RunStatus, repairCount: number): RunRecord => ({
  id: "run-1",
  tenantId: "tenant-1",
  productId: "product-1",
  linearIssueId: null,
  linearAgentSessionId: "session-1",
  temporalWorkflowId: "workflow-1",
  status,
  failureReason: null,
  failureCategory: null,
  autonomyLevel: "L2",
  decisions: [],
  implementerRunner: null,
  validatorRunner: null,
  reviewerRunner: null,
  spriteId: null,
  spriteAdapter: null,
  sandboxProviderId: null,
  spriteRetainUntil: null,
  contextContractVersion: null,
  validationContractVersion: null,
  organizationSkillsSha: null,
  proofPackSha256: null,
  proofPackPostedAt: null,
  proofPackDocument: null,
  repairCount,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  startedAt: null,
  completedAt: null,
  issueStateFromId: null,
  issueStateSetId: null,
});

/** Records every `updateStatus` call, so a test can read the patch the activity sent. */
const build = () => {
  const calls: Array<{ id: string; status: RunStatus; patch?: RunStatusPatch }> = [];
  const runs = {
    updateStatus: (id: string, status: RunStatus, patch?: RunStatusPatch) => {
      calls.push({ id, status, ...(patch === undefined ? {} : { patch }) });
      return Promise.resolve(record(status, patch?.repairCount ?? 0));
    },
    findById: () => Promise.resolve(null),
  } as unknown as RunRepository;
  const redactor = new Redactor();
  const agentSession = {
    acknowledge: () => Promise.resolve(),
    progress: () => Promise.resolve(),
    elicit: () => Promise.resolve(),
    respond: () => Promise.resolve(),
    fail: () => Promise.resolve(),
    addLink: () => Promise.resolve(),
  };
  const activities = createRunActivities({
    runs,
    slots: { claim: () => Promise.resolve({ granted: true }), giveBack: () => Promise.resolve() },
    logger: createLogger({ level: "error", redactor }),
    agentSession,
    redactor,
  });
  return { activities, calls };
};

/** The current value of `factoree_repairs_total` for the labels of the test Run and one reason. */
const repairCount = async (reason = "VERIFICATION"): Promise<number> => {
  const metric = await metrics.repairs.get();
  const sample = metric.values.find(
    (value) =>
      value.labels.tenant_id === "tenant-1" &&
      value.labels.product_id === "product-1" &&
      value.labels.reason === reason,
  );
  return sample?.value ?? 0;
};

/** docs/specs/unattended-runs.md. The error text of a failed run reaches Linear in two more places. */
describe("the texts of a recovery run", () => {
  const secret = "s3cr3t-value-of-the-product";
  const recoveryActivities = () =>
    createRecoveryActivities({
      redactor: new Redactor([secret]),
      logger: createLogger({ level: "error", redactor: new Redactor() }),
      recoveryRuns: { store: { plan: () => Promise.resolve({ kind: "planned", runId: "run-2", workflowId: "w-2" }) }, release: () => Promise.resolve(), stop: () => Promise.resolve() },
    });

  it("redacts the line that replaces the failure post, also where the line is cut", async () => {
    for (const padding of [0, 290]) {
      const plan = await recoveryActivities().planRecoveryRun({
        tenantId: "tenant-1",
        runId: "run-1",
        reason: "INTERNAL_ERROR",
        message: `${"x".repeat(padding)} Cause: ${secret} was refused`,
        startInput: { workspaceId: "workspace-1", agentSessionId: "session-1" } as AgentRunWorkflowInput,
      });
      expect(plan?.line).toContain("Factoree starts one recovery run now.");
      expect(plan?.line).not.toContain("s3cr3t");
    }
  });

  it("redacts the held failure post when the run facts cannot be read", async () => {
    expect(await recoveryActivities().describeRunFailure({ tenantId: "tenant-1", runId: "run-1", message: `Cause: ${secret}` })).toBe("Cause: [REDACTED]");
  });
});

describe("setRunStatus", () => {
  it("passes the repair count of SDD section 53 into the status patch", async () => {
    const { activities, calls } = build();
    await activities.setRunStatus({ runId: "run-1", status: "REPAIRING", repairCount: 2 });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.status).toBe("REPAIRING");
    expect(calls[0]?.patch?.repairCount).toBe(2);
  });

  it("omits the repair count from the patch when the caller sent none", async () => {
    const { activities, calls } = build();
    await activities.setRunStatus({ runId: "run-1", status: "IMPLEMENTING" });
    expect(calls[0]?.patch).not.toHaveProperty("repairCount");
  });

  it("counts one repair of SDD section 62 when the Run enters REPAIRING", async () => {
    const { activities } = build();
    const before = await repairCount();
    await activities.setRunStatus({ runId: "run-1", status: "REPAIRING", repairCount: 1 });
    expect(await repairCount()).toBe(before + 1);
  });

  it("counts the repair against the stage the caller named", async () => {
    // SDD section 42 and section 62. Three stages can ask for a repair, so the metric must name
    // the stage that asked for this one.
    const { activities } = build();
    const before = await repairCount("REVIEW");
    await activities.setRunStatus({
      runId: "run-1",
      status: "REPAIRING",
      repairCount: 1,
      repairReason: "REVIEW",
    });
    expect(await repairCount("REVIEW")).toBe(before + 1);
  });

  it("counts the repair against verification when the caller named no stage", async () => {
    const { activities } = build();
    const before = await repairCount();
    await activities.setRunStatus({ runId: "run-1", status: "REPAIRING", repairCount: 1 });
    expect(await repairCount()).toBe(before + 1);
  });

  it("counts no repair for any other status", async () => {
    const { activities } = build();
    const before = await repairCount();
    await activities.setRunStatus({ runId: "run-1", status: "IMPLEMENTING" });
    await activities.setRunStatus({ runId: "run-1", status: "VERIFYING" });
    await activities.setRunStatus({ runId: "run-1", status: "PREPARING" });
    expect(await repairCount()).toBe(before);
  });
});

describe("completeRun", () => {
  it("derives the category from the reason and never reads it from the caller (SDD section 67)", async () => {
    const { activities, calls } = build();
    await activities.completeRun({
      tenantId: "tenant-1",
      runId: "run-1",
      status: "FAILED",
      failureReason: "PATCH_HASH_MISMATCH",
      completedAt: new Date().toISOString(),
    });
    // The activity input carries no category. The persisted patch must still carry one.
    expect(calls.find((call) => call.status === "FAILED")?.patch?.failureCategory).toBe(
      "PUBLICATION",
    );
  });
});
