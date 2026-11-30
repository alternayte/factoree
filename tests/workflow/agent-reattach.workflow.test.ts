import { readFile } from "node:fs/promises";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { createAgentActivities, type ImplementActivityInput } from "~/activities/agent.activities.js";
import { runAgentActivity, sessionDeadlineOf } from "~/activities/agent-session-steps.js";
import type { ReviewActivityInput } from "~/activities/review.activities.js";
import type { UserValidateActivityInput } from "~/activities/validation.activities.js";
import { OpenCodeRunner } from "~/adapters/runners/opencode/opencode-runner.js";
import { AgentRunnerRegistry } from "~/domain/runs/agent-runner.js";
import { buildActionPolicy } from "~/domain/policy/action-policy.js";
import type { AgentExecutionRecord, RecordAgentExecutionInput } from "~/domain/runs/agent-execution.js";
import type { AgentSessionRole } from "~/domain/runs/agent-session.js";
import { createLogger } from "~/telemetry/logger.js";
import { Redactor } from "~/telemetry/redaction.js";
import { FakeSandbox } from "../support/fake-sandbox.js";
import { FakeEvidenceStore } from "../support/fake-evidence-store.js";
import { MemoryAgentSessionStore } from "../support/memory-agent-session-store.js";
import { MemoryRunEventStore } from "../support/memory-run-event-store.js";
import { MemorySecretStore } from "../support/memory-secret-store.js";
import { recordAgentSession } from "~/activities/agent-session-recording.js";
import { stopSignal } from "~/workflows/agent-run.workflow.js";
import { createWorkflowHarness, waitFor } from "./support/harness.js";

/**
 * docs/specs/agent-reattach.md, "How I know it works". The agent processes live in one fake sandbox
 * that every worker of a test shares, outside any worker, as a Kiln or E2B process lives outside
 * Factoree. Each worker runs the real step layer and the real opencode runner over that sandbox, and
 * a worker shutdown is the SIGTERM path: the worker cancels its activities with WORKER_SHUTDOWN after
 * its grace time.
 */
let environment: TestWorkflowEnvironment;

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createLocal();
}, 120_000);

/** The workers a test started and has not stopped. A failed test stops them, so the next can start its own. */
const liveWorkers = new Set<() => Promise<void>>();

afterEach(async () => {
  for (const stop of [...liveWorkers]) await stop();
});

afterAll(async () => {
  await environment?.teardown();
});

const SESSION_OUTPUT = (id: string): string => `{"type":"session.start","session":{"id":"${id}"}}\n`;
const DONE_OUTPUT = '{"type":"text","part":{"text":"done"}}\n';

/** The role of an agent process, by the directory it works from. */
const roleOf = (cwd: string | undefined): AgentSessionRole | null =>
  cwd === "/workspace/primary" ? "implementer" : cwd === "/workspace/validation" ? "validator" : cwd === "/workspace/review" ? "reviewer" : null;

const bundle = (): Promise<string> => readFile(inject("agentRunWorkflowBundlePath"), "utf8");

describe("agent reattach across worker restarts", () => {
  const harness = createWorkflowHarness(() => environment);

  /**
   * One test's world: the shared sandbox, the session rows and run events, and the agent
   * activities every worker of the test registers. `held` names the role whose process stays
   * running until the test ends it; every other agent process finishes at once.
   */
  const world = (held: AgentSessionRole, options: { silenceLimitMs?: number; choosesProcessIds?: boolean } = {}) => {
    const sandbox = new FakeSandbox({
      enforcesNetworkPolicy: true,
      supportsCheckpoints: false,
      supportsExposedServices: true,
      supportsCustomImage: true,
      supportsDocker: false,
      bindsCredentials: true,
      processesOutliveWorker: true,
      ...(options.choosesProcessIds === true ? { choosesProcessIds: true } : {}),
    });
    const agentProcesses: Array<{ id: string; role: AgentSessionRole }> = [];
    const started = sandbox.startProcess.bind(sandbox);
    sandbox.startProcess = async (ref, command) => {
      const process = await started(ref, command);
      const role = roleOf(command.cwd);
      if (role === null) return process;
      agentProcesses.push({ id: process.id, role });
      const sessionId = `ses-${process.id}`;
      if (role === held) sandbox.updateProcess(process.id, { stdout: SESSION_OUTPUT(sessionId) });
      else sandbox.finishProcess(process.id, { stdout: SESSION_OUTPUT(sessionId) + DONE_OUTPUT });
      return process;
    };
    const redactor = new Redactor();
    const logger = createLogger({ level: "error", redactor, sink: () => undefined });
    const sessions = new MemoryAgentSessionStore();
    const events = new MemoryRunEventStore();
    const recorder = { store: events, redactor, logger };
    const runner = new OpenCodeRunner({ redactor, pollIntervalMs: 20, ...(options.silenceLimitMs === undefined ? {} : { silenceLimitMs: options.silenceLimitMs, cpuSampleWindowMs: 50 }) });
    const agent = createAgentActivities({
      runners: new AgentRunnerRegistry([runner]),
      sandbox,
      sessions,
      executions: {
        record: (entry: RecordAgentExecutionInput): Promise<AgentExecutionRecord> => Promise.resolve({ ...entry, id: "execution", createdAt: new Date() }),
        listForRun: () => Promise.resolve([]),
      },
      secrets: new MemorySecretStore(),
      redactor,
      logger,
      evidence: new FakeEvidenceStore(),
      events: recorder,
    });

    /** A validator or reviewer session through the real step layer, then the harness verdict. */
    const checkSession = async <T>(
      role: "validator" | "reviewer",
      input: { runId: string; tenantId: string; attempt: number; runnerName: string; spriteId: string; adapter: string; workspacePath: string; primaryPath: string; timeoutMs: number; deadline?: number },
      verdict: () => Promise<T>,
    ): Promise<T> => {
      const ref = { id: input.spriteId, adapter: input.adapter, workspacePath: input.workspacePath };
      return await runAgentActivity(
        { sessions, sandbox, logger, events: recorder },
        { tenantId: input.tenantId, runId: input.runId, role, attempt: input.attempt, runner: input.runnerName, stage: role === "validator" ? "USER_VALIDATING" : "REVIEWING", label: role, ref },
        async (steps) => {
          const key = `run:${input.runId}:${role}:${String(input.attempt)}`;
          const result = await steps.step("pass", { key, continues: null }, (control) =>
            runner.run({
              ...control,
              runId: input.runId,
              tenantId: input.tenantId,
              role,
              sandbox,
              ref,
              workingDirectory: role === "validator" ? "/workspace/validation" : "/workspace/review",
              repositoryPath: input.primaryPath,
              prompt: `the ${role} prompt`,
              promptVersion: `${role}/1`,
              environment: {},
              actionPolicy: buildActionPolicy({ role }),
              deadline: sessionDeadlineOf(input),
            }),
          );
          await recordAgentSession(
            { sessions, logger, events: recorder },
            { tenantId: input.tenantId, productId: "product-1", runId: input.runId, role, attempt: input.attempt, runner: input.runnerName, idempotencyKey: key },
            [result],
          );
          return await verdict();
        },
      );
    };

    const activities = {
      ...harness.activities,
      // The harness preparation names no skills; the real activity reads the field.
      implement: (input: ImplementActivityInput) => agent.implement({ ...input, skills: input.skills ?? [] }),
      cancelAgentProcess: (input: Parameters<typeof agent.cancelAgentProcess>[0]) => agent.cancelAgentProcess(input),
      findRunningAgentProcess: (input: Parameters<typeof agent.findRunningAgentProcess>[0]) => agent.findRunningAgentProcess(input),
      userValidate: (input: UserValidateActivityInput) => checkSession("validator", input, () => harness.activities.userValidate(input)),
      review: (input: ReviewActivityInput) => checkSession("reviewer", input, () => harness.activities.review(input)),
    };

    /** A worker that a test stops: its shutdown cancels the agent activity after a short grace time. */
    const worker = async (): Promise<{ stop: () => Promise<void> }> => {
      const created = await Worker.create({
        connection: environment.nativeConnection,
        taskQueue: "test",
        workflowBundle: { code: await bundle() },
        activities,
        shutdownGraceTime: "100 milliseconds",
        maxHeartbeatThrottleInterval: "1 second",
      });
      const running = created.run();
      let stopped = false;
      const stop = async (): Promise<void> => {
        if (stopped) return;
        stopped = true;
        liveWorkers.delete(stop);
        created.shutdown();
        await running.catch(() => undefined);
      };
      liveWorkers.add(stop);
      return { stop };
    };

    const heldProcess = () => agentProcesses.find((entry) => entry.role === held);
    const reattached = (runId: string) => events.events.filter((event) => event.kind === "agent_reattached" && event.subject.runId === runId);
    return { sandbox, sessions, events, agentProcesses, worker, heldProcess, reattached };
  };

  /** Starts a run on worker A, stops A while the held role's process runs, and starts worker B. */
  const restartDuring = async (scene: ReturnType<typeof world>, sessionId: string) => {
    const first = await scene.worker();
    const handle = await harness.start(sessionId);
    await waitFor(() => scene.heldProcess() !== undefined, "the held agent process");
    await first.stop();
    const second = await scene.worker();
    await waitFor(() => scene.reattached(`run-${sessionId}`).length > 0, "the reattach on worker B");
    return { handle, second };
  };

  for (const role of ["implementer", "validator", "reviewer"] as const) {
    it(`reaches the same end with one agent process when the worker stops during the ${role}`, async () => {
      const scene = world(role);
      const sessionId = `reattach-${role}`;
      const runId = `run-${sessionId}`;
      const { handle, second } = await restartDuring(scene, sessionId);
      const process = scene.heldProcess()!;
      scene.sandbox.finishProcess(process.id, { stdout: SESSION_OUTPUT(`ses-${process.id}`) + DONE_OUTPUT });
      const result = await handle.result();
      await second.stop();

      expect(result.status).toBe("READY_FOR_HUMAN");
      // One agent process of the role, and none cancelled: worker B waited on the one worker A started.
      expect(scene.agentProcesses.filter((entry) => entry.role === role)).toHaveLength(1);
      expect(scene.sandbox.calls).not.toContain("cancelProcess");
      expect(harness.publishCalls.filter((entry) => entry.runId === runId)).toHaveLength(1);
      expect(harness.proofPackCalls.filter((entry) => entry.runId === runId)).toHaveLength(1);
      expect(scene.reattached(runId).map((event) => event.detail)).toEqual([{ what: `${role} session`, processId: process.id, activityAttempt: 2 }]);
      const rows = scene.sessions.rows.filter((row) => row.runId === runId && row.role === role);
      expect(rows.map((row) => [row.outcome, row.processId])).toEqual([["finished", process.id]]);
    }, 120_000);
  }

  it("reattaches on a provider that takes a chosen id, by the id the row named before the start", async () => {
    const scene = world("implementer", { choosesProcessIds: true });
    const { handle, second } = await restartDuring(scene, "reattach-chosen-id");
    const process = scene.heldProcess()!;
    expect(process.id).toMatch(/^proc-/);
    scene.sandbox.finishProcess(process.id, { stdout: SESSION_OUTPUT("ses-chosen") + DONE_OUTPUT });
    const result = await handle.result();
    await second.stop();
    expect(result.status).toBe("READY_FOR_HUMAN");
    expect(scene.agentProcesses.filter((entry) => entry.role === "implementer")).toHaveLength(1);
  }, 120_000);

  it("ends the process worker A started when a stop reaches worker B", async () => {
    const scene = world("implementer");
    const { handle, second } = await restartDuring(scene, "reattach-stop");
    const process = scene.heldProcess()!;
    await handle.signal(stopSignal);
    const result = await handle.result();
    await second.stop();

    expect(result.status).toBe("CANCELLED");
    expect(scene.sandbox.processState(process.id)).toMatchObject({ running: false, exitCode: 143 });
    expect(scene.agentProcesses.filter((entry) => entry.role === "implementer")).toHaveLength(1);
  }, 120_000);

  it("resumes on worker B the CLI session worker A started, with the same session id, after a hang", async () => {
    const scene = world("implementer", { silenceLimitMs: 1_500 });
    const { handle, second } = await restartDuring(scene, "reattach-hang");
    const first = scene.heldProcess()!;
    // Worker B reads the hang of A's process, and the workflow resumes its CLI session with "continue".
    await waitFor(() => scene.sandbox.started.some((command) => command.env?.FACTOREE_OPENCODE_SESSION !== undefined), "the resume after the hang");
    const resume = scene.sandbox.started.find((command) => command.env?.FACTOREE_OPENCODE_SESSION !== undefined)!;
    expect(resume.env?.FACTOREE_OPENCODE_SESSION).toBe(`ses-${first.id}`);
    const resumed = scene.agentProcesses.filter((entry) => entry.role === "implementer").at(-1)!;
    scene.sandbox.finishProcess(resumed.id, { stdout: DONE_OUTPUT });
    const result = await handle.result();
    await second.stop();
    expect(result.status).toBe("READY_FOR_HUMAN");
  }, 120_000);

  it("fails the run when the worker dies three times in one implementer, and leaves no agent process live", async () => {
    const scene = world("implementer");
    const sessionId = "reattach-thrice";
    const runId = `run-${sessionId}`;
    let worker = await scene.worker();
    const handle = await harness.start(sessionId);
    await waitFor(() => scene.heldProcess() !== undefined, "the held agent process");
    for (let attempt = 2; attempt <= 3; attempt += 1) {
      await worker.stop();
      worker = await scene.worker();
      await waitFor(() => scene.reattached(runId).length === attempt - 1, `the reattach of attempt ${String(attempt)}`);
    }
    await worker.stop();
    worker = await scene.worker();
    // The run ends FAILED with INTERNAL_ERROR, and the workflow fails with the activity failure (R-10).
    await expect(handle.result()).rejects.toThrow();
    await worker.stop();

    expect(harness.completions.filter((entry) => entry.runId === runId).map((entry) => [entry.status, entry.failureReason])).toEqual([["FAILED", "INTERNAL_ERROR"]]);
    const process = scene.heldProcess()!;
    expect(scene.agentProcesses.filter((entry) => entry.role === "implementer")).toHaveLength(1);
    expect(scene.sandbox.processState(process.id)).toMatchObject({ running: false, exitCode: 143 });
    expect(scene.sessions.rows.filter((row) => row.runId === runId).map((row) => row.outcome)).toEqual(["failed"]);
  }, 180_000);
});
