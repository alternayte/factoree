import type { ActionPolicy } from "~/domain/policy/action-policy.js";
import type { Sandbox, SandboxRef } from "./sandbox.js";
import { RunConfigurationError } from "./run-configuration-error.js";
import type { AgentSessionOutcome, AgentSessionRole, AgentSessionUsage } from "./agent-session.js";

export type AgentRole = AgentSessionRole;

export interface AgentSessionRef {
  /** The runner-scoped session identifier. Factoree uses it to resume and to cancel. */
  sessionId: string;
  /** The sandbox process that carries the session. */
  processId: string;
  runner: string;
}

/**
 * docs/specs/agent-reattach.md. The process of one agent invocation, as an attempt of the activity
 * records it. Another attempt, on any worker, waits on the process by these facts.
 */
export interface AgentProcessHandle {
  processId: string;
  /** When the process started, in epoch milliseconds. The duration of the invocation counts from it. */
  startedAt: number;
  /** The value of the session marker in the process environment, for the CPU samples. */
  marker: string;
}

/**
 * docs/specs/agent-reattach.md, DI-21.274. The process an attempt takes over, with the CLI session its
 * output named before the worker stopped, or null when no attempt heard one. The runner names the
 * session by it, because a sandbox may keep only the end of a long output, and the session event is
 * at its start.
 */
export interface AgentAttachment extends AgentProcessHandle {
  cliSessionId: string | null;
}

/**
 * docs/specs/agent-reattach.md. What the activity of one invocation tells the runner, and hears from
 * it. The runner keeps no session between two calls: each call carries what it needs.
 */
export interface AgentInvocationControl {
  /**
   * The process an earlier attempt started. The runner waits on it and starts nothing. A process
   * the sandbox does not know is started again, with the same id when the provider takes a chosen id.
   */
  attach?: AgentAttachment;
  /**
   * Called once the process id is known: before the start when the provider takes a chosen id,
   * else right after the start. A throw cancels a started process, and the call rethrows it.
   */
  onProcess?: (process: AgentProcessHandle) => Promise<void>;
  /** Called once, when the output first names the CLI session. */
  onCliSessionId?: (cliSessionId: string) => void;
  /**
   * Aborts the wait. The runner then leaves the process running and throws `AgentWaitAbortedError`,
   * so another attempt can take the process over.
   */
  signal?: AbortSignal;
  /** True once the activity cancelled the process for a stop. The result then reads as cancelled. */
  cancelled?: () => boolean;
  /**
   * The model calls of this CLI session that an earlier invocation already reported. A resume
   * shares the set, so each invocation reports only its own calls. The runner adds to it.
   */
  counted?: Set<string>;
  /**
   * docs/specs/cost-limits.md. What is left of the run's cost cap for this invocation, in USD, or
   * absent with no cap. A runner with its own spend limit passes it to the CLI; another runner
   * ignores it, and the check between sessions is its only limit.
   */
  maxBudgetUsd?: number;
}

export interface AgentRunInput extends AgentInvocationControl {
  runId: string;
  tenantId: string;
  role: AgentRole;
  sandbox: Sandbox;
  ref: SandboxRef;
  /** The absolute path the session works from. It is a scratch directory for some roles. */
  workingDirectory: string;
  /**
   * The absolute path of the primary worktree inside the sandbox.
   *
   * A coding agent reads its own configuration from the repository it works on: the model, the
   * provider timeouts, the instructions. The User Validator and the Reviewer work from a scratch
   * directory beside the checkout, by SDD sections 36 and 40, so without this the session found
   * no configuration and fell back to a default model. A real Run proved the cost: the validator
   * ran a model the Project never chose, wrote nothing, and blocked every assertion.
   */
  repositoryPath?: string;
  /** The complete instruction text. It must never carry a forbidden credential. */
  prompt: string;
  promptVersion: string;
  /** Values placed in the process environment. Project test secrets only. See SDD section 30. */
  environment: Record<string, string>;
  actionPolicy: ActionPolicy;
  /**
   * docs/specs/agent-reattach.md. The absolute Run deadline, in epoch milliseconds. The runner
   * cancels the process at this time, so a retry never gets a second full budget.
   */
  deadline: number;
  /**
   * docs/specs/retro-web-research.md. The one MCP server of the session, reached over HTTP with a
   * bearer token, and the CLI's own web tools turned off. Only a retro session has one.
   */
  mcpServer?: SessionMcpServer;
}

export interface SessionMcpServer {
  name: string;
  url: string;
  bearerToken: string;
}

/**
 * docs/specs/agent-reattach.md, amending DI-14.46 and DI-15.24. A resume continues a CLI session by
 * its id. The CLI keeps its session files in the sandbox, so any worker can resume it: the input
 * is rebuilt from the activity input, and the runner reads the role settings again.
 */
export interface AgentResumeInput extends Omit<AgentRunInput, "mcpServer" | "promptVersion"> {
  /** The CLI session the resume continues. */
  cliSessionId: string;
}

/** docs/specs/agent-reattach.md. A cancel names the process, not a session a worker holds. */
export interface AgentCancelInput {
  sandbox: Sandbox;
  ref: SandboxRef;
  processId: string;
}

export interface AgentRunResult {
  session: AgentSessionRef;
  /** True only when the runner process exited zero. It is a claim, not evidence. See SDD section P-01. */
  completed: boolean;
  exitCode: number;
  /** The redacted final message. Factoree does not persist full transcripts. See SDD section 61. */
  summary: string;
  durationMs: number;
  /** True when Factoree cancelled the session. */
  cancelled: boolean;
  /**
   * The bounded, redacted log of a session that did not finish, and null for one that did. SDD
   * section 61 forbids a full transcript, and SDD section 39 needs an artifact that outlives the
   * sandbox. A failure that reaches only the sandbox filesystem is lost when the sandbox is
   * destroyed, and an operator then has nothing to read.
   */
  failureLog: string | null;
  /**
   * docs/specs/agent-session-usage-and-hangs.md. `hung` means the session wrote no output for
   * `silenceLimitMs`, and the runner stopped it.
   */
  outcome: Exclude<AgentSessionOutcome, "running">;
  /**
   * docs/specs/provider-unreachable.md. Set when the session did not finish and its output names a
   * provider connectivity failure, for example `EAI_AGAIN`. The summary keeps the API error text.
   */
  failureKind?: "PROVIDER_UNREACHABLE";
  /** The silence limit the runner applied to this session. A hang report names it. */
  silenceLimitMs: number;
  /**
   * GitHub issue 84. The tool call that had not returned when a hung session stopped, with how
   * long it ran, or absent when none was open or the runner cannot tell.
   */
  openToolCall?: OpenToolCall;
  /**
   * GitHub issue 84. What the CPU samples of the session processes showed when a hung session
   * stopped: `idle`, `active` (it used CPU time and still wrote nothing for the tool call limit),
   * or `unreadable` when the sandbox could not tell. Absent for a session that did not hang.
   */
  processActivity?: "active" | "idle" | "unreadable";
  /**
   * The usage of this invocation alone, read from the agent CLI after the process ended. A resume
   * reports only its own model calls. Null when the CLI left no record. Cost is a metric, so a
   * null never fails the Run.
   */
  usage: AgentSessionUsage | null;
  /** The model the session ran, as `provider/model`, or null when nothing names it. */
  model: string | null;
  /** The reasoning effort the runner asked for, or null for the CLI default. */
  effort: string | null;
  /**
   * docs/specs/skill-registry.md. The input of every tool call, as JSON, read from the CLI record.
   * It never leaves the worker: the activity reads it to find which skills the session loaded.
   */
  toolInputs?: string[];
}

/** GitHub issue 84. One tool call the session started and that has not returned yet. */
export interface OpenToolCall {
  name: string;
  /** The redacted start of the tool input, such as a shell command. */
  input: string;
  /** How long the call ran, measured from the last session output. */
  runningMs: number;
}

/**
 * docs/specs/agent-reattach.md. The activity aborted the wait of an invocation: the worker stops,
 * or Temporal took the attempt away. The process keeps running, and another attempt reattaches.
 */
export class AgentWaitAbortedError extends Error {
  /** `processId` is null when the wait aborted before the runner started a process. */
  constructor(readonly processId: string | null) {
    super(
      processId === null
        ? "the agent invocation was aborted before its process started, so no process runs"
        : `the wait on agent process ${processId} was aborted, and the process keeps running`,
    );
    this.name = "AgentWaitAbortedError";
  }
}

/** SDD section 33 requires that Temporal workflows depend only on this interface. */
export interface AgentRunner {
  readonly name: string;
  run(input: AgentRunInput): Promise<AgentRunResult>;
  resume(input: AgentResumeInput): Promise<AgentRunResult>;
  /** docs/specs/agent-reattach.md. Cancels the process on any worker, through the sandbox. */
  cancel(input: AgentCancelInput): Promise<void>;
}

export class UnknownAgentRunnerError extends Error {
  constructor(name: string, known: string[]) {
    super(`No agent runner is registered under "${name}". Registered runners: ${known.join(", ")}.`);
    this.name = "UnknownAgentRunnerError";
  }
}

/** SDD section 14 requires that runner selection is configuration driven. A call site must not hard code it. */
export class AgentRunnerRegistry {
  private readonly runners = new Map<string, AgentRunner>();

  constructor(runners: AgentRunner[] = []) {
    for (const runner of runners) this.register(runner);
  }

  register(runner: AgentRunner): void {
    if (this.runners.has(runner.name)) {
      throw new Error(`An agent runner named "${runner.name}" is already registered.`);
    }
    this.runners.set(runner.name, runner);
  }

  get(name: string): AgentRunner {
    const runner = this.runners.get(name);
    if (runner === undefined) throw new UnknownAgentRunnerError(name, [...this.runners.keys()]);
    return runner;
  }

  names(): string[] {
    return [...this.runners.keys()].sort();
  }

  /** Every registered runner. The order is the registration order. */
  all(): AgentRunner[] {
    return [...this.runners.values()];
  }
}

/**
 * SDD section 14 requires configuration-driven runner selection. A name that no adapter
 * implements is an operator fault, so it must fail where the operator sees it, at preparation,
 * and not deep inside the Implementer activity. Every unknown name reaches the message, so one
 * repair round fixes the whole file.
 */
export const assertKnownRunners = (
  registry: AgentRunnerRegistry,
  runtime: { implementerRunner: string; validatorRunner: string; reviewerRunner: string; refinerRunner?: string },
): void => {
  const known = new Set(registry.names());
  const names = [runtime.implementerRunner, runtime.validatorRunner, runtime.reviewerRunner, ...(runtime.refinerRunner === undefined ? [] : [runtime.refinerRunner])];
  const unknown = [...new Set(names)]
    .filter((name) => !known.has(name))
    .sort();
  if (unknown.length === 0) return;
  throw new RunConfigurationError(
    `The Product selects an agent runner Factoree does not implement: ` +
      `${unknown.map((name) => `"${name}"`).join(", ")}. ` +
      `The registered runners are: ${registry.names().join(", ")}.`,
  );
};
