import type { CommandResult } from "~/domain/runs/sandbox.js";
import type { Redactor } from "~/telemetry/redaction.js";
import type { HttpPlanRequest, HttpPoll, ProbeSetupStep } from "~/domain/validation/validation-plan.js";
import { isCommandSetupStep } from "~/domain/validation/validation-plan.js";

/**
 * docs/specs/proof-without-a-page.md. One command check: a command entry, or a probe entry that
 * runs as a command entry with `expectExitCode: 0`. The setup steps run once, in order, and each
 * must succeed. The check passes only when the exit code equals `expectExitCode` and the output,
 * stdout and stderr together, holds `expectOutputContains`. A poll runs the check again until both
 * match or the timeout ends, with the limits of an http poll.
 */
export interface CommandCheck {
  run: string;
  expectExitCode: number;
  /** Null checks the exit code alone, as a plan of an older run does. */
  expectOutputContains: string | null;
  setup: readonly ProbeSetupStep[];
  poll: HttpPoll | undefined;
  /** Variables the check command reads, such as the probe input. Setup commands get them too. */
  environment: Record<string, string>;
}

/** What a setup http request answered: its status, or the reason it reached none. */
export type HttpSetupAnswer = { status: number } | { blocked: string };

export interface CommandCheckDependencies {
  exec: (command: string, environment: Record<string, string>) => Promise<CommandResult>;
  /** Sends one setup http request to the preview. Null when the pass has no preview. */
  sendHttp: ((request: HttpPlanRequest) => Promise<HttpSetupAnswer>) | null;
  redactor: Redactor;
  /** A test passes a sleep that returns at once and a clock it moves. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface CommandCheckResult {
  result: "PASS" | "FAIL" | "BLOCKED";
  /** What the steps did, in order, ready to start the reason sentence. */
  steps: string;
  /** The last run of the check command, or null when a setup step stopped the check. */
  last: CommandResult | null;
  exitMatches: boolean;
  outputMatches: boolean;
  /** The redacted output of the last run, stdout then stderr. */
  output: string;
  /** The first redacted output line that holds the expected text, or null. */
  matchedLine: string | null;
  polls: number;
  waitedMs: number;
  /** The setup step that stopped the check, with its reason. */
  stoppedBy: string | null;
  /**
   * The setup command that did not exit 0, with its run, so the caller can tell a sandbox fault
   * (out of memory, a full disk) from a failure of the change. Null otherwise.
   */
  failedSetup: { command: string; result: CommandResult } | null;
}

/** The output a check matches: stdout and stderr together. */
export const combinedOutput = (result: Pick<CommandResult, "stdout" | "stderr">): string =>
  result.stderr === "" ? result.stdout : result.stdout === "" ? result.stderr : `${result.stdout}\n${result.stderr}`;

const COLOUR_CODES = /\u001b\[[0-9;:]*m/g;

/** DI-21.744. The output without its colour codes, which split a text that a reader sees as one. */
const withoutColours = (result: CommandResult): CommandResult => ({
  ...result,
  stdout: result.stdout.replace(COLOUR_CODES, ""),
  stderr: result.stderr.replace(COLOUR_CODES, ""),
});

/** True when the command matched both the exit code and the expected output. */
export const commandMatches = (
  result: Pick<CommandResult, "exitCode" | "stdout" | "stderr">,
  expectExitCode: number,
  expectOutputContains: string | null,
  redactor: Pick<Redactor, "redactText">,
): { exit: boolean; output: boolean } => ({
  exit: result.exitCode === expectExitCode,
  // The match reads the redacted output, as an http entry matches the redacted body.
  output: expectOutputContains === null || redactor.redactText(combinedOutput(result)).includes(expectOutputContains),
});

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

const firstLineHolding = (output: string, text: string | null): string | null => {
  if (text === null) return null;
  const line = output.split(/\r?\n/).find((candidate) => candidate.includes(text));
  if (line === undefined) return null;
  const trimmed = line.trim();
  return trimmed.length > 200 ? `${trimmed.slice(0, 197)}...` : trimmed;
};

/** docs/specs/proof-without-a-page.md. Runs the setup steps, then the check, and polls when asked. */
export const executeCommandCheck = async (dependencies: CommandCheckDependencies, check: CommandCheck): Promise<CommandCheckResult> => {
  const { redactor } = dependencies;
  const sleep = dependencies.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = dependencies.now ?? Date.now;
  const done: string[] = [];
  const stopped = (result: "FAIL" | "BLOCKED", stoppedBy: string, failedSetup: CommandCheckResult["failedSetup"] = null): CommandCheckResult => ({
    result,
    steps: done.join(", then "),
    last: null,
    exitMatches: false,
    outputMatches: false,
    output: "",
    matchedLine: null,
    polls: 0,
    waitedMs: 0,
    stoppedBy,
    failedSetup,
  });
  for (const [index, step] of check.setup.entries()) {
    const number = String(index + 1);
    if (isCommandSetupStep(step)) {
      const ran = await dependencies.exec(step.command, check.environment);
      const label = `the setup command ${number}, "${redactor.redactText(step.command)}",`;
      if (ran.exitCode !== 0) {
        return stopped("FAIL", `${label} exited with code ${String(ran.exitCode)}, so the check did not run`, { command: step.command, result: ran });
      }
      done.push(`setup command ${number} exited 0`);
      continue;
    }
    const label = `the setup request ${number}, ${step.method} ${redactor.redactText(step.path)},`;
    if (dependencies.sendHttp === null) return stopped("BLOCKED", `${label} needs the preview, and this pass has none`);
    const answer = await dependencies.sendHttp(step);
    if ("blocked" in answer) return stopped("BLOCKED", `${label} failed: ${answer.blocked}`);
    if (answer.status !== step.expectStatus) {
      return stopped("FAIL", `${label} expected status ${String(step.expectStatus)} but observed ${String(answer.status)}, so the check did not run`);
    }
    done.push(`${step.method} ${redactor.redactText(step.path)} returned ${String(answer.status)}`);
  }

  const started = now();
  const deadline = check.poll === undefined ? started : started + check.poll.timeoutSeconds * 1000;
  let polls = 0;
  let last: CommandResult;
  let matches: { exit: boolean; output: boolean };
  for (;;) {
    polls += 1;
    last = withoutColours(await dependencies.exec(check.run, check.environment));
    matches = commandMatches(last, check.expectExitCode, check.expectOutputContains, redactor);
    if ((matches.exit && matches.output) || check.poll === undefined) break;
    if (now() + check.poll.intervalSeconds * 1000 > deadline) break;
    await sleep(check.poll.intervalSeconds * 1000);
  }
  const output = redactor.redactText(combinedOutput(last));
  return {
    result: matches.exit && matches.output ? "PASS" : "FAIL",
    steps: done.join(", then "),
    last,
    exitMatches: matches.exit,
    outputMatches: matches.output,
    output,
    matchedLine: firstLineHolding(output, check.expectOutputContains),
    polls,
    waitedMs: now() - started,
    stoppedBy: null,
    failedSetup: null,
  };
};

/** The poll clause of a reason, empty without a poll. */
export const pollClause = (result: Pick<CommandCheckResult, "polls" | "waitedMs">, poll: HttpPoll | undefined): string =>
  poll === undefined ? "" : ` after ${String(result.polls)} ${result.polls === 1 ? "run" : "runs"} in ${seconds(result.waitedMs)}`;
