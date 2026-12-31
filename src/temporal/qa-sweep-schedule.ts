import { ScheduleNotFoundError, ScheduleOverlapPolicy, WorkflowExecutionAlreadyStartedError, type Client } from "@temporalio/client";
import type { QaSettings } from "~/domain/qa-sweep/qa-settings.js";
import { manualQaSweepWorkflowId, qaRecheckWorkflowId, qaSweepScheduleId, scheduledQaSweepWorkflowId } from "~/domain/qa-sweep/qa-sweep.js";
import { retroCalendarOf } from "~/domain/retro/retro-settings.js";
import { qaRecheckWorkflow, qaSweepWorkflow } from "~/workflows/qa-sweep.workflow.js";

/**
 * docs/specs/qa-sweep.md. The one Temporal Schedule `qa-sweep-<productId>` per product. Each save of the
 * settings creates, updates or deletes it, and the worker reconciles it at start, so the stored settings
 * are the truth and the schedule follows them.
 */
export interface QaSweepScheduler {
  reconcile(settings: Pick<QaSettings, "tenantId" | "productId" | "schedule" | "weekday" | "hour" | "timeZone">): Promise<void>;
  /** The time of the next scheduled sweep, or null when the schedule is off or missing. */
  nextRun(productId: string): Promise<Date | null>;
  /** Starts a sweep now. It ends at once when another sweep of the product runs. */
  startNow(product: { tenantId: string; productId: string }, at: Date): Promise<{ started: boolean; workflowId: string }>;
  /** docs/specs/qa-finding-recheck.md. Creates the issue of a proven finding for a person, after a re-check when the code moved. */
  startRecheck(findingId: string, by: string): Promise<void>;
}

export const createQaSweepScheduler = (client: Client, taskQueue: string): QaSweepScheduler => ({
  async reconcile(settings) {
    const { tenantId, productId } = settings;
    const scheduleId = qaSweepScheduleId(productId);
    const calendar = retroCalendarOf(settings);
    const handle = client.schedule.getHandle(scheduleId);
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
      workflowType: qaSweepWorkflow,
      taskQueue,
      workflowId: scheduledQaSweepWorkflowId(productId),
      args: [{ tenantId, productId, trigger: "schedule" as const }] as [Parameters<typeof qaSweepWorkflow>[0]],
    };
    // SKIP: a sweep that still runs covers the product. One hour of catch-up: an outage starts at most one missed sweep.
    const policies = { overlap: ScheduleOverlapPolicy.SKIP, catchupWindow: "1 hour" as const };
    try {
      await handle.describe();
    } catch (error) {
      if (!(error instanceof ScheduleNotFoundError)) throw error;
      await client.schedule.create({ scheduleId, spec, action, policies });
      return;
    }
    await handle.update((previous) => ({ ...previous, spec, action, policies, state: { ...previous.state, paused: false } }));
  },

  async nextRun(productId) {
    try {
      const description = await client.schedule.getHandle(qaSweepScheduleId(productId)).describe();
      return description.info.nextActionTimes[0] ?? null;
    } catch (error) {
      if (error instanceof ScheduleNotFoundError) return null;
      throw error;
    }
  },

  async startNow({ tenantId, productId }, at) {
    const workflowId = manualQaSweepWorkflowId(productId, at);
    try {
      await client.workflow.start(qaSweepWorkflow, { taskQueue, workflowId, args: [{ tenantId, productId, trigger: "manual" }] });
      return { started: true, workflowId };
    } catch (error) {
      if (error instanceof WorkflowExecutionAlreadyStartedError) return { started: false, workflowId };
      throw error;
    }
  },

  async startRecheck(findingId, by) {
    await client.workflow.start(qaRecheckWorkflow, { taskQueue, workflowId: qaRecheckWorkflowId(findingId), args: [{ findingId, by }] });
  },
});
