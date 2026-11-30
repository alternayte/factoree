import { ScheduleNotFoundError, ScheduleOverlapPolicy, type Client } from "@temporalio/client";
import { githubRedeliveryWorkflow } from "~/workflows/github-redelivery.workflow.js";

export const GITHUB_REDELIVERY_SCHEDULE_ID = "github-redelivery";

/**
 * docs/specs/webhook-recovery.md. The worker creates or updates the Temporal Schedule
 * `github-redelivery` at boot: every 15 minutes, overlap SKIP, so a slow pass never runs beside
 * the next one.
 */
export const ensureGitHubRedeliverySchedule = async (client: Client, taskQueue: string): Promise<void> => {
  const spec = { intervals: [{ every: "15 minutes" }] };
  const action = {
    type: "startWorkflow" as const,
    workflowType: githubRedeliveryWorkflow,
    taskQueue,
    workflowId: GITHUB_REDELIVERY_SCHEDULE_ID,
    args: [] as [],
  };
  const policies = { overlap: ScheduleOverlapPolicy.SKIP };
  const handle = client.schedule.getHandle(GITHUB_REDELIVERY_SCHEDULE_ID);
  try {
    await handle.describe();
  } catch (error) {
    if (!(error instanceof ScheduleNotFoundError)) throw error;
    await client.schedule.create({ scheduleId: GITHUB_REDELIVERY_SCHEDULE_ID, spec, action, policies });
    return;
  }
  await handle.update((previous) => ({ ...previous, spec, action, policies, state: { ...previous.state, paused: false } }));
};
