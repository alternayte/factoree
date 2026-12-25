import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Context } from "@temporalio/activity";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import type { ReadEarlyReviewOutput, RequestEarlyReviewOutput } from "~/activities/sayso.activities.js";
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

const answer = { finding: "S-1", reason: "The caller checks for null.", citations: [{ path: "src/a.ts", line: 9 }] };

/** A PR follow-up run that one proven Sayso finding started. */
const followUpOf = (proven: { contestable?: true } = {}): PrFollowUpInput => ({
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
      body: "**S-1 · blocker** The parser reads null.", proven: { title: "The parser reads null", severity: "blocker", category: "correctness", ...proven },
    },
  ],
  ciFindings: [],
  decisions: [],
});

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
    expect(ofRun(harness.proofPackCalls, session)[0]?.earlyReview).toMatchObject({ openMajors: [], clean: [{ repository: "acme/primary" }] });
  });

  // docs/specs/sayso-integration.md, "A contested finding".
  it("sends the answer of the implementer, repairs a finding that Sayso kept, and offers it once", async () => {
    const session = "early-contest-kept";
    const first = finding({ id: "S-1", contestable: true });
    harness.earlyReviewOutcomes.set(`run-${session}`, {
      request: (input) => ({ kind: "requested", id: `run-${session}#${String(input.attempt)}`, takesAnswers: true, ...(input.answers === undefined ? {} : { answered: true }) }),
      read: (id) =>
        id.endsWith("#1")
          ? { kind: "done", findings: [first], ledger: [{ finding: "S-1", status: "open" }] }
          : id.endsWith("#2")
            ? { kind: "done", findings: [finding({ id: "S-1", contested: true })], ledger: [{ finding: "S-1", status: "open", decision: { outcome: "kept", reason: "One caller does not." } }] }
            : { kind: "done", findings: [], ledger: [{ finding: "S-1", status: "fixed" }] },
    });
    harness.implementAnswers.set(`run-${session}`, (input) => (input.contestable === undefined ? {} : { saysoAnswers: [answer] }));
    expect((await run(session)).status).toBe("READY_FOR_HUMAN");
    expect(ofRun(harness.implementCalls, session).map((call) => call.contestable)).toEqual([undefined, [{ finding: "S-1" }], undefined]);
    const requests = ofRun(harness.earlyReviewRequests, session);
    expect(requests.map((request) => request.answers?.map((entry) => entry.finding))).toEqual([undefined, ["S-1"], undefined]);
    expect(requests[0]?.intent?.criteria.length).toBeGreaterThan(0);
    expect(ofRun(harness.proofPackCalls, session)[0]?.earlyReview?.contests).toMatchObject([{ outcome: "kept", decision: "One caller does not." }]);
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
        return { kind: "pending", waitsFor: "Waits for a free agent slot, 2 ahead." };
      },
    });
    harness.earlyReviewOutcomes.set("run-early-refused", { request: () => ({ kind: "missing", reason: "Sayso refused the service key" }), read: () => done() });
    expect((await run("early-slow")).status).toBe("READY_FOR_HUMAN");
    expect(Math.round(((readAt.at(-1) ?? 0) - requestedAt) / 60_000)).toBe(30);
    const slow = "Sayso gave no verdict within 30 minutes of the request. Sayso said last: Waits for a free agent slot, 2 ahead";
    expect(harness.cancelledEarlyReviews).toEqual([]);
    expect(ofRun(harness.missingEarlyReviews, "early-slow")).toEqual([
      { runId: "run-early-slow", attempt: 1, missing: [{ repository: "acme/primary", reason: slow }] },
    ]);
    expect(ofRun(harness.proofPackCalls, "early-slow")[0]?.earlyReview?.missing).toEqual([`acme/primary: ${slow}`]);

    expect((await run("early-refused")).status).toBe("READY_FOR_HUMAN");
    expect(ofRun(harness.proofPackCalls, "early-refused")[0]?.earlyReview?.missing).toEqual(["acme/primary: Sayso refused the service key"]);
  });

  it("ends the wait at the run deadline with time to publish", async () => {
    harness.earlyReviewOutcomes.set("run-early-deadline", { read: () => ({ kind: "pending" }) });
    expect((await run("early-deadline", { maxRunMinutes: 25 })).status).toBe("READY_FOR_HUMAN");
    expect(ofRun(harness.missingEarlyReviews, "early-deadline")[0]?.missing[0]?.reason).toBe("the run deadline left no time to wait for Sayso");
  });

  it("asks for no review that the run has no time to wait for", async () => {
    harness.earlyReviewOutcomes.set("run-early-no-time", { read: () => done() });
    expect((await run("early-no-time", { maxRunMinutes: 11 })).status).toBe("READY_FOR_HUMAN");
    expect(ofRun(harness.earlyReviewRequests, "early-no-time")).toEqual([]);
    expect(ofRun(harness.missingEarlyReviews, "early-no-time")[0]?.missing[0]?.reason).toBe("the run deadline left no time to ask Sayso for it");
  });

  // DI-21.542. Another attempt as long as this one does not fit, and the work of this one is proven.
  it("publishes an open major when the run has no time for another attempt, and still repairs a blocker", async () => {
    const after = (last: EarlyFinding) => {
      let reads = 0;
      return { read: () => ((reads += 1) < 20 ? { kind: "pending" as const } : done(...(reads === 20 ? [last] : []))) };
    };
    harness.earlyReviewOutcomes.set("run-early-late-major", after(finding({ rank: "major", severity: "major" })));
    harness.earlyReviewOutcomes.set("run-early-late-blocker", after(finding()));
    expect((await run("early-late-major", { maxRunMinutes: 25 })).status).toBe("READY_FOR_HUMAN");
    expect(ofRun(harness.implementCalls, "early-late-major")).toHaveLength(1);
    expect(ofRun(harness.proofPackCalls, "early-late-major")[0]?.earlyReview).toMatchObject({ unrepaired: "time", openMajors: [{ title: "The parser reads null" }] });
    await run("early-late-blocker", { maxRunMinutes: 25 });
    expect(ofRun(harness.implementCalls, "early-late-blocker")).toHaveLength(2);
  });

  // DI-21.535. The next request cannot name a review whose id never came, so the run event says it.
  it("records that Sayso can hold a request that got no answer", async () => {
    const session = "early-lost-id";
    harness.earlyReviewOutcomes.set(`run-${session}`, {
      request: (input) => {
        if (input.attempt === 1) throw new Error("the socket closed");
        return { kind: "requested", id: `run-${session}#2` };
      },
      read: () => done(),
    });
    harness.reviewOutcomes.set(`run-${session}`, (attempt) => (attempt > 1 ? {} : { passed: false, verdict: "fail", blockingCount: 1, summary: "One blocker.", failures: ["REV-001: the retry is gone."] }));
    expect((await run(session)).status).toBe("READY_FOR_HUMAN");
    expect(ofRun(harness.missingEarlyReviews, session)).toEqual([{ runId: `run-${session}`, attempt: 1, missing: [{ repository: "acme/primary", reason: "the socket closed", idUnknown: true }] }]);
    expect(ofRun(harness.earlyReviewRequests, session).at(-1)).toMatchObject({ attempt: 2, previousId: null });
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
    // docs/specs/sayso-integration.md, DI-21.681.
    expect(harness.cancelledEarlyReviews).toEqual(["run-early-stop#1"]);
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
    expect((await run(session, { prFollowUp: followUpOf() })).status).toBe("READY_FOR_HUMAN");
    expect(ofRun(harness.triageCalls, session)).toEqual([]);
    expect(harness.countedFollowUps).toEqual([`run-${session}`]);
    expect(ofRun(harness.earlyReviewRequests, session).map((entry) => entry.pullRequest)).toEqual([7]);
    expect(ofRun(harness.implementCalls, session)[0]?.repairFindings[0]).toContain("Review app finding (sayso S-1, blocker, correctness) at src/a.ts:3.");
    expect(harness.handledThreadCalls.at(-1)?.kept).toMatchObject([{ defect: "The parser reads null" }]);
  });

  // docs/specs/sayso-integration.md, DI-21.677 and DI-21.682.
  it("ends a PR follow-up run with no commit when Sayso withdraws its only finding, and claims no fix for an open one", async () => {
    const answered = "early-follow-up-answered";
    harness.earlyReviewOutcomes.set(`run-${answered}`, {
      request: () => ({ kind: "requested", id: `run-${answered}#1`, takesAnswers: true, answered: true }),
      read: () => ({ kind: "done", findings: [], ledger: [{ finding: "S-1", status: "withdrawn", decision: { outcome: "withdrawn", reason: "The guard is there." } }] }),
    });
    harness.implementAnswers.set(`run-${answered}`, () => ({ saysoAnswers: [answer] }));
    harness.unchangedFollowUps.add(`run-${answered}`);
    expect(await run(answered, { prFollowUp: followUpOf({ contestable: true }) })).toMatchObject({ status: "ANSWERED", noCommit: "sayso_withdrew" });
    expect(ofRun(harness.implementCalls, answered)[0]?.contestable).toEqual([{ finding: "S-1" }]);
    expect(ofRun(harness.checkedHeads, answered)).toMatchObject([{ headSha: "f".repeat(40), withdrawnFindings: ["src/a.ts the parser reads null"] }]);

    const open = "early-follow-up-open";
    harness.earlyReviewOutcomes.set(`run-${open}`, { read: () => ({ kind: "missing", reason: "Sayso is down" }) });
    expect((await run(open, { prFollowUp: followUpOf() })).status).toBe("READY_FOR_HUMAN");
    expect(harness.handledThreadCalls.at(-1)?.unfixed).toEqual(["comment-21"]);
  });

  // The last test of the file: the test server skips no time while the activity it leaves behind is open.
  it("ends at a stop while Sayso takes the request", async () => {
    let answer: (output: RequestEarlyReviewOutput) => void = () => undefined;
    let asked = false;
    harness.earlyReviewOutcomes.set("run-early-stop-request", {
      request: () => {
        asked = true;
        return new Promise((resolve) => (answer = resolve));
      },
      read: () => done(),
    });
    const result = await harness.runWorker(async () => {
      const handle = await harness.start("early-stop-request");
      await waitFor(() => asked, "the request");
      await handle.signal(stopSignal);
      const ended = await handle.result();
      // Sayso takes the request after the run ended, and the late answer harms nothing.
      answer({ kind: "requested", id: "run-early-stop-request#1" });
      return ended;
    });
    expect(result.status).toBe("CANCELLED");
    expect(ofRun(harness.publishCalls, "early-stop-request")).toEqual([]);
  });
});
