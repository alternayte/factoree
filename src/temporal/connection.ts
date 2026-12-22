import {
  Connection,
  Client,
  WorkflowExecutionAlreadyStartedError,
  WorkflowNotFoundError,
} from "@temporalio/client";
import { NativeConnection } from "@temporalio/worker";
import type { Env } from "~/config/env.js";
import { agentRunWorkflow, humanInputSignal, stopSignal, type AgentRunWorkflowInput } from "~/workflows/agent-run.workflow.js";
import { buildSyncInstallationWorkflowId, syncInstallationWorkflow } from "~/workflows/sync-installation.workflow.js";
import type { WorkflowStarter } from "~/domain/runs/delegation-service.js";
import { buildAheadRepositoriesOf, buildAheadWorkflowId, type RequestBuildAhead } from "~/domain/runs/build-ahead.js";
import { buildAheadSignal, buildAheadWorkflow } from "~/workflows/build-ahead.workflow.js";
import { releaseMemo } from "~/workflows/release.js";
import { repositorySetupWorkflow } from "~/workflows/repository-setup.workflow.js";
import { testReviewWorkflow } from "~/workflows/test-review.workflow.js";
import { testReviewWorkflowId } from "~/domain/test-review/test-review.js";
import { draftRunWorkflow } from "~/workflows/draft-run.workflow.js";
import { pullRequestEventSignal, pullRequestStateQuery, pullRequestWorkflow } from "~/workflows/pr.workflow.js";
import type { DecisionEvent } from "~/domain/pull-requests/pr-follow-up.js";
import { endedPullRequestMentionWorkflow } from "~/workflows/pr-ended-mention.workflow.js";
import type { PullRequestSignal } from "~/domain/pull-requests/pull-request-router.js";
import { setupAfterPushWorkflow, setupAfterPushWorkflowId, setupPushedSignal } from "~/workflows/setup-after-push.workflow.js";

const tlsOptions = (env: Env) => (env.FACTOREE_TEMPORAL_API_KEY === undefined ? {} : { tls: true, apiKey: env.FACTOREE_TEMPORAL_API_KEY });

export const createTemporalClient = async (env: Env): Promise<Client> => {
  const connection = await Connection.connect({ address: env.FACTOREE_TEMPORAL_ADDRESS, ...tlsOptions(env) });
  return new Client({ connection, namespace: env.FACTOREE_TEMPORAL_NAMESPACE });
};

export const createWorkerConnection = async (env: Env): Promise<NativeConnection> =>
  NativeConnection.connect({ address: env.FACTOREE_TEMPORAL_ADDRESS, ...tlsOptions(env) });

// A signal for a workflow that is not running is a normal outcome, not a request failure.
// The Run already ended, or the stop arrived before the start.
const signalIfRunning = async (send: () => Promise<void>): Promise<boolean> => {
  try {
    await send();
    return true;
  } catch (error) {
    if (error instanceof WorkflowNotFoundError) return false;
    throw error;
  }
};

export const createTemporalWorkflowStarter = (client: Client, taskQueue: string): WorkflowStarter => ({
  async start(input) {
    try {
      await client.workflow.start(agentRunWorkflow, {
        taskQueue,
        workflowId: input.workflowId,
        args: input.args,
        // docs/specs/run-workflow-structure.md. `factoree upgrade-check` reads it.
        memo: releaseMemo(),
      });
    } catch (error) {
      // A repeated delivery that passed the database check must not create a second Run.
      if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    }
  },
  async signalStop(workflowId, request) {
    // Issue #45. The payload names where the stop came from. A stop with none still works.
    return signalIfRunning(() =>
      request === undefined
        ? client.workflow.getHandle(workflowId).signal(stopSignal)
        : client.workflow.getHandle(workflowId).signal(stopSignal, request),
    );
  },
  async signalHumanInput(workflowId, body) {
    return signalIfRunning(() => client.workflow.getHandle(workflowId).signal(humanInputSignal, body));
  },
  async startDraft(input) {
    // docs/specs/draft-of-failed-run.md. The default reuse policy lets a request start the draft
    // again after a workflow that failed, and Temporal refuses a start while one runs.
    try {
      await client.workflow.start(draftRunWorkflow, {
        taskQueue,
        workflowId: input.workflowId,
        args: [{ tenantId: input.tenantId, runId: input.runId }],
      });
      return true;
    } catch (error) {
      if (error instanceof WorkflowExecutionAlreadyStartedError) return false;
      throw error;
    }
  },
});

/**
 * docs/specs/blocked-by-wait.md, DI-21.89. The sweep starts a released run with the deterministic workflow
 * id its delegation chose. REJECT_DUPLICATE refuses the id even after that workflow closed, so two
 * workers or two sweeps cannot start one run twice.
 */
export const createReleasedRunStarter =
  (client: Client, taskQueue: string) =>
  async (workflowId: string, input: AgentRunWorkflowInput): Promise<"started" | "already_started"> => {
    try {
      await client.workflow.start(agentRunWorkflow, {
        taskQueue,
        workflowId,
        args: [input],
        workflowIdReusePolicy: "REJECT_DUPLICATE",
        memo: releaseMemo(),
      });
      return "started";
    } catch (error) {
      if (error instanceof WorkflowExecutionAlreadyStartedError) return "already_started";
      throw error;
    }
  };

/**
 * Starts `syncInstallationWorkflow`, keyed on the installation id. A repeated `installation`
 * webhook joins the run already in flight rather than start a second one.
 */
export const createSyncInstallationStarter =
  (client: Client, taskQueue: string) =>
  async (input: { tenantId: string; githubInstallationId: string }): Promise<void> => {
    try {
      await client.workflow.start(syncInstallationWorkflow, {
        taskQueue,
        workflowId: buildSyncInstallationWorkflowId(input.githubInstallationId),
        args: [{ tenantId: input.tenantId, githubInstallationId: input.githubInstallationId }],
      });
    } catch (error) {
      // A repeated delivery must join the running sync, not fail the webhook.
      if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    }
  };

/**
 * docs/specs/run-speed.md. Requests one build-ahead of a repository. Signal-with-start starts the
 * workflow of the repository, or reaches the one that runs, which then builds once more.
 */
export const createBuildAheadRequester =
  (client: Client, taskQueue: string): RequestBuildAhead =>
  async (request) => {
    await client.workflow.signalWithStart(buildAheadWorkflow, {
      taskQueue,
      workflowId: buildAheadWorkflowId(request.tenantId, buildAheadRepositoriesOf(request)),
      args: [request],
      signal: buildAheadSignal,
      signalArgs: [],
    });
  };

/**
 * docs/specs/repository-setup-and-services.md. Starts one setup run. One repository runs one setup
 * at a time, so a start while one runs answers false.
 */
export const createRepositorySetupStarter =
  (client: Client, taskQueue: string) =>
  async (input: { setupId: string; workflowId: string }): Promise<boolean> => {
    try {
      await client.workflow.start(repositorySetupWorkflow, { taskQueue, workflowId: input.workflowId, args: [{ setupId: input.setupId }] });
      return true;
    } catch (error) {
      if (error instanceof WorkflowExecutionAlreadyStartedError) return false;
      throw error;
    }
  };

/** docs/specs/test-review.md. Starts the workflow of one test review that a person asked for. */
export const createTestReviewStarter =
  (client: Client, taskQueue: string) =>
  async (reviewId: string): Promise<void> => {
    await client.workflow.start(testReviewWorkflow, { taskQueue, workflowId: testReviewWorkflowId(reviewId), args: [{ reviewId }] });
  };

/**
 * docs/specs/setup-app-change-issues.md. One push to the default branch of a repository.
 * Signal-with-start reaches the workflow of the repository that runs, which then checks once more.
 */
export const createSetupAfterPushRequester =
  (client: Client, taskQueue: string) =>
  async (input: { tenantId: string; repositoryFullName: string }): Promise<void> => {
    await client.workflow.signalWithStart(setupAfterPushWorkflow, {
      taskQueue,
      workflowId: setupAfterPushWorkflowId(input.tenantId, input.repositoryFullName),
      args: [input],
      signal: setupPushedSignal,
      signalArgs: [],
    });
  };

/**
 * docs/specs/pr-review-merge-and-deploy.md. Sends one event to the PR workflow of a recorded pull
 * request. Signal-with-start reaches the workflow that runs, or starts it when the run that published
 * the pull request could not, or when a reopen follows a close.
 */
export const createPullRequestEventSender =
  (client: Client, taskQueue: string) =>
  async (input: PullRequestSignal): Promise<void> => {
    await client.workflow.signalWithStart(pullRequestWorkflow, {
      taskQueue,
      workflowId: input.workflowId,
      args: [{ tenantId: input.tenantId, pullRequestId: input.pullRequestId }],
      signal: pullRequestEventSignal,
      signalArgs: [input.event],
    });
  };

/**
 * docs/specs/pr-comments.md, DI-21.460. Starts the short workflow that answers a mention on a merged or
 * closed pull request. One workflow id per delivery: a redelivery while it runs joins it, and the
 * reply marker keeps a later one from a second reply.
 */
export const createEndedMentionStarter =
  (client: Client, taskQueue: string) =>
  async (input: PullRequestSignal): Promise<void> => {
    if (input.event.kind !== "comment" && input.event.kind !== "review_comment" && input.event.kind !== "review") return;
    try {
      await client.workflow.start(endedPullRequestMentionWorkflow, {
        taskQueue,
        workflowId: `pr-ended-mention:${input.tenantId}:${input.event.deliveryId}`,
        args: [{ tenantId: input.tenantId, pullRequestId: input.pullRequestId, event: input.event }],
      });
    } catch (error) {
      if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    }
  };

/**
 * docs/specs/pr-comments.md, DI-21.463. The human decisions that the PR workflow of one pull request
 * holds for its next plan, from its state query. A workflow that does not run holds none.
 */
export const createHeldDecisionsReader =
  (client: Client) =>
  async (workflowId: string): Promise<DecisionEvent[]> => {
    try {
      return (await client.workflow.getHandle(workflowId).query(pullRequestStateQuery)).decisions ?? [];
    } catch (error) {
      if (error instanceof WorkflowNotFoundError) return [];
      throw error;
    }
  };
