import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OpenCodeRunner } from "~/adapters/runners/opencode/opencode-runner.js";
import { buildActionPolicy } from "~/domain/policy/action-policy.js";
import { AgentWaitAbortedError } from "~/domain/runs/agent-runner.js";
import { Redactor } from "~/telemetry/redaction.js";
import { FakeSandbox } from "../support/fake-sandbox.js";

const runInput = (sandbox: FakeSandbox, ref: Awaited<ReturnType<FakeSandbox["create"]>>) => ({
  runId: "run-1",
  tenantId: "tenant-1",
  role: "implementer" as const,
  sandbox,
  ref,
  workingDirectory: "/workspace/primary",
  prompt: "Add a health endpoint.",
  promptVersion: "implementer/1",
  environment: { TEST_API_KEY: "super-secret-value" },
  actionPolicy: buildActionPolicy(),
  deadline: Date.now() + 5_000,
});

/**
 * Waits until `condition` returns true, or fails the test after `timeoutMs`. The runner tests
 * use this instead of a fixed count of `Promise.resolve()` calls, because the number of
 * microtask turns before the runner registers a command is an implementation detail, not a
 * contract.
 */
const waitUntil = async (condition: () => boolean, timeoutMs = 1_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error("waitUntil timed out before the condition held.");
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
};

describe("OpenCodeRunner", () => {
  it("is named opencode", () => {
    expect(new OpenCodeRunner({ redactor: new Redactor() }).name).toBe("opencode");
  });

  it("starts the opencode executable in the working directory", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    const started = runner.run(runInput(sandbox, ref));
    await waitUntil(() => sandbox.commands.at(-1)?.file === "sh");
    const command = sandbox.commands.at(-1);
    expect(command?.file).toBe("sh");
    expect(command?.env?.FACTOREE_OPENCODE_BIN).toBe("opencode");
    expect(command?.cwd).toBe("/workspace/primary");
    sandbox.finishProcess("process-2", { stdout: '{"type":"session.start","session":{"id":"ses_1"}}' });
    await started;
  });

  it("passes the model and its reasoning effort the worker chose (B-3)", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({
      redactor: new Redactor(),
      pollIntervalMs: 1,
      model: "deepseek/deepseek-flash",
      variant: "max",
    });
    const started = runner.run(runInput(sandbox, ref));
    await waitUntil(() => sandbox.commands.at(-1)?.file === "sh");
    const args = sandbox.commands.at(-1)?.args ?? [];
    expect(args.slice(3, 7)).toEqual(["--model", "deepseek/deepseek-flash", "--variant", "max"]);
    sandbox.finishProcess("process-2", { stdout: '{"type":"session.start","session":{"id":"ses_1"}}' });
    await started;
  });

  it("uses the effort of the session's role over the default (DI-14.40)", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({
      redactor: new Redactor(),
      pollIntervalMs: 1,
      model: "deepseek/deepseek-flash",
      variant: "max",
      roleVariants: { validator: "low" },
    });
    const started = runner.run({ ...runInput(sandbox, ref), role: "validator" });
    await waitUntil(() => sandbox.commands.at(-1)?.file === "sh");
    expect((sandbox.commands.at(-1)?.args ?? []).slice(3, 7)).toEqual(["--model", "deepseek/deepseek-flash", "--variant", "low"]);
    sandbox.finishProcess("process-2", { stdout: '{"type":"session.start","session":{"id":"ses_1"}}' });
    await started;
  });

  it("passes the prompt through a file, not through the command line", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    const started = runner.run(runInput(sandbox, ref));
    await waitUntil(() => sandbox.commands.at(-1)?.file === "sh");
    const command = sandbox.commands.at(-1);
    expect(command?.args.join(" ")).not.toContain("Add a health endpoint.");
    // A file, not an environment value: Linux carries at most 131072 bytes in one value, and a
    // real Reviewer prompt measured 202351 bytes.
    const promptFile = command?.env?.FACTOREE_PROMPT_FILE ?? "";
    expect(promptFile).toMatch(/\.factoree\/prompt\/.*\.txt$/);
    expect(sandbox.files.get(promptFile)).toBe("Add a health endpoint.");
    sandbox.finishProcess("process-2", { stdout: "" });
    await started;
  });

  it("returns the session reference and the summary when the process exits zero", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    const started = runner.run(runInput(sandbox, ref));
    await waitUntil(() => sandbox.commands.at(-1)?.file === "sh");
    sandbox.finishProcess("process-2", {
      exitCode: 0,
      stdout: ['{"type":"session.start","session":{"id":"ses_1"}}', '{"type":"message","text":"done"}'].join("\n"),
    });
    const result = await started;
    expect(result.completed).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.summary).toBe("done");
    expect(result.session.sessionId).toBe("ses_1");
    expect(result.session.processId).toBe("process-2");
    expect(result.session.runner).toBe("opencode");
  });

  it("reports completed false when the process exits non-zero", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    const started = runner.run(runInput(sandbox, ref));
    await waitUntil(() => sandbox.commands.at(-1)?.file === "sh");
    sandbox.finishProcess("process-2", { exitCode: 1, stdout: '{"type":"message","text":"failed"}' });
    const result = await started;
    expect(result.completed).toBe(false);
    expect(result.exitCode).toBe(1);
  });

  it("fails as a configuration error when the runner command does not exist (DI-21.17, FAC-74)", async () => {
    // FAC-74: the refiner ran `claude`, which the sandbox image does not hold. The shell answered
    // 127 in one second, and the Run reported only that the refiner wrote no proposal.
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    const started = runner.run({ ...runInput(sandbox, ref), role: "validator" });
    await waitUntil(() => sandbox.commands.at(-1)?.file === "sh");
    sandbox.finishProcess("process-2", { exitCode: 127, stdout: "", stderr: "sh: 1: claude: not found" });
    await expect(started).rejects.toMatchObject({ name: "RunConfigurationError" });
    await expect(started).rejects.toThrow('The validator session could not start the runner "opencode" (exit code 127: sh: 1: claude: not found)');
  });

  it("redacts a Project secret from the summary (SDD section 60)", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const redactor = new Redactor(["super-secret-value"]);
    const runner = new OpenCodeRunner({ redactor, pollIntervalMs: 1 });
    const started = runner.run(runInput(sandbox, ref));
    await waitUntil(() => sandbox.commands.at(-1)?.file === "sh");
    sandbox.finishProcess("process-2", {
      exitCode: 0,
      stdout: '{"type":"message","text":"I printed super-secret-value"}',
    });
    const result = await started;
    expect(result.summary).not.toContain("super-secret-value");
    expect(result.summary).toContain("[REDACTED]");
  });

  it("cancels the sandbox process by its id, from a runner that did not start it", async () => {
    // docs/specs/agent-reattach.md. A stop on worker B must end the process worker A started.
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const starter = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    let processId: string | null = null;
    let stopped = false;
    const started = starter.run({
      ...runInput(sandbox, ref),
      onProcess: (process) => {
        processId = process.processId;
        return Promise.resolve();
      },
      cancelled: () => stopped,
    });
    await waitUntil(() => processId !== null);
    stopped = true;
    await new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 }).cancel({ sandbox, ref, processId: processId! });
    const result = await started;
    expect(sandbox.calls).toContain("cancelProcess");
    expect(result.cancelled).toBe(true);
  });

  it("starts no process when the wait was aborted before the start (DI-21.269)", async () => {
    // An attempt that Temporal already took away must not start an agent the next attempt starts too.
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const abort = new AbortController();
    abort.abort();
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    await expect(runner.run({ ...runInput(sandbox, ref), signal: abort.signal })).rejects.toBeInstanceOf(AgentWaitAbortedError);
    expect(sandbox.started).toHaveLength(0);
  });

  it("names a reattached session by the CLI session the earlier attempt heard (DI-21.274)", async () => {
    // A sandbox may keep only the end of a long output, so the session event is gone.
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const process = await sandbox.startProcess(ref, { file: "sh", args: [], cwd: "/workspace/primary" });
    sandbox.finishProcess(process.id, { exitCode: 0, stdout: '{"type":"message","text":"done"}' });
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    const result = await runner.run({ ...runInput(sandbox, ref), attach: { processId: process.id, startedAt: Date.now(), marker: "m", cliSessionId: "ses_1" } });
    expect(result.session.sessionId).toBe("ses_1");
    expect(sandbox.started).toHaveLength(1);
  });

  it("resumes a session with the opencode session flag", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    const first = runner.run(runInput(sandbox, ref));
    await waitUntil(() => sandbox.commands.at(-1)?.file === "sh");
    sandbox.finishProcess("process-2", { exitCode: 0, stdout: '{"type":"session.start","session":{"id":"ses_1"}}' });
    const initial = await first;

    const resumed = runner.resume({ ...runInput(sandbox, ref), cliSessionId: initial.session.sessionId, prompt: "Fix the lint failure." });
    await waitUntil(() => sandbox.started.length === 2);
    const command = sandbox.started.at(-1);
    expect(command?.args.join(" ")).toContain("--session");
    expect(command?.env?.FACTOREE_OPENCODE_SESSION).toBe("ses_1");
    sandbox.finishProcess("process-3", { exitCode: 0, stdout: '{"type":"message","text":"fixed"}' });
    expect((await resumed).summary).toBe("fixed");
  });

  it("resumes a session another runner instance started, so a resume works on any worker", async () => {
    // docs/specs/agent-reattach.md, DI-14.46. The CLI keeps its session in the sandbox.
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const first = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 }).run(runInput(sandbox, ref));
    await waitUntil(() => sandbox.commands.at(-1)?.file === "sh");
    sandbox.finishProcess("process-2", { exitCode: 0, stdout: '{"type":"session.start","session":{"id":"ses_1"}}' });
    const initial = await first;

    const other = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    const resumed = other.resume({ ...runInput(sandbox, ref), cliSessionId: initial.session.sessionId, prompt: "Fix the lint failure." });
    await waitUntil(() => sandbox.started.length === 2);
    expect(sandbox.started.at(-1)?.env?.FACTOREE_OPENCODE_SESSION).toBe("ses_1");
    sandbox.finishProcess("process-3", { exitCode: 0, stdout: '{"type":"message","text":"fixed"}' });
    const result = await resumed;
    expect(result.session.sessionId).toBe("ses_1");
  });

  it("cancels the process and reports a timeout when the process outlives its budget", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    const result = await runner.run({ ...runInput(sandbox, ref), deadline: Date.now() + 5 });
    expect(result.completed).toBe(false);
    expect(sandbox.calls).toContain("cancelProcess");
  });
});

describe("OpenCodeRunner, the summary of a failed run", () => {
  it("reports the error of the agent, not its shutdown line", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    const started = runner.run(runInput(sandbox, ref));
    await waitUntil(() => sandbox.commands.at(-1)?.file === "sh");
    sandbox.finishProcess("process-2", {
      exitCode: 1,
      stdout: [
        '{"type":"session.start","session":{"id":"ses_1"}}',
        '{"type":"error","error":{"name":"APIError","data":{"message":"Insufficient balance."}}}',
        'timestamp=2026-08-27T14:13:31.415Z level=INFO message="disposing instance"',
      ].join("\n"),
    });

    const result = await started;

    expect(result.completed).toBe(false);
    expect(result.summary).toBe("Insufficient balance.");
  });

  it("keeps the answer of the agent when the run finished", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    const started = runner.run(runInput(sandbox, ref));
    await waitUntil(() => sandbox.commands.at(-1)?.file === "sh");
    sandbox.finishProcess("process-2", {
      exitCode: 0,
      stdout: [
        '{"type":"session.start","session":{"id":"ses_1"}}',
        '{"type":"error","error":{"data":{"message":"a retry that recovered"}}}',
        '{"type":"message","text":"The change is applied."}',
      ].join("\n"),
    });

    const result = await started;

    expect(result.completed).toBe(true);
    expect(result.summary).toBe("The change is applied.");
  });
});

describe("CliAgentRunner, the idle deadline of a session", () => {
  it("ends a session that stopped writing, before the budget ends", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({
      redactor: new Redactor(),
      pollIntervalMs: 1,
      silenceLimitMs: 20,
    });

    const started = runner.run(runInput(sandbox, ref));
    await waitUntil(() => sandbox.commands.at(-1)?.file === "sh");
    // The process stays alive and writes one event, then nothing. This is the shape of an agent
    // waiting on a connection that a sandbox pause dropped.
    sandbox.updateProcess("process-2", {
      running: true,
      stdout: '{"type":"session.start","session":{"id":"ses_1"}}',
    });

    const result = await started;

    expect(result.completed).toBe(false);
    expect(result.cancelled).toBe(true);
    // The cancel signal decides the code: the fallback 124 applies only when the process left
    // no exit code at all.
    expect(result.exitCode).toBe(143);
    expect(result.summary).toContain("wrote nothing");
    expect(result.session.sessionId).toBe("ses_1");
    // docs/specs/agent-session-usage-and-hangs.md. The silence makes the session hung.
    expect(result.outcome).toBe("hung");
    expect(result.silenceLimitMs).toBe(20);
  });

  it("reports a budget that ends during the silence as a timeout, not as a hang", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1, silenceLimitMs: 60_000 });

    const result = await runner.run({ ...runInput(sandbox, ref), deadline: Date.now() + 20 });

    expect(result.completed).toBe(false);
    expect(result.outcome).toBe("failed");
  });

  it("keeps a session alive while it still writes", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({
      redactor: new Redactor(),
      pollIntervalMs: 1,
      silenceLimitMs: 60,
    });

    const started = runner.run(runInput(sandbox, ref));
    await waitUntil(() => sandbox.commands.at(-1)?.file === "sh");
    for (let step = 0; step < 5; step += 1) {
      sandbox.updateProcess("process-2", { running: true, stdout: `{"type":"step_start","n":${step}}` });
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    sandbox.finishProcess("process-2", { exitCode: 0, stdout: '{"type":"message","text":"done"}' });

    const result = await started;

    expect(result.completed).toBe(true);
    expect(result.summary).toBe("done");
  });
});

describe("OpenCodeRunner, the permission to read across the workspace", () => {
  // The User Validator and the Reviewer work from a scratch directory beside the checkout, and
  // opencode rejects a read outside the working directory. A real Run ended with both assertions
  // `BLOCKED`, because the validator could read nothing and wrote no Validation Plan.
  const configOf = (command: { env?: Record<string, string> } | undefined) =>
    JSON.parse(command?.env?.OPENCODE_CONFIG_CONTENT ?? "{}") as {
      permission?: { external_directory?: string };
    };

  it("allows a read outside the working directory on a new session", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    const started = runner.run(runInput(sandbox, ref));
    await waitUntil(() => sandbox.commands.at(-1)?.file === "sh");

    expect(configOf(sandbox.commands.at(-1)).permission?.external_directory).toBe("allow");

    sandbox.finishProcess("process-2", { stdout: '{"type":"message","text":"done"}' });
    await started;
  });

  it("allows it on a resumed session too", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    const started = runner.run(runInput(sandbox, ref));
    await waitUntil(() => sandbox.commands.at(-1)?.file === "sh");
    sandbox.finishProcess("process-2", { stdout: '{"type":"session.start","session":{"id":"ses_1"}}' });
    const first = await started;

    const resumed = runner.resume({ ...runInput(sandbox, ref), cliSessionId: first.session.sessionId, prompt: "carry on" });
    await waitUntil(() => sandbox.started.length > 1);

    expect(configOf(sandbox.started.at(-1)).permission?.external_directory).toBe("allow");

    sandbox.finishProcess("process-3", { stdout: '{"type":"message","text":"done"}' });
    await resumed;
  });
});

describe("OpenCodeRunner, the repository the session configures itself from", () => {
  // A validator or a reviewer works from a scratch directory, so opencode found no repository
  // configuration and fell back to a default model. A real Run proved the cost: the validator
  // ran a model the Project never chose, the provider answered 500, and it wrote no plan.
  // The assertion reads the real argument list. An earlier version of this test rebuilt the
  // command as text, and it passed while the running command was broken: the path travelled in
  // an environment variable with its quotes attached, and `opencode` answered
  // "Failed to change directory".
  const argsOf = (command: { args: string[] } | undefined): string[] => command?.args ?? [];

  it("names the repository with --dir when the caller gives one", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    const started = runner.run({
      ...runInput(sandbox, ref),
      workingDirectory: "/workspace/validation",
      repositoryPath: "/workspace/primary",
    });
    await waitUntil(() => sandbox.commands.at(-1)?.file === "sh");

    const args = argsOf(sandbox.commands.at(-1));
    expect(args.slice(-2)).toEqual(["--dir", "/workspace/primary"]);
    // The script reads its parameters with "$@", so `sh` must fill $0 ahead of them.
    expect(args[2]).toBe("sh");
    expect(args[1]).toContain('"$@"');
    expect(sandbox.commands.at(-1)?.cwd).toBe("/workspace/validation");

    sandbox.finishProcess("process-2", { stdout: '{"type":"message","text":"done"}' });
    await started;
  });

  it("adds no --dir when the caller names no repository", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    const started = runner.run(runInput(sandbox, ref));
    await waitUntil(() => sandbox.commands.at(-1)?.file === "sh");

    expect(argsOf(sandbox.commands.at(-1))).not.toContain("--dir");

    sandbox.finishProcess("process-2", { stdout: '{"type":"message","text":"done"}' });
    await started;
  });

  it("keeps the repository on a resumed session", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    const started = runner.run({ ...runInput(sandbox, ref), repositoryPath: "/workspace/primary" });
    await waitUntil(() => sandbox.commands.at(-1)?.file === "sh");
    sandbox.finishProcess("process-2", { stdout: '{"type":"session.start","session":{"id":"ses_1"}}' });
    const first = await started;

    const resumed = runner.resume({ ...runInput(sandbox, ref), repositoryPath: "/workspace/primary", cliSessionId: first.session.sessionId, prompt: "carry on" });
    await waitUntil(() => sandbox.started.length > 1);

    expect(argsOf(sandbox.started.at(-1)).slice(-2)).toEqual(["--dir", "/workspace/primary"]);

    sandbox.finishProcess("process-3", { stdout: '{"type":"message","text":"done"}' });
    await resumed;
  });
});

describe("CliAgentRunner, a prompt larger than an environment value can hold", () => {
  // A real Reviewer prompt measured 202351 bytes: the contract, the diff, and the instructions.
  // Linux carries at most 131072 bytes in one environment value, so the environment can never
  // carry such a prompt, whatever the transport underneath. Two Runs failed at review with it.
  it("carries a two hundred kilobyte prompt", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    const prompt = `START${"x".repeat(200_000)}END`;

    const started = runner.run({ ...runInput(sandbox, ref), prompt });
    await waitUntil(() => sandbox.commands.at(-1)?.file === "sh");

    const command = sandbox.commands.at(-1);
    const promptFile = command?.env?.FACTOREE_PROMPT_FILE ?? "";
    expect(sandbox.files.get(promptFile)).toBe(prompt);
    // No environment value carries any part of it.
    for (const value of Object.values(command?.env ?? {})) {
      expect(value.length).toBeLessThan(1_000);
    }

    sandbox.finishProcess("process-2", { stdout: '{"type":"message","text":"done"}' });
    await started;
  });
});

describe("OpenCodeRunner, the usage of a session", () => {
  const exportText = (ids: string[]) =>
    JSON.stringify({
      info: { id: "ses_1" },
      messages: ids.map((id) => ({
        info: {
          id,
          role: "assistant",
          providerID: "deepseek",
          modelID: "deepseek-flash",
          cost: 0.5,
          tokens: { input: 10, output: 20, reasoning: 5, cache: { read: 100, write: 1 } },
          time: { created: 0, completed: 2_000 },
        },
      })),
    });

  it("reads the usage with opencode export, in the session's directory and environment", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({
      redactor: new Redactor(),
      pollIntervalMs: 1,
      executable: "/opt/factoree/bin/opencode",
      variant: "max",
    });
    sandbox.scriptExec(/ \/opt\/factoree\/bin\/opencode ses_1$/, { stdout: exportText(["a1", "a2"]) });

    const started = runner.run({ ...runInput(sandbox, ref), repositoryPath: "/workspace/primary" });
    await waitUntil(() => sandbox.started.length === 1);
    sandbox.finishProcess("process-2", { stdout: '{"type":"session.start","session":{"id":"ses_1"}}' });
    const result = await started;

    // anomalyco/opencode#57266. The export goes to a file first, because opencode cuts off a
    // large export written to a pipe.
    const exported = sandbox.commands.find((command) => command.args.includes("ses_1"));
    expect(exported?.file).toBe("sh");
    expect(exported?.args[1]).toContain('export "$2" > "$f"');
    expect(exported?.args.slice(3)).toEqual(["/opt/factoree/bin/opencode", "ses_1"]);
    expect(exported?.cwd).toBe("/workspace/primary");
    expect(exported?.env?.TEST_API_KEY).toBe("super-secret-value");
    expect(result.usage).toEqual({
      inputTokens: 20,
      outputTokens: 40,
      reasoningTokens: 10,
      cacheReadTokens: 200,
      cacheWriteTokens: 2,
      costUsd: 1,
      turns: 2,
      longestTurnMs: 2_000,
      modelMs: 4_000,
      toolMs: 0,
    });
    expect(result.model).toBe("deepseek/deepseek-flash");
    expect(result.effort).toBe("max");
    expect(result.outcome).toBe("finished");
  });

  it("reports only the calls of the resume, because the export repeats the earlier ones", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    let calls = ["a1"];
    sandbox.onExec = () => ({ exitCode: 0, stdout: exportText(calls), stderr: "" });

    const counted = new Set<string>();
    const started = runner.run({ ...runInput(sandbox, ref), counted });
    await waitUntil(() => sandbox.started.length === 1);
    sandbox.finishProcess("process-2", { stdout: '{"type":"session.start","session":{"id":"ses_1"}}' });
    const first = await started;
    expect(first.usage?.turns).toBe(1);

    calls = ["a1", "a2", "a3"];
    const resumed = runner.resume({ ...runInput(sandbox, ref), cliSessionId: first.session.sessionId, prompt: "continue", counted });
    await waitUntil(() => sandbox.started.length === 2);
    sandbox.finishProcess("process-3", { stdout: '{"type":"message","text":"done"}' });
    const second = await resumed;
    expect(second.usage?.turns).toBe(2);
    expect(second.usage?.costUsd).toBe(1);
  });

  it("reports no usage when the export fails, and still returns the result", async () => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    sandbox.scriptExec(/ ses_1$/, { exitCode: 1, stderr: "Session not found" });

    const started = runner.run(runInput(sandbox, ref));
    await waitUntil(() => sandbox.started.length === 1);
    sandbox.finishProcess("process-2", { stdout: '{"type":"session.start","session":{"id":"ses_1"}}\n{"type":"message","text":"ok"}' });
    const result = await started;

    expect(result.usage).toBeNull();
    expect(result.completed).toBe(true);
  });
});

// GitHub issue 84. opencode writes a tool event only when the call returns, so a test suite that
// runs for minutes reads as silence. The CPU time of the session processes tells the two apart.
describe("CliAgentRunner, the CPU time of a silent session", () => {
  const silentSession = async (ticksPerSample: number) => {
    const sandbox = new FakeSandbox();
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    let now = 0;
    let ticks = 0;
    const samples: number[] = [];
    sandbox.onExec = (command) => {
      if (command.args.some((arg) => arg.includes("FACTOREE_AGENT_SESSION="))) {
        ticks += ticksPerSample;
        samples.push(now);
        return { exitCode: 0, stdout: `cpu=${String(ticks)}\n`, stderr: "" };
      }
      return { exitCode: 1, stdout: "", stderr: "" };
    };
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1, silenceLimitMs: 60_000, cpuSampleWindowMs: 30_000, clock: () => now });
    const started = runner.run({ ...runInput(sandbox, ref), deadline: 24 * 60 * 60_000 });
    await waitUntil(() => sandbox.started.some((command) => command.env?.["FACTOREE_AGENT_SESSION"] !== undefined));
    sandbox.updateProcess("process-2", { running: true, stdout: '{"type":"step_start","sessionID":"ses_1"}' });
    await new Promise((resolve) => setTimeout(resolve, 3));
    return {
      sandbox,
      started,
      samples,
      advance: (ms: number) => {
        now += ms;
      },
    };
  };

  it("keeps a silent session alive while its processes use CPU time", async () => {
    const session = await silentSession(1_000);
    let settled = false;
    void session.started.then(() => {
      settled = true;
    });
    for (let minute = 1; minute <= 20; minute += 1) {
      session.advance(60_000);
      await new Promise((resolve) => setTimeout(resolve, 3));
    }
    expect(settled).toBe(false);
    expect(session.samples.length).toBeGreaterThan(1);
    session.sandbox.finishProcess("process-2", { exitCode: 0, stdout: '{"type":"message","text":"done"}' });
    const result = await session.started;
    expect(result.outcome).toBe("finished");
  });

  it("stops a silent session whose processes use no CPU time, one sample window after the silence limit", async () => {
    const session = await silentSession(0);
    session.advance(60_000);
    await new Promise((resolve) => setTimeout(resolve, 3));
    session.advance(30_000);
    const result = await session.started;
    expect(result.outcome).toBe("hung");
    expect(result.processActivity).toBe("idle");
    expect(result.summary).toContain("CPU time");
  });
});

/**
 * DI-21.691. opencode installs `@opencode-ai/plugin` into its config folder at each start, inside its
 * own process. That install can take a full core and more than 1.5 GB for minutes, so the kernel killed
 * the session or the sandbox stopped answering. opencode skips it when the folder holds `node_modules`
 * and a lock file that names the package. The tests run the real script with a stand-in for opencode.
 */
describe("OpenCodeRunner, the plugin install of opencode", () => {
  let home: string;
  let config: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "opencode-home-"));
    config = join(home, ".config", "opencode");
    writeFileSync(join(home, "prompt"), "Add a health endpoint.");
    writeFileSync(join(home, "opencode"), "#!/bin/sh\ncat\n");
    chmodSync(join(home, "opencode"), 0o755);
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  /** Starts a session in the fake sandbox, then runs its command for real with `home` as the home folder. */
  const startScript = async (outlivesWorker: boolean): Promise<string> => {
    const sandbox = new FakeSandbox();
    Object.assign(sandbox.capabilities, { processesOutliveWorker: outlivesWorker });
    const ref = await sandbox.create({ runId: "run-1", tenantId: "t", productId: "p" });
    const runner = new OpenCodeRunner({ redactor: new Redactor(), pollIntervalMs: 1 });
    const started = runner.run(runInput(sandbox, ref));
    await waitUntil(() => sandbox.commands.at(-1)?.file === "sh");
    const command = sandbox.commands.at(-1);
    sandbox.finishProcess("process-2", { stdout: '{"type":"message","text":"done"}' });
    await started;
    return execFileSync("sh", command?.args ?? [], {
      encoding: "utf8",
      env: { ...command?.env, PATH: process.env.PATH, HOME: home, FACTOREE_PROMPT_FILE: join(home, "prompt"), FACTOREE_OPENCODE_BIN: join(home, "opencode") },
    });
  };

  it("leaves opencode nothing to install in a sandbox", async () => {
    expect(await startScript(true)).toBe("Add a health endpoint.");
    expect(existsSync(join(config, "node_modules"))).toBe(true);
    const lock = JSON.parse(readFileSync(join(config, "package-lock.json"), "utf8")) as { packages: Record<string, { dependencies: Record<string, string> }> };
    expect(Object.keys(lock.packages[""]?.dependencies ?? {})).toEqual(["@opencode-ai/plugin"]);
  });

  it("keeps the packages a bootstrap declared for opencode", async () => {
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, "package.json"), '{"dependencies":{"own-plugin":"1.0.0"}}');
    await startScript(true);
    expect(existsSync(join(config, "node_modules"))).toBe(false);
    expect(existsSync(join(config, "package-lock.json"))).toBe(false);
  });

  it("writes nothing to the home folder of the worker in a local sandbox", async () => {
    expect(await startScript(false)).toBe("Add a health endpoint.");
    expect(existsSync(join(home, ".config"))).toBe(false);
  });
});
