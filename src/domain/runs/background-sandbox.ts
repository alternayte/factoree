import { isBackgroundRunId } from "~/domain/runs/background-run.js";
import { isErrorSandboxRunId } from "~/domain/error-watch/error-watch.js";
import { isQaSandboxRunId } from "~/domain/qa-sweep/qa-sweep.js";
import { isTestReviewSandboxRunId } from "~/domain/test-review/test-review.js";

/** The sandboxes of background work, from their leases. */
export interface BackgroundLeases {
  /** The live sandboxes whose run id starts with `prefix`. */
  sandboxesOf(prefix: string): Promise<Array<{ adapter: string; sandboxId: string }>>;
  /** False when a run took the sandbox. */
  holdsSandbox(adapter: string, sandboxId: string): Promise<boolean>;
}

/**
 * docs/specs/test-review.md, DI-21.551, docs/specs/error-watch.md, DI-21.606, docs/specs/qa-sweep.md,
 * docs/specs/benchmark.md and docs/specs/pr-proof.md. True for a sandbox of a test review, of an error investigation, of a QA sweep or
 * of a trial or of a PR proof. Such work waits while a run needs the slot, and a run takes its sandbox when no other room is
 * left.
 */
export const isBackgroundSandboxRunId = (runId: string): boolean => isTestReviewSandboxRunId(runId) || isErrorSandboxRunId(runId) || isQaSandboxRunId(runId) || isBackgroundRunId(runId);
