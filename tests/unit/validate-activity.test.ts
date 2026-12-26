import { describe, expect, it, vi } from "vitest";
import { MockActivityEnvironment } from "@temporalio/testing";
import { CancelledFailure } from "@temporalio/common";
import type { UserValidateActivityOutput } from "~/activities/validation.activities.js";
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";
import {
  agentSessionKey,
  planCorrectionSessionKey,
  selectorRecheckDirectoryName,
  selectorRecheckSessionKey,
  validatorPlanName,
} from "~/domain/runs/agent-session.js";
import {
  type AgentResumeInput,
  type AgentRunInput,
  type AgentRunResult,
} from "~/domain/runs/agent-runner.js";
import { FakeSandbox } from "../support/fake-sandbox.js";
import { FakeRunner } from "../support/fake-runner.js";
import { build, input, passingBrowserResult, planFiles, planText, rejectedPlan, storedContract } from "../support/user-validate-fixture.js";
import type { BrowserRunResult } from "~/domain/validation/browser-driver.js";

/**
 * Rejects every `exposeService` call, the way `FlySpriteSandbox` does today (a recorded Phase 2
 * limitation: Fly has no documented publish API). Every other method behaves like `FakeSandbox`.
 */
class NoExposeSandbox extends FakeSandbox {
  override exposeService(): ReturnType<FakeSandbox["exposeService"]> {
    return Promise.reject(new Error("this sandbox adapter cannot expose a service"));
  }
}


describe("the userValidate activity", () => {
  it("runs a fresh validator session and records its prompt version", async () => {
    const runner = new FakeRunner();
    const { activities, executions } = build(runner);
    const environment = new MockActivityEnvironment();

    const output: UserValidateActivityOutput = await environment.run(
      (activityInput: typeof input) => activities.userValidate(activityInput),
      input,
    );

    expect(runner.runs[0]?.role).toBe("validator");
    expect(executions.rows[0]).toMatchObject({ role: "validator", promptVersion: "user-validator@17" });
    expect(output.sessionId).toBe("ses_fake");
  });

  it("keeps heartbeating while the preview builds and the browser runs (FAC-41 live run)", async () => {
    // FAC-41 failed with a heartbeat timeout: the heartbeat stopped with the validator session,
    // and the Next.js preview build of the check sprite outlasted the two-minute timeout.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const runner = new FakeRunner();
      const { activities, browser } = build(runner);
      const environment = new MockActivityEnvironment();
      let heartbeats = 0;
      environment.on("heartbeat", () => {
        heartbeats += 1;
      });
      let duringBrowser = 0;
      browser.during = async () => {
        const before = heartbeats;
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        duringBrowser = heartbeats - before;
      };

      await environment.run((activityInput: typeof input) => activities.userValidate(activityInput), input);

      expect(duringBrowser).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends as cancelled when a stop arrives during the browser checks (issue #44, DI-21.71)", async () => {
    // A stop reached only the agent sessions, so the checks ran on for 87 minutes and the run
    // ended as INTERNAL_ERROR after a worker restart.
    const runner = new FakeRunner();
    const { activities, browser } = build(runner);
    const environment = new MockActivityEnvironment();
    browser.during = () => {
      environment.cancel();
      return Promise.resolve();
    };

    await expect(
      environment.run((activityInput: typeof input) => activities.userValidate(activityInput), input),
    ).rejects.toBeInstanceOf(CancelledFailure);
    expect(browser.calls).toHaveLength(1);
    expect(browser.calls[0]!.signal?.aborted).toBe(true);
  });

  it("never gives the validator an Implementer transcript", async () => {
    const runner = new FakeRunner();
    const { activities } = build(runner);
    const environment = new MockActivityEnvironment();

    await environment.run((activityInput: typeof input) => activities.userValidate(activityInput), input);

    expect(runner.runs[0]?.prompt).not.toContain("The change is applied.");
  });

  it("denies the validator the primary worktree", async () => {
    const runner = new FakeRunner();
    const { activities } = build(runner);
    const environment = new MockActivityEnvironment();

    await environment.run((activityInput: typeof input) => activities.userValidate(activityInput), input);

    expect(runner.runs[0]?.actionPolicy.decide("writePrimaryWorktree")).toBe("deny");
  });

  it("writes one evidence row per artefact and one result row per assertion", async () => {
    const runner = new FakeRunner();
    const { activities, evidence, results } = build(runner);
    const environment = new MockActivityEnvironment();

    await environment.run((activityInput: typeof input) => activities.userValidate(activityInput), input);

    // The browser outcome always carries a console, a network, and an assertion-log artefact
    // beside the required screenshot; the http outcome carries one request-response artefact.
    expect(evidence.rows.filter((row) => row.validationAssertionId !== null)).toHaveLength(5);
    expect(results.rows).toHaveLength(2);
    expect(results.rows[0]).toMatchObject({ result: "PASS", attempt: 1 });
  });

  it("reports hasFailure only when an assertion is FAIL", async () => {
    const passRunner = new FakeRunner();
    const { activities } = build(passRunner);
    const environment = new MockActivityEnvironment();

    const output: UserValidateActivityOutput = await environment.run(
      (activityInput: typeof input) => activities.userValidate(activityInput),
      input,
    );
    expect(output.hasFailure).toBe(false);
    expect(output.passed).toBe(true);
  });

  it("writes nothing new on a second call with the same attempt", async () => {
    const runner = new FakeRunner();
    const { activities, executions, evidence, results } = build(runner);
    const environment = new MockActivityEnvironment();

    await environment.run((activityInput: typeof input) => activities.userValidate(activityInput), input);
    // A second call with the same attempt models a Temporal retry. The idempotency key of every
    // row it writes must stay the same, so every store must still hold the same rows, not a
    // second copy.
    await environment.run((activityInput: typeof input) => activities.userValidate(activityInput), input);

    expect(executions.rows).toHaveLength(1);
    expect(evidence.rows).toHaveLength(5);
    expect(results.rows).toHaveLength(2);
  });

  it("asks the sandbox to expose the preview address without starting a second preview process", async () => {
    const runner = new FakeRunner();
    const { activities, sandbox } = build(runner);
    const environment = new MockActivityEnvironment();

    await environment.run((activityInput: typeof input) => activities.userValidate(activityInput), input);

    // The prompt's own step reads the address through `exposeService` alone, never through
    // `startProcess`. `runUserValidation` is the only caller that starts the preview process,
    // so exactly one `startProcess` call for the preview command exists.
    expect(sandbox.calls.filter((call) => call.startsWith("exposeService")).length).toBeGreaterThan(0);
    expect(sandbox.commands.filter((command) => command.args.includes("npm run dev -- --port 8080"))).toHaveLength(1);
  });

  it("still produces results when the sandbox cannot expose the preview address", async () => {
    const runner = new FakeRunner();
    const { activities } = build(runner, new NoExposeSandbox());
    const environment = new MockActivityEnvironment();

    const output: UserValidateActivityOutput = await environment.run(
      (activityInput: typeof input) => activities.userValidate(activityInput),
      input,
    );

    // No preview URL could be read, so the browser and http assertions cannot run. The activity
    // still returns a plain result instead of throwing, and `runUserValidation` reports the
    // honest outcome for each affected assertion.
    expect(output.hasBlocked).toBe(true);
    expect(output.passed).toBe(false);
  });

  it("reports the exposed preview base URL, so the Proof Pack can name it", async () => {
    const runner = new FakeRunner();
    const { activities } = build(runner);
    const environment = new MockActivityEnvironment();

    const output: UserValidateActivityOutput = await environment.run(
      (activityInput: typeof input) => activities.userValidate(activityInput),
      input,
    );

    // SDD section 47. The Proof Pack names the preview a human can still open while the sandbox
    // lives. It must be the address the validator actually used.
    expect(output.previewUrl).toMatch(/^http/);
  });

  it("reports no preview URL when the sandbox could not expose one", async () => {
    const runner = new FakeRunner();
    const { activities } = build(runner, new NoExposeSandbox());
    const environment = new MockActivityEnvironment();

    const output: UserValidateActivityOutput = await environment.run(
      (activityInput: typeof input) => activities.userValidate(activityInput),
      input,
    );

    // A URL Factoree never exposed must never reach the Proof Pack. Null is the honest report.
    expect(output.previewUrl).toBeNull();
  });

  it("reports an unregistered validator runner as a configuration fault", async () => {
    const runner = new FakeRunner();
    const { activities } = build(runner);
    const environment = new MockActivityEnvironment();

    // SDD section 15 states `claude` as the default validator runner, and SDD section 69 gives
    // `ClaudeCodeRunner` to Phase 11. A stock configuration must fail as a repairable
    // configuration fault, not as an internal error.
    const promise = environment.run(
      (activityInput: typeof input) => activities.userValidate(activityInput),
      { ...input, runnerName: "claude" },
    );

    await expect(promise).rejects.toThrow(RunConfigurationError);
    await expect(promise).rejects.toThrow(/validator runner "claude"/);
    // The message names the registered runners, so an operator can repair the configuration.
    await expect(promise).rejects.toThrow(/opencode/);
  });
});

describe("the userValidate activity, a session that wrote no plan", () => {
  // A measured session wrote the plan on one pass and not on the next, from the same prompt.
  // Without a reminder every automated assertion is BLOCKED, and the Run proves nothing.
  it("asks the session once more, then reads the plan it wrote", async () => {
    const sandbox = new FakeSandbox();
    let reads = 0;
    sandbox.onExec = (command) => {
      if (command.file !== "cat") return { exitCode: 0, stdout: "", stderr: "" };
      reads += 1;
      // The first read finds nothing. The reminder makes the session write the plan.
      return reads === 1
        ? { exitCode: 1, stdout: "", stderr: "No such file" }
        : { exitCode: 0, stdout: planText, stderr: "" };
    };
    const runner = new FakeRunner();
    const { activities, results } = build(runner, sandbox);

    const output: UserValidateActivityOutput = await new MockActivityEnvironment().run(
      (activityInput: typeof input) => activities.userValidate(activityInput),
      input,
    );

    expect(runner.resumes).toHaveLength(1);
    expect(runner.resumes[0]?.prompt).toContain("You wrote no Validation Plan");
    // The plan of the second read decides the outcome, so the assertions are answered.
    expect(results.rows.every((row) => row.result !== "BLOCKED")).toBe(true);
    expect(output.results.length).toBeGreaterThan(0);
  });

  it("blocks the assertions when the reminder produces no plan either", async () => {
    const sandbox = new FakeSandbox();
    sandbox.onExec = (command) =>
      command.file === "cat"
        ? { exitCode: 1, stdout: "", stderr: "No such file" }
        : { exitCode: 0, stdout: "", stderr: "" };
    const runner = new FakeRunner();
    const { activities } = build(runner, sandbox);

    const output: UserValidateActivityOutput = await new MockActivityEnvironment().run(
      (activityInput: typeof input) => activities.userValidate(activityInput),
      input,
    );

    expect(runner.resumes).toHaveLength(1);
    expect(output.results.every((result) => result.result === "BLOCKED")).toBe(true);
  });
});

describe("the userValidate activity, a rejected Validation Plan (DI-15.23)", () => {
  // FAC-63: the validator wrote a browser assertion as a command check, the plan rules rejected
  // the whole plan, and the Run ended VALIDATION_BLOCKED with no assertion executed.
  const commandReason = 'is a "command" check, but the frozen method "browser" requires a "browser" check.';
  const pathReason = '"//evil.example/health", which is not a relative preview path';

  const run = (activities: ReturnType<typeof build>["activities"]): Promise<UserValidateActivityOutput> =>
    new MockActivityEnvironment().run(
      (activityInput: typeof input) => activities.userValidate(activityInput),
      input,
    );

  it("asks nothing more when the first plan is valid", async () => {
    const runner = new FakeRunner();
    const { activities, sessions, logLines } = build(runner);

    const output = await run(activities);

    expect(output.passed).toBe(true);
    expect(runner.runs).toHaveLength(1);
    expect(runner.resumes).toHaveLength(0);
    expect(sessions.rows.map((row) => row.idempotencyKey)).toEqual(["run:run-1:validator:1"]);
    expect(logLines.some((line) => line["message"] === "validation plan rejected; asking the validator to correct it")).toBe(false);
  });

  it("resumes the session once with every reason, then runs the corrected plan", async () => {
    const runner = new FakeRunner();
    const { activities, sessions, results, browser, logLines } = build(runner, planFiles(rejectedPlan, planText));

    const output = await run(activities);

    expect(runner.runs).toHaveLength(1);
    expect(runner.resumes).toHaveLength(1);
    const prompt = runner.resumes[0]!.prompt;
    expect(prompt).toContain(commandReason);
    expect(prompt).toContain(pathReason);
    expect(prompt).toContain('VAL-UI-001: frozen method "browser". Its entry must be a "browser" check.');
    expect(prompt).toContain('VAL-API-001: frozen method "http". Its entry must be a "http" check.');
    expect(prompt).toContain("/workspace/validation/plan-corrected.json");
    expect(prompt).toContain("full corrected Validation Plan");
    // The assertions of the corrected plan executed.
    expect(browser.calls).toHaveLength(1);
    expect(output.passed).toBe(true);
    expect(results.rows.map((row) => row.result)).toEqual(["PASS", "PASS"]);
    expect(sessions.rows.map((row) => row.idempotencyKey)).toEqual([
      "run:run-1:validator:1",
      "run:run-1:validator:1:plan-correction",
    ]);
    expect(sessions.rows[1]).toMatchObject({ role: "validator", attempt: 1 });
    const rejection = logLines.find((line) => line["message"] === "validation plan rejected; asking the validator to correct it");
    expect(JSON.stringify(rejection?.["reasons"])).toContain("VAL-UI-001");
    expect(JSON.stringify(rejection?.["reasons"])).toContain("VAL-API-001");
  });

  it("blocks every automated assertion with both reasons when the corrected plan is rejected too", async () => {
    const stillWrong = JSON.stringify({
      version: 1,
      entries: [{ assertionId: "VAL-UI-001", kind: "browser", steps: [{ action: "goto", path: "/" }] }],
    });
    const runner = new FakeRunner();
    const { activities, browser } = build(runner, planFiles(rejectedPlan, stillWrong));

    const output = await run(activities);

    expect(runner.resumes).toHaveLength(1);
    expect(browser.calls).toHaveLength(0);
    expect(output.hasBlocked).toBe(true);
    expect(output.hasFailure).toBe(false);
    for (const result of output.results) {
      expect(result.result).toBe("BLOCKED");
      expect(result.reason).toContain(`Factoree rejected the first Validation Plan: The Validation Plan entry for "VAL-UI-001" ${commandReason}`);
      expect(result.reason).toContain("It then rejected the corrected Validation Plan:");
      expect(result.reason).toContain("asserts nothing");
    }
  });

  it("names a missing corrected plan beside the first reason", async () => {
    const runner = new FakeRunner();
    const { activities } = build(runner, planFiles(rejectedPlan, null));

    const output = await run(activities);

    expect(output.results.every((result) => result.result === "BLOCKED")).toBe(true);
    expect(output.results[0]?.reason).toContain("The validator wrote no corrected Validation Plan.");
    expect(output.results[0]?.reason).toContain(commandReason);
  });

  // DI-21.688. The first fix run of anthology#37: `dotnet test` prints no name of a passed test, so
  // 13 passing checks failed on the name that the plan copied from the filter, and spent a repair.
  describe("an expected output that the plan copied from the test command", () => {
    const name = "Import_rejects_a_long_file";
    const command = `dotnet test App.slnx --filter "FullyQualifiedName=App.Tests.ImportTests.${name}"`;
    const plan = (expected: string): string =>
      JSON.stringify({ version: 1, entries: [{ assertionId: "VAL-TEST-001", kind: "command", command: { run: command, expectExitCode: 0, expectOutputContains: expected } }] });
    const contract = {
      ...storedContract,
      assertions: [
        { id: "VAL-TEST-001", rowId: "row-test-1", requirement: "AC-1", statement: "A long file is rejected.", method: "test" as const, evidence: ["test-report" as const], preconditions: [] },
      ],
    };
    const dotnet = (corrected: string | null): FakeSandbox => {
      const sandbox = planFiles(plan(name), corrected);
      const files = sandbox.onExec!;
      sandbox.onExec = (command) =>
        [command.file, ...command.args].join(" ").includes("dotnet test")
          ? { exitCode: 0, stdout: "Passed!  - Failed:     0, Passed:     1, Skipped:     0, Total:     1", stderr: "" }
          : files(command);
      return sandbox;
    };

    it("goes back to the validator before the check runs", async () => {
      const runner = new FakeRunner();
      const { activities } = build(runner, dotnet(plan("Passed!")), contract);

      const output = await run(activities);

      expect(runner.resumes).toHaveLength(1);
      expect(runner.resumes[0]!.prompt).toContain(`expects the output "${name}", which it copied from its own command`);
      expect(output.results.map((result) => result.result)).toEqual(["PASS"]);
    });

    it("keeps the first plan when the validator writes no usable correction", async () => {
      const runner = new FakeRunner();
      const { activities } = build(runner, dotnet(null), contract);

      const output = await run(activities);

      expect(runner.resumes).toHaveLength(1);
      // The check ran, so the reason is that of the check and not of a rejected plan.
      expect(output.results.map((result) => result.result)).toEqual(["FAIL"]);
      expect(output.results[0]!.reason).toContain("its output did not hold");
    });
  });

  it("starts one fresh session with the correction when the CLI named no session", async () => {
    // The runner names the session by its process, so no CLI session exists to resume.
    const runner = new FakeRunner("opencode", {
      session: { sessionId: "process-fake", processId: "process-fake", runner: "opencode" },
    });
    const { activities, executions, sessions, results } = build(
      runner,
      planFiles(rejectedPlan, planText, () => runner.runs.length > 1),
    );

    const output = await run(activities);

    expect(runner.resumes).toHaveLength(0);
    expect(runner.runs).toHaveLength(2);
    const fresh = runner.runs[1]!;
    expect(fresh.prompt).toContain("# User Validator instructions");
    expect(fresh.prompt).toContain("# Validation Plan correction");
    expect(fresh.prompt).toContain(commandReason);
    expect(fresh.prompt).toContain("/workspace/validation/plan-corrected.json");
    expect(fresh.prompt).not.toContain("/workspace/validation/plan.json");
    expect(fresh.promptVersion).toBe("user-validator@17+user-validator-plan-correction@1");
    expect(output.passed).toBe(true);
    expect(results.rows.map((row) => row.result)).toEqual(["PASS", "PASS"]);
    expect(executions.rows.map((row) => row.idempotencyKey)).toEqual([
      "run:run-1:validator:1",
      "run:run-1:validator:1:plan-correction",
    ]);
    expect(sessions.rows).toHaveLength(2);
  });

  it("starts one fresh session when the CLI never named the session", async () => {
    // docs/specs/agent-reattach.md, DI-15.24. Only a session with no CLI session id cannot resume.
    const runner = new FakeRunner("opencode", { session: { sessionId: "process-fake", processId: "process-fake", runner: "opencode" } });
    const { activities } = build(runner, planFiles(rejectedPlan, planText, () => runner.runs.length > 1));

    const output = await run(activities);

    expect(runner.resumes).toHaveLength(0);
    expect(runner.runs).toHaveLength(2);
    expect(runner.runs[1]!.prompt).toContain("# Validation Plan correction");
    expect(output.passed).toBe(true);
  });

  it("starts one fresh session when the resume fails and writes no plan", async () => {
    class FailingResumeRunner extends FakeRunner {
      override async resume(resumeInput: AgentResumeInput): Promise<AgentRunResult> {
        const result = await super.resume(resumeInput);
        return { ...result, completed: false, exitCode: 1 };
      }
    }
    const runner = new FailingResumeRunner();
    const { activities } = build(runner, planFiles(rejectedPlan, planText, () => runner.runs.length > 1));

    const output = await run(activities);

    expect(runner.resumes).toHaveLength(1);
    expect(runner.runs).toHaveLength(2);
    expect(runner.runs[1]!.prompt).toContain("# Validation Plan correction");
    expect(output.passed).toBe(true);
  });

  // docs/specs/provider-unreachable.md. An outage on the resume is not a failed resume that a
  // fresh session can fix: the fresh session would meet the same outage, and the workflow retries.
  class UnreachableResumeRunner extends FakeRunner {
    override async resume(resumeInput: AgentResumeInput): Promise<AgentRunResult> {
      const result = await super.resume(resumeInput);
      return {
        ...result,
        completed: false,
        exitCode: 1,
        outcome: "unreachable",
        failureKind: "PROVIDER_UNREACHABLE",
        summary: "getaddrinfo EAI_AGAIN api.example.test",
      };
    }
  }

  it("starts no fresh session when the correction resume cannot reach the provider", async () => {
    const runner = new UnreachableResumeRunner();
    const { activities, browser, results, sessions } = build(runner, planFiles(rejectedPlan, planText, () => runner.runs.length > 1));

    const output = await run(activities);

    expect(runner.resumes).toHaveLength(1);
    expect(runner.runs).toHaveLength(1);
    expect(output.providerUnreachable).toEqual({ summary: "getaddrinfo EAI_AGAIN api.example.test" });
    expect(output.passed).toBe(false);
    expect(output.hasFailure).toBe(false);
    expect(output.results).toEqual([]);
    expect(browser.calls).toHaveLength(0);
    expect(results.rows).toHaveLength(0);
    expect(sessions.rows.map((row) => row.idempotencyKey)).toEqual([
      "run:run-1:validator:1",
      "run:run-1:validator:1:plan-correction",
    ]);
  });

  it("returns the outage of a fresh correction session when the session could not be resumed", async () => {
    // The runner names the session by its process, so the correction starts one fresh session,
    // and that session cannot reach the provider.
    class UnreachableFreshRunner extends FakeRunner {
      override async run(runInput: AgentRunInput): Promise<AgentRunResult> {
        const result = await super.run(runInput);
        return this.runs.length === 1
          ? result
          : { ...result, completed: false, exitCode: 1, outcome: "unreachable", failureKind: "PROVIDER_UNREACHABLE", summary: "EAI_AGAIN" };
      }
    }
    const runner = new UnreachableFreshRunner("opencode", {
      session: { sessionId: "process-fake", processId: "process-fake", runner: "opencode" },
    });
    const { activities, browser, results } = build(runner, planFiles(rejectedPlan, planText, () => runner.runs.length > 1));

    const output = await run(activities);

    expect(runner.resumes).toHaveLength(0);
    expect(runner.runs).toHaveLength(2);
    expect(output.providerUnreachable).toEqual({ summary: "EAI_AGAIN" });
    expect(browser.calls).toHaveLength(0);
    expect(results.rows).toHaveLength(0);
  });

  it("starts no fresh session when the correction resume hung", async () => {
    class HungResumeRunner extends FakeRunner {
      override async resume(resumeInput: AgentResumeInput): Promise<AgentRunResult> {
        const result = await super.resume(resumeInput);
        return { ...result, completed: false, exitCode: 1, outcome: "hung" };
      }
    }
    const runner = new HungResumeRunner();
    const { activities, results } = build(runner, planFiles(rejectedPlan, planText, () => runner.runs.length > 1));

    const output = await run(activities);

    expect(runner.runs).toHaveLength(1);
    expect(output.hang).toMatchObject({ silenceLimitMs: 600_000 });
    expect(output.providerUnreachable).toBeUndefined();
    expect(results.rows).toHaveLength(0);
  });
});

describe("the userValidate activity, a selector re-check (docs/specs/by-eye-criteria-and-selector-recheck.md)", () => {
  const strictFailure: BrowserRunResult = {
    passed: false,
    steps: [
      { index: 0, action: "goto", passed: true, detail: "Opened /." },
      { index: 1, action: "expectText", passed: false, detail: "strict mode violation" },
    ],
    consoleLines: [],
    network: [],
    artifacts: [{ kind: "screenshot", name: "final", contentType: "image/png", bytes: new Uint8Array([7]) }],
    failureReason: "locator.textContent: Error: strict mode violation: locator('h1') resolved to 2 elements:",
    selectorFailure: { index: 1, action: "expectText", selector: "h1", kind: "strict_mode" },
    pageHtml: "<html><body><h1>Welcome</h1><h1>Welcome back</h1></body></html>",
  };
  const answer = (text: string): string =>
    JSON.stringify({
      entries: [
        {
          assertionId: "VAL-UI-001",
          kind: "browser",
          steps: [
            { action: "goto", path: "/" },
            { action: "expectText", selector: 'role=heading[name="Welcome"]', text },
          ],
        },
      ],
    });
  const sandboxAnswering = (corrected: string | null, written: () => boolean = () => true): FakeSandbox => {
    const sandbox = new FakeSandbox();
    sandbox.onExec = (command) => {
      if (command.file !== "cat") return { exitCode: 0, stdout: "", stderr: "" };
      const path = command.args[0] ?? "";
      if (path.endsWith("/plan.json")) return { exitCode: 0, stdout: planText, stderr: "" };
      if (/\/selector-recheck\/corrected-entries-[0-9a-f]{16}\.json$/.test(path) && corrected !== null && written()) {
        return { exitCode: 0, stdout: corrected, stderr: "" };
      }
      return { exitCode: 1, stdout: "", stderr: "No such file" };
    };
    return sandbox;
  };
  const scriptBrowser = (browser: ReturnType<typeof build>["browser"], results: BrowserRunResult[]): void => {
    const queue = [...results];
    browser.run = (scenario) => {
      browser.calls.push(scenario);
      return Promise.resolve(queue.shift() ?? passingBrowserResult);
    };
  };
  const run = (activities: ReturnType<typeof build>["activities"]): Promise<UserValidateActivityOutput> =>
    new MockActivityEnvironment().run((activityInput: typeof input) => activities.userValidate(activityInput), input);

  it("resumes the validator once after the rerun, runs the corrected entry, and logs the result", async () => {
    const runner = new FakeRunner();
    const sandbox = sandboxAnswering(answer("Welcome"));
    const { activities, browser, results, sessions, logLines } = build(runner, sandbox);
    scriptBrowser(browser, [strictFailure, strictFailure, passingBrowserResult]);

    const output = await run(activities);

    // The first run, the rerun of run-recovery.md, then the corrected entry.
    expect(browser.calls).toHaveLength(3);
    expect(browser.calls[2]!.steps[1]).toEqual({ action: "expectText", selector: 'role=heading[name="Welcome"]', text: "Welcome" });
    expect(runner.resumes).toHaveLength(1);
    const prompt = runner.resumes[0]!.prompt;
    expect(prompt).toContain("# Selector re-check");
    expect(prompt).toContain("strict mode violation");
    expect(prompt).toContain("step 2, expectText `h1`");
    expect(prompt).toContain("/workspace/validation/selector-recheck/VAL-UI-001-final.png");
    expect(sandbox.files.get("/workspace/validation/selector-recheck/VAL-UI-001.html")).toBe(strictFailure.pageHtml);
    expect(output.passed).toBe(true);
    expect(results.rows.map((row) => row.result)).toEqual(["PASS", "PASS"]);
    expect(results.rows[0]!.reason).toMatch(/^After one selector re-check: /);
    expect(sessions.rows.map((row) => row.idempotencyKey)).toEqual([
      "run:run-1:validator:1",
      "run:run-1:validator:1:selector-recheck",
    ]);
    expect(logLines.find((line) => line["message"] === "selector re-check started")?.["assertion_ids"]).toEqual(["VAL-UI-001"]);
    expect(logLines.find((line) => line["message"] === "selector re-check finished")).toMatchObject({ assertion_id: "VAL-UI-001", result: "PASS" });
  });

  it("rejects a corrected entry that changes an expectText value, and the original failure stands", async () => {
    const runner = new FakeRunner();
    const { activities, browser, logLines } = build(runner, sandboxAnswering(answer("Welcome back")));
    scriptBrowser(browser, [strictFailure, strictFailure]);

    const output = await run(activities);

    expect(browser.calls).toHaveLength(2);
    expect(output.hasFailure).toBe(true);
    expect(output.results[0]!.result).toBe("FAIL");
    expect(output.results[0]!.reason).toContain("strict mode violation");
    expect(output.results[0]!.reason).toContain("the corrected entry changes more than its selector fields");
    expect(logLines.some((line) => line["message"] === "selector re-check rejected; the failure stands")).toBe(true);
  });

  it("starts no fresh session when the selector re-check resume cannot reach the provider", async () => {
    // docs/specs/provider-unreachable.md. The pass reports the outage, so the workflow retries it
    // instead of a fresh session meeting the same outage or a repair starting on the stood-down failure.
    class UnreachableResumeRunner extends FakeRunner {
      override async resume(resumeInput: AgentResumeInput): Promise<AgentRunResult> {
        const result = await super.resume(resumeInput);
        return { ...result, completed: false, exitCode: 1, outcome: "unreachable", failureKind: "PROVIDER_UNREACHABLE", summary: "EAI_AGAIN" };
      }
    }
    const runner = new UnreachableResumeRunner();
    const { activities, browser, results } = build(runner, sandboxAnswering(answer("Welcome"), () => runner.runs.length > 1));
    scriptBrowser(browser, [strictFailure, strictFailure, passingBrowserResult]);

    const output = await run(activities);

    expect(runner.resumes).toHaveLength(1);
    expect(runner.runs).toHaveLength(1);
    // The first run and the rerun only. The corrected entry never ran.
    expect(browser.calls).toHaveLength(2);
    expect(output.providerUnreachable).toEqual({ summary: "EAI_AGAIN" });
    expect(output.passed).toBe(false);
    expect(output.hasFailure).toBe(false);
    expect(output.results).toEqual([]);
    expect(results.rows).toHaveLength(0);
  });

  it("starts one fresh session when the selector re-check resume fails for another reason", async () => {
    class FailingResumeRunner extends FakeRunner {
      override async resume(resumeInput: AgentResumeInput): Promise<AgentRunResult> {
        const result = await super.resume(resumeInput);
        return { ...result, completed: false, exitCode: 1 };
      }
    }
    const runner = new FailingResumeRunner();
    const { activities, browser } = build(runner, sandboxAnswering(answer("Welcome"), () => runner.runs.length > 1));
    scriptBrowser(browser, [strictFailure, strictFailure, passingBrowserResult]);

    const output = await run(activities);

    expect(runner.resumes).toHaveLength(1);
    expect(runner.runs).toHaveLength(2);
    expect(runner.runs[1]!.prompt).toContain("# Selector re-check");
    expect(output.providerUnreachable).toBeUndefined();
    expect(output.passed).toBe(true);
  });

  it("asks for no re-check when a run failed for a reason other than its selector", async () => {
    const runner = new FakeRunner();
    const { activities, browser } = build(runner, sandboxAnswering(answer("Welcome")));
    const wrongText: BrowserRunResult = { ...strictFailure, failureReason: 'Expected h1 to contain text "Welcome".', selectorFailure: null, pageHtml: null };
    scriptBrowser(browser, [strictFailure, wrongText]);

    const output = await run(activities);

    expect(runner.resumes).toHaveLength(0);
    expect(browser.calls).toHaveLength(2);
    expect(output.results[0]!.result).toBe("FAIL");
  });
});

describe("the userValidate activity, for-your-eye screenshots (docs/specs/by-eye-criteria-and-selector-recheck.md)", () => {
  const eye = { id: "AC-R3", statement: "The page follows the screenshot's colours.", route: "/events" };
  const run = (activities: ReturnType<typeof build>["activities"]): Promise<UserValidateActivityOutput> =>
    new MockActivityEnvironment().run(
      (activityInput: typeof input & { forYourEye: (typeof eye)[] }) => activities.userValidate(activityInput),
      { ...input, forYourEye: [eye] },
    );

  it("loads the route after the plan and stores its screenshot as evidence of no assertion", async () => {
    const { activities, browser, evidence } = build(new FakeRunner());

    const output = await run(activities);

    expect(output.passed).toBe(true);
    expect(output.results).toHaveLength(2);
    expect(browser.calls.at(-1)!.steps).toEqual([{ action: "goto", path: "/events" }]);
    const row = evidence.rows.find((candidate) => candidate.source === "for-your-eye:AC-R3:screenshot");
    expect(row).toMatchObject({ validationAssertionId: null, kind: "screenshot" });
    expect(row!.storageRef).not.toBeNull();
    expect(row!.metadata).toMatchObject({ forYourEye: "AC-R3", route: "/events", attempt: 1, captured: true });
  });

  it("records a failed capture as a reason, never as a failure of the run", async () => {
    const { activities, browser, evidence } = build(new FakeRunner());
    const queue = [passingBrowserResult];
    browser.run = (scenario) => {
      browser.calls.push(scenario);
      return Promise.resolve(
        queue.shift() ?? { ...passingBrowserResult, passed: false, failureReason: "The page `/events` did not load within 30 s." },
      );
    };

    const output = await run(activities);

    expect(output.passed).toBe(true);
    const row = evidence.rows.find((candidate) => candidate.source === "for-your-eye:AC-R3:screenshot");
    expect(row).toMatchObject({ storageRef: null });
    expect(row!.metadata).toMatchObject({ captured: false, reason: "The page `/events` did not load within 30 s." });
  });

  it("keeps what the browser saw on a white page: blank, console errors and failed requests", async () => {
    const { activities, browser, evidence } = build(new FakeRunner());
    const queue = [passingBrowserResult];
    browser.run = (scenario) => {
      browser.calls.push(scenario);
      return Promise.resolve(
        queue.shift() ?? {
          ...passingBrowserResult,
          blankPage: true,
          consoleLines: ["log: boot", "error: Failed to load resource: the server responded with a status of 401"],
          network: [
            { method: "GET", url: `${scenario.baseUrl}/events`, status: 200 },
            { method: "GET", url: `${scenario.baseUrl}/api/me?x=1`, status: 401 },
            { method: "GET", url: "https://cdn.example.org/app.js", status: null },
          ],
        },
      );
    };

    await run(activities);

    const row = evidence.rows.find((candidate) => candidate.source === "for-your-eye:AC-R3:screenshot");
    expect(row!.metadata).toMatchObject({
      captured: true,
      notes: [
        "the page shows no text and no image",
        "console error: Failed to load resource: the server responded with a status of 401",
        "GET /api/me?x=1 401",
        "GET https://cdn.example.org/app.js failed",
      ],
    });
  });
});

describe("the userValidate activity, the keys and directories of a retry (docs/specs/provider-unreachable.md, plan section 8)", () => {
  // The workflow carries (afterHang, unreachableRetry) as 0, 1 and 2 in the first series and as
  // after-hang with no number, then 3 and 4, after a hang. The activity must write each session
  // under a name of its own, so a retry never reads the plan of another session or upserts its row.
  const variants: Array<{ label: string; afterHang?: boolean; unreachableRetry?: number }> = [
    { label: "retry 1", unreachableRetry: 1 },
    { label: "retry 2", unreachableRetry: 2 },
    { label: "after a hang", afterHang: true },
    { label: "after a hang, retry 3", afterHang: true, unreachableRetry: 3 },
    { label: "after a hang, retry 4", afterHang: true, unreachableRetry: 4 },
  ];
  const effective = (variant: { afterHang?: boolean; unreachableRetry?: number }): { afterHang: boolean; retry: number } => {
    const retry = variant.unreachableRetry ?? 0;
    return { afterHang: variant.afterHang === true || retry > 0, retry };
  };

  /** A sandbox that answers the plan, the corrected plan and the corrected entries by pattern, whatever the retry. */
  const retrySandbox = (options: { first: string; corrected?: string | null; answer?: string; written?: () => boolean }): FakeSandbox => {
    const sandbox = new FakeSandbox();
    const written = options.written ?? ((): boolean => true);
    sandbox.onExec = (command) => {
      if (command.file !== "cat") return { exitCode: 0, stdout: "", stderr: "" };
      const path = command.args[0] ?? "";
      if (/\/validation\/plan[^/]*-corrected\.json$/.test(path)) {
        return options.corrected !== undefined && options.corrected !== null && written()
          ? { exitCode: 0, stdout: options.corrected, stderr: "" }
          : { exitCode: 1, stdout: "", stderr: "No such file" };
      }
      if (/\/validation\/plan[^/]*\.json$/.test(path)) return { exitCode: 0, stdout: options.first, stderr: "" };
      if (/\/selector-recheck[^/]*\/corrected-entries-[0-9a-f]{16}\.json$/.test(path) && options.answer !== undefined && written()) {
        return { exitCode: 0, stdout: options.answer, stderr: "" };
      }
      return { exitCode: 1, stdout: "", stderr: "No such file" };
    };
    return sandbox;
  };
  const runVariant = (
    activities: ReturnType<typeof build>["activities"],
    variant: { afterHang?: boolean; unreachableRetry?: number },
  ): Promise<UserValidateActivityOutput> =>
    new MockActivityEnvironment().run(
      (activityInput: typeof input & { afterHang?: boolean; unreachableRetry?: number }) => activities.userValidate(activityInput),
      {
        ...input,
        ...(variant.afterHang === true ? { afterHang: true } : {}),
        ...(variant.unreachableRetry === undefined ? {} : { unreachableRetry: variant.unreachableRetry }),
      },
    );

  it.each(variants)("corrects a rejected plan under its own keys and files, $label", async (variant) => {
    const { afterHang, retry } = effective(variant);
    const planName = validatorPlanName(afterHang, retry);
    const runner = new FakeRunner();
    const { activities, sessions, executions } = build(runner, retrySandbox({ first: rejectedPlan, corrected: planText }));

    const output = await runVariant(activities, variant);

    expect(output.passed).toBe(true);
    // The first session reads its own plan file, and the correction names its own corrected file.
    expect(runner.runs[0]!.prompt).toContain(`/workspace/validation/${planName}.json`);
    expect(runner.resumes[0]!.prompt).toContain(`/workspace/validation/${planName}-corrected.json`);
    expect(runner.resumes[0]!.prompt).not.toContain("/workspace/validation/plan-corrected.json");
    const keys = [agentSessionKey("run-1", "validator", 1, afterHang, retry), planCorrectionSessionKey("run-1", 1, afterHang, retry)];
    expect(sessions.rows.map((row) => row.idempotencyKey)).toEqual(keys);
    expect(executions.rows.map((row) => row.idempotencyKey)).toEqual([keys[0]]);
    // Neither key is a key of the first session of the step.
    expect(keys).not.toContain(agentSessionKey("run-1", "validator", 1, false, 0));
    expect(keys).not.toContain(planCorrectionSessionKey("run-1", 1, false, 0));
  });

  it.each(variants)("starts the fresh correction under its own key and file, $label", async (variant) => {
    const { afterHang, retry } = effective(variant);
    const planName = validatorPlanName(afterHang, retry);
    // The CLI named no session, so the correction starts one fresh session.
    const runner = new FakeRunner("opencode", { session: { sessionId: "process-fake", processId: "process-fake", runner: "opencode" } });
    const { activities, sessions, executions } = build(
      runner,
      retrySandbox({ first: rejectedPlan, corrected: planText, written: () => runner.runs.length > 1 }),
    );

    const output = await runVariant(activities, variant);

    expect(output.passed).toBe(true);
    expect(runner.runs).toHaveLength(2);
    expect(runner.runs[1]!.prompt).toContain(`/workspace/validation/${planName}-corrected.json`);
    expect(runner.runs[1]!.prompt).not.toContain(`/workspace/validation/${planName}.json`);
    expect(executions.rows.map((row) => row.idempotencyKey)).toEqual([
      agentSessionKey("run-1", "validator", 1, afterHang, retry),
      planCorrectionSessionKey("run-1", 1, afterHang, retry),
    ]);
    expect(sessions.rows).toHaveLength(2);
  });

  it("gives every variant a correction key and a corrected file that no other variant uses", () => {
    const all = [{ label: "first session" } as { label: string; afterHang?: boolean; unreachableRetry?: number }, ...variants].map(effective);
    const keys = all.map(({ afterHang, retry }) => planCorrectionSessionKey("run-1", 1, afterHang, retry));
    const files = all.map(({ afterHang, retry }) => `${validatorPlanName(afterHang, retry)}-corrected.json`);
    expect(new Set(keys).size).toBe(all.length);
    expect(new Set(files).size).toBe(all.length);
  });

  describe("a selector re-check", () => {
    const strictFailure: BrowserRunResult = {
      passed: false,
      steps: [
        { index: 0, action: "goto", passed: true, detail: "Opened /." },
        { index: 1, action: "expectText", passed: false, detail: "strict mode violation" },
      ],
      consoleLines: [],
      network: [],
      artifacts: [{ kind: "screenshot", name: "final", contentType: "image/png", bytes: new Uint8Array([7]) }],
      failureReason: "locator.textContent: Error: strict mode violation: locator('h1') resolved to 2 elements:",
      selectorFailure: { index: 1, action: "expectText", selector: "h1", kind: "strict_mode" },
      pageHtml: "<html><body><h1>Welcome</h1><h1>Welcome back</h1></body></html>",
    };
    const answer = JSON.stringify({
      entries: [
        {
          assertionId: "VAL-UI-001",
          kind: "browser",
          steps: [
            { action: "goto", path: "/" },
            { action: "expectText", selector: 'role=heading[name="Welcome"]', text: "Welcome" },
          ],
        },
      ],
    });
    const script = (browser: ReturnType<typeof build>["browser"]): void => {
      const queue: BrowserRunResult[] = [strictFailure, strictFailure, passingBrowserResult];
      browser.run = (scenario) => {
        browser.calls.push(scenario);
        return Promise.resolve(queue.shift() ?? passingBrowserResult);
      };
    };

    it.each(variants)("writes into its own directory and records its own key, $label", async (variant) => {
      const { afterHang, retry } = effective(variant);
      const directory = `/workspace/validation/${selectorRecheckDirectoryName(afterHang, retry)}`;
      const runner = new FakeRunner();
      const sandbox = retrySandbox({ first: planText, answer });
      const { activities, browser, sessions } = build(runner, sandbox);
      script(browser);

      const output = await runVariant(activities, variant);

      expect(output.passed).toBe(true);
      const prompt = runner.resumes[0]!.prompt;
      expect(prompt).toContain(`${directory}/VAL-UI-001-final.png`);
      expect(prompt).not.toContain("/workspace/validation/selector-recheck/");
      expect(sandbox.files.get(`${directory}/VAL-UI-001.html`)).toBe(strictFailure.pageHtml);
      const keys = [agentSessionKey("run-1", "validator", 1, afterHang, retry), selectorRecheckSessionKey("run-1", 1, afterHang, retry)];
      expect(sessions.rows.map((row) => row.idempotencyKey)).toEqual(keys);
      expect(keys).not.toContain(agentSessionKey("run-1", "validator", 1, false, 0));
      expect(keys).not.toContain(selectorRecheckSessionKey("run-1", 1, false, 0));
    });
  });
});
