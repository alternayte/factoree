import { ScheduleNotFoundError, ScheduleOverlapPolicy, WorkflowExecutionAlreadyStartedError, type Client } from "@temporalio/client";
import { retroCalendarOf } from "~/domain/retro/retro-settings.js";
import { manualSelfRetroWorkflowId, SCHEDULED_SELF_RETRO_WORKFLOW_ID, SELF_RETRO_SCHEDULE_ID, type SelfRetroSettings } from "~/domain/self-retro/self-retro-settings.js";
import { selfRetroWorkflow } from "~/workflows/self-retro.workflow.js";

/**
 * docs/specs/self-retro.md. The one Temporal Schedule `self-retro` of the install. Each save of the
 * self retro settings creates, updates or deletes it, and the worker reconciles it at start, as the
 * tenant retro schedule does.
 */
export interface SelfRetroScheduler {
  reconcile(settings: Pick<SelfRetroSettings, "schedule" | "weekday" | "hour" | "timeZone">): Promise<void>;
  nextRun(): Promise<Date | null>;
  startNow(at: Date): Promise<{ started: boolean; workflowId: string }>;
}

export const createSelfRetroScheduler = (client: Client, taskQueue: string): SelfRetroScheduler => ({
  async reconcile(settings) {
    const calendar = retroCalendarOf(settings);
    const handle = client.schedule.getHandle(SELF_RETRO_SCHEDULE_ID);
    if (calendar === null) {
      try {
        await handle.delete();
      } catch (error) {
        if (!(error instanceof ScheduleNotFoundError)) throw error;
      }
      return;
    }
    const spec = { calendars: [calendar], timezone: settings.timeZone };
    const action = {
      type: "startWorkflow" as const,
      workflowType: selfRetroWorkflow,
      taskQueue,
      workflowId: SCHEDULED_SELF_RETRO_WORKFLOW_ID,
      args: [{ trigger: "schedule" as const }] as [Parameters<typeof selfRetroWorkflow>[0]],
    };
    // SKIP: two self retros never read the same runs. One hour of catch-up after an outage.
    const policies = { overlap: ScheduleOverlapPolicy.SKIP, catchupWindow: "1 hour" as const };
    try {
      await handle.describe();
    } catch (error) {
      if (!(error instanceof ScheduleNotFoundError)) throw error;
      await client.schedule.create({ scheduleId: SELF_RETRO_SCHEDULE_ID, spec, action, policies });
      return;
    }
    await handle.update((previous) => ({ ...previous, spec, action, policies, state: { ...previous.state, paused: false } }));
  },

  async nextRun() {
    try {
      return (await client.schedule.getHandle(SELF_RETRO_SCHEDULE_ID).describe()).info.nextActionTimes[0] ?? null;
    } catch (error) {
      if (error instanceof ScheduleNotFoundError) return null;
      throw error;
    }
  },

  async startNow(at) {
    const workflowId = manualSelfRetroWorkflowId(at);
    try {
      await client.workflow.start(selfRetroWorkflow, { taskQueue, workflowId, args: [{ trigger: "manual" }] });
      return { started: true, workflowId };
    } catch (error) {
      if (error instanceof WorkflowExecutionAlreadyStartedError) return { started: false, workflowId };
      throw error;
    }
  },
});
