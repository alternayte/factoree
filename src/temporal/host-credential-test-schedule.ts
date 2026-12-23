import { ScheduleNotFoundError, ScheduleOverlapPolicy, type Client } from "@temporalio/client";
import { HOST_CREDENTIAL_TEST_INTERVAL } from "~/domain/products/host-credential-health.js";
import { hostCredentialTestWorkflow } from "~/workflows/host-credential-test.workflow.js";

export const HOST_CREDENTIAL_TEST_SCHEDULE_ID = "host-credential-test";

/**
 * docs/specs/host-credential-health.md. The worker creates or updates the Temporal Schedule
 * `host-credential-test` at boot. The schedule and not a worker timer runs it, so two workers test a
 * credential once, and a restart does not move the next pass.
 */
export const ensureHostCredentialTestSchedule = async (client: Client, taskQueue: string): Promise<void> => {
  const spec = { intervals: [{ every: HOST_CREDENTIAL_TEST_INTERVAL }] };
  const action = {
    type: "startWorkflow" as const,
    workflowType: hostCredentialTestWorkflow,
    taskQueue,
    workflowId: HOST_CREDENTIAL_TEST_SCHEDULE_ID,
    args: [] as [],
  };
  const policies = { overlap: ScheduleOverlapPolicy.SKIP };
  const handle = client.schedule.getHandle(HOST_CREDENTIAL_TEST_SCHEDULE_ID);
  try {
    await handle.describe();
  } catch (error) {
    if (!(error instanceof ScheduleNotFoundError)) throw error;
    // The first pass runs at once, so an install that just upgraded learns of a refused credential.
    await client.schedule.create({ scheduleId: HOST_CREDENTIAL_TEST_SCHEDULE_ID, spec, action, policies, state: { triggerImmediately: true } });
    return;
  }
  await handle.update((previous) => ({ ...previous, spec, action, policies, state: { ...previous.state, paused: false } }));
};
