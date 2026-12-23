import { ActivityFailure, ApplicationFailure, isCancellation, sleep } from "@temporalio/workflow";
import { SANDBOX_SLOT_UNAVAILABLE_TYPE } from "../domain/runs/sandbox-slot-error.js";

/** docs/specs/test-review.md and docs/specs/error-watch.md. How background work waits for the slot that a run needs. */
export const SLOT_POLL_MS = 60_000;

/** A session that a run ended spent money, so it starts at most twice. */
export const SESSION_STARTS = 2;

const isSlotUnavailable = (error: unknown): boolean => {
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    if (current instanceof ApplicationFailure && current.type === SANDBOX_SLOT_UNAVAILABLE_TYPE) return true;
  }
  return false;
};

export const messageOf = (error: unknown): string => {
  const cause = error instanceof ActivityFailure && error.cause !== undefined ? error.cause : error;
  return cause instanceof Error ? cause.message : String(cause);
};

/** Waits while a run needs the slot. The deadline of the caller's scope ends the wait. */
export const withSandbox = async <T>(work: () => Promise<T>): Promise<T> => {
  for (;;) {
    try {
      return await work();
    } catch (error) {
      if (isCancellation(error) || !isSlotUnavailable(error)) throw error;
      await sleep(SLOT_POLL_MS);
    }
  }
};
