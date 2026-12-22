import { ActivityFailure, ApplicationFailure, CancellationScope, isCancellation, log, proxyActivities, sleep } from "@temporalio/workflow";
import type { Activities, HeartbeatActivities } from "~/activities/index.js";
import type { SessionEnd } from "~/activities/test-review.activities.js";
import { SANDBOX_SLOT_UNAVAILABLE_TYPE } from "../domain/runs/sandbox-slot-error.js";
import { TEST_REVIEW_DURATION_MS, TEST_REVIEW_MAX_SANDBOXES } from "../domain/test-review/test-review.js";

/**
 * docs/specs/test-review.md. Each activity holds one sandbox and stores its result, so a retry goes on
 * from the last one. A full provider is no failed attempt: the workflow waits and asks again.
 */
const checks = proxyActivities<HeartbeatActivities>({
  startToCloseTimeout: "4 hours",
  heartbeatTimeout: "2 minutes",
  retry: { maximumAttempts: 3, nonRetryableErrorTypes: [SANDBOX_SLOT_UNAVAILABLE_TYPE] },
});

/** An agent session costs money and is not idempotent, so it runs once. */
const sessions = proxyActivities<HeartbeatActivities>({
  startToCloseTimeout: "90 minutes",
  heartbeatTimeout: "2 minutes",
  retry: { maximumAttempts: 1 },
});

const record = proxyActivities<Activities>({ startToCloseTimeout: "2 minutes", retry: { maximumAttempts: 5 } });

const SLOT_POLL_MS = 60_000;

const isSlotUnavailable = (error: unknown): boolean => {
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    if (current instanceof ApplicationFailure && current.type === SANDBOX_SLOT_UNAVAILABLE_TYPE) return true;
  }
  return false;
};

const messageOf = (error: unknown): string => {
  const cause = error instanceof ActivityFailure && error.cause !== undefined ? error.cause : error;
  return cause instanceof Error ? cause.message : String(cause);
};

/** Waits while a run needs the slots. The deadline of the review ends the wait. */
const withSandbox = async <T>(work: () => Promise<T>): Promise<T> => {
  for (;;) {
    try {
      return await work();
    } catch (error) {
      if (isCancellation(error) || !isSlotUnavailable(error)) throw error;
      await sleep(SLOT_POLL_MS);
    }
  }
};

/** A session that a run ended spent money that nobody counted, so it starts at most twice. */
const SESSION_STARTS = 2;

/** The reason the review ends, or null when the session gave its data. */
const runSession = async (session: () => Promise<SessionEnd>): Promise<string | null> => {
  for (let start = 1; start <= SESSION_STARTS; start += 1) {
    const end = await withSandbox(session);
    if (end !== "taken") return end === null ? null : end.ended;
    await sleep(SLOT_POLL_MS);
  }
  return `Runs took the sandbox of the agent session ${String(SESSION_STARTS)} times. Start the test review again when fewer runs are open.`;
};

/**
 * docs/specs/test-review.md. One test review of one repository: 3 runs with no change, one agent session,
 * then the check of each proposal. The measured runs go one at a time, so no review sandbox slows
 * another down. The fault checks measure no time, so up to 3 run at once.
 */
export const testReviewWorkflow = async (input: { reviewId: string }): Promise<void> => {
  const { reviewId } = input;
  const finish = (status: "succeeded" | "failed", reason: string | null): Promise<void> =>
    CancellationScope.nonCancellable(() => record.finishTestReview({ reviewId, status, reason }));

  const review = async (): Promise<string | null> => {
    const prepared = await withSandbox(() => record.prepareTestReview({ reviewId }));
    if (prepared.kind === "ended") return prepared.reason;
    if (!prepared.hasReportCommand) {
      const failed = await runSession(() => sessions.proposeTestReport({ reviewId }));
      if (failed !== null) return failed;
    }
    for (let next: Awaited<ReturnType<typeof checks.measureTests>> = "again"; next !== "done"; ) {
      next = await withSandbox(() => checks.measureTests({ reviewId }));
      if (typeof next === "object") return next.ended;
    }
    const failed = await runSession(() => sessions.proposeTestChanges({ reviewId }));
    if (failed !== null) return failed;

    /** One proposal's fault never ends the check of the others. */
    const guarded = async (proposalId: string, work: () => Promise<void>): Promise<void> => {
      try {
        await work();
      } catch (error) {
        if (isCancellation(error)) throw error;
        log.warn("the check of a test review proposal failed", { review_id: reviewId, proposal_id: proposalId, error: messageOf(error) });
        await record.failTestProposal({ proposalId, reason: messageOf(error) });
      }
    };
    const faultChecks: string[] = [];
    for (const proposalId of await record.pendingTestProposals({ reviewId })) {
      await guarded(proposalId, async () => {
        let step: Awaited<ReturnType<typeof checks.checkTestProposal>> = "again";
        while (step === "again") step = await withSandbox(() => checks.checkTestProposal({ reviewId, proposalId }));
        if (step === "faults") faultChecks.push(proposalId);
      });
    }
    const lane = async (): Promise<void> => {
      for (let proposalId = faultChecks.shift(); proposalId !== undefined; proposalId = faultChecks.shift()) {
        const id = proposalId;
        await guarded(id, () => withSandbox(() => checks.checkTestFaults({ reviewId, proposalId: id })));
      }
    };
    await Promise.all(Array.from({ length: TEST_REVIEW_MAX_SANDBOXES }, lane));
    return null;
  };

  // The scope throws the cancellation of its activities when the time is over.
  const scope = new CancellationScope({ cancellable: true, timeout: TEST_REVIEW_DURATION_MS });
  try {
    const failure = await scope.run(review);
    await finish(failure === null ? "succeeded" : "failed", failure);
  } catch (error) {
    if (isCancellation(error)) {
      const timedOut = !CancellationScope.current().consideredCancelled;
      await finish(timedOut ? "succeeded" : "failed", timedOut ? "The review ended after 4 hours, so some checks did not finish." : "The review was cancelled.");
      if (!timedOut) throw error;
      return;
    }
    log.warn("the test review failed", { review_id: reviewId, error: messageOf(error) });
    await finish("failed", messageOf(error));
  }
};
