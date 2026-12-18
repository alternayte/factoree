/**
 * GitHub issue 225. One sandbox step through the real `buildSandboxActivities` proxy, with its
 * heartbeat timeout, so a test sees whether a step that outlasts the timeout completes.
 */
import { buildSandboxActivities } from "../../../src/workflows/agent-run/activities.js";

export type SlowSandboxStep = "prepareTriageSandbox" | "prepareBringCurrentSandbox" | "deliverContextFiles";

export async function slowSandboxStepWorkflow(step: SlowSandboxStep): Promise<unknown> {
  const sandbox = buildSandboxActivities(60 * 60_000);
  return await (sandbox[step] as (input: unknown) => Promise<unknown>)({});
}
