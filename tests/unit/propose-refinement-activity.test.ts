import { describe, expect, it } from "vitest";
import { MockActivityEnvironment } from "@temporalio/testing";
import { ActivityCancellationDetails, ApplicationFailure } from "@temporalio/common";
import { createRefinementActivities } from "~/activities/refinement.activities.js";
import type {
  ProposeRefinementActivityInput,
  ProposeRefinementActivityOutput,
} from "~/activities/refinement.activities.js";
import { RefinementEngine } from "~/domain/refinement/refinement-engine.js";
import { AgentRunnerRegistry, AgentWaitAbortedError } from "~/domain/runs/agent-runner.js";
import type { AgentResumeInput, AgentRunInput, AgentRunResult } from "~/domain/runs/agent-runner.js";
import { agentSessionKey, refinerLimitCorrectionSessionKey, refinerProposalName } from "~/domain/runs/agent-session.js";
import type { AgentExecutionRecord, RecordAgentExecutionInput } from "~/domain/runs/agent-execution.js";
import { createLogger } from "~/telemetry/logger.js";
import { Redactor } from "~/telemetry/redaction.js";
import { FakeSandbox } from "../support/fake-sandbox.js";
import { FakeRunner } from "../support/fake-runner.js";
import { MemorySecretStore } from "../support/memory-secret-store.js";
import { MemoryAgentSessionStore } from "../support/memory-agent-session-store.js";
import { MemoryRunEventStore } from "../support/memory-run-event-store.js";

const PROPOSAL = JSON.stringify({
  criteria: [
    { statement: "A failed delivery is retried.", origin: "stated", quote: "is never retried", method: "test", target: "tests/retry.test.ts" },
  ],
  questions: [],
  patterns: [],
});

const input: ProposeRefinementActivityInput = {
  runId: "run-1",
  tenantId: "tenant-1",
  productId: "product-1",
  runnerName: "claude",
  spriteId: "sprite-1",
  adapter: "fake",
  workspacePath: "/workspace",
  primaryPath: "/workspace/primary",
  workItemText: "Retry notifications\n\nA failed notification delivery is never retried.",
  goal: "Retry failed deliveries.",
  previewConfigured: false,
  statedCriteria: [],
  contextContract: "# Context Contract",
  skills: [],
  timeoutMs: 60_000,
};

/**
 * Answers the tree fingerprint and the proposal read. `trees` gives the tree of each fingerprint.
 * A function `proposal` answers per read path, so a corrected file can differ from the first.
 */
const build = (options: { trees: string[]; proposal: string | null | ((path: string) => string | null) }, runner: FakeRunner = new FakeRunner("claude")) => {
  const sandbox = new FakeSandbox();
  let fingerprints = 0;
  sandbox.onExec = (command) => {
    if (command.args.includes("write-tree")) {
      const tree = options.trees[Math.min(fingerprints, options.trees.length - 1)] ?? "";
      fingerprints += 1;
      return { exitCode: 0, stdout: `${tree}\n`, stderr: "" };
    }
    if (command.file === "cat") {
      const text = typeof options.proposal === "function" ? options.proposal(command.args[0] ?? "") : options.proposal;
      return text === null ? { exitCode: 1, stdout: "", stderr: "no such file" } : { exitCode: 0, stdout: text, stderr: "" };
    }
    return { exitCode: 0, stdout: "", stderr: "" };
  };
  const sessions = new MemoryAgentSessionStore();
  const recorded: RecordAgentExecutionInput[] = [];
  const redactor = new Redactor();
  const logger = createLogger({ level: "error", redactor, sink: () => undefined });
  const events = new MemoryRunEventStore();
  const activities = createRefinementActivities({
    refinement: new RefinementEngine(),
    logger,
    events: { store: events, redactor, logger },
    agent: {
      sandbox,
      runners: new AgentRunnerRegistry([runner]),
      sessions,
      executions: {
        record(entry: RecordAgentExecutionInput): Promise<AgentExecutionRecord> {
          recorded.push(entry);
          return Promise.resolve({ ...entry, id: "exec-1", createdAt: new Date() });
        },
        listForRun: () => Promise.resolve([]),
      },
      secrets: new MemorySecretStore(),
      redactor,
    },
  });
  return { activities, runner, recorded, sandbox, sessions, events };
};

/** A proposal with `count` stated criteria that quote the ticket. */
const proposalOf = (count: number): string =>
  JSON.stringify({
    criteria: Array.from({ length: count }, (_, index) => ({
      statement: `A failed delivery is retried, case ${String(index)}.`,
      origin: "stated",
      quote: "is never retried",
      method: "test",
      target: "tests/retry.test.ts",
    })),
    questions: [],
    patterns: [],
  });

const run = (
  activities: ReturnType<typeof build>["activities"],
  value: ProposeRefinementActivityInput,
): Promise<ProposeRefinementActivityOutput> =>
  new MockActivityEnvironment().run((entry: ProposeRefinementActivityInput) => activities.proposeRefinement(entry), value);

describe("the proposeRefinement activity (docs/specs/refiner-agent.md)", () => {
  it("returns the gated proposal of a fresh refiner session and records its execution", async () => {
    const { activities, runner, recorded } = build({ trees: ["a".repeat(40)], proposal: PROPOSAL });
    const output: ProposeRefinementActivityOutput = await new MockActivityEnvironment().run((value: ProposeRefinementActivityInput) => activities.proposeRefinement(value), input);
    expect(output.status).toBe("proposed");
    expect(output.accepted.map((criterion) => criterion.source)).toEqual(["ticket:quote"]);
    expect(runner.runs[0]?.role).toBe("refiner");
    expect(recorded[0]?.role).toBe("refiner");
  });

  it("reports worktree_changed when the refiner changed a file of the primary worktree", async () => {
    const { activities } = build({ trees: ["a".repeat(40), "b".repeat(40)], proposal: PROPOSAL });
    const output: ProposeRefinementActivityOutput = await new MockActivityEnvironment().run((value: ProposeRefinementActivityInput) => activities.proposeRefinement(value), input);
    expect(output.status).toBe("worktree_changed");
    expect(output.reason).toContain("b".repeat(40));
  });

  it("reports unavailable when the refiner wrote no proposal, after one reminder", async () => {
    const { activities, runner } = build({ trees: ["a".repeat(40)], proposal: null });
    const output: ProposeRefinementActivityOutput = await new MockActivityEnvironment().run((value: ProposeRefinementActivityInput) => activities.proposeRefinement(value), input);
    expect(output.status).toBe("unavailable");
    expect(runner.resumes).toHaveLength(1);
  });

  // DI-21.743. Live on 2026-12-31: the model account was empty, and Linear said only "wrote no proposal".
  it("names what the session reported when it failed before the proposal", async () => {
    const runner = new FakeRunner("claude", { completed: false, exitCode: 1, outcome: "failed", summary: "Insufficient Balance (request_id: 1)" });
    const { activities } = build({ trees: ["a".repeat(40)], proposal: null }, runner);
    expect((await run(activities, input)).reason).toBe("The refiner wrote no proposal. The session ended as failed: Insufficient Balance (request_id: 1).");
  });

  it("reports unavailable for a proposal that does not match the schema", async () => {
    const { activities } = build({ trees: ["a".repeat(40)], proposal: "{\"criteria\": 1}" });
    const output: ProposeRefinementActivityOutput = await new MockActivityEnvironment().run((value: ProposeRefinementActivityInput) => activities.proposeRefinement(value), input);
    expect(output.status).toBe("unavailable");
  });

  // Issue #39, DI-21.66.
  it("states the criteria limit of the Product in the prompt", async () => {
    const { activities, runner } = build({ trees: ["a".repeat(40)], proposal: PROPOSAL });
    await run(activities, { ...input, criteriaLimit: 12 });
    expect(runner.runs[0]?.prompt).toContain("Propose at most 12 criteria and at most 5 questions.");
  });

  // DI-21.695. The worktree of a PR follow-up run already holds the change of the pull request, so a
  // refiner that is not told so predicts the base result from the changed code.
  it("tells the refiner of an open pull request that the base is HEAD and not the worktree", async () => {
    const { activities, runner } = build({ trees: ["a".repeat(40)], proposal: PROPOSAL });
    await run(activities, { ...input, onOpenPullRequest: true });
    expect(runner.runs[0]?.prompt).toContain("The base commit is `HEAD`");
    expect(runner.runs[0]?.prompt).toContain("git -C /workspace/primary show HEAD:<path>");
  });

  // DI-21.727. Live on alternayte/c-dash#75: the refiner decided to remove the route of a person.
  it("names the files that people added to the open pull request", async () => {
    const { activities, runner } = build({ trees: ["a".repeat(40)], proposal: PROPOSAL });
    await run(activities, { ...input, onOpenPullRequest: true, personFiles: 'A person added "api/health.ts".' });
    expect(runner.runs[0]?.prompt).toContain('A person added "api/health.ts". Unless a human decision asks for it, propose no criterion, question or decision that removes one of them.');
  });

  it("says nothing of a pull request in a run that has none", async () => {
    const { activities, runner } = build({ trees: ["a".repeat(40)], proposal: PROPOSAL });
    await run(activities, input);
    expect(runner.runs[0]?.prompt).not.toContain("open pull request");
  });

  // docs/specs/missing-facts.md. An agent claim is no evidence, so only a quote of the ticket stops the run.
  it("asks for a fact only when the ticket holds the quoted sentence, and takes every other proposal", async () => {
    const question = (text: string, missingFact: string | null) => ({ question: text, proposal: "none", reason: "The code holds no value.", missingFact });
    const proposal = JSON.stringify({
      criteria: [],
      questions: [question("How many retries?", "is never  retried"), question("Which colour?", "The ticket never says this"), question("Which file?", null)],
      patterns: [],
    });
    const first = await run(build({ trees: ["a".repeat(40)], proposal }).activities, { ...input, asksMissingFacts: true });
    expect(first.missingFacts).toEqual([{ question: "How many retries?", quote: "is never  retried" }]);
    expect(first.decisions.map((decision) => decision.statement)).toEqual(['answered "Which colour?" with "none"', 'answered "Which file?" with "none"']);
    // A PR follow-up run cannot ask, so it takes each proposal.
    const followUp = await run(build({ trees: ["a".repeat(40)], proposal }).activities, input);
    expect(followUp.missingFacts).toBeUndefined();
    expect(followUp.decisions).toHaveLength(3);
  });

  it("lets a criterion quote an answer, but not a missing fact, and gives the session its own key", async () => {
    const proposal = JSON.stringify({
      criteria: [{ statement: "A delivery is tried 7 times.", origin: "stated", quote: "seven times", method: "test", target: "tests/retry.test.ts" }],
      questions: [{ question: "Really?", proposal: "yes", reason: "It is high.", missingFact: "seven times" }],
      patterns: [],
    });
    const { activities, runner, recorded } = build({ trees: ["a".repeat(40)], proposal });
    const output = await run(activities, { ...input, asksMissingFacts: true, factAnswers: [{ question: "How many retries?", answer: "Seven times." }] });
    expect(output.accepted.map((criterion) => criterion.statement)).toEqual(["A delivery is tried 7 times."]);
    expect(output.missingFacts).toBeUndefined();
    expect(runner.runs[0]?.prompt).toContain("Question: How many retries?\nAnswer: Seven times.");
    expect(recorded[0]?.idempotencyKey).toBe("run:run-1:refiner:answers-1");
  });

  // DI-21.738. Live on movie-go-graph: a check with an unbalanced quote froze, and no change could pass it.
  it("asks once for a check that the shell can parse, and never freezes one that it cannot", async () => {
    const broken = 'node -e "if(/[`]/.test(s))process.exit(1)"';
    const withTarget = (target: string) =>
      JSON.stringify({ criteria: [{ statement: "A failed delivery is retried.", origin: "stated", quote: "is never retried", method: "command", target }], questions: [], patterns: [] });
    const start = (corrected: string) => {
      const runner = new FakeRunner("claude");
      const built = build({ trees: ["a".repeat(40)], proposal: () => (runner.resumes.length === 0 ? withTarget(broken) : withTarget(corrected)) }, runner);
      const answer = built.sandbox.onExec!;
      built.sandbox.onExec = (command) =>
        command.file === "bash" && command.args[2] === broken ? { exitCode: 2, stdout: "", stderr: "unexpected EOF while looking for matching ``'" } : answer(command);
      return built;
    };
    const fixed = start("npm run check");
    expect((await run(fixed.activities, input)).accepted.map((criterion) => criterion.target)).toEqual(["npm run check"]);
    expect(fixed.runner.resumes).toHaveLength(1);
    expect(fixed.runner.resumes[0]?.prompt).toContain("unexpected EOF");

    const kept = start(broken);
    expect((await run(kept.activities, input)).accepted).toEqual([]);
    expect(kept.runner.resumes).toHaveLength(1);
  });

  it("names the probes of the repository to the refiner", async () => {
    const { activities, runner } = build({ trees: ["a".repeat(40)], proposal: proposalOf(1) });
    await run(activities, { ...input, probes: [{ name: "db", description: "Runs one SQL query." }] });
    expect(runner.runs[0]?.prompt).toContain("db: Runs one SQL query.");
  });

  it("resumes the session once to correct a proposal over the criteria limit, and takes the corrected file", async () => {
    const { activities, runner } = build({
      trees: ["a".repeat(40)],
      proposal: (path) => (path.endsWith("proposal-corrected.json") ? proposalOf(3) : proposalOf(4)),
    });
    const output = await run(activities, { ...input, criteriaLimit: 3 });
    expect(output.status).toBe("proposed");
    expect(output.accepted).toHaveLength(3);
    expect(runner.resumes).toHaveLength(1);
    expect(runner.resumes[0]?.prompt).toContain("4 criteria. The limit is 3.");
    expect(runner.resumes[0]?.prompt).toContain("/workspace/refinement/proposal-corrected.json");
    expect(runner.runs).toHaveLength(1);
  });

  it("starts one fresh session when the session cannot be resumed", async () => {
    const { activities, runner, recorded } = build({
      trees: ["a".repeat(40)],
      // Only the fresh session writes the corrected file.
      proposal: (path) => (!path.endsWith("corrected.json") ? proposalOf(4) : runner.runs.length > 1 ? proposalOf(2) : null),
    });
    runner.setResult({ session: { sessionId: "process-fake", processId: "process-fake", runner: "claude" } });
    const output = await run(activities, { ...input, criteriaLimit: 3 });
    expect(output.status).toBe("proposed");
    expect(runner.resumes).toHaveLength(0);
    expect(runner.runs).toHaveLength(2);
    expect(runner.runs[1]?.promptVersion).toBe("refiner@28+refiner-limit-correction@1");
    expect(recorded.map((entry) => entry.idempotencyKey)).toContain("run:run-1:refiner:limit-correction");
  });

  it("fails with a message for the human when the proposal stays over the limit", async () => {
    const { activities, runner } = build({ trees: ["a".repeat(40)], proposal: proposalOf(4) });
    const output = await run(activities, { ...input, criteriaLimit: 3 });
    expect(output.status).toBe("unavailable");
    expect(runner.resumes).toHaveLength(1);
    expect(output.message).toBe(
      "The Work Item needs more than 3 acceptance criteria, the limit of this product. Split it into smaller issues, " +
        "or raise the refiner criteria limit on the product page. Factoree published nothing.",
    );
  });

  it("asks for no correction for a schema fault other than a limit", async () => {
    const { activities, runner } = build({ trees: ["a".repeat(40)], proposal: "{\"criteria\": 1}" });
    const output = await run(activities, input);
    expect(output.status).toBe("unavailable");
    expect(output.message).toBeUndefined();
    expect(runner.resumes).toHaveLength(0);
  });
});

describe("the proposeRefinement activity, limit correction under an outage (docs/specs/provider-unreachable.md, plan section 8)", () => {
  const OUTAGE = "getaddrinfo EAI_AGAIN api.example.test";
  const unreachable = (result: AgentRunResult): AgentRunResult => ({
    ...result,
    completed: false,
    exitCode: 1,
    outcome: "unreachable",
    failureKind: "PROVIDER_UNREACHABLE",
    summary: OUTAGE,
  });
  /** A refiner whose CLI named no session, so a correction cannot resume it. */
  const processNamed = { sessionId: "process-fake", processId: "process-fake", runner: "claude" };

  // The workflow carries these as 0, 1, 2 and as after-hang with no number, then 3 and 4. A retry
  // number alone makes the session fresh, and `afterHang` alone is the one session after a hang.
  const variants: Array<{ label: string; afterHang?: boolean; unreachableRetry?: number }> = [
    { label: "retry 1", unreachableRetry: 1 },
    { label: "retry 2", unreachableRetry: 2 },
    { label: "after a hang", afterHang: true },
    { label: "after a hang, retry 3", afterHang: true, unreachableRetry: 3 },
    { label: "after a hang, retry 4", afterHang: true, unreachableRetry: 4 },
    { label: "after a hang flag with retry 1", afterHang: true, unreachableRetry: 1 },
  ];
  const effective = (variant: { afterHang?: boolean; unreachableRetry?: number }): { afterHang: boolean; retry: number } => {
    const retry = variant.unreachableRetry ?? 0;
    return { afterHang: variant.afterHang === true || retry > 0, retry };
  };
  const inputOf = (variant: { afterHang?: boolean; unreachableRetry?: number }): ProposeRefinementActivityInput => ({
    ...input,
    criteriaLimit: 3,
    ...(variant.afterHang === true ? { afterHang: true } : {}),
    ...(variant.unreachableRetry === undefined ? {} : { unreachableRetry: variant.unreachableRetry }),
  });

  it.each(variants)("starts the fresh correction under its own key and file, $label", async (variant) => {
    const { afterHang, retry } = effective(variant);
    const base = refinerProposalName(afterHang, retry);
    const runner = new FakeRunner("claude", { session: processNamed });
    const { activities, recorded, sessions } = build(
      {
        trees: ["a".repeat(40)],
        // Only the fresh session writes the corrected file.
        proposal: (path) => (!path.endsWith("-corrected.json") ? proposalOf(4) : runner.runs.length > 1 ? proposalOf(2) : null),
      },
      runner,
    );

    const output = await run(activities, inputOf(variant));

    expect(output.status).toBe("proposed");
    expect(runner.runs).toHaveLength(2);
    // The first session and the correction name files of this retry, and no file of another.
    expect(runner.runs[0]!.prompt).toContain(`/workspace/refinement/${base}.json`);
    expect(runner.runs[1]!.prompt).toContain(`/workspace/refinement/${base}-corrected.json`);
    expect(runner.runs[1]!.prompt).not.toContain(`/workspace/refinement/${base}.json`);
    expect(runner.runs[1]!.prompt).not.toContain("/workspace/refinement/proposal-corrected.json");
    const first = agentSessionKey("run-1", "refiner", null, afterHang, retry);
    const correction = refinerLimitCorrectionSessionKey("run-1", afterHang, retry);
    expect(correction).not.toBe(first);
    expect(correction).not.toBe(refinerLimitCorrectionSessionKey("run-1", false, 0));
    expect(recorded.map((entry) => entry.idempotencyKey)).toEqual([correction, first]);
    expect(sessions.rows.map((row) => row.idempotencyKey)).toEqual([first, correction]);
  });

  it("gives the correction of every variant a key and a file that no other variant uses", () => {
    const all = [{ label: "first session" } as { label: string; afterHang?: boolean; unreachableRetry?: number }, ...variants.slice(0, 5)].map(effective);
    expect(new Set(all.map(({ afterHang, retry }) => refinerLimitCorrectionSessionKey("run-1", afterHang, retry))).size).toBe(all.length);
    expect(new Set(all.map(({ afterHang, retry }) => `${refinerProposalName(afterHang, retry)}-corrected.json`)).size).toBe(all.length);
  });

  it.each(variants)("resumes the session for the correction in a file of its own, $label", async (variant) => {
    const { afterHang, retry } = effective(variant);
    const base = refinerProposalName(afterHang, retry);
    const { activities, runner, recorded, sessions } = build({
      trees: ["a".repeat(40)],
      proposal: (path) => (path.endsWith(`${base}-corrected.json`) ? proposalOf(3) : proposalOf(4)),
    });

    const output = await run(activities, inputOf(variant));

    expect(output.status).toBe("proposed");
    expect(output.accepted).toHaveLength(3);
    expect(runner.runs).toHaveLength(1);
    expect(runner.resumes[0]!.prompt).toContain(`/workspace/refinement/${base}-corrected.json`);
    // A resume is the session of the first, so it writes no row of the correction key.
    const first = agentSessionKey("run-1", "refiner", null, afterHang, retry);
    expect(recorded.map((entry) => entry.idempotencyKey)).toEqual([first]);
    expect(sessions.rows.map((row) => row.idempotencyKey)).toEqual([first]);
  });

  it.each(variants)("reports the outage of the correction session itself, and starts no later fresh session, $label", async (variant) => {
    const { afterHang, retry } = effective(variant);
    const base = refinerProposalName(afterHang, retry);
    class UnreachableCorrectionRunner extends FakeRunner {
      override async run(runInput: AgentRunInput): Promise<AgentRunResult> {
        const result = await super.run(runInput);
        return this.runs.length === 1 ? result : unreachable(result);
      }
    }
    const runner = new UnreachableCorrectionRunner("claude", { session: processNamed });
    const { activities, recorded, sessions } = build(
      {
        trees: ["a".repeat(40)],
        // The fresh session leaves a corrected file even so. An outage still ends the pass as
        // unavailable, so neither proposal is taken as the outcome of a good correction.
        proposal: (path) => (!path.endsWith(`${base}-corrected.json`) ? proposalOf(4) : runner.runs.length > 1 ? proposalOf(2) : null),
      },
      runner,
    );

    const output = await run(activities, inputOf(variant));

    expect(output.status).toBe("unavailable");
    expect(output.providerUnreachable).toEqual({ summary: OUTAGE });
    expect(output.accepted).toEqual([]);
    expect(output.decisions).toEqual([]);
    expect(output.hang).toBeNull();
    // The first session and the one fresh correction. No third session, no resume.
    expect(runner.runs).toHaveLength(2);
    expect(runner.resumes).toHaveLength(0);
    const first = agentSessionKey("run-1", "refiner", null, afterHang, retry);
    const correction = refinerLimitCorrectionSessionKey("run-1", afterHang, retry);
    expect(recorded.map((entry) => entry.idempotencyKey)).toEqual([correction, first]);
    expect(sessions.rows.map((row) => [row.idempotencyKey, row.outcome])).toEqual([
      [first, "finished"],
      [correction, "unreachable"],
    ]);
  });

  it("reports the outage of a correction resume, and starts no fresh session", async () => {
    class UnreachableResumeRunner extends FakeRunner {
      override async resume(resumeInput: AgentResumeInput): Promise<AgentRunResult> {
        return unreachable(await super.resume(resumeInput));
      }
    }
    const runner = new UnreachableResumeRunner("claude");
    const { activities } = build(
      { trees: ["a".repeat(40)], proposal: (path) => (path.endsWith("-corrected.json") && runner.runs.length > 1 ? proposalOf(2) : path.endsWith("-corrected.json") ? null : proposalOf(4)) },
      runner,
    );

    const output = await run(activities, { ...input, criteriaLimit: 3, unreachableRetry: 1 });

    expect(output.status).toBe("unavailable");
    expect(output.providerUnreachable).toEqual({ summary: OUTAGE });
    expect(runner.resumes).toHaveLength(1);
    expect(runner.runs).toHaveLength(1);
  });
});

describe("the proposeRefinement activity, targets and edges (docs/specs/change-sets.md, DI-21.139)", () => {
  const SHA = "0123456789abcdef0123456789abcdef01234567";
  const proposal = JSON.stringify({
    ...JSON.parse(PROPOSAL),
    targets: [{ repository: "acme/web", file: "src/api.ts", line: 12, reason: "it calls the renamed endpoint" }],
    edges: [{ provider: "acme/api", consumer: "acme/web", file: "src/api.ts", line: 12 }],
  });
  const siblingInput: ProposeRefinementActivityInput = {
    ...input,
    primaryRepository: "acme/api",
    siblings: [{ repository: "acme/web", path: "/workspace/siblings/acme/web", commitSha: SHA }],
    targetsOpen: true,
  };

  it("reads each cited line in its clone and returns the target the gate accepted", async () => {
    const { activities, sandbox, runner } = build({ trees: ["a".repeat(40)], proposal });
    const base = sandbox.onExec!;
    sandbox.onExec = (command) =>
      command.file === "sh" && command.args[1] === "/workspace/siblings/acme/web" && command.args[2] === "src/api.ts" && command.args[3] === "12"
        ? { exitCode: 0, stdout: "fetch('/v1/orders')\n", stderr: "" }
        : base(command);
    const output = await run(activities, siblingInput);

    expect(output.status).toBe("proposed");
    expect(output.addedTargets?.map((target) => [target.repository, target.commitSha])).toEqual([["acme/web", SHA]]);
    expect(output.edges).toEqual([{ provider: "acme/api", consumer: "acme/web", file: "src/api.ts", line: 12 }]);
    expect(runner.runs[0]?.prompt).toContain(`- acme/web: /workspace/siblings/acme/web at ${SHA}`);
  });

  it("adds nothing when the run cannot add a target", async () => {
    const { activities } = build({ trees: ["a".repeat(40)], proposal });
    const output = await run(activities, { ...siblingInput, targetsOpen: false });
    expect(output.addedTargets).toBeUndefined();
    expect(output.decisions.some((decision) => decision.kind === "target")).toBe(false);
  });
});

// GitHub issue 143. A worker restart during a refiner session failed the run as "wrote no proposal".
describe("the proposeRefinement activity across a worker shutdown (docs/specs/agent-reattach.md)", () => {
  const failureOf = (running: Promise<unknown>): Promise<unknown> =>
    running.then(
      () => null,
      (failure: unknown) => failure,
    );

  /** Runs attempt 1 until `stopAt` holds, then shuts the worker down. Returns the last heartbeat details. */
  const shutdownAttempt = async (built: ReturnType<typeof build>, stopAt: () => boolean) => {
    const environment = new MockActivityEnvironment();
    let details: unknown = undefined;
    environment.on("heartbeat", (value: unknown) => {
      details = value;
    });
    const running = environment.run((entry: ProposeRefinementActivityInput) => built.activities.proposeRefinement(entry), input);
    for (let tries = 0; !stopAt() && tries < 400; tries += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    environment.cancel("WORKER_SHUTDOWN", new ActivityCancellationDetails({ workerShutdown: true }));
    return { error: await failureOf(running), details };
  };

  it("leaves the process running and throws the retryable AgentReattach, with the session row running", async () => {
    const built = build({ trees: ["a".repeat(40)], proposal: PROPOSAL });
    built.runner.holdRun();
    const { error, details } = await shutdownAttempt(built, () => built.runner.runs.length > 0);

    expect(error).toBeInstanceOf(ApplicationFailure);
    expect((error as ApplicationFailure).type).toBe("AgentReattach");
    expect((error as ApplicationFailure).nonRetryable).toBeFalsy();
    expect(built.sandbox.calls).not.toContain("cancelProcess");
    expect(built.recorded).toEqual([]);
    expect(built.sessions.rows.map((row) => [row.outcome, row.processId, row.sandboxId])).toEqual([["running", "process-fake", "sprite-1"]]);
    expect(details).toMatchObject({ step: "pass", processId: "process-fake", index: 0, done: [] });
  });

  it("reattaches the next attempt to the same process, starts no second agent and ends the same row", async () => {
    const built = build({ trees: ["a".repeat(40)], proposal: PROPOSAL });
    const release = built.runner.holdRun();
    const { details } = await shutdownAttempt(built, () => built.runner.runs.length > 0);
    release();

    const output: ProposeRefinementActivityOutput = await new MockActivityEnvironment({ attempt: 2, heartbeatDetails: details }).run(
      (entry: ProposeRefinementActivityInput) => built.activities.proposeRefinement(entry),
      input,
    );

    expect(output.status).toBe("proposed");
    expect(built.runner.runs).toHaveLength(2);
    expect(built.runner.runs[1]?.attach?.processId).toBe("process-fake");
    expect(built.sessions.rows.map((row) => [row.idempotencyKey, row.outcome])).toEqual([[agentSessionKey("run-1", "refiner", null, false), "finished"]]);
    expect(built.events.events.filter((event) => event.kind === "agent_reattached").map((event) => event.detail)).toEqual([
      { what: "refiner session", processId: "process-fake", activityAttempt: 2 },
    ]);
  });

  it("runs only the steps after the reattached one: an ended pass is not run again", async () => {
    // The pass wrote no proposal, so the refiner got a reminder, and the worker stopped during it.
    class ReminderRunner extends FakeRunner {
      blockResume = true;
      reminded = false;
      override async resume(resumeInput: AgentResumeInput): Promise<AgentRunResult> {
        if (!this.blockResume) {
          const result = await super.resume(resumeInput);
          this.reminded = true;
          return result;
        }
        this.resumes.push(resumeInput);
        await resumeInput.onProcess?.({ processId: "process-reminder", startedAt: Date.now(), marker: "m" });
        await new Promise<void>((resolve) => resumeInput.signal?.addEventListener("abort", () => resolve(), { once: true }));
        throw new AgentWaitAbortedError("process-reminder");
      }
    }
    const runner = new ReminderRunner("claude", { session: { sessionId: "ses-1", processId: "process-pass", runner: "claude" } });
    const built = build({ trees: ["a".repeat(40)], proposal: () => (runner.reminded ? PROPOSAL : null) }, runner);
    const { details } = await shutdownAttempt(built, () => runner.resumes.length > 0);

    expect(details).toMatchObject({ step: "reminder", index: 1, processId: "process-reminder", cliSessionId: "ses-1" });
    expect((details as { done: Array<{ step: string }> }).done.map((memo) => memo.step)).toEqual(["pass"]);

    runner.blockResume = false;
    const output: ProposeRefinementActivityOutput = await new MockActivityEnvironment({ attempt: 2, heartbeatDetails: details }).run(
      (entry: ProposeRefinementActivityInput) => built.activities.proposeRefinement(entry),
      input,
    );

    expect(output.status).toBe("proposed");
    // The pass ran once, in attempt 1. Attempt 2 waited on the reminder's process and started none.
    expect(runner.runs).toHaveLength(1);
    expect(runner.resumes).toHaveLength(2);
    expect(runner.resumes[1]?.attach?.processId).toBe("process-reminder");
    expect(built.sessions.rows.map((row) => [row.outcome, row.processId])).toEqual([["finished", "process-reminder"]]);
  });

  it("starts the session when an earlier attempt left no process to reattach to", async () => {
    // A history of 0.25.2 killed its CLI and left no running row; the retry runs the session again.
    const built = build({ trees: ["a".repeat(40)], proposal: PROPOSAL });
    const output: ProposeRefinementActivityOutput = await new MockActivityEnvironment({ attempt: 2 }).run(
      (entry: ProposeRefinementActivityInput) => built.activities.proposeRefinement(entry),
      input,
    );
    expect(output.status).toBe("proposed");
    expect(built.runner.runs).toHaveLength(1);
    expect(built.runner.runs[0]?.attach).toBeUndefined();
  });
});
