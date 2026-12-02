import { describe, expect, it } from "vitest";
import { MockActivityEnvironment } from "@temporalio/testing";
import { ActivityCancellationDetails } from "@temporalio/common";
import { AGENT_REATTACH_ERROR_TYPE, AGENT_REATTACH_UNSUPPORTED_TYPE, runAgentActivity, type AgentSessionHeartbeat, type AgentSessionSubject } from "~/activities/agent-session-steps.js";
import { selectorRecheckHashOf } from "~/activities/validation.activities.js";
import { AgentWaitAbortedError, type AgentInvocationControl, type AgentRunResult } from "~/domain/runs/agent-runner.js";
import type { SelectorRecheckRequest } from "~/domain/validation/user-validator.js";
import { createLogger } from "~/telemetry/logger.js";
import { Redactor } from "~/telemetry/redaction.js";
import { FakeSandbox } from "../support/fake-sandbox.js";
import { MemoryAgentSessionStore } from "../support/memory-agent-session-store.js";
import { MemoryRunEventStore } from "../support/memory-run-event-store.js";

/**
 * docs/specs/agent-reattach.md. The step layer across worker restarts, driven with the heartbeat
 * details an earlier attempt left. A test cannot stop a real worker twice at the right moment, so
 * these pin what the next attempt reads.
 */
const subject: AgentSessionSubject = {
  tenantId: "tenant-1",
  runId: "run-1",
  role: "implementer",
  attempt: 1,
  runner: "opencode",
  stage: "IMPLEMENTING",
  label: "implementer",
  ref: { id: "sprite-1", adapter: "fake", workspacePath: "/workspace" },
};

const resultOf = (processId: string, sessionId: string, extra: Partial<AgentRunResult> = {}): AgentRunResult => ({
  session: { sessionId, processId, runner: "opencode" },
  completed: true,
  exitCode: 0,
  summary: "done",
  durationMs: 10,
  cancelled: false,
  failureLog: null,
  outcome: "finished",
  silenceLimitMs: 600_000,
  usage: null,
  model: null,
  effort: null,
  ...extra,
});

const heartbeatOf = (fields: Partial<AgentSessionHeartbeat>): AgentSessionHeartbeat => ({
  processId: null,
  startedAt: null,
  cliSessionId: null,
  counted: [],
  step: null,
  marker: null,
  index: 0,
  key: null,
  done: [],
  facts: {},
  ...fields,
});

const world = () => {
  const sandbox = new FakeSandbox();
  const sessions = new MemoryAgentSessionStore();
  const logger = createLogger({ level: "error", redactor: new Redactor(), sink: () => undefined });
  return { sandbox, sessions, dependencies: { sessions, sandbox, logger } };
};

describe("the agent step layer across worker restarts", () => {
  it("heartbeats the ended steps and the running process of the earlier attempt at once, so a second stop loses neither", async () => {
    const { dependencies } = world();
    const prior = heartbeatOf({
      processId: "process-reminder",
      startedAt: 1_000,
      cliSessionId: "ses-1",
      counted: ["call-1"],
      step: "reminder",
      marker: "m",
      index: 1,
      key: "key-1",
      done: [{ step: "pass", key: "key-1", result: resultOf("process-pass", "ses-1"), counted: ["call-1"] }],
    });
    const environment = new MockActivityEnvironment({ attempt: 2, heartbeatDetails: prior });
    const beats: unknown[] = [];
    environment.on("heartbeat", (details: unknown) => beats.push(structuredClone(details)));

    await environment.run(() => runAgentActivity(dependencies, subject, () => Promise.resolve(null)));

    expect(beats[0]).toMatchObject({ processId: "process-reminder", step: "reminder", index: 1, cliSessionId: "ses-1", counted: ["call-1"] });
    expect((beats[0] as AgentSessionHeartbeat).done.map((memo) => memo.step)).toEqual(["pass"]);
  });

  it("hands the runner the CLI session the earlier attempt heard when it reattaches", async () => {
    const { dependencies } = world();
    const prior = heartbeatOf({ processId: "process-1", startedAt: 1_000, cliSessionId: "ses-1", step: "pass", marker: "m", index: 0, key: "key-1" });
    let control: AgentInvocationControl | null = null;

    await new MockActivityEnvironment({ attempt: 2, heartbeatDetails: prior }).run(() =>
      runAgentActivity(dependencies, subject, (steps) =>
        steps.step("pass", { key: "key-1", continues: null }, (given) => {
          control = given;
          return Promise.resolve(resultOf("process-1", "ses-1"));
        }),
      ),
    );

    expect(control!.attach).toEqual({ processId: "process-1", startedAt: 1_000, marker: "m", cliSessionId: "ses-1" });
  });

  it("counts a taken-over process from its own start, not from the first process of its session row", async () => {
    const { dependencies, sessions } = world();
    // The resume of the session started first; the fresh session of the same key replaced it on the row.
    await sessions.start({ ...subject, idempotencyKey: "key-1", processId: "process-resume", sandboxId: "sprite-1", processStartedAt: new Date(1_000) });
    await sessions.start({ ...subject, idempotencyKey: "key-1", processId: "process-fresh", sandboxId: "sprite-1", processStartedAt: new Date(5_000) });
    let control: AgentInvocationControl | null = null;

    await new MockActivityEnvironment({ attempt: 2 }).run(() =>
      runAgentActivity(dependencies, subject, (steps) =>
        steps.step("pass-fresh", { key: "key-1", continues: null }, (given) => {
          control = given;
          return Promise.resolve(resultOf("process-fresh", "ses-2"));
        }),
      ),
    );

    expect(control!.attach).toMatchObject({ processId: "process-fresh", startedAt: 5_000 });
  });

  it("ends the running row of an earlier process it cancelled, and keeps the row a later step of the same key took over", async () => {
    const { dependencies, sessions, sandbox } = world();
    await sessions.start({ ...subject, idempotencyKey: "key-old", processId: "process-old", sandboxId: "sprite-1", processStartedAt: new Date() });
    await sessions.start({ ...subject, idempotencyKey: "key-shared", processId: "process-shared", sandboxId: "sprite-1", processStartedAt: new Date() });
    // Attempt 1 waited on the shared key's process; attempt 2 takes another step at that index.
    const prior = heartbeatOf({ processId: "process-old", startedAt: 1_000, step: "old", marker: "m", index: 0, key: "key-old" });

    await new MockActivityEnvironment({ attempt: 2, heartbeatDetails: prior }).run(() =>
      runAgentActivity(dependencies, subject, (steps) =>
        steps.step("new", { key: "key-new", continues: null }, async (control) => {
          await control.onProcess?.({ processId: "process-new", startedAt: Date.now(), marker: "n" });
          await sessions.record({ ...subject, idempotencyKey: "key-new", cliSessionId: null, model: null, effort: null, usage: null, durationMs: 10, outcome: "finished" });
          return resultOf("process-new", "process-new");
        }),
      ),
    );

    expect(sandbox.calls).toContain("cancelProcess");
    const outcomes = Object.fromEntries(sessions.rows.map((row) => [row.idempotencyKey, row.outcome]));
    expect(outcomes).toEqual({ "key-old": "failed", "key-shared": "running", "key-new": "finished" });
  });

  it("does not end the row of a key a later step reused for its own process", async () => {
    const { dependencies, sessions } = world();
    await sessions.start({ ...subject, idempotencyKey: "key-1", processId: "process-resume", sandboxId: "sprite-1", processStartedAt: new Date() });
    // The earlier attempt waited on the resume; this attempt takes the fresh step of the same key.
    const prior = heartbeatOf({ processId: "process-resume", startedAt: 1_000, step: "recheck", marker: "m", index: 0, key: "key-1" });

    await new MockActivityEnvironment({ attempt: 2, heartbeatDetails: prior }).run(() =>
      runAgentActivity(dependencies, subject, (steps) =>
        steps.step("recheck-fresh", { key: "key-1", continues: null }, async (control) => {
          await control.onProcess?.({ processId: "process-fresh", startedAt: Date.now(), marker: "n" });
          await sessions.record({ ...subject, idempotencyKey: "key-1", cliSessionId: null, model: null, effort: null, usage: null, durationMs: 10, outcome: "finished" });
          return resultOf("process-fresh", "process-fresh");
        }),
      ),
    );

    expect(sessions.rows.map((row) => [row.idempotencyKey, row.processId, row.outcome])).toEqual([["key-1", "process-fresh", "finished"]]);
  });

  it("returns the kept tool inputs of a replayed step", async () => {
    const { dependencies } = world();
    const environment = new MockActivityEnvironment();
    let details: unknown = null;
    environment.on("heartbeat", (value: unknown) => {
      details = structuredClone(value);
    });
    await environment.run(() =>
      runAgentActivity(dependencies, subject, (steps) =>
        steps.step(
          "pass",
          { key: "key-1", continues: null },
          () => Promise.resolve(resultOf("process-1", "ses-1", { toolInputs: ['{"file_path":"/skills/a/SKILL.md"}', '{"command":"ls"}'] })),
          { keepToolInputs: (inputs) => inputs.filter((input) => input.includes("SKILL.md")) },
        ),
      ),
    );

    let launched = false;
    const replayed: AgentRunResult = await new MockActivityEnvironment({ attempt: 2, heartbeatDetails: details }).run(() =>
      runAgentActivity(dependencies, subject, (steps) =>
        steps.step("pass", { key: "key-1", continues: null }, () => {
          launched = true;
          return Promise.resolve(resultOf("process-2", "ses-2"));
        }),
      ),
    );

    expect(launched).toBe(false);
    expect(replayed.toolInputs).toEqual(['{"file_path":"/skills/a/SKILL.md"}']);
  });

  // DI-21.362. The cancelled process of an earlier attempt outlives the attempt that cancelled it.
  it("ends the row of a process a diverged attempt cancelled when a later attempt after a worker shutdown finishes", async () => {
    const { sandbox, sessions, dependencies: base } = world();
    const store = new MemoryRunEventStore();
    const dependencies = { ...base, events: { store, redactor: new Redactor(), logger: base.logger } };
    // Attempt 1 started process A on key-a, and the worker stopped.
    await sessions.start({ ...subject, idempotencyKey: "key-a", processId: "process-a", sandboxId: "sprite-1", processStartedAt: new Date() });
    const first = heartbeatOf({ processId: "process-a", startedAt: 1_000, step: "old", marker: "m", index: 0, key: "key-a" });

    // Attempt 2 takes another step at that index, cancels A, starts B, and a worker shutdown cancels it.
    const second = new MockActivityEnvironment({ attempt: 2, heartbeatDetails: first });
    let details: unknown = null;
    second.on("heartbeat", (value: unknown) => {
      details = structuredClone(value);
    });
    const shutdown = second.run(() =>
      runAgentActivity(dependencies, subject, (steps) =>
        steps.step("new", { key: "key-b", continues: null }, async (control) => {
          await control.onProcess?.({ processId: "process-b", startedAt: 2_000, marker: "n" });
          second.cancel("WORKER_SHUTDOWN", new ActivityCancellationDetails({ workerShutdown: true }));
          throw new AgentWaitAbortedError("process-b");
        }),
      ),
    );
    await expect(shutdown).rejects.toMatchObject({ type: AGENT_REATTACH_ERROR_TYPE });
    expect(sandbox.calls.filter((call) => call === "cancelProcess")).toHaveLength(1);
    expect(sessions.rows.find((row) => row.idempotencyKey === "key-a")?.outcome).toBe("running");

    // Attempt 3 takes B over and finishes.
    await new MockActivityEnvironment({ attempt: 3, heartbeatDetails: details }).run(() =>
      runAgentActivity(dependencies, subject, (steps) =>
        steps.step("new", { key: "key-b", continues: null }, async (control) => {
          expect(control.attach?.processId).toBe("process-b");
          await sessions.record({ ...subject, idempotencyKey: "key-b", cliSessionId: null, model: null, effort: null, usage: null, durationMs: 10, outcome: "finished" });
          return resultOf("process-b", "process-b");
        }),
      ),
    );

    const outcomes = Object.fromEntries(sessions.rows.map((row) => [row.idempotencyKey, row.outcome]));
    expect(outcomes).toEqual({ "key-a": "failed", "key-b": "finished" });
    const reattached = store.events.filter((event) => event.kind === "agent_reattached").map((event) => (event.detail as { processId: string }).processId);
    expect(reattached).toEqual(["process-b"]);
  });

  // DI-21.371. A provider that cannot reattach ends the activity for good, so its attempt ends the rows.
  it("ends the rows of the cancelled processes when the provider cannot reattach", async () => {
    const { sessions, dependencies: base } = world();
    const sandbox = new FakeSandbox({ ...new FakeSandbox().capabilities, processesOutliveWorker: false });
    const dependencies = { ...base, sandbox };
    await sessions.start({ ...subject, idempotencyKey: "key-a", processId: "process-a", sandboxId: "sprite-1", processStartedAt: new Date() });
    const prior = heartbeatOf({ processId: "process-b", startedAt: 2_000, step: "new", marker: "n", index: 0, key: "key-b", abandoned: ["process-a"] });

    const attempt = new MockActivityEnvironment({ attempt: 3, heartbeatDetails: prior }).run(() =>
      runAgentActivity(dependencies, subject, (steps) => steps.step("new", { key: "key-b", continues: null }, () => Promise.resolve(resultOf("process-b", "process-b")))),
    );

    await expect(attempt).rejects.toMatchObject({ type: AGENT_REATTACH_UNSUPPORTED_TYPE });
    expect(sessions.rows.find((row) => row.idempotencyKey === "key-a")?.outcome).toBe("failed");
  });

  // DI-21.362. A running row that still names a cancelled process is not a process to take over.
  it("starts a fresh process for a key whose running row names a process an earlier attempt cancelled", async () => {
    const { sessions, dependencies } = world();
    await sessions.start({ ...subject, idempotencyKey: "key-a", processId: "process-a", sandboxId: "sprite-1", processStartedAt: new Date() });
    let control: AgentInvocationControl | null = null;

    await new MockActivityEnvironment({ attempt: 3, heartbeatDetails: heartbeatOf({ abandoned: ["process-a"] }) }).run(() =>
      runAgentActivity(dependencies, subject, (steps) =>
        steps.step("old", { key: "key-a", continues: null }, (given) => {
          control = given;
          return Promise.resolve(resultOf("process-c", "process-c"));
        }),
      ),
    );

    expect(control!.attach).toBeUndefined();
  });
});

describe("the cost cap in the step layer (docs/specs/cost-limits.md)", () => {
  const usageOf = (costUsd: number) => ({
    inputTokens: 1,
    outputTokens: 1,
    reasoningTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    costUsd,
    turns: 1,
    longestTurnMs: null,
  });

  it("gives each process the cap minus the recorded spend and the cost of the earlier steps of the activity", async () => {
    const { dependencies, sessions } = world();
    sessions.capUsd = 1;
    await sessions.record({ ...resultOf("p-0", "s-0"), tenantId: "tenant-1", runId: "run-1", role: "refiner", attempt: 1, runner: "claude", cliSessionId: null, model: null, effort: null, usage: usageOf(0.4), outcome: "finished", idempotencyKey: "refiner" });
    const limits: Array<number | undefined> = [];
    await new MockActivityEnvironment().run(() =>
      runAgentActivity(dependencies, subject, async (steps) => {
        await steps.step("pass", { key: "key-1", continues: null }, (control) => {
          limits.push(control.maxBudgetUsd);
          return Promise.resolve(resultOf("p-1", "s-1", { usage: usageOf(0.25) }));
        });
        await steps.step("reminder", { key: "key-1", continues: "s-1" }, (control) => {
          limits.push(control.maxBudgetUsd);
          return Promise.resolve(resultOf("p-2", "s-1"));
        });
      }),
    );
    expect(limits.map((limit) => (limit === undefined ? undefined : Math.round(limit * 100) / 100))).toEqual([0.6, 0.35]);
  });

  it("writes the cost_cap row with every invocation of its key, starts no later step, and fails the activity as CostCapReached", async () => {
    const { dependencies, sessions } = world();
    sessions.capUsd = 1;
    let later = false;
    const failure = await new MockActivityEnvironment()
      .run(() =>
        runAgentActivity(dependencies, subject, async (steps) => {
          await steps.step("pass", { key: "key-1", continues: null }, () => Promise.resolve(resultOf("p-1", "s-1", { usage: usageOf(0.5) })));
          await steps
            .step("reminder", { key: "key-1", continues: "s-1" }, () =>
              Promise.resolve(resultOf("p-2", "s-1", { completed: false, exitCode: 1, outcome: "cost_cap", usage: usageOf(0.52) })),
            )
            .catch(() => undefined);
          await steps.step("correction", { key: "key-2", continues: null }, () => {
            later = true;
            return Promise.resolve(resultOf("p-3", "s-3"));
          });
        }),
      )
      .catch((error: unknown) => error);
    expect((failure as { type?: string }).type).toBe("CostCapReached");
    expect(later).toBe(false);
    expect(sessions.rows.map((row) => [row.idempotencyKey, row.outcome, row.usage?.costUsd])).toEqual([["key-1", "cost_cap", 1.02]]);
  });

  // DI-21.299. A refiner whose correction session hits the cap: the pass row is written too.
  it("writes the rows of the earlier sessions of the activity when a later session hits the cap", async () => {
    const { dependencies, sessions } = world();
    sessions.capUsd = 1;
    const failure = await new MockActivityEnvironment()
      .run(() =>
        runAgentActivity(dependencies, subject, async (steps) => {
          await steps.step("pass", { key: "pass", continues: null }, () => Promise.resolve(resultOf("p-1", "s-1", { usage: usageOf(0.6) })));
          await steps.step("fresh-correction", { key: "correction", continues: null }, () =>
            Promise.resolve(resultOf("p-2", "s-2", { completed: false, exitCode: 1, outcome: "cost_cap", usage: usageOf(0.41) })),
          );
        }),
      )
      .catch((error: unknown) => error);
    expect((failure as { type?: string }).type).toBe("CostCapReached");
    expect(sessions.rows.map((row) => [row.idempotencyKey, row.outcome, row.usage?.costUsd])).toEqual([
      ["pass", "finished", 0.6],
      ["correction", "cost_cap", 0.41],
    ]);
  });

  it("starts no process with less than a cent left, and fails the activity as a cap reached before a session", async () => {
    const { dependencies, sessions } = world();
    sessions.capUsd = 1;
    let launched = 0;
    const failure = await new MockActivityEnvironment()
      .run(() =>
        runAgentActivity(dependencies, subject, async (steps) => {
          await steps.step("pass", { key: "pass", continues: null }, () => {
            launched += 1;
            return Promise.resolve(resultOf("p-1", "s-1", { usage: usageOf(0.995) }));
          });
          await steps.step("reminder", { key: "pass", continues: "s-1" }, () => {
            launched += 1;
            return Promise.resolve(resultOf("p-2", "s-1"));
          });
        }),
      )
      .catch((error: unknown) => error);
    expect(launched).toBe(1);
    expect(failure).toMatchObject({ type: "CostCapReached", details: [{ inSession: false }] });
    expect(sessions.rows.map((row) => [row.idempotencyKey, row.outcome, row.usage?.costUsd])).toEqual([["pass", "finished", 0.995]]);
  });
});

describe("the hash of a selector re-check", () => {
  const request = (assertionId: string, selector: string, error: string): SelectorRecheckRequest => ({
    assertionId,
    entry: { assertionId, kind: "browser", steps: [] } as unknown as SelectorRecheckRequest["entry"],
    failure: { index: 1, action: "click", selector, kind: "strict_mode" },
    error,
    screenshot: null,
    pageHtml: null,
  });

  it("names the failed assertions and selectors, not the error text, so a replay answers only the same re-check", () => {
    const first = selectorRecheckHashOf([request("VAL-UI-001", "h1", "strict mode violation after 120 ms")]);
    expect(selectorRecheckHashOf([request("VAL-UI-001", "h1", "strict mode violation after 340 ms")])).toBe(first);
    expect(selectorRecheckHashOf([request("VAL-UI-002", "h1", "strict mode violation")])).not.toBe(first);
    expect(selectorRecheckHashOf([request("VAL-UI-001", "button", "strict mode violation")])).not.toBe(first);
  });
});
