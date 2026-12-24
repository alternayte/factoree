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
 * docs/specs/test-review.md, DI-21.551, docs/specs/error-watch.md, DI-21.606, and docs/specs/qa-sweep.md.
 * True for a sandbox of a test review, of an error investigation or of a QA sweep. Such work waits while a
 * run needs the slot, and a run takes its sandbox when no other room is left.
 */
export const isBackgroundSandboxRunId = (runId: string): boolean => isTestReviewSandboxRunId(runId) || isErrorSandboxRunId(runId) || isQaSandboxRunId(runId);
