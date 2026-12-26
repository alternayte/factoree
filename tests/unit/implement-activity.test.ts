import { describe, expect, it } from "vitest";
import { MockActivityEnvironment } from "@temporalio/testing";
import { ActivityCancellationDetails } from "@temporalio/common";
import { createAgentActivities } from "~/activities/agent.activities.js";
import type { ImplementActivityInput, ImplementActivityOutput } from "~/activities/agent.activities.js";
import { AgentRunnerRegistry, AgentWaitAbortedError } from "~/domain/runs/agent-runner.js";
import type { AgentExecutionRecord, RecordAgentExecutionInput } from "~/domain/runs/agent-execution.js";
import { Redactor } from "~/telemetry/redaction.js";
import { createLogger } from "~/telemetry/logger.js";
import { FakeSandbox } from "../support/fake-sandbox.js";
import { FakeRunner } from "../support/fake-runner.js";
import { MemorySecretStore } from "../support/memory-secret-store.js";
import { FakeEvidenceStore } from "../support/fake-evidence-store.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import { MemoryAgentSessionStore } from "../support/memory-agent-session-store.js";

const build = (runner: FakeRunner, secrets: SecretStore = new MemorySecretStore()) => {
  const sandbox = new FakeSandbox();
  const recorded: RecordAgentExecutionInput[] = [];
  const executions = {
    record: (recordInput: RecordAgentExecutionInput): Promise<AgentExecutionRecord> => {
      recorded.push(recordInput);
      return Promise.resolve({ ...recordInput, id: "exec-1", createdAt: new Date() });
    },
    listForRun: () => Promise.resolve([]),
  };
  const redactor = new Redactor();
  const evidence = new FakeEvidenceStore();
  const sessions = new MemoryAgentSessionStore();
  const activities = createAgentActivities({
    runners: new AgentRunnerRegistry([runner]),
    sandbox,
    sessions,
    executions,
    secrets,
    redactor,
    logger: createLogger({ level: "error", redactor, sink: () => undefined }),
    evidence,
  });
  return { activities, recorded, redactor, sandbox, evidence, sessions };
};

/** Polls until the predicate holds, and names itself when it gives up. */
const waitFor = async (predicate: () => boolean): Promise<void> => {
  const deadline = Date.now() + 5_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("the test waited five seconds for the condition");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

const input = {
  runId: "run-1",
  tenantId: "tenant-1",
  productId: "project-1",
  runnerName: "opencode",
  spriteId: "sprite-1",
  adapter: "fake",
  workspacePath: "/workspace",
  primaryPath: "/workspace/primary",
  referencePaths: [],
  goal: "Add the health endpoint.",
  contextContract: null,
  validationContract: "# Validation Contract\n\n### VAL-CMD-001\n\n- method: command\n",
  requiredContext: [],
  humanDecisions: [],
  repositoryInstructions: "Use the existing test idiom.",
  skills: [],
  repairFindings: [],
  stagingRead: false,
  timeoutMs: 60_000,
  attempt: 1,
};

describe("the implement activity", () => {
  it("cancels the live Implementer session when Temporal cancels the activity", async () => {
    const runner = new FakeRunner();
    const release = runner.holdRun();
    const { activities, recorded, sandbox } = build(runner);
    const environment = new MockActivityEnvironment();

    const running: Promise<ImplementActivityOutput> = environment.run(
      (activityInput: typeof input): Promise<ImplementActivityOutput> => activities.implement(activityInput),
      input,
    );
    // Wait until the runner holds a live session, then cancel the activity.
    while (runner.runs.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    environment.cancel();
    await new Promise((resolve) => setTimeout(resolve, 20));

    // docs/specs/agent-reattach.md. The activity cancels the process by the id it holds.
    expect(sandbox.calls.filter((call) => call === "cancelProcess")).toHaveLength(1);

    release();
    const result = await running;
    // The evidence of the cancelled run stays. The activity returns the result of the runner.
    expect(result.sessionId).toBe("ses_fake");
    expect(recorded).toHaveLength(1);
  });

  it("cancels the session that registers after the cancellation arrived", async () => {
    const runner = new FakeRunner();
    runner.delayStart(300);
    const release = runner.holdRun();
    const { activities } = build(runner);
    let stopSeen = false;
    const observe = runner.run.bind(runner);
    runner.run = async (runInput) => {
      const result = await observe(runInput);
      stopSeen = runInput.cancelled?.() ?? false;
      return result;
    };
    const environment = new MockActivityEnvironment();

    const running: Promise<ImplementActivityOutput> = environment.run(
      (activityInput: typeof input): Promise<ImplementActivityOutput> => activities.implement(activityInput),
      input,
    );
    // The cancellation arrives before the runner has a live process. The runner then hears the
    // stop through `cancelled` and ends the process itself as soon as it runs.
    await waitFor(() => runner.runs.length === 1);
    environment.cancel();
    release();
    const result = await running;
    expect(stopSeen).toBe(true);
    expect(result.cancelled).toBe(true);
    expect(result.cancelledSession).toBe(true);
  });

  it("cancels the session when the activity starts on an already cancelled context", async () => {
    const runner = new FakeRunner();
    runner.delayStart(100);
    const release = runner.holdRun();
    const { activities } = build(runner);
    const environment = new MockActivityEnvironment();
    // The signal is already aborted before the activity begins.
    environment.cancel();

    const running: Promise<ImplementActivityOutput> = environment.run(
      (activityInput: typeof input): Promise<ImplementActivityOutput> => activities.implement(activityInput),
      input,
    );
    release();
    const result = await running;
    expect(result.cancelled).toBe(true);
    expect(runner.runs[0]?.cancelled?.()).toBe(true);
  });

  it("leaves the process running and throws the retryable AgentReattach on a worker shutdown", async () => {
    // docs/specs/agent-reattach.md. Only a stop ends a session; the next attempt takes the process over.
    const runner = new FakeRunner();
    const release = runner.holdRun();
    const { activities, sandbox, sessions } = build(runner);
    runner.run = async (runInput) => {
      runner.runs.push(runInput);
      await runInput.onProcess?.({ processId: "process-fake", startedAt: Date.now(), marker: "m" });
      await new Promise<void>((resolve) => runInput.signal?.addEventListener("abort", () => resolve(), { once: true }));
      throw new AgentWaitAbortedError("process-fake");
    };
    const environment = new MockActivityEnvironment();
    const running = environment.run(
      (activityInput: typeof input): Promise<ImplementActivityOutput> => activities.implement(activityInput),
      input,
    );
    await waitFor(() => runner.runs.length === 1);
    environment.cancel("WORKER_SHUTDOWN", new ActivityCancellationDetails({ workerShutdown: true }));

    await expect(running).rejects.toMatchObject({ type: "AgentReattach", nonRetryable: false });
    release();
    expect(sandbox.calls).not.toContain("cancelProcess");
    expect(sessions.rows.map((row) => [row.outcome, row.processId])).toEqual([["running", "process-fake"]]);
  });

  it("records one AgentExecution row and returns the outcome of the runner", async () => {
    const runner = new FakeRunner("opencode", { completed: false, exitCode: 1 });
    const { activities, recorded } = build(runner);
    const environment = new MockActivityEnvironment();
    const result: ImplementActivityOutput = await environment.run(
      (activityInput: typeof input): Promise<ImplementActivityOutput> => activities.implement(activityInput),
      input,
    );
    expect(result.completed).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(recorded[0]?.idempotencyKey).toBe("run:run-1:implementer:1");
    expect(runner.cancelled).toHaveLength(0);
  });
});

describe("cancelAgentProcess", () => {
  it("cancels the process through the sandbox and ends its running session row", async () => {
    // docs/specs/agent-reattach.md. The cancel needs no worker that holds the session.
    const { activities, sandbox, sessions } = build(new FakeRunner());
    await sessions.start({ tenantId: "tenant-1", runId: "run-1", role: "implementer", attempt: 1, runner: "opencode", idempotencyKey: "k", processId: "process-9", sandboxId: "sprite-1", processStartedAt: new Date() });

    await activities.cancelAgentProcess({ sandboxRef: { id: "sprite-1", adapter: "fake", workspacePath: "/workspace" }, processId: "process-9", run: { tenantId: "tenant-1", runId: "run-1" } });

    expect(sandbox.calls).toContain("cancelProcess");
    expect(sessions.rows[0]?.outcome).toBe("failed");
    expect(await activities.findRunningAgentProcess({ tenantId: "tenant-1", runId: "run-1", role: "implementer", attempt: 1 })).toBeNull();
  });
});

describe("the implement activity and the Project secret store", () => {
  it("runs a Project that holds a real credential, redacts it, and never injects it", async () => {
    // SDD section 30: only an explicitly marked secret reaches the Implementer. SDD section 60:
    // every Project secret reaches the redactor, marked or not.
    const runner = new FakeRunner();
    const secrets = new MemorySecretStore({
      GITHUB_TOKEN: { value: "ghp_realcredentialvalue0001", injectIntoImplementer: false },
      TEST_FIXTURE_URL: { value: "http://localhost:9999/fixture", injectIntoImplementer: true },
    });
    const { activities, redactor } = build(runner, secrets);
    const environment = new MockActivityEnvironment();

    const result: ImplementActivityOutput = await environment.run(
      (activityInput: typeof input): Promise<ImplementActivityOutput> => activities.implement(activityInput),
      input,
    );

    expect(result.completed).toBe(true);
    const passed = runner.runs[0]?.environment ?? {};
    expect(passed.GITHUB_TOKEN).toBeUndefined();
    expect(passed.TEST_FIXTURE_URL).toBe("http://localhost:9999/fixture");
    expect(redactor.redact("the log holds ghp_realcredentialvalue0001")).toBe("the log holds [REDACTED]");
  });
});

describe("the implement activity and skills", () => {
  it("carries a skill line into the prompt the runner receives", async () => {
    const runner = new FakeRunner();
    const { activities } = build(runner);
    const environment = new MockActivityEnvironment();
    const withSkill = {
      ...input,
      skills: ["routes — Add a route. (repository skill, /workspace/primary/.agents/skills/routes/SKILL.md)"],
    };
    await environment.run(
      (activityInput: typeof withSkill): Promise<ImplementActivityOutput> =>
        activities.implement(activityInput),
      withSkill,
    );
    expect(runner.runs[0]?.prompt).toContain("routes — Add a route.");
    expect(runner.runs[0]?.prompt).toContain("SDD section 57 ranks a skill ninth");
  });
});

describe("implement activity, the runner credential", () => {
  it("attaches the credential to the sandbox and keeps it out of the prompt", async () => {
    const runner = new FakeRunner();
    const secrets = new MemorySecretStore({
      OPENCODE_API_KEY: { value: "zen-value", injectIntoImplementer: false, kind: "runner_credential" },
    });
    const { activities, sandbox } = build(runner, secrets);

    await new MockActivityEnvironment().run(() => activities.implement(input));

    expect(sandbox.attachedEnvironment).toEqual({ OPENCODE_API_KEY: "zen-value" });
    // SDD section 30. The credential is not implementer material: it reaches the process
    // environment of the agent, and neither the prompt nor the Implementer input.
    expect(runner.runs[0]?.prompt).not.toContain("zen-value");
    expect(runner.runs[0]?.environment).toEqual({});
  });

  it("refuses a runner credential that holds a GitHub token", async () => {
    const runner = new FakeRunner();
    const secrets = new MemorySecretStore({
      MODEL_KEY: {
        value: `ghp_${"a".repeat(36)}`,
        injectIntoImplementer: false,
        kind: "runner_credential",
      },
    });
    const { activities } = build(runner, secrets);

    await expect(new MockActivityEnvironment().run(() => activities.implement(input))).rejects.toThrow(
      /GitHub or a Linear credential/,
    );
  });
});

describe("implement activity, the evidence of a failure", () => {
  it("writes one immutable row that outlives the sandbox", async () => {
    const runner = new FakeRunner("opencode", {
      completed: false,
      exitCode: 1,
      summary: "Insufficient balance.",
      failureLog: "--- stdout ---\nInsufficient balance.\n--- stderr ---\ndisposing instance\n",
    });
    const { activities, evidence } = build(runner);

    await new MockActivityEnvironment().run(() => activities.implement(input));

    expect(evidence.rows).toHaveLength(1);
    const row = evidence.rows[0];
    expect(row?.kind).toBe("command-output");
    expect(row?.source).toBe("implement:opencode");
    expect(row?.metadata).toMatchObject({
      runner: "opencode",
      exitCode: 1,
      summary: "Insufficient balance.",
    });
    expect(String(row?.metadata["log"])).toContain("Insufficient balance.");
  });

  it("writes no row when the implementation finished", async () => {
    const runner = new FakeRunner();
    const { activities, evidence } = build(runner);

    await new MockActivityEnvironment().run(() => activities.implement(input));

    expect(evidence.rows).toEqual([]);
  });

  it("writes one row when Temporal retries the same attempt", async () => {
    const runner = new FakeRunner("opencode", {
      completed: false,
      exitCode: 1,
      summary: "boom",
      failureLog: "log",
    });
    const { activities, evidence } = build(runner);

    await new MockActivityEnvironment().run(() => activities.implement(input));
    await new MockActivityEnvironment().run(() => activities.implement(input));

    expect(evidence.rows).toHaveLength(1);
  });
});

describe("the implement activity, a hung session (docs/specs/agent-session-usage-and-hangs.md)", () => {
  const hungSession = { sessionId: "ses_hung", processId: "process-hung", runner: "opencode" };

  it("reports the hang and records the session row with its usage", async () => {
    const runner = new FakeRunner("opencode", {
      completed: false,
      cancelled: true,
      exitCode: 143,
      outcome: "hung",
      silenceLimitMs: 600_000,
      model: "deepseek/deepseek-flash",
      effort: "max",
      usage: {
        inputTokens: 10,
        outputTokens: 20,
        reasoningTokens: 5,
        cacheReadTokens: 100,
        cacheWriteTokens: 0,
        costUsd: 0.25,
        turns: 3,
        longestTurnMs: 9_000,
      },
    });
    const { activities, sessions } = build(runner);

    const result: ImplementActivityOutput = await new MockActivityEnvironment().run(
      (activityInput: typeof input): Promise<ImplementActivityOutput> => activities.implement(activityInput),
      input,
    );

    expect(result.hang).toEqual({ silenceLimitMs: 600_000 });
    expect(sessions.rows).toHaveLength(1);
    expect(sessions.rows[0]).toMatchObject({
      role: "implementer",
      attempt: 1,
      outcome: "hung",
      cliSessionId: "ses_fake",
      model: "deepseek/deepseek-flash",
      effort: "max",
      idempotencyKey: "run:run-1:implementer:1",
    });
    expect(sessions.rows[0]?.usage?.costUsd).toBe(0.25);
  });

  it("records a session with no usage record, and reports no hang for a finished one", async () => {
    const runner = new FakeRunner();
    const { activities, sessions } = build(runner);

    const result: ImplementActivityOutput = await new MockActivityEnvironment().run(
      (activityInput: typeof input): Promise<ImplementActivityOutput> => activities.implement(activityInput),
      input,
    );

    expect(result.hang).toBeNull();
    expect(sessions.rows[0]).toMatchObject({ outcome: "finished", usage: null });
  });

  it("resumes the hung session with continue instead of starting a fresh one", async () => {
    const runner = new FakeRunner();
    const { activities } = build(runner);

    await new MockActivityEnvironment().run(
      (activityInput: typeof input): Promise<ImplementActivityOutput> => activities.implement(activityInput),
      { ...input, attempt: 2, continueSession: hungSession },
    );

    expect(runner.runs).toHaveLength(0);
    expect(runner.resumes).toHaveLength(1);
    expect(runner.resumes[0]?.cliSessionId).toBe(hungSession.sessionId);
    expect(runner.resumes[0]?.prompt).toBe("continue");
  });

  // DI-21.690. The attempt stays the same, so equal keys would drop the rows and the cost of the second session.
  it("reports a killed session, and keeps the rows of the session that continues it", async () => {
    const runner = new FakeRunner("opencode", { completed: false, exitCode: 137, outcome: "failed", summary: "Killed" });
    const { activities, sessions } = build(runner);
    const implement = (activityInput: ImplementActivityInput): Promise<ImplementActivityOutput> =>
      new MockActivityEnvironment().run((given: ImplementActivityInput) => activities.implement(given), activityInput);

    const first = await implement(input);
    expect(first.killed).toBe(true);

    runner.setResult({ completed: true, exitCode: 0, outcome: "finished", summary: "Done." });
    const second = await implement({ ...input, afterKill: true, continueSession: { sessionId: first.sessionId, processId: first.processId, runner: first.runner } });

    expect(second.killed).toBeUndefined();
    expect(runner.resumes.map((resume) => resume.prompt)).toEqual(["continue"]);
    expect(sessions.rows.map((row) => [row.attempt, row.outcome])).toEqual([[1, "failed"], [1, "finished"]]);
  });

  it("starts a fresh session when the CLI never named the hung one", async () => {
    const runner = new FakeRunner();
    const { activities } = build(runner);

    await new MockActivityEnvironment().run(
      (activityInput: typeof input): Promise<ImplementActivityOutput> => activities.implement(activityInput),
      { ...input, attempt: 2, continueSession: { sessionId: "process-hung", processId: "process-hung", runner: "opencode" } },
    );

    expect(runner.resumes).toHaveLength(0);
    expect(runner.runs).toHaveLength(1);
    expect(runner.runs[0]?.prompt).toContain("Add the health endpoint.");
  });
});
