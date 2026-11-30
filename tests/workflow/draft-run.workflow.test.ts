/* eslint-disable @typescript-eslint/require-await -- test activity doubles intentionally return immediately */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { draftRunWorkflow } from "~/workflows/draft-run.workflow.js";
import type { DraftPlan } from "~/activities/draft.activities.js";
import type { PublishDraftActivityOutput } from "~/activities/publishing.activities.js";
import type { RecordPublishedPullRequestInput } from "~/domain/pull-requests/pull-request-store.js";

let environment: TestWorkflowEnvironment;

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createLocal();
}, 120_000);

afterAll(async () => {
  await environment?.teardown();
});

const plan: DraftPlan = {
  kind: "ready",
  sessionId: "session-1",
  productId: "product-1",
  issueId: "issue-1",
  repositoryId: "repository-1",
  repositorySlug: "acme/site",
  repositoryBaseUrl: "https://github.com",
  baseBranch: "main",
  baseSha: "a".repeat(40),
  githubInstallationId: "42",
  workItemTitle: "Rename the button",
  workItemUrl: null,
  warning: "Factoree did not verify this change.",
  patchAttempt: 1,
  reviewed: true,
  reviewPasses: 1,
  reviewVerdict: "fail",
  repairCount: 1,
  repairLimit: 2,
  autonomyLevel: "L3",
  waitedMs: 0,
  decisions: [],
};

const publication: PublishDraftActivityOutput = {
  patchSha256: "c".repeat(64),
  commitSha: "b".repeat(40),
  pullRequestUrl: "https://github.com/acme/site/pull/9",
  pullRequestNumber: 9,
  branch: "factoree/run-run-1",
  created: true,
  patchByteLength: 120,
  changedFiles: ["src/button.tsx"],
};

/**
 * GitHub issue 144, DI-21.242. A draft is a run pull request: the draft workflow records it and
 * starts its PR workflow, so a mention, a review or a check on it reaches Factoree.
 */
describe("draftRunWorkflow", () => {
  it("records the draft pull request at L2 and starts its PR workflow", async () => {
    const taskQueue = `draft-${randomUUID()}`;
    const recorded: RecordPublishedPullRequestInput[] = [];
    const prWorkflowId = `pr:tenant-1:acme/site#9:${randomUUID()}`;
    const worker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue,
      workflowsPath: new URL("../../src/workflows/index.ts", import.meta.url).pathname,
      activities: {
        prepareDraft: async () => plan,
        publishDraft: async () => publication,
        recordRunTargetFacts: async () => undefined,
        recordPullRequest: async (input: RecordPublishedPullRequestInput) => {
          recorded.push(input);
          return { pullRequestId: "pull-request-1", workflowId: prWorkflowId };
        },
        completeDraft: async () => undefined,
        linkPullRequest: async () => undefined,
        publishProofPack: async () => undefined,
        postFinalResponse: async () => undefined,
        postError: async () => undefined,
      },
    });
    const result = await worker.runUntil(async () => {
      const outcome = await environment.client.workflow.execute(draftRunWorkflow, {
        taskQueue,
        workflowId: `draft-run-1-${randomUUID()}`,
        args: [{ tenantId: "tenant-1", runId: "run-1" }],
      });
      const child = await environment.client.workflow.getHandle(prWorkflowId).describe();
      await environment.client.workflow.getHandle(prWorkflowId).terminate("the test ends");
      return { outcome, childType: child.type };
    });
    expect(result.outcome).toEqual({ outcome: "published", pullRequestUrl: publication.pullRequestUrl });
    expect(recorded).toEqual([
      {
        tenantId: "tenant-1",
        runId: "run-1",
        repositoryId: "repository-1",
        number: 9,
        url: publication.pullRequestUrl,
        headBranch: "factoree/run-run-1",
        headSha: publication.commitSha,
        baseBranch: "main",
        autonomyLevel: "L2",
        baseSha: plan.baseSha,
      },
    ]);
    expect(result.childType).toBe("pullRequestWorkflow");
  });
});
