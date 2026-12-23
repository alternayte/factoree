import { ScheduleNotFoundError, ScheduleOverlapPolicy, type Client } from "@temporalio/client";
import { errorWatchScheduleId } from "~/domain/error-watch/error-watch.js";
import { errorWatchWorkflow } from "~/workflows/error-watch.workflow.js";

/**
 * docs/specs/error-watch.md. The one Temporal Schedule `error-watch-<productId>` per product with an
 * enabled error source. Each save of a source creates or deletes it, and the worker reconciles it at
 * start, so the stored sources are the truth.
 */
export interface ErrorWatchScheduler {
  reconcile(productId: string, watched: boolean): Promise<void>;
  /** Starts a check now. A check that already runs reads the new error too, so no second one starts. */
  checkNow(productId: string): Promise<void>;
}

const reconcile = async (client: Client, taskQueue: string, productId: string, watched: boolean): Promise<void> => {
  const scheduleId = errorWatchScheduleId(productId);
  const handle = client.schedule.getHandle(scheduleId);
  if (!watched) {
    try {
      await handle.delete();
    } catch (error) {
      if (!(error instanceof ScheduleNotFoundError)) throw error;
    }
    return;
  }
  const spec = { intervals: [{ every: "15 minutes" as const }] };
  const action = { type: "startWorkflow" as const, workflowType: errorWatchWorkflow, taskQueue, workflowId: scheduleId, args: [{ productId }] as [{ productId: string }] };
  // SKIP: two checks never read the same source. A missed check needs no catch-up, because the next one reads from the stored position.
  const policies = { overlap: ScheduleOverlapPolicy.SKIP, catchupWindow: "1 minute" as const };
  try {
    await handle.describe();
  } catch (error) {
    if (!(error instanceof ScheduleNotFoundError)) throw error;
    await client.schedule.create({ scheduleId, spec, action, policies });
    return;
  }
  await handle.update((previous) => ({ ...previous, spec, action, policies, state: { ...previous.state, paused: false } }));
};

export const createErrorWatchScheduler = (client: Client, taskQueue: string): ErrorWatchScheduler => ({
  reconcile: (productId, watched) => reconcile(client, taskQueue, productId, watched),

  async checkNow(productId) {
    const trigger = () => client.schedule.getHandle(errorWatchScheduleId(productId)).trigger(ScheduleOverlapPolicy.SKIP);
    try {
      await trigger();
    } catch (error) {
      if (!(error instanceof ScheduleNotFoundError)) throw error;
      // A save of the source did not reach Temporal. Only an enabled source starts a check, so the product is watched.
      await reconcile(client, taskQueue, productId, true);
      await trigger();
    }
  },
});
