import { describe, expect, it } from "vitest";
import { FakeSandbox } from "../support/fake-sandbox.js";
import { Redactor } from "~/telemetry/redaction.js";
import { createLogger } from "~/telemetry/logger.js";
import {
  executeBrowserAssertion,
  runUserValidation,
  type UserValidatorDependencies,
  type UserValidationInput,
} from "~/domain/validation/user-validator.js";
import type { ValidationContract, ValidationAssertion } from "~/domain/validation/validation-contract.js";
import type { PreviewConfig } from "~/domain/runs/project-runtime-config.js";
import type { BrowserDriver, BrowserRunResult, BrowserScenario } from "~/domain/validation/browser-driver.js";
import type { HttpValidationFetch } from "~/domain/validation/http-validation.js";
import { DEFAULT_BROWSER_LIMITS } from "~/domain/validation/browser-limits.js";
import type { PreviewHandle, ReadinessProbe } from "~/domain/runs/preview.js";

const ref = { id: "sandbox-1", adapter: "fake", workspacePath: "/workspace" };

const previewConfig: PreviewConfig = {
  enabled: true,
  command: "npm run dev -- --port 8080",
  readyUrl: "http://127.0.0.1:8080/health",
  timeoutSeconds: 5,
};

const browserAssertion: ValidationAssertion = {
  id: "VAL-UI-001",
  requirement: "AC-1",
  statement: "The dashboard shows the user's name after login.",
  method: "browser",
  evidence: ["screenshot", "network", "assertion-log", "console"],
  preconditions: [],
};

const httpAssertion: ValidationAssertion = {
  id: "VAL-API-001",
  requirement: "AC-2",
  statement: "GET /health returns 200.",
  method: "http",
  evidence: ["request-response"],
  preconditions: [],
};

const manualAssertion: ValidationAssertion = {
  id: "VAL-MAN-001",
  requirement: "AC-3",
  statement: "The email arrives in the inbox of a real user.",
  method: "manual",
  evidence: ["human-confirmation"],
  preconditions: [],
};

const contract: ValidationContract = {
  version: 1,
  runId: "run-1",
  workItem: "FAC-1",
  goal: "Ship the dashboard.",
  assertions: [browserAssertion, httpAssertion, manualAssertion],
};

const planFor = (contractRef: ValidationContract): string =>
  JSON.stringify({
    version: 1,
    entries: [
      {
        assertionId: contractRef.assertions[0]!.id,
        kind: "browser",
        steps: [
          { action: "goto", path: "/" },
          { action: "expectText", selector: "h1", text: "Welcome" },
        ],
      },
      {
        assertionId: contractRef.assertions[1]!.id,
        kind: "http",
        request: {
          method: "GET",
          path: "/health",
          headers: {},
          body: null,
          expectStatus: 200,
          expectBodyContains: null,
        },
      },
    ],
  });

const passingBrowserResult: BrowserRunResult = {
  passed: true,
  steps: [{ index: 0, action: "goto", passed: true, detail: "navigated to /" }],
  consoleLines: ["ready"],
  network: [{ method: "GET", url: "/", status: 200 }],
  artifacts: [{ kind: "screenshot", name: "final", contentType: "image/png", bytes: new Uint8Array([1]) }],
  failureReason: null,
};

class FakeBrowserDriver implements BrowserDriver {
  signIn: BrowserDriver["signIn"] = () => Promise.reject(new Error("this fake signs in no account"));
  readonly name = "fake-browser";
  readonly calls: BrowserScenario[] = [];
  result: BrowserRunResult = passingBrowserResult;

  run(scenario: BrowserScenario): Promise<BrowserRunResult> {
    this.calls.push(scenario);
    return Promise.resolve(this.result);
  }
}

const okFetch: HttpValidationFetch = () =>
  Promise.resolve({ status: 200, headers: {}, body: "ok" });

const readyProbe: ReadinessProbe = () => Promise.resolve({ status: 200 });

const buildDeps = (overrides: Partial<UserValidatorDependencies> = {}): UserValidatorDependencies & {
  sandbox: FakeSandbox;
  browser: FakeBrowserDriver;
} => {
  const sandbox = overrides.sandbox as FakeSandbox | undefined ?? new FakeSandbox();
  const browser = overrides.browser as FakeBrowserDriver | undefined ?? new FakeBrowserDriver();
  return {
    sandbox,
    browser,
    fetchImpl: overrides.fetchImpl ?? okFetch,
    probe: overrides.probe ?? readyProbe,
    redactor: overrides.redactor ?? new Redactor(),
    logger: overrides.logger ?? createLogger({ level: "error", redactor: new Redactor() }),
  };
};

const buildInput = (overrides: Partial<UserValidationInput> = {}): UserValidationInput => ({
  runId: "run-1",
  tenantId: "tenant-1",
  ref,
  primaryPath: "/workspace/primary",
  contract,
  preview: previewConfig,
  planText: planFor(contract),
  environment: {},
  timeoutMs: 5_000,
  ...overrides,
});

describe("runUserValidation", () => {
  it("passes a Run whose browser and HTTP assertions both hold", async () => {
    const deps = buildDeps();
    const input = buildInput();
    const outcome = await runUserValidation(deps, input);

    expect(outcome.outcomes.map((entry) => entry.result)).toEqual(["PASS", "PASS", "MANUAL_REQUIRED"]);
    expect(outcome.passed).toBe(false);
  });

  it("produces the evidence kinds the frozen assertion requires", async () => {
    const deps = buildDeps();
    const input = buildInput();
    const outcome = await runUserValidation(deps, input);

    const browserOutcome = outcome.outcomes.find((entry) => entry.assertionId === "VAL-UI-001")!;
    expect(browserOutcome.artifacts.map((a) => a.kind).sort()).toEqual([
      "assertion-log",
      "console",
      "network",
      "screenshot",
    ]);
  });

  it("fails a passing scenario that produced no required screenshot", async () => {
    const browser = new FakeBrowserDriver();
    browser.result = { ...passingBrowserResult, artifacts: [] };
    const deps = buildDeps({ browser });
    const input = buildInput();
    const outcome = await runUserValidation(deps, input);

    const browserOutcome = outcome.outcomes.find((entry) => entry.assertionId === "VAL-UI-001")!;
    expect(browserOutcome.result).toBe("FAIL");
    expect(browserOutcome.reason).toContain("screenshot");
  });

  it("reports MANUAL_REQUIRED for a manual assertion and runs nothing", async () => {
    const browser = new FakeBrowserDriver();
    const deps = buildDeps({ browser });
    const input = buildInput();
    const outcome = await runUserValidation(deps, input);

    const manual = outcome.outcomes.find((entry) => entry.assertionId === "VAL-MAN-001")!;
    expect(manual.result).toBe("MANUAL_REQUIRED");
    expect(manual.artifacts).toHaveLength(0);
    expect(outcome.passed).toBe(false);
  });

  it("blocks every automated assertion when the plan is absent", async () => {
    const deps = buildDeps();
    const input = buildInput({ planText: null });
    const outcome = await runUserValidation(deps, input);

    expect(outcome.outcomes.map((e) => e.result)).toEqual(["BLOCKED", "BLOCKED", "MANUAL_REQUIRED"]);
  });

  it("blocks every automated assertion when the plan is not valid", async () => {
    const deps = buildDeps();
    const input = buildInput({ planText: "{" });
    const outcome = await runUserValidation(deps, input);

    expect(outcome.outcomes.map((e) => e.result)).toEqual(["BLOCKED", "BLOCKED", "MANUAL_REQUIRED"]);
  });

  it("blocks a browser assertion when the repository configures no preview", async () => {
    const deps = buildDeps();
    const input = buildInput({ preview: null });
    const outcome = await runUserValidation(deps, input);

    expect(outcome.outcomes[0]!.result).toBe("BLOCKED");
    expect(outcome.outcomes[0]!.reason).toContain(".factoree/config.yaml");
  });

  it("blocks the browser and HTTP assertions when the preview never becomes ready", async () => {
    const sandbox = new FakeSandbox();
    const deps = buildDeps({
      sandbox,
      probe: () => Promise.resolve(null),
    });
    const input = buildInput({ timeoutMs: 1_000 });
    // The preview's own timeout is shrunk to zero, so it never becomes ready.
    const outcome = await runUserValidation(deps, {
      ...input,
      preview: { ...previewConfig, timeoutSeconds: 0 },
    });

    expect(outcome.outcomes[0]!.result).toBe("BLOCKED");
    expect(outcome.outcomes[0]!.artifacts.some((a) => a.kind === "console")).toBe(true);
  });

  // DI-21.736. The app moves the row that the probe reads, so without the app the check can never pass.
  it("runs the app for a probe entry whose setup is a command, and blocks it when the app does not start", async () => {
    const assertion: ValidationAssertion = { id: "VAL-CMD-001", requirement: "AC-1", statement: "A queued note is stored.", method: "command", evidence: ["command-output"], preconditions: [] };
    const input = buildInput({
      contract: { ...contract, assertions: [assertion] },
      planText: JSON.stringify({
        version: 1,
        entries: [{ assertionId: assertion.id, kind: "probe", probe: "db", input: "SELECT text FROM notes", expectOutputContains: "note", setup: [{ command: "make queue-note" }] }],
      }),
      probes: [{ name: "db", run: "read-db", description: "Runs one SQL query." }],
    });
    const sandbox = new FakeSandbox();
    await runUserValidation(buildDeps({ sandbox }), input);
    expect(sandbox.calls.some((call) => call.startsWith("startProcess"))).toBe(true);

    const stopped = await runUserValidation(buildDeps({ probe: () => Promise.resolve(null) }), { ...input, preview: { ...previewConfig, timeoutSeconds: 0 } });
    expect(stopped.outcomes[0]!.result).toBe("BLOCKED");
  });

  it("stops the preview even when a step throws", async () => {
    const sandbox = new FakeSandbox();
    const browser = new FakeBrowserDriver();
    browser.run = () => {
      throw new Error("boom");
    };
    const deps = buildDeps({ sandbox, browser });
    const input = buildInput();

    await expect(runUserValidation(deps, input)).rejects.toThrow("boom");

    expect(sandbox.calls.filter((c) => c === "cancelProcess")).toHaveLength(1);
  });

  it("returns the results in the order of the frozen contract", async () => {
    const deps = buildDeps();
    // Plan entries reversed relative to the contract order.
    const reversedPlan = JSON.stringify({
      version: 1,
      entries: [
        {
          assertionId: contract.assertions[1]!.id,
          kind: "http",
          request: {
            method: "GET",
            path: "/health",
            headers: {},
            body: null,
            expectStatus: 200,
            expectBodyContains: null,
          },
        },
        {
          assertionId: contract.assertions[0]!.id,
          kind: "browser",
          steps: [
            { action: "goto", path: "/" },
            { action: "expectText", selector: "h1", text: "Welcome" },
          ],
        },
      ],
    });
    const input = buildInput({ planText: reversedPlan });
    const outcome = await runUserValidation(deps, input);

    expect(outcome.outcomes.map((e) => e.assertionId)).toEqual([
      "VAL-UI-001",
      "VAL-API-001",
      "VAL-MAN-001",
    ]);
  });

  it("reports a failing assertion as a repair finding", async () => {
    const browser = new FakeBrowserDriver();
    browser.result = { ...passingBrowserResult, artifacts: [] };
    const deps = buildDeps({ browser });
    const input = buildInput();
    const outcome = await runUserValidation(deps, input);

    expect(outcome.failures[0]).toContain("VAL-UI-001");
    expect(outcome.failures[0]).toContain(contract.assertions[0]!.statement);
  });

  // docs/specs/run-recovery.md. A browser check that flips by timing is unstable, not failed.
  it("marks a browser assertion unstable when it fails and then passes in the same sandbox", async () => {
    const browser = new FakeBrowserDriver();
    const failing: BrowserRunResult = { ...passingBrowserResult, passed: false, failureReason: "Expected text to be visible." };
    let calls = 0;
    browser.run = (scenario) => {
      browser.calls.push(scenario);
      calls += 1;
      return Promise.resolve(calls === 1 ? failing : passingBrowserResult);
    };
    const outcome = await runUserValidation(buildDeps({ browser }), buildInput());

    const browserOutcome = outcome.outcomes.find((entry) => entry.assertionId === "VAL-UI-001")!;
    expect(browser.calls).toHaveLength(2);
    expect(browserOutcome.result).toBe("UNSTABLE");
    expect(browserOutcome.reason).toContain("Expected text to be visible.");
    expect(outcome.passed).toBe(false);
    // An unstable assertion never reaches a repair.
    expect(outcome.failures.some((failure) => failure.includes("VAL-UI-001"))).toBe(false);
  });

  it("keeps a browser assertion failed when its re-run fails too", async () => {
    const browser = new FakeBrowserDriver();
    browser.result = { ...passingBrowserResult, passed: false, failureReason: "Expected text to be visible." };
    const outcome = await runUserValidation(buildDeps({ browser }), buildInput());

    expect(browser.calls).toHaveLength(2);
    expect(outcome.outcomes.find((entry) => entry.assertionId === "VAL-UI-001")?.result).toBe("FAIL");
  });

  it("blocks an assertion the plan does not cover", async () => {
    const deps = buildDeps();
    const onlyHttpPlan = JSON.stringify({
      version: 1,
      entries: [
        {
          assertionId: contract.assertions[1]!.id,
          kind: "http",
          request: {
            method: "GET",
            path: "/health",
            headers: {},
            body: null,
            expectStatus: 200,
            expectBodyContains: null,
          },
        },
      ],
    });
    const input = buildInput({ planText: onlyHttpPlan });
    const outcome = await runUserValidation(deps, input);

    const browserOutcome = outcome.outcomes.find((e) => e.assertionId === "VAL-UI-001")!;
    expect(browserOutcome.result).toBe("BLOCKED");
    expect(browserOutcome.reason).toContain("no check");
  });

  it("runs a command assertion against the sandbox and reports the exit code", async () => {
    const commandAssertion: ValidationAssertion = {
      id: "VAL-CMD-001",
      requirement: "AC-4",
      statement: "The lint command exits zero.",
      method: "command",
      evidence: ["command-output"],
      preconditions: [],
    };
    const commandContract: ValidationContract = {
      ...contract,
      assertions: [commandAssertion],
    };
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(/npm run lint/, { exitCode: 0, stdout: "ok", stderr: "" });
    const deps = buildDeps({ sandbox });
    const plan = JSON.stringify({
      version: 1,
      entries: [
        {
          assertionId: "VAL-CMD-001",
          kind: "command",
          command: { run: "npm run lint", expectExitCode: 0 },
        },
      ],
    });
    const input = buildInput({ contract: commandContract, planText: plan, preview: null });
    const outcome = await runUserValidation(deps, input);

    expect(outcome.outcomes[0]!.result).toBe("PASS");
    expect(outcome.outcomes[0]!.artifacts[0]!.kind).toBe("command-output");
  });

  it("names the command that ran in place of the contract check, and the last output of a failure", async () => {
    // GitHub issue 93, DI-21.192.
    const commandAssertion: ValidationAssertion = {
      id: "VAL-CMD-001",
      requirement: "AC-2",
      statement: "The compose file keeps the escaped dollar. Check: docker compose config --format json",
      method: "command",
      evidence: ["command-output"],
      preconditions: [],
    };
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(/docker compose run/, { exitCode: 1, stdout: "Starting\nchecking env\n", stderr: "error: KEY not found\n" });
    const deps = buildDeps({ sandbox });
    const plan = JSON.stringify({
      version: 1,
      entries: [{ assertionId: "VAL-CMD-001", kind: "command", command: { run: "docker compose run --rm app env", expectExitCode: 0 } }],
    });
    const outcome = await runUserValidation(deps, buildInput({ contract: { ...contract, assertions: [commandAssertion] }, planText: plan, preview: null }));

    expect(outcome.outcomes[0]!.reason).toBe(
      '"docker compose run --rm app env" exited with code 1, expected 0. ' +
        'The validator ran this command in place of the contract check "docker compose config --format json". ' +
        "Last output, stderr: error: KEY not found; stdout: Starting ⏎ checking env",
    );
  });

  it("redacts the browser artefact name before it reaches the persisted metadata", async () => {
    // The name comes from the agent-authored `screenshot` step, and that session holds Project
    // test secrets. SDD section 60 requires redaction before persistence.
    const browser = new FakeBrowserDriver();
    browser.result = {
      ...passingBrowserResult,
      artifacts: [
        {
          kind: "screenshot",
          name: "after-login-with-super-secret-value",
          contentType: "image/png",
          bytes: new Uint8Array([1]),
        },
      ],
    };
    const deps = buildDeps({ browser, redactor: new Redactor(["super-secret-value"]) });
    const outcome = await runUserValidation(deps, buildInput());

    const browserOutcome = outcome.outcomes.find((entry) => entry.assertionId === "VAL-UI-001")!;
    const screenshot = browserOutcome.artifacts.find((artifact) => artifact.kind === "screenshot")!;
    const metadata = screenshot.metadata as { name: string };
    expect(metadata.name).not.toContain("super-secret-value");
    expect(metadata.name).toContain("after-login-with-");
  });

  it("redacts the plan command before it reaches the persisted metadata or the reason", async () => {
    // The command text comes from the agent-authored plan, and that session holds Project test
    // secrets. SDD section 60 requires redaction before persistence.
    const secret = "sk-live-abcdef123456";
    const commandAssertion: ValidationAssertion = {
      id: "VAL-CMD-001",
      requirement: "AC-4",
      statement: "The seed command exits zero.",
      method: "command",
      evidence: ["command-output"],
      preconditions: [],
    };
    const commandContract: ValidationContract = { ...contract, assertions: [commandAssertion] };
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(/seed/, { exitCode: 1, stdout: "", stderr: "" });
    const deps = buildDeps({ sandbox, redactor: new Redactor([secret]) });
    const plan = JSON.stringify({
      version: 1,
      entries: [
        {
          assertionId: "VAL-CMD-001",
          kind: "command",
          command: { run: `npm run seed -- --token ${secret}`, expectExitCode: 0 },
        },
      ],
    });
    const input = buildInput({ contract: commandContract, planText: plan, preview: null });
    const outcome = await runUserValidation(deps, input);

    const result = outcome.outcomes[0]!;
    expect(result.result).toBe("FAIL");
    expect(result.reason).not.toContain(secret);
    const artifact = result.artifacts[0]!;
    expect(JSON.stringify(artifact.metadata)).not.toContain(secret);
    expect(new TextDecoder().decode(artifact.bytes)).not.toContain(secret);
  });
});

describe("executeBrowserAssertion", () => {
  it("blocks a goto path that resolves to another origin, and never drives the browser", async () => {
    // The plan parser rejects such a path. This control repeats the check, because a defence in
    // depth control must not trust the parser. A refusal is BLOCKED, never a PASS.
    const browser = new FakeBrowserDriver();
    const deps = buildDeps({ browser });
    const handle = {
      process: { id: "process-1" },
      baseUrl: "http://127.0.0.1:8080",
      port: 8080,
      readyUrl: "http://127.0.0.1:8080/health",
      startedAt: "1970-01-01T00:00:00.000Z",
      startupLog: "",
    };

    for (const path of ["//example.com", "///example.com", "/\\example.com"]) {
      const outcome = await executeBrowserAssertion(
        deps,
        browserAssertion,
        {
          assertionId: "VAL-UI-001",
          kind: "browser",
          steps: [
            { action: "goto", path },
            { action: "expectText", selector: "h1", text: "Welcome" },
          ],
        },
        handle,
        { runId: "run-1", limits: DEFAULT_BROWSER_LIMITS },
      );

      expect(outcome.result).toBe("BLOCKED");
      expect(outcome.artifacts).toHaveLength(0);
    }
    expect(browser.calls).toHaveLength(0);
  });

  it("drives the browser for a relative goto path", async () => {
    const browser = new FakeBrowserDriver();
    const deps = buildDeps({ browser });
    const outcome = await executeBrowserAssertion(
      deps,
      browserAssertion,
      {
        assertionId: "VAL-UI-001",
        kind: "browser",
        steps: [
          { action: "goto", path: "/projects/1" },
          { action: "expectText", selector: "h1", text: "Welcome" },
        ],
      },
      {
        process: { id: "process-1" },
        baseUrl: "http://127.0.0.1:8080",
        port: 8080,
        readyUrl: "http://127.0.0.1:8080/health",
        startedAt: "1970-01-01T00:00:00.000Z",
        startupLog: "",
      },
      { runId: "run-1", limits: DEFAULT_BROWSER_LIMITS },
    );

    expect(outcome.result).toBe("PASS");
    expect(browser.calls).toHaveLength(1);
  });
});

describe("browser limits and a stop (issue #44)", () => {
  const secondBrowser: ValidationAssertion = { ...browserAssertion, id: "VAL-UI-002" };
  const twoBrowserContract: ValidationContract = { ...contract, assertions: [browserAssertion, secondBrowser] };
  const twoBrowserPlan = JSON.stringify({
    version: 1,
    entries: [browserAssertion, secondBrowser].map((assertion) => ({
      assertionId: assertion.id,
      kind: "browser",
      steps: [
        { action: "goto", path: "/" },
        { action: "expectVisible", selector: "h1" },
      ],
    })),
  });

  it("gives the driver the fixed step and scenario limits, not a share of the Run budget (DI-21.68)", async () => {
    const deps = buildDeps();
    await runUserValidation(
      deps,
      buildInput({ contract: twoBrowserContract, planText: twoBrowserPlan, timeoutMs: 4_951_181 }),
    );
    expect(deps.browser.calls.map((call) => [call.stepTimeoutMs, call.timeoutMs])).toEqual([
      [30_000, 180_000],
      [30_000, 180_000],
    ]);
  });

  it("passes the repository limits and the ready selector to the driver", async () => {
    const deps = buildDeps();
    await runUserValidation(
      deps,
      buildInput({
        contract: twoBrowserContract,
        planText: twoBrowserPlan,
        timeoutMs: 4_951_181,
        browserLimits: { stepTimeoutMs: 60_000, scenarioTimeoutMs: 600_000 },
        preview: { ...previewConfig, readySelector: "[data-ready]" },
      }),
    );
    expect(deps.browser.calls[0]).toMatchObject({ stepTimeoutMs: 60_000, timeoutMs: 600_000, readySelector: "[data-ready]" });
  });

  it("starts no further assertion after a stop, and rejects with the abort reason (DI-21.71)", async () => {
    const stop = new AbortController();
    const reason = new Error("cancelled by the stop");
    const browser = new FakeBrowserDriver();
    browser.run = (scenario: BrowserScenario): Promise<BrowserRunResult> => {
      browser.calls.push(scenario);
      // The stop arrives while the first check runs. The driver closes its browser and rejects.
      stop.abort(reason);
      return Promise.reject(scenario.signal!.reason as Error);
    };
    const deps = buildDeps({ browser });
    await expect(
      runUserValidation(deps, buildInput({ contract: twoBrowserContract, planText: twoBrowserPlan, signal: stop.signal })),
    ).rejects.toBe(reason);
    expect(browser.calls).toHaveLength(1);
    expect(browser.calls[0]!.signal).toBe(stop.signal);
  });

  it("runs no assertion when the stop came before the checks", async () => {
    const stop = new AbortController();
    stop.abort(new Error("stopped"));
    const deps = buildDeps();
    await expect(
      runUserValidation(deps, buildInput({ contract: twoBrowserContract, planText: twoBrowserPlan, signal: stop.signal })),
    ).rejects.toThrow("stopped");
    expect(deps.browser.calls).toHaveLength(0);
  });

  it("logs each step event of the driver, and a timed-out step as a warning (DI-21.70)", async () => {
    const lines: string[] = [];
    const browser = new FakeBrowserDriver();
    browser.run = (scenario: BrowserScenario): Promise<BrowserRunResult> => {
      scenario.onStep?.({ kind: "started", index: 0, action: "click", selector: "#apply", limitMs: 30_000 });
      scenario.onStep?.({ kind: "timed_out", index: 0, action: "click", selector: "#apply", limitMs: 30_000 });
      return Promise.resolve(passingBrowserResult);
    };
    const deps = buildDeps({
      browser,
      logger: createLogger({ level: "info", redactor: new Redactor(), sink: (line) => lines.push(line) }),
    });
    await runUserValidation(deps, buildInput({ contract: twoBrowserContract, planText: twoBrowserPlan }));
    const timedOut = lines.map((line) => JSON.parse(line) as Record<string, unknown>).find((line) => line.message === "browser step timed out");
    expect(timedOut).toMatchObject({ level: "warn", assertion_id: "VAL-UI-001", step_index: 0, action: "click", selector: "#apply", limit_ms: 30_000 });
    expect(lines.some((line) => line.includes("browser step started"))).toBe(true);
  });
});

describe("an early preview (DI-14.41)", () => {
  const early = (): Promise<PreviewHandle> =>
    Promise.resolve({
      process: { id: "early-preview" },
      baseUrl: "https://preview.example.test",
      port: 3000,
      readyUrl: "http://localhost:3000/",
      startedAt: "2026-10-31T00:00:00.000Z",
      startupLog: "",
    });

  it("adopts the preview that built while the validator wrote its plan, and stops it once", async () => {
    const deps = buildDeps();
    const outcome = await runUserValidation(deps, buildInput({ earlyPreview: early() }));
    expect(outcome.outcomes.map((entry) => entry.result)).toEqual(["PASS", "PASS", "MANUAL_REQUIRED"]);
    const sandbox = deps.sandbox as FakeSandbox;
    // No second build: the pass started no preview process of its own.
    expect(sandbox.calls.filter((call) => call.startsWith("startProcess"))).toEqual([]);
    expect(sandbox.calls.filter((call) => call === "cancelProcess")).toHaveLength(1);
  });

  it("stops an early preview the pass never needs", async () => {
    const deps = buildDeps();
    await runUserValidation(deps, buildInput({ planText: null, earlyPreview: early() }));
    expect((deps.sandbox as FakeSandbox).calls.filter((call) => call === "cancelProcess")).toHaveLength(1);
  });
});


describe("runUserValidation, accounts (repository-setup-and-services.md)", () => {
  const secondBrowser: ValidationAssertion = { ...browserAssertion, id: "VAL-UI-002" };
  const accountContract: ValidationContract = { ...contract, assertions: [browserAssertion, secondBrowser] };
  const account = {
    name: "member",
    username: "member@example.test",
    password: "local-pass",
    steps: [
      { action: "goto" as const, path: "/login" },
      { action: "fill" as const, selector: "#email", value: "{username}" },
      { action: "fill" as const, selector: "#password", value: "{password}" },
      { action: "click" as const, selector: "#submit" },
    ],
    check: { action: "expectVisible" as const, selector: "#profile" },
  };
  const entry = (assertionId: string, as?: string) => ({
    assertionId,
    kind: "browser",
    ...(as === undefined ? {} : { as }),
    steps: [
      { action: "goto", path: "/" },
      { action: "expectText", selector: "h1", text: "Welcome" },
    ],
  });
  const plan = (entries: unknown[]): string => JSON.stringify({ version: 1, entries });

  class SigningBrowser extends FakeBrowserDriver {
    readonly signIns: Array<{ steps: unknown[] }> = [];
    signInResult: Awaited<ReturnType<BrowserDriver["signIn"]>> = { signedIn: true, storageState: '{"cookies":[],"origins":[]}' };
    override signIn = (input: Parameters<BrowserDriver["signIn"]>[0]): ReturnType<BrowserDriver["signIn"]> => {
      this.signIns.push({ steps: input.steps });
      return Promise.resolve(this.signInResult);
    };
  }

  it("signs an account in once, fills its credentials, and starts each entry that names it signed in", async () => {
    const browser = new SigningBrowser();
    const deps = buildDeps({ browser });
    const outcome = await runUserValidation(
      deps,
      buildInput({
        contract: accountContract,
        planText: plan([entry("VAL-UI-001", "member"), entry("VAL-UI-002")]),
        accounts: [account],
      }),
    );
    expect(outcome.outcomes.map((item) => item.result)).toEqual(["PASS", "PASS"]);
    expect(browser.signIns).toHaveLength(1);
    expect(browser.signIns[0]!.steps).toEqual([
      { action: "goto", path: "/login" },
      { action: "fill", selector: "#email", value: "member@example.test" },
      { action: "fill", selector: "#password", value: "local-pass" },
      { action: "click", selector: "#submit" },
      { action: "expectVisible", selector: "#profile" },
    ]);
    expect(browser.calls[0]!.storageState).toBe('{"cookies":[],"origins":[]}');
    expect(browser.calls[1]!.storageState).toBeUndefined();
  });

  it("blocks an entry whose account cannot sign in, names the step, and runs no scenario for it", async () => {
    const browser = new SigningBrowser();
    browser.signInResult = { signedIn: false, failedStep: 4, reason: "Timeout 1000ms exceeded." };
    const deps = buildDeps({ browser });
    const outcome = await runUserValidation(
      deps,
      buildInput({ contract: accountContract, planText: plan([entry("VAL-UI-001", "member"), entry("VAL-UI-002", "member")]), accounts: [account] }),
    );
    expect(outcome.outcomes.map((item) => item.result)).toEqual(["BLOCKED", "BLOCKED"]);
    expect(outcome.outcomes[0]!.reason).toBe('The sign-in of account "member" failed at step 4: Timeout 1000ms exceeded.');
    expect(browser.signIns).toHaveLength(1);
    expect(browser.calls).toHaveLength(0);
  });

  // DI-21.708. A QA sweep repeated each http finding signed out, so 401 hid the defect.
  it("sends the cookies of the account with each request of an http entry", async () => {
    const browser = new SigningBrowser();
    const cookie = { name: "session", value: "s1", path: "/", secure: false };
    const seen: Array<Record<string, string>> = [];
    const deps = buildDeps({
      browser,
      fetchImpl: (_url, init) => {
        seen.push(init.headers);
        return Promise.resolve({ status: 200, headers: {}, body: "ok" });
      },
    });
    const other = { ...cookie, name: "other", domain: "elsewhere.example" };
    browser.signIn = (input) => {
      browser.signIns.push({ steps: input.steps });
      return Promise.resolve({ signedIn: true, storageState: JSON.stringify({ cookies: [{ ...cookie, domain: new URL(input.baseUrl).hostname }, other], origins: [] }) });
    };
    const request = (path: string) => ({ method: "GET", path, headers: { Cookie: "stale=1" }, body: null, expectStatus: 200, expectBodyContains: null });
    const outcome = await runUserValidation(
      deps,
      buildInput({
        contract: { ...accountContract, assertions: [{ ...httpAssertion }] },
        planText: plan([{ assertionId: httpAssertion.id, kind: "http", as: "member", requests: [request("/a"), request("/b")] }]),
        accounts: [account],
      }),
    );
    expect(outcome.outcomes.map((item) => item.result)).toEqual(["PASS"]);
    expect(seen).toEqual([{ cookie: "session=s1" }, { cookie: "session=s1" }]);
    expect(browser.signIns).toHaveLength(1);
    expect(JSON.stringify(outcome.outcomes[0]!.artifacts.map((artifact) => artifact.metadata))).not.toContain("s1");
  });

  it("rejects a plan that signs in as an account the config does not define", async () => {
    const deps = buildDeps({ browser: new SigningBrowser() });
    const outcome = await runUserValidation(
      deps,
      buildInput({ contract: accountContract, planText: plan([entry("VAL-UI-001", "admin"), entry("VAL-UI-002")]), accounts: [account] }),
    );
    expect(outcome.outcomes.every((item) => item.result === "BLOCKED")).toBe(true);
    expect(outcome.outcomes[0]!.reason).toContain('signs in as "admin", which is not an account. The accounts are: member.');
  });
});

describe("the check of a fault (qa-sweep.md)", () => {
  const steps = [{ action: "goto", path: "/" }];
  const check = { repository: "acme/web", entry: { kind: "browser", steps, failOnFault: true }, testFile: null };
  const frozen: ValidationContract = { ...contract, assertions: [{ ...browserAssertion, check }] };
  const planText = JSON.stringify({ version: 1, entries: [{ assertionId: browserAssertion.id, ...check.entry }] });
  const faults = [{ kind: "page_error" as const, route: "/", message: "TypeError: x is undefined" }];

  it("fails when the page breaks although each step passed, and runs once", async () => {
    const browser = new FakeBrowserDriver();
    browser.result = { ...passingBrowserResult, faults };
    const outcome = await runUserValidation(buildDeps({ browser }), buildInput({ contract: frozen, planText }));
    expect(outcome.outcomes[0]).toMatchObject({ result: "FAIL", faults });
    expect(outcome.outcomes[0]!.reason).toContain("TypeError: x is undefined");
    expect(browser.calls).toHaveLength(1);
  });

  // docs/specs/caught-crash.md. Other code can log an error while the page works.
  it("counts an error that the page caught only when a step failed", async () => {
    const caught = [{ kind: "caught_error" as const, route: "/", message: "TypeError: x is undefined" }];
    const browser = new FakeBrowserDriver();
    browser.result = { ...passingBrowserResult, faults: caught };
    const passed = await runUserValidation(buildDeps({ browser }), buildInput({ contract: frozen, planText }));
    expect(passed.outcomes[0]!.result).toBe("PASS");
    expect(passed.outcomes[0]).not.toHaveProperty("faults");
    browser.result = { ...passingBrowserResult, passed: false, failureReason: "The selector `role=main` never matched within 30 s.", faults: caught };
    const failed = await runUserValidation(buildDeps({ browser }), buildInput({ contract: frozen, planText }));
    expect(failed.outcomes[0]).toMatchObject({ result: "FAIL", faults: caught });
  });

  it("leaves the result of a normal check as it is", async () => {
    const browser = new FakeBrowserDriver();
    browser.result = { ...passingBrowserResult, faults };
    const outcome = await runUserValidation(buildDeps({ browser }), buildInput());
    expect(outcome.outcomes[0]!.result).toBe("PASS");
  });

  it("takes each status below 500 of an http check, and fails on a 500", async () => {
    const request = { method: "GET", path: "/orders/17", headers: {}, body: null, expectStatus: 200, expectBodyContains: "never" };
    const http = { ...httpAssertion, check: { repository: "acme/web", entry: { kind: "http" }, testFile: null } };
    const input = buildInput({ contract: { ...contract, assertions: [http] }, planText: JSON.stringify({ version: 1, entries: [{ assertionId: http.id, kind: "http", request, failOnFault: true }] }) });
    const answer = async (status: number) =>
      (await runUserValidation(buildDeps({ fetchImpl: () => Promise.resolve({ status, headers: {}, body: "" }) }), input)).outcomes[0]!;
    expect((await answer(404)).result).toBe("PASS");
    expect(await answer(500)).toMatchObject({ result: "FAIL", faults: [{ kind: "server_error", route: "/orders/17", status: 500 }] });
  });
});
