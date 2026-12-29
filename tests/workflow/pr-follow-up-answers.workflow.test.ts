import { ApplicationFailure } from "@temporalio/activity";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import type { PrFollowUpInput } from "~/domain/pull-requests/pr-follow-up.js";
import { createWorkflowHarness } from "./support/harness.js";

let environment: TestWorkflowEnvironment;

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createLocal();
}, 120_000);

afterAll(async () => {
  await environment?.teardown();
});

/**
 * docs/specs/pr-feedback-loop.md, DI-21.215 and DI-21.216. The refiner of a PR follow-up run reads
 * each human decision as a change request or a question. A run of questions only answers them and
 * ends ANSWERED with no implementer and no push. A mixed run answers the questions and builds the
 * changes, and each handled thread gets its reply after publication.
 */
describe("the human decisions of a PR follow-up run", () => {
  const harness = createWorkflowHarness(() => environment);
  const question = {
    key: "comment-11",
    source: "github" as const,
    author: "ana",
    body: "@factoreetemp why does this skip the cache?",
    path: null,
    line: null,
    commentId: null,
    url: "https://github.com/acme/primary/pull/7#issuecomment-11",
  };
  const change = {
    key: "review-comment-12",
    source: "github" as const,
    author: "ana",
    body: "@factoreetemp rename the prop to label",
    path: "src/a.ts",
    line: 4,
    commentId: 12,
    url: null,
  };
  const followUp = (decisions: NonNullable<PrFollowUpInput["decisions"]>): PrFollowUpInput => ({
    pullRequestId: "pull-request-1",
    repositoryId: "repository-1",
    repositoryFullName: "acme/primary",
    number: 7,
    url: "https://github.com/acme/primary/pull/7",
    headBranch: "factoree/run-1",
    headSha: "f".repeat(40),
    baseSha: "a".repeat(40),
    baseBranch: "main",
    contractRevision: 2,
    trigger: "human",
    omittedFindings: 0,
    reviewAppFindings: [],
    ciFindings: [],
    decisions,
  });
  const proposed = (answers: Array<{ key: string; changeRequested: boolean; answer: string }>) => ({
    status: "proposed" as const,
    accepted: [],
    decisions: [],
    visualEvidenceGap: null,
    reason: "",
    hang: null,
    decisionAnswers: answers,
  });

  it("answers a question, pushes nothing, and ends ANSWERED", async () => {
    const runId = "run-answer-only";
    harness.refinerOutcomes.set(runId, proposed([{ key: question.key, changeRequested: false, answer: "The cache is skipped for a signed-in user, see src/cache.ts:12." }]));

    const result = await harness.runWorker(async () => (await harness.start("answer-only", { prFollowUp: followUp([question]) })).result());

    expect(result.status).toBe("ANSWERED");
    expect(harness.refinerCalls.find((call) => call.runId === runId)?.humanDecisions?.map((line) => line.key)).toEqual([question.key]);
    expect(harness.refinerCalls.find((call) => call.runId === runId)?.onOpenPullRequest).toBe(true);
    expect(harness.decisionAnswerCalls.at(-1)?.answers.map((entry) => entry.decision.key)).toEqual([question.key]);
    expect(harness.implementCalls.filter((call) => call.runId === runId)).toHaveLength(0);
    expect(harness.publishCalls.filter((call) => call.runId === runId)).toHaveLength(0);
    expect(harness.postedFinalResponses.at(-1)).toContain("src/cache.ts:12");
  });

  it("answers the question, builds the change, and replies Done only to the change", async () => {
    const runId = "run-answer-mixed";
    harness.refinerOutcomes.set(
      runId,
      proposed([
        { key: question.key, changeRequested: false, answer: "The cache is skipped for a signed-in user, see src/cache.ts:12." },
        { key: change.key, changeRequested: true, answer: "" },
      ]),
    );

    const result = await harness.runWorker(async () => (await harness.start("answer-mixed", { prFollowUp: followUp([question, change]) })).result());

    expect(result.status).toBe("READY_FOR_HUMAN");
    expect(harness.decisionAnswerCalls.at(-1)?.answers.map((entry) => entry.decision.key)).toEqual([question.key]);
    expect(harness.implementCalls.filter((call) => call.runId === runId).length).toBeGreaterThan(0);
    expect(harness.handledThreadCalls.at(-1)?.decisions.map((decision) => decision.key)).toEqual([change.key]);
  });

  // docs/specs/outside-failures.md.
  const failedCi = (key: string, name: string, logTail: string) => ({ key, name, appSlug: "github-actions", conclusion: "failure", summary: "", annotations: [], logTail, detailsUrl: null });
  const preview = failedCi("check-1", "preview", "building\n##[error]port 3000 was refused by the preview host");
  const unit = failedCi("check-2", "unit", "##[error]expected 2 to be 3");
  const outside = { key: "check-1", name: "preview", quote: "port 3000 was refused by the preview host" };

  it("changes nothing for a CI check that no change repairs, also when the refiner names its host", async () => {
    const runId = "run-outside-only";
    harness.refinerOutcomes.set(runId, { ...proposed([]), outsideFailures: [outside], missingHosts: [{ host: "preview.example.com", reason: "the preview check needs it" }] });

    const result = await harness.runWorker(async () =>
      (await harness.start("outside-only", { prFollowUp: { ...followUp([]), trigger: "automatic", ciFindings: [preview] } })).result(),
    );

    expect(result.status).toBe("ANSWERED");
    expect(result.noCommit).toBe("outside_failure");
    expect(harness.refinerCalls.find((call) => call.runId === runId)?.failedChecks?.[0]?.output).toContain("port 3000 was refused");
    expect(harness.outsideFailureCalls.at(-1)).toMatchObject({ pullRequestId: "pull-request-1", headSha: "f".repeat(40), failures: [outside] });
    expect(harness.implementCalls.filter((call) => call.runId === runId)).toHaveLength(0);
    expect(harness.postedFinalResponses.at(-1)).toContain(outside.quote);
  });

  it("repairs the other failed check and leaves the outside one out of the repair", async () => {
    const runId = "run-outside-mixed";
    harness.refinerOutcomes.set(runId, { ...proposed([]), outsideFailures: [outside] });

    const result = await harness.runWorker(async () =>
      (await harness.start("outside-mixed", { prFollowUp: { ...followUp([]), trigger: "automatic", ciFindings: [preview, unit] } })).result(),
    );

    expect(result.status).toBe("READY_FOR_HUMAN");
    const goal = harness.implementCalls.find((call) => call.runId === runId)?.goal;
    expect(goal).toContain("expected 2 to be 3");
    expect(goal).toContain("No change of this repository repairs this check.");
    expect(goal).not.toContain("port 3000 was refused");
  });

  // DI-21.724. Live on alternayte/c-dash#75: the repair deleted the route of a person, so the check passed.
  it("repairs a change that removes a file a person added, and holds only a run with no human decision to it", async () => {
    const finding = "You removed api/health.ts, which a person added to the pull request.";
    const removed = () => ApplicationFailure.create({ message: "The implementer removed api/health.ts.", type: "PERSON_FILE_REMOVED", nonRetryable: true, details: [[finding]] });
    const personFiles = [{ repository: "acme/primary", files: ["api/health.ts"] }];
    harness.personFiles.set("run-person-file", personFiles);
    harness.personFiles.set("run-person-file-asked", personFiles);
    harness.refinerOutcomes.set("run-person-file", proposed([]));
    harness.earlyReviewOutcomes.set("run-person-file", { read: () => ({ kind: "done", findings: [] }) });
    harness.checkPrepareErrors.set("run-person-file", (input) => (input.attempt === 1 ? removed() : null));
    harness.refinerOutcomes.set("run-person-file-asked", proposed([{ key: change.key, changeRequested: true, answer: "" }]));

    const results = await harness.runWorker(async () => [
      await (await harness.start("person-file", { prFollowUp: { ...followUp([]), trigger: "automatic", ciFindings: [unit] } })).result(),
      await (await harness.start("person-file-asked", { prFollowUp: { ...followUp([change]) } })).result(),
    ]);

    expect(results.map((result) => result.status)).toEqual(["READY_FOR_HUMAN", "READY_FOR_HUMAN"]);
    const attempts = harness.implementCalls.filter((call) => call.runId === "run-person-file");
    expect(attempts).toHaveLength(2);
    // DI-21.726. Each role reads that the file is the work of a person, so no review calls it unrequested.
    const named: unknown = expect.arrayContaining([expect.stringContaining('"api/health.ts"')]);
    expect(harness.refinerCalls.find((call) => call.runId === "run-person-file")?.personFiles).toContain('"api/health.ts"');
    expect(attempts[0]?.requirements).toEqual(named);
    expect(harness.reviewCalls.find((call) => call.runId === "run-person-file")?.constraints).toEqual(named);
    expect(harness.earlyReviewRequests.find((call) => call.runId === "run-person-file")?.intent?.constraints).toEqual(named);
    expect(attempts[1]?.repairFindings).toEqual([finding]);
    const checked = (runId: string) => harness.checkPrepared.find((call) => call.runId === runId);
    expect(checked("run-person-file")).toMatchObject({ pullRequestHead: "f".repeat(40), personFiles });
    expect(checked("run-person-file-asked")).toMatchObject({ pullRequestHead: "f".repeat(40) });
    expect(checked("run-person-file-asked")).not.toHaveProperty("personFiles");
  });

  // Issue #157, DI-21.316, DI-21.363 and DI-21.370. A label in a decision is a reference. Every open
  // referenced finding goes to a triage before the refiner, and the refiner reads each verdict under
  // the decision that references it, never as a defect to repair, so the decision stays the
  // authority. After the refiner, a verdict counts only for a finding that a question references.
  // The verdict on a finding that a change request references is discarded: no reply and no count.
  const named = (label: string, commentId: number, state: "open" | "answered") => ({
    label,
    appSlug: "sayso",
    commentId,
    path: "src/a.ts",
    line: commentId,
    body: `**${label} · major** Finding ${label}.`,
    url: null,
    state,
  });
  const criterionOf = (label: string) => ({ id: `AC-${label}`, statement: `The defect of ${label} is fixed.`, source: "ticket:quote", method: "test" as const, target: "tests/a.test.ts" });
  /**
   * The refiner of these tests proposes a criterion for a finding that the work item text asks to
   * repair, or for a kept finding under a decision that does not say to ignore it.
   */
  const criteriaOf = (text: string) => {
    const lines = text.split("\n");
    return ["S-1", "S-2"]
      .filter((label) => {
        const repair = text.indexOf("## Defects the review apps found");
        if (repair >= 0 && text.slice(repair).includes(`sayso ${label},`)) return true;
        const at = lines.findIndex((line) => line.includes(`Finding ${label} of sayso`) && line.includes("The triage kept this finding; follow the decision."));
        if (at < 0) return false;
        const decision = lines.slice(0, at).reverse().find((line) => line.startsWith("- ")) ?? "";
        return !decision.includes("ignore");
      })
      .map(criterionOf);
  };

  it("triages the open findings decisions reference before the refiner, and freezes a criterion only for the question's kept finding", async () => {
    const runId = "run-answer-referenced";
    const asks = { ...question, body: "@factoreetemp what about S-1?", namedFindings: [named("S-1", 21, "open")] };
    const orders = { ...change, body: "@factoreetemp ignore S-2", namedFindings: [named("S-2", 22, "open")] };
    // The triage keeps both findings.
    harness.triageOutcomes.set(runId, (call) =>
      call.findings.map((finding) => ({ key: finding.key, kept: true, defect: `The defect at ${finding.key}.`, rule: "A prop is never null.", evidence: `src/a.ts:${String(finding.line)}`, reason: "" })),
    );
    harness.refinerOutcomes.set(runId, (call) => ({
      ...proposed([
        { key: asks.key, changeRequested: false, answer: "S-1 says the caller passes null, see src/a.ts:21." },
        { key: orders.key, changeRequested: true, answer: "" },
      ]),
      accepted: criteriaOf(call.workItemText),
    }));
    const before = harness.activityOrder.length;
    const repliesBefore = harness.droppedReplyCalls.length;

    const result = await harness.runWorker(async () => (await harness.start("answer-referenced", { prFollowUp: followUp([asks, orders]) })).result());

    expect(result.status).toBe("READY_FOR_HUMAN");
    expect(harness.triageCalls.filter((call) => call.runId === runId).map((call) => call.findings.map((finding) => finding.key))).toEqual([["comment-21", "comment-22"]]);
    const order = harness.activityOrder.slice(before);
    expect(order.indexOf("triagePullRequestFindings")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("triagePullRequestFindings")).toBeLessThan(order.indexOf("proposeRefinement"));
    const refinerText = harness.refinerCalls.find((call) => call.runId === runId)?.workItemText ?? "";
    expect(refinerText).not.toContain("## Defects the review apps found");
    expect(refinerText).toContain("The triage kept this finding; follow the decision. Defect: The defect at comment-21. Rule: A prop is never null.. Evidence: src/a.ts:21.");
    expect(harness.validationCalls.find((call) => call.runId === runId)?.acceptanceCriteria).toEqual([criterionOf("S-1")]);
    const implement = harness.implementCalls.find((call) => call.runId === runId);
    const decisions = implement?.humanDecisions.join("\n") ?? "";
    expect(decisions).toContain("Finding S-2 of sayso at src/a.ts:22, referenced by this decision");
    expect(decisions).not.toContain("Finding S-1");
    expect(implement?.repairFindings).toEqual(["Review app finding at src/a.ts:21: The defect at comment-21. Rule: A prop is never null. (sayso S-1, src/a.ts:21)"]);
    // DI-21.312. The human owns S-2: its verdict gets no reply and no proof-pack count.
    expect(harness.droppedReplyCalls.slice(repliesBefore)).toEqual([]);
    const proofPack = harness.proofPackCalls.filter((call) => call.runId === runId).at(-1)?.pullRequestFollowUp;
    expect(proofPack?.kept).toEqual([{ key: "comment-21", evidence: "src/a.ts:21", defect: "The defect at comment-21.", rule: "A prop is never null." }]);
    expect(proofPack?.dropped).toBe(0);
  });

  // DI-21.370. The triage of referenced findings is optional: a run of human decisions goes on without it.
  it("goes on with no verdict when the triage of the referenced findings does not run", async () => {
    const runId = "run-answer-referenced-skipped";
    const asks = { ...question, body: "@factoreetemp what about S-1?", namedFindings: [named("S-1", 31, "open")] };
    harness.triageHangs.set(runId, () => ({ silenceLimitMs: 600_000 }));
    harness.refinerOutcomes.set(
      runId,
      proposed([
        { key: asks.key, changeRequested: false, answer: "S-1 is about null." },
        { key: change.key, changeRequested: true, answer: "" },
      ]),
    );
    const skippedBefore = harness.triageSkippedCalls.length;

    const result = await harness.runWorker(async () => (await harness.start("answer-referenced-skipped", { prFollowUp: followUp([asks, change]) })).result());

    expect(result.status).toBe("READY_FOR_HUMAN");
    expect(harness.refinerCalls.find((call) => call.runId === runId)?.workItemText).toContain("The triage did not run; follow the decision.");
    expect(harness.triageSkippedCalls.slice(skippedBefore).map((call) => call.runId)).toEqual([runId]);
    expect(harness.implementCalls.find((call) => call.runId === runId)?.repairFindings).toEqual([]);
  });

  it("builds a decision the refiner did not answer", async () => {
    const runId = "run-answer-missing";
    harness.refinerOutcomes.set(runId, proposed([]));

    const result = await harness.runWorker(async () => (await harness.start("answer-missing", { prFollowUp: followUp([question]) })).result());

    expect(result.status).toBe("READY_FOR_HUMAN");
    expect(harness.implementCalls.filter((call) => call.runId === runId).length).toBeGreaterThan(0);
  });
});
