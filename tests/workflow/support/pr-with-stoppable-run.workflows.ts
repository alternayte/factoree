/**
 * docs/specs/pr-comments.md, DI-21.462. The PR workflow beside a fake `agentRunWorkflow`. A PR follow-up
 * run on `head-1` runs until a stop, and answers CANCELLED with the reason of the stop. Every other run
 * ends READY_FOR_HUMAN at once.
 */
import { condition, defineSignal, setHandler } from "@temporalio/workflow";
import type { AgentRunWorkflowInput, AgentRunWorkflowResult } from "../../../src/workflows/agent-run.workflow.js";
import type { StopRequest } from "../../../src/domain/runs/run-stop.js";

export { pullRequestWorkflow } from "../../../src/workflows/pr.workflow.js";

const stopSignal = defineSignal<[StopRequest?]>("stop");

export async function agentRunWorkflow(input: AgentRunWorkflowInput): Promise<AgentRunWorkflowResult & { stoppedFor?: string }> {
  if (input.prFollowUp?.headSha !== "head-1") return { runId: "follow-up-2", status: "READY_FOR_HUMAN" };
  let stop: StopRequest | null = null;
  setHandler(stopSignal, (request?: StopRequest) => {
    stop = request ?? { source: "linear" };
  });
  await condition(() => stop !== null);
  return { runId: "follow-up-1", status: "CANCELLED", stoppedFor: (stop as StopRequest | null)?.reason ?? "no reason" };
}
