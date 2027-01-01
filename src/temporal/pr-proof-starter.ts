import { WorkflowNotFoundError, type Client } from "@temporalio/client";
import { prProofWorkflowId, type PrProofEvent } from "~/domain/pr-proof/pr-proof.js";
import { prProofEventSignal, prProofWorkflow } from "~/workflows/pr-proof.workflow.js";

/** docs/specs/pr-proof.md. Sends an event of a pull request to the workflow of its proofs. */
export type SendPrProofEvent = (pullRequest: { repositoryId: string; number: number }, event: PrProofEvent) => Promise<void>;

export const createPrProofEventSender =
  (client: Client, taskQueue: string): SendPrProofEvent =>
  async ({ repositoryId, number }, event) => {
    const workflowId = prProofWorkflowId(repositoryId, number);
    // A push in the mode When asked, and a close, only end an open proof. They start no workflow.
    if (event.kind === "pushed" || event.kind === "closed") {
      try {
        await client.workflow.getHandle(workflowId).signal(prProofEventSignal, event);
      } catch (error) {
        if (!(error instanceof WorkflowNotFoundError)) throw error;
      }
      return;
    }
    await client.workflow.signalWithStart(prProofWorkflow, { taskQueue, workflowId, args: [{ repositoryId, number }], signal: prProofEventSignal, signalArgs: [event] });
  };
