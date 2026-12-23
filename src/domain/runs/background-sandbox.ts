import { isErrorSandboxRunId } from "~/domain/error-watch/error-watch.js";
import { isTestReviewSandboxRunId } from "~/domain/test-review/test-review.js";

/**
 * docs/specs/test-review.md, DI-21.551, and docs/specs/error-watch.md, DI-21.606. True for a sandbox of
 * a test review or of an error investigation. Such work waits while a run needs the slot, and a run
 * takes its sandbox when no other room is left.
 */
export const isBackgroundSandboxRunId = (runId: string): boolean => isTestReviewSandboxRunId(runId) || isErrorSandboxRunId(runId);
