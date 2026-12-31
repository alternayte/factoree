import { describe, expect, it } from "vitest";
import { executeCommandCheck, type CommandCheck } from "~/domain/validation/command-check.js";
import type { CommandResult } from "~/domain/runs/sandbox.js";
import { parseValidationPlan } from "~/domain/validation/validation-plan.js";
import type { ValidationContract } from "~/domain/validation/validation-contract.js";

const redactor = { redactText: (text: string) => text.replaceAll("s3cret", "[redacted]") } as never;

const result = (exitCode: number, stdout: string, stderr = ""): CommandResult => ({ exitCode, stdout, stderr, timedOut: false, durationMs: 1 });

const check = (overrides: Partial<CommandCheck> = {}): CommandCheck => ({
  run: "npm run check",
  expectExitCode: 0,
  expectOutputContains: "OK",
  setup: [],
  poll: undefined,
  environment: {},
  ...overrides,
});

/** A clock the sleep moves, so a poll ends without real time. */
const clock = () => {
  let now = 0;
  return { now: () => now, sleep: (ms: number) => ((now += ms), Promise.resolve()) };
};

describe("a command check (docs/specs/proof-without-a-page.md)", () => {
  it("fails a command that prints ERROR and exits 0 when the output must hold OK", async () => {
    const ran = await executeCommandCheck({ exec: () => Promise.resolve(result(0, "ERROR: the queue is down")), sendHttp: null, redactor }, check());
    expect(ran.result).toBe("FAIL");
    expect(ran.exitMatches).toBe(true);
    expect(ran.outputMatches).toBe(false);
  });

  it("matches stdout and stderr together, and names the line that holds the text", async () => {
    const ran = await executeCommandCheck({ exec: () => Promise.resolve(result(0, "starting", "status: OK")), sendHttp: null, redactor }, check());
    expect(ran.result).toBe("PASS");
    expect(ran.matchedLine).toBe("status: OK");
  });

  it("reads the output without its colour codes", async () => {
    const vitest = "\u001b[2m Test Files \u001b[22m \u001b[1m\u001b[32m1 passed\u001b[39m\u001b[22m\u001b[90m (1)\u001b[39m";
    const ran = await executeCommandCheck({ exec: () => Promise.resolve(result(0, vitest)), sendHttp: null, redactor }, check({ expectOutputContains: "Test Files  1 passed (1)" }));
    expect(ran.result).toBe("PASS");
    expect(ran.matchedLine).toBe("Test Files  1 passed (1)");
  });

  it("checks the exit code alone for a plan of an older run", async () => {
    const ran = await executeCommandCheck({ exec: () => Promise.resolve(result(0, "ERROR")), sendHttp: null, redactor }, check({ expectOutputContains: null }));
    expect(ran.result).toBe("PASS");
  });

  it("polls until both match, and stops at the timeout", async () => {
    const outputs = [result(1, ""), result(0, "pending"), result(0, "OK")];
    const time = clock();
    const passed = await executeCommandCheck(
      { exec: () => Promise.resolve(outputs.shift() ?? result(0, "OK")), sendHttp: null, redactor, ...time },
      check({ poll: { timeoutSeconds: 10, intervalSeconds: 2 } }),
    );
    expect(passed).toMatchObject({ result: "PASS", polls: 3, waitedMs: 4_000 });

    const never = clock();
    let runs = 0;
    const failed = await executeCommandCheck(
      { exec: () => ((runs += 1), Promise.resolve(result(0, "pending"))), sendHttp: null, redactor, ...never },
      check({ poll: { timeoutSeconds: 5, intervalSeconds: 2 } }),
    );
    expect(failed.result).toBe("FAIL");
    expect(runs).toBe(3);
    expect(never.now()).toBeLessThanOrEqual(5_000);
  });

  it("runs the setup commands once, in order, and stops on the first that does not exit 0", async () => {
    const seen: string[] = [];
    const ran = await executeCommandCheck(
      {
        exec: (command, environment) => {
          seen.push(`${command}:${environment["FACTOREE_PROBE_INPUT"] ?? ""}`);
          return Promise.resolve(command === "seed b" ? result(2, "") : result(0, "OK"));
        },
        sendHttp: null,
        redactor,
      },
      check({ setup: [{ command: "seed a" }, { command: "seed b" }, { command: "seed c" }], environment: { FACTOREE_PROBE_INPUT: "SELECT 1" } }),
    );
    expect(seen).toEqual(["seed a:SELECT 1", "seed b:SELECT 1"]);
    expect(ran).toMatchObject({ result: "FAIL", last: null });
    expect(ran.stoppedBy).toContain('"seed b", exited with code 2, so the check did not run');
  });

  it("sends an http setup step to the preview, and blocks without one", async () => {
    const request = { method: "POST" as const, path: "/orders", headers: {}, body: null, expectStatus: 201, expectBodyContains: null };
    const blocked = await executeCommandCheck({ exec: () => Promise.resolve(result(0, "OK")), sendHttp: null, redactor }, check({ setup: [request] }));
    expect(blocked.result).toBe("BLOCKED");
    const sent = await executeCommandCheck({ exec: () => Promise.resolve(result(0, "1 row OK")), sendHttp: () => Promise.resolve({ status: 201 }), redactor }, check({ setup: [request] }));
    expect(sent).toMatchObject({ result: "PASS", steps: "POST /orders returned 201" });
  });
});

describe("a plan of an older run (docs/specs/proof-without-a-page.md)", () => {
  const contract: ValidationContract = {
    version: 1,
    runId: "run-1",
    workItem: "FAC-1",
    goal: "g",
    assertions: [{ id: "VAL-CMD-001", requirement: "AC-1", statement: "s", method: "command", evidence: ["command-output"], preconditions: [] }],
  };

  it("still parses a command entry without the new fields, and parses a probe entry only for a probe the repository names", () => {
    const old = parseValidationPlan(JSON.stringify({ version: 1, entries: [{ assertionId: "VAL-CMD-001", kind: "command", command: { run: "make check", expectExitCode: 0 } }] }), contract);
    expect(old.entries[0]).toEqual({ assertionId: "VAL-CMD-001", kind: "command", command: { run: "make check", expectExitCode: 0 } });
    const probe = JSON.stringify({
      version: 1,
      entries: [{ assertionId: "VAL-CMD-001", kind: "probe", probe: "db", input: "SELECT count(*) FROM orders", expectOutputContains: "1", setup: [{ command: "make publish" }], poll: { timeoutSeconds: 30, intervalSeconds: 2 } }],
    });
    expect(parseValidationPlan(probe, contract, [], undefined, [], ["db"]).entries[0]).toMatchObject({ kind: "probe", probe: "db" });
    expect(() => parseValidationPlan(probe, contract)).toThrow(/names the probe "db", which is not a probe/);
  });
});
