import { patched } from "@temporalio/workflow";
import type { SeenHead, SteerAutoMergeOutput } from "~/activities/pull-request.activities.js";
import { HEAD_CHECK_WAIT_PATCH } from "./pr-workflow-patches.js";

/** DI-21.258. An open pull request with no event is read from GitHub after this long. */
const REREAD_WAIT_MS = 6 * 60 * 60_000;
/** The clock of the worker that steers can run behind the one of the workflow, so a wait is never empty. */
const SHORTEST_WAIT_MS = 1_000;

/**
 * docs/specs/unattended-runs.md, DI-21.521. The head the last steer saw, and when the grace period of a
 * head with no check ends, in milliseconds since the epoch. A continue-as-new carries it.
 */
export interface HeadCheckWait {
  seenHead: SeenHead | null;
  recheckAt: number | null;
}

/** Keeps what one steer answered. A steer that failed holds nothing back: the next event or the re-read steers again. */
export const keepHeadChecks = (wait: HeadCheckWait, steered: SteerAutoMergeOutput | null): void => {
  wait.seenHead = steered?.seenHead ?? wait.seenHead;
  wait.recheckAt = steered?.recheckAt ?? null;
};

/** The time until the pull request is read and steered again with no event. */
export const rereadWait = (wait: HeadCheckWait): number =>
  wait.recheckAt === null || !patched(HEAD_CHECK_WAIT_PATCH) ? REREAD_WAIT_MS : Math.min(Math.max(wait.recheckAt - Date.now(), SHORTEST_WAIT_MS), REREAD_WAIT_MS);
