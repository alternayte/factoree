import { ScheduleNotFoundError, ScheduleOverlapPolicy, type Client } from "@temporalio/client";
import { appTokenCheckWorkflow } from "~/workflows/app-token-check.workflow.js";

export const APP_TOKEN_SCHEDULE_ID = "app-token-check";

/** Issue #273. The worker creates or updates the schedule at boot: every 15 minutes, never two passes at once. */
export const ensureAppTokenSchedule = async (client: Client, taskQueue: string): Promise<void> => {
  const spec = { intervals: [{ every: "15 minutes" as const }] };
  const action = {
    type: "startWorkflow" as const,
    workflowType: appTokenCheckWorkflow,
    taskQueue,
    workflowId: APP_TOKEN_SCHEDULE_ID,
    args: [] as [],
  };
  const policies = { overlap: ScheduleOverlapPolicy.SKIP };
  const handle = client.schedule.getHandle(APP_TOKEN_SCHEDULE_ID);
  try {
    await handle.describe();
  } catch (error) {
    if (!(error instanceof ScheduleNotFoundError)) throw error;
    await client.schedule.create({ scheduleId: APP_TOKEN_SCHEDULE_ID, spec, action, policies });
    return;
  }
  await handle.update((previous) => ({ ...previous, spec, action, policies }));
};
