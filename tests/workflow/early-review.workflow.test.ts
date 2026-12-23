import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Context } from "@temporalio/activity";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import type { ReadEarlyReviewOutput } from "~/activities/sayso.activities.js";
import type { PrFollowUpInput } from "~/domain/pull-requests/pr-follow-up.js";
import type { EarlyFinding } from "~/domain/review/sayso.js";
import { stopSignal } from "~/workflows/agent-run.workflow.js";
import { createWorkflowHarness, waitFor } from "./support/harness.js";

let environment: TestWorkflowEnvironment;

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createTimeSkipping();
}, 120_000);

afterAll(async () => {
  await environment?.teardown();
});

const finding = (fields: Partial<EarlyFinding> = {}): EarlyFinding => ({
  rank: "blocker",
  severity: "blocker",
  category: "correctness",
  place: "src/a.ts:3",
  title: "The parser reads null",
  body: "The caller passes null.",
  preExisting: false,
  roundUrl: "https://sayso.test/rounds/r-1",
  ...fields,
});

const done = (...findings: EarlyFinding[]): ReadEarlyReviewOutput => ({ kind: "done", findings });

/** docs/specs/sayso-early-review.md. The early Sayso review of a run, beside its own reviewer. */
describe("the early Sayso review of a run", () => {
  const harness = createWorkflowHarness(() => environment);
  const ofRun = <T extends { runId: string }>(entries: readonly T[], session: string): T[] => entries.filter((entry) => entry.runId === `run-${session}`);
  const run = async (session: string, overrides: Parameters<typeof harness.start>[1] = {}) =>
    harness.runWorker(async () => (await harness.start(session, overrides)).result());

  it("repairs a blocker once, and names the earlier review in the next request", async () => {
    const session = "early-blocker";
    harness.earlyReviewOutcomes.set(`run-${session}`, { read: (id) => (id.endsWith("#1") ? done(finding(), finding({ rank: "listed", severity: "minor" })) : done()) });
    expect((await run(session)).status).toBe("READY_FOR_HUMAN");
    const requests = ofRun(harness.earlyReviewRequests, session);
    expect(requests.map(({ attempt, previousId, pullRequest, changeSet }) => ({ attempt, previousId, pullRequest, changeSet }))).toEqual([
      { attempt: 1, previousId: null, pullRequest: null, changeSet: false },
      { attempt: 2, previousId: `run-${session}#1`, pullRequest: null, changeSet: false },
    ]);
    expect(requests[0]?.target).toMatchObject({ repository: "acme/primary", treeSha: "b".repeat(40), patchSha256: "d".repeat(64) });
    const implemented = ofRun(harness.implementCalls, session);
    expect(implemented).toHaveLength(2);
    expect(implemented[1]?.repairFindings).toHaveLength(1);
    expect(implemented[1]?.repairFindings[0]).toContain('gives no instruction: "The parser reads null"');
    expect(ofRun(harness.proofPackCalls, session)[0]?.earlyReview).toBeUndefined();
  });

  it("puts failed user validation and the Sayso findings of one attempt in one repair", async () => {
    const session = "early-shared";
    harness.earlyReviewOutcomes.set(`run-${session}`, { read: (id) => (id.endsWith("#1") ? done(finding({ rank: "major", severity: "major" })) : done()) });
    harness.userValidationOutcomes.set(`run-${session}`, (attempt) => ({
      passed: attempt > 1,
      results: [{ assertionId: "VAL-API-002", result: attempt > 1 ? "PASS" : "FAIL", reason: "The page shows the name, or not." }],
      hasFailure: attempt === 1,
      hasManual: false,
      hasBlocked: false,
      summary: "User validation ran.",
      failures: attempt > 1 ? [] : ["VAL-API-002: the name is gone."],
      sessionId: "ses_fake_validator",
      previewUrl: null,
      hang: null,
    }));
    expect((await run(session)).status).toBe("READY_FOR_HUMAN");
    const implemented = ofRun(harness.implementCalls, session);
    expect(implemented).toHaveLength(2);
    const text = implemented[1]?.repairFindings.join("\n") ?? "";
    expect(text).toContain("the name is gone");
    expect(text).toContain("The parser reads null");
  });

  it("puts reviewer blockers and the Sayso findings of one attempt in one repair", async () => {
    const session = "early-reviewer";
    harness.earlyReviewOutcomes.set(`run-${session}`, { read: (id) => (id.endsWith("#1") ? done(finding()) : done()) });
    harness.reviewOutcomes.set(`run-${session}`, (attempt) => (attempt > 1 ? {} : { passed: false, verdict: "fail", blockingCount: 1, summary: "One blocker.", failures: ["REV-001: the retry is gone."] }));
    expect((await run(session)).status).toBe("READY_FOR_HUMAN");
    const implemented = ofRun(harness.implementCalls, session);
    expect(implemented).toHaveLength(2);
    expect(implemented[1]?.repairFindings).toHaveLength(2);
  });

  it("with the budget spent, fails on an open blocker and publishes an open major first", async () => {
    harness.runtimeOverrides.set("run-early-spent-blocker", { repairMaxAttempts: 1 });
    harness.runtimeOverrides.set("run-early-spent-major", { repairMaxAttempts: 1 });
    harness.earlyReviewOutcomes.set("run-early-spent-blocker", { read: () => done(finding()) });
    harness.earlyReviewOutcomes.set("run-early-spent-major", { read: () => done(finding({ rank: "major", severity: "major" }), finding({ rank: "listed", severity: "nit" })) });
    expect((await run("early-spent-blocker")).status).toBe("FAILED_REVIEW");
    expect(ofRun(harness.completions, "early-spent-blocker").at(-1)?.failureReason).toBe("REVIEW_BLOCKING_FINDINGS");
    expect(ofRun(harness.publishCalls, "early-spent-blocker")).toEqual([]);

    expect((await run("early-spent-major")).status).toBe("READY_FOR_HUMAN");
    expect(ofRun(harness.implementCalls, "early-spent-major")).toHaveLength(2);
    const facts = ofRun(harness.proofPackCalls, "early-spent-major")[0]?.earlyReview;
    expect(facts?.openMajors).toHaveLength(1);
    expect(facts?.listed).toHaveLength(1);
  });

  it("publishes without the review 30 minutes after the request, and at once after a refusal", async () => {
    // The time that Temporal gives the request and each read, so no clock skip outside the wait counts.
    const at = () => Context.current().info.scheduledTimestampMs;
    let requestedAt = 0;
    const readAt: number[] = [];
    harness.earlyReviewOutcomes.set("run-early-slow", {
      request: () => {
        requestedAt = at();
        return { kind: "requested", id: "run-early-slow#1" };
      },
      read: () => {
        readAt.push(at());
        return { kind: "pending" };
      },
    });
    harness.earlyReviewOutcomes.set("run-early-refused", { request: () => ({ kind: "missing", reason: "Sayso refused the service key" }), read: () => done() });
    expect((await run("early-slow")).status).toBe("READY_FOR_HUMAN");
    expect(Math.round(((readAt.at(-1) ?? 0) - requestedAt) / 60_000)).toBe(30);
    expect(ofRun(harness.missingEarlyReviews, "early-slow")).toEqual([
      { runId: "run-early-slow", attempt: 1, missing: [{ repository: "acme/primary", reason: "Sayso gave no verdict within 30 minutes of the request" }] },
    ]);
    expect(ofRun(harness.proofPackCalls, "early-slow")[0]?.earlyReview?.missing).toEqual(["acme/primary: Sayso gave no verdict within 30 minutes of the request"]);

    expect((await run("early-refused")).status).toBe("READY_FOR_HUMAN");
    expect(ofRun(harness.proofPackCalls, "early-refused")[0]?.earlyReview?.missing).toEqual(["acme/primary: Sayso refused the service key"]);
  });

  it("ends the wait at the run deadline with time to publish", async () => {
    harness.earlyReviewOutcomes.set("run-early-deadline", { read: () => ({ kind: "pending" }) });
    expect((await run("early-deadline", { maxRunMinutes: 25 })).status).toBe("READY_FOR_HUMAN");
    expect(ofRun(harness.missingEarlyReviews, "early-deadline")[0]?.missing[0]?.reason).toBe("the run deadline left no time to wait for Sayso");
  });

  it("ends the wait at a stop", async () => {
    let reads = 0;
    harness.earlyReviewOutcomes.set("run-early-stop", {
      read: () => {
        reads += 1;
        return { kind: "pending" };
      },
    });
    const result = await harness.runWorker(async () => {
      const handle = await harness.start("early-stop");
      await waitFor(() => harness.postedProgress.some((line) => line.includes("waits for the Sayso review")), "the wait");
      await environment.sleep("1 minute");
      await waitFor(() => reads > 0, "a read");
      await handle.signal(stopSignal);
      return handle.result();
    });
    expect(result.status).toBe("CANCELLED");
    expect(ofRun(harness.publishCalls, "early-stop")).toEqual([]);
  });

  it("asks for one early review per changed target of a change set, each with its own patch", async () => {
    const session = "early-set";
    const target = (name: string, digit: string, changedFiles: string[]) => ({
      repository: `acme/${name}`,
      path: `/workspace/acme/${name}`,
      baseSha: digit.repeat(40),
      treeSha: digit.repeat(40),
      patchSha256: digit.repeat(64),
      changedFiles,
    });
    harness.checkSprites.set(`run-${session}`, { checkedTargets: [target("primary", "1", ["a.ts"]), target("web", "2", ["b.ts"]), target("docs", "3", [])] });
    harness.earlyReviewOutcomes.set(`run-${session}`, {
      request: (input) => ({ kind: "requested", id: `run-${session}#${String(input.attempt)}#${input.target.repository}` }),
      read: (id) => (id === `run-${session}#1#acme/web` ? done(finding({ repository: "acme/web" })) : done()),
    });
    await run(session);
    // The targets of one attempt are asked at the same time, so their order is free.
    const order = (entry: { attempt: number; target: { repository: string } }) => `${String(entry.attempt)} ${entry.target.repository}`;
    const requests = ofRun(harness.earlyReviewRequests, session).sort((a, b) => order(a).localeCompare(order(b)));
    expect(requests.map((entry) => [entry.attempt, entry.target.repository, entry.target.patchSha256.slice(0, 1), entry.changeSet, entry.previousId])).toEqual([
      [1, "acme/primary", "1", true, null],
      [1, "acme/web", "2", true, null],
      [2, "acme/primary", "1", true, `run-${session}#1#acme/primary`],
      [2, "acme/web", "2", true, `run-${session}#1#acme/web`],
    ]);
    expect(ofRun(harness.implementCalls, session)[1]?.repairFindings[0]).toContain("at acme/web: src/a.ts:3");
  });

  it("names the pull request of a PR follow-up run, and repairs a proven Sayso finding with no triage", async () => {
    const session = "early-follow-up";
    harness.earlyReviewOutcomes.set(`run-${session}`, { read: () => done() });
    const followUp: PrFollowUpInput = {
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
      trigger: "automatic",
      omittedFindings: 0,
      reviewAppFindings: [
        {
          key: "comment-21", appSlug: "sayso", reviewId: 0, commentId: 21, author: "sayso[bot]", path: "src/a.ts", line: 3, label: "S-1",
          body: "**S-1 · blocker** The parser reads null.", proven: { title: "The parser reads null", severity: "blocker", category: "correctness" },
        },
      ],
      ciFindings: [],
      decisions: [],
    };
    expect((await run(session, { prFollowUp: followUp })).status).toBe("READY_FOR_HUMAN");
    expect(ofRun(harness.triageCalls, session)).toEqual([]);
    expect(harness.countedFollowUps).toEqual([`run-${session}`]);
    expect(ofRun(harness.earlyReviewRequests, session).map((entry) => entry.pullRequest)).toEqual([7]);
    expect(ofRun(harness.implementCalls, session)[0]?.repairFindings[0]).toContain("Review app finding (sayso S-1, blocker, correctness) at src/a.ts:3.");
    expect(harness.handledThreadCalls.at(-1)?.kept).toMatchObject([{ defect: "The parser reads null" }]);
  });
});
