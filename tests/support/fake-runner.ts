import { AgentWaitAbortedError } from "~/domain/runs/agent-runner.js";
import type {
  AgentCancelInput,
  AgentResumeInput,
  AgentRunInput,
  AgentRunResult,
  AgentRunner,
} from "~/domain/runs/agent-runner.js";

/** An AgentRunner that records what it received and returns a scripted result. */
export class FakeRunner implements AgentRunner {
  readonly runs: AgentRunInput[] = [];
  readonly resumes: AgentResumeInput[] = [];
  readonly cancelled: AgentCancelInput[] = [];
  private result: AgentRunResult;
  /** While this promise is pending, `run` does not resolve. It models a long agent run. */
  private hold: Promise<void> | null = null;
  /** The delay before the process starts. It models the start of the sandbox process. */
  private startDelayMs = 0;

  constructor(
    readonly name = "opencode",
    result: Partial<AgentRunResult> = {},
  ) {
    this.result = {
      session: { sessionId: "ses_fake", processId: "process-fake", runner: name },
      completed: true,
      exitCode: 0,
      summary: "The change is applied.",
      durationMs: 10,
      cancelled: false,
      failureLog: null,
      outcome: "finished",
      silenceLimitMs: 600_000,
      usage: null,
      model: null,
      effort: null,
      ...result,
    };
  }

  setResult(result: Partial<AgentRunResult>): void {
    this.result = { ...this.result, ...result };
  }

  /** Delays the start of the process, the way a real process start does. */
  delayStart(milliseconds: number): void {
    this.startDelayMs = milliseconds;
  }

  /** Holds every later `run` open until the returned function is called. */
  holdRun(): () => void {
    let release = (): void => undefined;
    this.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    return release;
  }

  async run(input: AgentRunInput): Promise<AgentRunResult> {
    this.runs.push(input);
    return await this.invoke(input);
  }

  async resume(input: AgentResumeInput): Promise<AgentRunResult> {
    this.resumes.push(input);
    return await this.invoke(input);
  }

  /**
   * One invocation, as `CliAgentRunner` drives it: a new process reports itself through
   * `onProcess`, an attach waits on the named process, and an aborted signal leaves the process
   * running and throws `AgentWaitAbortedError`.
   */
  private async invoke(input: AgentRunInput | AgentResumeInput): Promise<AgentRunResult> {
    if (this.startDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.startDelayMs));
    }
    const processId = input.attach?.processId ?? this.result.session.processId;
    if (input.attach === undefined) await input.onProcess?.({ processId, startedAt: Date.now(), marker: "fake" });
    const aborted = new Promise<"aborted">((resolve) => {
      if (input.signal?.aborted === true) resolve("aborted");
      input.signal?.addEventListener("abort", () => resolve("aborted"), { once: true });
    });
    if ((await Promise.race([this.hold?.then(() => "done" as const) ?? Promise.resolve("done" as const), aborted])) === "aborted") {
      throw new AgentWaitAbortedError(processId);
    }
    return { ...this.result, session: { ...this.result.session, processId }, cancelled: this.result.cancelled || (input.cancelled?.() ?? false) };
  }

  cancel(input: AgentCancelInput): Promise<void> {
    this.cancelled.push(input);
    return Promise.resolve();
  }
}
