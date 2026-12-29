import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { ApplicationFailure } from "@temporalio/common";
import { answeredFactsOf } from "~/domain/runs/factoree-decision.js";
import { humanInputSignal, stopSignal } from "~/workflows/agent-run.workflow.js";
import { createWorkflowHarness, waitFor } from "./support/harness.js";

let environment: TestWorkflowEnvironment;

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createLocal();
}, 120_000);

afterAll(async () => {
  await environment?.teardown();
});

/**
 * docs/specs/refiner-agent.md and docs/specs/own-proposals-and-parallel-runs.md. The refiner
 * proposes, the gate decides, and Factoree takes every determined proposal without a question.
 */
describe("the refiner in the Run workflow", () => {
  const harness = createWorkflowHarness(() => environment);
  const stated = { id: "AC-R1", statement: "A failed delivery is retried.", source: "ticket:quote", method: "test" as const, target: "tests/retry.test.ts" };
  const implied = {
    id: "AC-R2",
    statement: "A retried delivery keeps its message.",
    source: "implied by: Users lose messages.",
    method: "test" as const,
    target: "tests/retry.test.ts",
  };
  const decisions = [
    { kind: "criterion" as const, statement: 'added the implied criterion "A retried delivery keeps its message"', reason: 'the ticket says "Users lose messages"' },
    { kind: "not_built" as const, statement: 'did not build "Also email the admin"', reason: "no ticket sentence states or implies it" },
  ];

  const validationsOf = (runId: string) => harness.validationCalls.filter((entry) => entry.runId === runId);

  it("freezes the stated and the implied criteria, records each decision, and asks nobody", async () => {
    harness.refinerOutcomes.set("run-ref-take", { status: "proposed", accepted: [stated, implied], decisions, visualEvidenceGap: null, reason: "", hang: null });
    const before = harness.elicitations.length;
    await harness.runWorker(async () => {
      const handle = await harness.start("ref-take");
      await waitFor(() => harness.implementCalls.some((entry) => entry.runId === "run-ref-take"), "the Implementer of ref-take");
      await handle.signal(stopSignal);
      await handle.result();
    });
    expect(harness.elicitations.length).toBe(before);
    expect(validationsOf("run-ref-take")[0]?.acceptanceCriteria).toEqual([stated, implied]);
    expect(harness.decisionCalls.filter((entry) => entry.runId === "run-ref-take").map((entry) => entry.decision)).toEqual(decisions);
    // The implementer follows Factoree's own decisions as it follows a human answer.
    const implementer = harness.implementCalls.find((entry) => entry.runId === "run-ref-take");
    expect(implementer?.humanDecisions).toContain(
      'Factoree added the implied criterion "A retried delivery keeps its message", because the ticket says "Users lose messages".',
    );
  });

  // docs/specs/missing-facts.md.
  it("asks a person for each missing fact, refines again with the answers, and freezes them", async () => {
    const facts = [
      { question: "What is the number?", quote: "Users lose messages." },
      { question: "What is the name?", quote: "Users lose messages." },
    ];
    const none = { visualEvidenceGap: null, reason: "", hang: null };
    harness.refinerOutcomes.set("run-ref-fact", (input) =>
      (input.factAnswers ?? []).length === 0
        ? { status: "proposed", accepted: [], decisions, missingFacts: facts, ...none }
        : { status: "proposed", accepted: [stated], decisions: [], ...none },
    );
    const asked = harness.elicitations.length;
    await harness.runWorker(async () => {
      const handle = await harness.start("ref-fact");
      await waitFor(() => harness.elicitations.length === asked + 1, "the first question");
      await handle.signal(humanInputSignal, "555 0100");
      await waitFor(() => harness.elicitations.length === asked + 2, "the second question");
      await handle.signal(humanInputSignal, "Support");
      await waitFor(() => harness.implementCalls.some((entry) => entry.runId === "run-ref-fact"), "the Implementer of ref-fact");
      await handle.signal(stopSignal);
      await handle.result();
    });
    const calls = harness.refinerCalls.filter((entry) => entry.runId === "run-ref-fact");
    expect(calls.map((entry) => entry.factAnswers)).toEqual([
      undefined,
      [
        { question: "What is the number?", answer: "555 0100" },
        { question: "What is the name?", answer: "Support" },
      ],
    ]);
    // The first proposal froze nothing, so its decisions never reach the run.
    // The answers do, so the pull request and each later run of the work item hold them.
    const answered = harness.decisionCalls.filter((entry) => entry.runId === "run-ref-fact").map((entry) => entry.decision);
    expect(answeredFactsOf(answered)).toEqual([
      { questionId: "missing-fact-1", question: "What is the number?", answer: "555 0100" },
      { questionId: "missing-fact-2", question: "What is the name?", answer: "Support" },
    ]);
    expect(answered).toHaveLength(2);
    expect(validationsOf("run-ref-fact")[0]?.acceptanceCriteria).toEqual([stated]);
    expect(harness.implementCalls.find((entry) => entry.runId === "run-ref-fact")?.requirements).toContain('A person answered "What is the number?" with "555 0100".');
  });

  // DI-21.719. A new refiner asks for the same fact in other words, so the text of the question cannot find the answer.
  it("gives the refiner of a recovery run the facts that a person already answered", async () => {
    harness.refinerOutcomes.set("run-ref-carried", { status: "proposed", accepted: [stated], decisions: [], visualEvidenceGap: null, reason: "", hang: null });
    const carriedDecisions = [
      { questionId: "missing-fact-1", question: "What is the number?", answer: "555 0100" },
      { questionId: "Q-1", question: "Which channel do we use?", answer: "Email." },
    ];
    await harness.runWorker(async () => {
      const handle = await harness.start("ref-carried", { recoveryOfRunId: "run-first", carriedDecisions });
      await waitFor(() => harness.implementCalls.some((entry) => entry.runId === "run-ref-carried"), "the Implementer of ref-carried");
      await handle.signal(stopSignal);
      await handle.result();
    });
    const calls = harness.refinerCalls.filter((entry) => entry.runId === "run-ref-carried");
    expect(calls.map((entry) => entry.factAnswers)).toEqual([[{ question: "What is the number?", answer: "555 0100" }]]);
    expect(harness.implementCalls.find((entry) => entry.runId === "run-ref-carried")?.requirements).toContain('A person answered "What is the number?" with "555 0100".');
  });

  it("ends the Run with REFINEMENT_UNAVAILABLE and starts no Implementer when the refiner changed the worktree", async () => {
    harness.refinerOutcomes.set("run-ref-dirty", {
      status: "worktree_changed",
      accepted: [],
      decisions: [],
      visualEvidenceGap: null,
      reason: "The refiner changed the primary worktree.",
      hang: null,
    });
    const result = await harness.runWorker(async () => (await harness.start("ref-dirty")).result());
    expect(result.status).toBe("FAILED");
    expect(harness.completions.filter((entry) => entry.runId === "run-ref-dirty").at(-1)?.failureReason).toBe(
      "REFINEMENT_UNAVAILABLE",
    );
    expect(harness.implementCalls.filter((entry) => entry.runId === "run-ref-dirty")).toEqual([]);
  });

  // docs/specs/unattended-runs.md, DI-21.522. A person splits the ticket, so a second run meets the same limit.
  it("plans a recovery run for an unusable proposal, and none for a proposal over the limit", async () => {
    const unusable = { status: "unavailable" as const, accepted: [], decisions: [], visualEvidenceGap: null, reason: "The refiner wrote no proposal.", hang: null };
    const limit = "The refiner proposed 14 criteria, and the limit is 12.";
    harness.refinerOutcomes.set("run-ref-unusable", unusable);
    harness.refinerOutcomes.set("run-ref-limit", { ...unusable, reason: limit, message: limit });
    harness.recoveryPlans.add("run-ref-unusable");
    harness.recoveryPlans.add("run-ref-limit");
    const errors = harness.postedErrors.length;
    await harness.runWorker(async () => {
      await (await harness.start("ref-unusable")).result();
      await (await harness.start("ref-limit")).result();
    });
    expect(harness.recoveryPlanCalls.map((call) => call.runId)).toEqual(["run-ref-unusable"]);
    expect(harness.postedErrors.slice(errors)).toEqual([expect.stringContaining(limit)]);
  });

  // GitHub issue 143. A worker restart during the refiner session retries it on another worker.
  it("retries a refiner session the worker shutdown stopped, and reaches the Implementer", async () => {
    let calls = 0;
    harness.refinerErrors.set("run-ref-reattach", () => {
      calls += 1;
      return calls === 1 ? ApplicationFailure.retryable("The worker stopped during the refiner session.", "AgentReattach") : null;
    });
    await harness.runWorker(async () => {
      const handle = await harness.start("ref-reattach");
      await waitFor(() => harness.implementCalls.some((entry) => entry.runId === "run-ref-reattach"), "the Implementer of ref-reattach");
      await handle.signal(stopSignal);
      await handle.result();
    });
    expect(harness.refinerCalls.filter((entry) => entry.runId === "run-ref-reattach")).toHaveLength(2);
  });

  it("fails the run once, with no second refiner session, when the worker was lost", async () => {
    harness.refinerErrors.set("run-ref-lost", () =>
      ApplicationFailure.nonRetryable("The worker was lost during the refiner session, so Factoree could not continue it safely.", "AgentWorkerLost"),
    );
    await harness.runWorker(async () => (await harness.start("ref-lost")).result().catch(() => undefined));
    const completion = harness.completions.filter((entry) => entry.runId === "run-ref-lost").at(-1);
    expect(completion?.failureReason).toBe("INTERNAL_ERROR");
    expect(completion?.failureMessage).toContain("The worker was lost during the refiner session");
    expect(harness.refinerCalls.filter((entry) => entry.runId === "run-ref-lost")).toHaveLength(1);
    expect(harness.implementCalls.filter((entry) => entry.runId === "run-ref-lost")).toEqual([]);
  });
});
