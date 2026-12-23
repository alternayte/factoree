import { ActivityFailure, ApplicationFailure, CancellationScope, isCancellation, log, ParentClosePolicy, proxyActivities, sleep, startChild } from "@temporalio/workflow";
import { WorkflowExecutionAlreadyStartedError } from "@temporalio/common";
import type { Activities, HeartbeatActivities } from "~/activities/index.js";
import { errorInvestigationWorkflowId, INVESTIGATION_DURATION_MS } from "../domain/error-watch/error-watch.js";
import { SANDBOX_SLOT_UNAVAILABLE_TYPE } from "../domain/runs/sandbox-slot-error.js";

/** A read of a tool waits as its rate limit says, so it can take a while. */
const reads = proxyActivities<HeartbeatActivities>({
  startToCloseTimeout: "1 hour",
  heartbeatTimeout: "2 minutes",
  retry: { maximumAttempts: 2 },
});

const prepare = proxyActivities<HeartbeatActivities>({
  startToCloseTimeout: "15 minutes",
  heartbeatTimeout: "2 minutes",
  retry: { maximumAttempts: 5, initialInterval: "1 minute" },
});

const checks = proxyActivities<HeartbeatActivities>({
  startToCloseTimeout: "1 hour",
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
/** A session that a run ended spent money, so it starts at most twice. */
const SESSION_STARTS = 2;
/** The investigations of one workflow. The next check starts the rest, so no history grows without end. */
const MAX_INVESTIGATIONS = 20;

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

/** Waits while a run needs the slot. The duration of the investigation ends the wait. */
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

/**
 * docs/specs/error-watch.md. One check of the errors of a product, from its Temporal Schedule or its
 * alert URL. The investigations run in their own workflow, so a long one stops no check.
 */
export const errorWatchWorkflow = async (input: { productId: string }): Promise<void> => {
  const steps = [
    ["the issue states did not read", () => reads.syncErrorIssues(input)],
    ["the errors did not read", () => reads.readErrorSources(input)],
    ["the errors were not matched to a repository", () => reads.matchErrorRepositories(input)],
    ["the fixes were not measured", () => reads.measureErrorFixes(input)],
  ] as const;
  for (const [problem, step] of steps) {
    try {
      await step();
    } catch (error) {
      if (isCancellation(error)) throw error;
      // The next check does the step again, and the other steps do not need it.
      log.warn(problem, { product_id: input.productId, error: messageOf(error) });
    }
  }
  try {
    await startChild(errorInvestigationWorkflow, {
      workflowId: errorInvestigationWorkflowId(input.productId),
      args: [input],
      parentClosePolicy: ParentClosePolicy.ABANDON,
    });
  } catch (error) {
    // One investigation at a time per product. The running workflow takes the waiting errors too.
    if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
  }
};

type End = { status: "finished" | "failed"; outcome: "cause" | "inconclusive" | "fixed_on_default_branch"; reason: string | null };

const investigate = async (investigationId: string): Promise<End> => {
  const input = { investigationId };
  const inconclusive = (reason: string): End => ({ status: "finished", outcome: "inconclusive", reason });
  const refused = await prepare.prepareErrorInvestigation(input);
  if (refused !== null) return inconclusive(refused);
  let session: Awaited<ReturnType<typeof sessions.investigateError>> = "taken";
  for (let start = 1; session === "taken" && start <= SESSION_STARTS; start += 1) {
    if (start > 1) await sleep(SLOT_POLL_MS);
    session = await withSandbox(() => sessions.investigateError(input));
  }
  if (session === "taken") return inconclusive(`Runs took the sandbox of the investigator ${String(SESSION_STARTS)} times.`);
  if (session.kind === "ended") return inconclusive(session.reason);
  let reason: string | null = null;
  if (session.reproduction) {
    try {
      let step: Awaited<ReturnType<typeof checks.reproduceError>> = "again";
      while (step === "again") step = await withSandbox(() => checks.reproduceError(input));
      if (step === "fixed_on_default_branch") return { status: "finished", outcome: "fixed_on_default_branch", reason: "The reproduction fails at the deployed commit and passes on the default branch. The next deploy brings the fix." };
      if (step === "not_reproduced") reason = "Factoree ran the proposed reproduction, and it did not show the error.";
    } catch (error) {
      // The cause stands without its reproduction, so it still gets its issue.
      if (isCancellation(error)) throw error;
      reason = `The reproduction did not run: ${messageOf(error)}`;
    }
  }
  await record.createErrorIssue(input);
  return { status: "finished", outcome: "cause", reason };
};

/** docs/specs/error-watch.md. The investigations of a product, one after another, while its caps allow one. */
export const errorInvestigationWorkflow = async (input: { productId: string }): Promise<void> => {
  for (let count = 0; count < MAX_INVESTIGATIONS; count += 1) {
    const claimed = await record.claimErrorInvestigation(input);
    if (claimed === null) return;
    const { investigationId } = claimed;
    const finish = (end: End): Promise<void> => CancellationScope.nonCancellable(() => record.finishErrorInvestigation({ investigationId, ...end }));
    const scope = new CancellationScope({ cancellable: true, timeout: INVESTIGATION_DURATION_MS });
    try {
      await finish(await scope.run(() => investigate(investigationId)));
    } catch (error) {
      if (isCancellation(error)) {
        const timedOut = !CancellationScope.current().consideredCancelled;
        await finish({ status: "failed", outcome: "inconclusive", reason: timedOut ? "The investigation ended after 4 hours." : "The investigation was cancelled." });
        if (!timedOut) throw error;
        continue;
      }
      log.warn("the error investigation failed", { investigation_id: investigationId, error: messageOf(error) });
      await finish({ status: "failed", outcome: "inconclusive", reason: messageOf(error) });
    }
  }
};
