import { condition, getExternalWorkflowHandle, isCancellation, log, patched, proxyActivities } from "@temporalio/workflow";
import type { Activities } from "~/activities/index.js";
import type { PullRequestFollowUpPlan } from "~/activities/pull-request.activities.js";
import type { AgentRunWorkflowResult } from "./agent-run.workflow.js";
import type { DecisionEvent } from "~/domain/pull-requests/pr-follow-up.js";
import type { PullRequestEvent } from "~/domain/pull-requests/pull-request-event.js";
import type { StopRequest } from "~/domain/runs/run-stop.js";
import { BRANCH_MOVED_PATCH, DECISION_OUTCOMES_PATCH } from "./pr-workflow-patches.js";

/**
 * docs/specs/pr-comments.md. The human-decision steps of the PR workflow: the watch on the branch while a
 * PR follow-up run holds, the outcome of each decision at the end of the run, and the reply to a mention
 * on an ended pull request. The workflow bundle imports this module by a relative path.
 */

/** Each step reads GitHub and the database a few times. A fault goes again, and a failure costs only the step. */
const activities = proxyActivities<Activities>({
  startToCloseTimeout: "5 minutes",
  retry: { maximumAttempts: 5, initialInterval: "5 seconds", backoffCoefficient: 2, maximumInterval: "2 minutes" },
});

type Synchronized = Extract<PullRequestEvent, { kind: "synchronized" }>;

/**
 * DI-21.462. Waits until the run finished, a close is queued, or a push by anyone other than Factoree
 * arrived before the run pushed. It answers true for that push: the caller stops the run as "the branch
 * moved". With `watch` false it waits for the finish or the close alone, as before the patch.
 */
const waitForRunOrMove = async (input: {
  tenantId: string;
  pullRequestId: string;
  startHead: string;
  watch: boolean;
  queue: readonly PullRequestEvent[];
  finished: () => boolean;
}): Promise<boolean> => {
  const closed = () => input.queue.some((queued) => queued.kind === "closed");
  const checked = new Set<string>();
  let pushed = false;
  const uncheckedPush = (): Synchronized | undefined =>
    input.watch && !pushed ? (input.queue.find((queued) => queued.kind === "synchronized" && !checked.has(queued.deliveryId)) as Synchronized | undefined) : undefined;
  for (;;) {
    await condition(() => input.finished() || closed() || uncheckedPush() !== undefined);
    const push = uncheckedPush();
    if (input.finished() || closed() || push === undefined) return false;
    checked.add(push.deliveryId);
    if (push.headSha === input.startHead) continue;
    let factoree = true;
    try {
      ({ factoree } = await activities.isFactoreePush({ tenantId: input.tenantId, pullRequestId: input.pullRequestId, headSha: push.headSha, senderLogin: push.senderLogin }));
    } catch (error) {
      if (isCancellation(error)) throw error;
      log.warn("the push was not read, so Factoree counts it as its own", { delivery_id: push.deliveryId, error: String(error) });
    }
    if (!factoree) return true;
    // Factoree pushed: a later push no longer stops this run.
    pushed = true;
  }
};

/**
 * docs/specs/pr-review-merge-and-deploy.md, D6. The wait of a run child: a merge or a close in the queue
 * stops the run, because its push would land on a pull request that ended. DI-21.462: a PR follow-up run
 * also watches the branch, behind its patch, and a push by anyone other than Factoree stops it as "the
 * branch moved". A bring-current run and a history from before the patch wait as before. It answers
 * true when the branch moved.
 */
export const runChildWait = async (input: {
  tenantId: string;
  pullRequestId: string;
  workflowId: string;
  startHead: string | null;
  prFollowUp: boolean;
  queue: readonly PullRequestEvent[];
  finished: () => boolean;
}): Promise<boolean> => {
  const moved = await waitForRunOrMove({
    tenantId: input.tenantId,
    pullRequestId: input.pullRequestId,
    startHead: input.startHead ?? "",
    watch: input.startHead !== null && input.prFollowUp && patched(BRANCH_MOVED_PATCH),
    queue: input.queue,
    finished: input.finished,
  });
  if (!input.finished()) {
    const stop: StopRequest = moved ? { source: "pull_request", reason: "the branch moved" } : { source: "pull_request" };
    try {
      await getExternalWorkflowHandle(input.workflowId).signal("stop", stop);
    } catch (error) {
      if (isCancellation(error)) throw error;
      // The run ended between the check and the signal.
    }
  }
  return moved;
};

/** DI-21.454. Each human decision on GitHub of a finished PR follow-up run gets its outcome, behind its patch. */
export const answerDecisionOutcomes = async (
  tenantId: string,
  pullRequestId: string,
  plan: Extract<PullRequestFollowUpPlan, { kind: "start" }>,
  result: AgentRunWorkflowResult | null,
): Promise<void> => {
  const followUp = plan.input.prFollowUp;
  if (followUp === undefined || !(followUp.decisions ?? []).some((decision) => decision.source === "github")) return;
  if (!patched(DECISION_OUTCOMES_PATCH)) return;
  try {
    // docs/specs/pr-comments.md, DI-21.463. Each member of a change set answers from the head it started at.
    const memberHeads = Object.fromEntries((followUp.changeSet?.members ?? []).map((member) => [member.pullRequestId, member.headSha]));
    await activities.answerDecisionOutcomes({ tenantId, pullRequestId, workflowId: plan.workflowId, headSha: followUp.headSha, memberHeads, decisions: followUp.decisions ?? [], result });
  } catch (error) {
    if (isCancellation(error)) throw error;
    log.warn("the outcomes of the human decisions did not reach GitHub", { workflow_id: plan.workflowId, error: String(error) });
  }
};

/** DI-21.460. A mention on a merged or closed pull request gets its one-line reply. A failure costs only the reply. */
export const answerEndedMention = async (tenantId: string, pullRequestId: string, event: PullRequestEvent): Promise<void> => {
  try {
    await activities.acknowledgeHumanDecision({ tenantId, pullRequestId, event: event as DecisionEvent });
  } catch (error) {
    if (isCancellation(error)) throw error;
    log.warn("the mention on the ended pull request was not answered", { delivery_id: event.deliveryId, error: String(error) });
  }
};

/** DI-21.459, DI-21.462. Holds the events again for the next plan, each delivery once. */
export const holdAgain = (decisions: DecisionEvent[], events: readonly DecisionEvent[]): void => {
  for (const event of events) if (!decisions.some((known) => known.deliveryId === event.deliveryId)) decisions.push(event);
};
