/* eslint-disable @typescript-eslint/require-await -- test activity doubles intentionally return immediately */
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { defaultPayloadConverter } from "@temporalio/common";
import { WorkflowNotFoundError } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { HELD_LINE } from "~/domain/runs/drain-mode.js";
import { bundleWorkflowCode, Worker } from "@temporalio/worker";
import { Context } from "@temporalio/activity";
import type { SteerAutoMergeInput, SteerAutoMergeOutput } from "~/activities/pull-request.activities.js";
import { pullRequestEventSignal, pullRequestStateQuery, pullRequestWorkflow, rereadWakeSignal } from "~/workflows/pr.workflow.js";
import type { PullRequestEvent } from "~/domain/pull-requests/pull-request-event.js";
import type { PullRequestState } from "~/domain/runs/issue-status.js";
import { expectTimeSkips, waitFor, waitForIdle } from "./support/harness.js";

/**
 * The result of a child run that already completed, read from its history. `result()` would release
 * the time-skipping clock, and the PR workflow, which waits on a condition with no timer, would then
 * jump to its default timeout before the test signals it again.
 */
const completedResult = async (workflowId: string): Promise<unknown> => {
  const child = environment.client.workflow.getHandle(workflowId);
  // The PR workflow starts the child, so the first poll can come before the child exists.
  const completedOrAbsent = async (): Promise<boolean> => {
    try {
      return (await child.describe()).status.name === "COMPLETED";
    } catch (error) {
      if (error instanceof WorkflowNotFoundError) return false;
      throw error;
    }
  };
  await waitFor(completedOrAbsent, `the run ${workflowId}`);
  const completed = (await child.fetchHistory()).events?.find((event) => event.workflowExecutionCompletedEventAttributes);
  const payload = completed?.workflowExecutionCompletedEventAttributes?.result?.payloads?.[0];
  return payload === undefined ? undefined : defaultPayloadConverter.fromPayload(payload);
};

let environment: TestWorkflowEnvironment;

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createTimeSkipping();
});

// Every test shares the environment, so a broken time skipping fails the test that broke it.
// Issue #192. A test that broke it gets a new test server, so the next test starts with working time
// skipping.
afterEach(async () => {
  try {
    await expectTimeSkips(environment);
  } catch (error) {
    await environment.teardown();
    environment = await TestWorkflowEnvironment.createTimeSkipping();
    throw error;
  }
});

afterAll(async () => {
  await environment.teardown();
});

const review: PullRequestEvent = {
  kind: "review",
  deliveryId: "github:review-1",
  action: "submitted",
  reviewId: 1,
  state: "commented",
  commitSha: "head-1",
  reviewerLogin: "dana",
  reviewerType: "User",
  authorAssociation: "MEMBER",
  body: "Looks fine.",
};
const synchronize: PullRequestEvent = { kind: "synchronized", deliveryId: "github:sync-1", headSha: "head-2", beforeSha: "head-1", senderLogin: "dana" };
const merge: PullRequestEvent = { kind: "closed", deliveryId: "github:close-1", merged: true, mergeCommitSha: "merge-1", headSha: "head-2" };

/**
 * docs/specs/pr-review-merge-and-deploy.md, DI-21.100, DI-21.101. The workflow records each delivery
 * once, acts only on a close, and ends after it.
 */
describe("pullRequestWorkflow", () => {
  it("records each event once, closes through the origin run on a merge, and ends", async () => {
    const taskQueue = `pr-${randomUUID()}`;
    const taken: string[] = [];
    const closes: { merged: boolean; mergeCommitSha: string | null }[] = [];
    const steers: string[] = [];
    let state: PullRequestState = "open";
    let headSha = "head-1";
    const worker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue,
      workflowsPath: new URL("../../src/workflows/pr.workflow.ts", import.meta.url).pathname,
      activities: {
        takePullRequestEvent: async (input: { event: PullRequestEvent }) => {
          const isNew = !taken.includes(input.event.deliveryId);
          if (isNew) taken.push(input.event.deliveryId);
          if (isNew && input.event.kind === "synchronized") headSha = input.event.headSha;
          return { isNew, state, headSha };
        },
        closePullRequestOfRecord: async (input: { merged: boolean; mergeCommitSha: string | null }) => {
          closes.push(input);
          state = input.merged ? "merged" : "closed";
          return state;
        },
        // docs/specs/pr-live-state.md. The state check is information, and these tests read none.
        writeStateCheck: async () => ({ written: false }),
        steerAutoMerge: async (input: { trigger: string }) => {
          steers.push(input.trigger);
          return { state: "off" };
        },
        // A COMMENTED review starts no PR follow-up run.
        planPullRequestFollowUp: async () => ({ kind: "none", reason: "no change request" }),
        // DI-21.123. The comment lists itself in the proof pack only when the planner says so.
        planProofPackAmendment: async () => ({ amend: null }),
        // Slice 4. The new head does not conflict with its base.
        readPullRequestMergeability: async () => ({ mergeability: "clean" }),
      },
    });

    const send = (event: PullRequestEvent) =>
      environment.client.workflow.signalWithStart(pullRequestWorkflow, {
        taskQueue,
        workflowId: `pr:tenant-1:acme/api#${randomUUID()}`,
        args: [{ tenantId: "tenant-1", pullRequestId: "pr-1" }],
        signal: pullRequestEventSignal,
        signalArgs: [event],
      });

    const result = await worker.runUntil(async () => {
      const handle = await send(review);
      await handle.signal(pullRequestEventSignal, review);
      await handle.signal(pullRequestEventSignal, synchronize);
      await waitFor(() => taken.length === 2, "the review and the synchronize");
      // A comment review and a new head change nothing but the record.
      expect(closes).toEqual([]);
      await handle.signal(pullRequestEventSignal, merge);
      return handle.result();
    });

    // DI-21.121. The workflow stays open for the deploy window after the merge, and the time-skipping
    // test environment skips that window while the test waits for the result.
    expect(result).toBe("merged");
    expect(taken).toEqual(["github:review-1", "github:sync-1", "github:close-1"]);
    expect(closes).toEqual([expect.objectContaining({ merged: true, mergeCommitSha: "merge-1" })]);
    // DI-21.104. The L4 merge steers at the start and after each event but the close.
    expect(steers).toEqual(["start", "event", "new_head"]);  });

  // docs/specs/pr-review-merge-and-deploy.md, slice 5, DI-21.121. A merged pull request keeps its
  // workflow open for the deploys of the merge commit.
  it("takes a deploy after the merge, amends the proof pack and posts the notice last", async () => {
    const taskQueue = `pr-${randomUUID()}`;
    const taken: string[] = [];
    const calls: string[] = [];
    let state: PullRequestState = "open";
    const worker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue,
      workflowsPath: new URL("../../src/workflows/pr.workflow.ts", import.meta.url).pathname,
      activities: {
        takePullRequestEvent: async (input: { event: PullRequestEvent }) => {
          const isNew = !taken.includes(input.event.deliveryId);
          if (isNew) taken.push(input.event.deliveryId);
          return { isNew, state, headSha: "head-2", mergedAt: state === "merged" ? new Date().toISOString() : null };
        },
        closePullRequestOfRecord: async () => {
          state = "merged";
          return state;
        },
        // docs/specs/pr-live-state.md. The state check is information, and these tests read none.
        writeStateCheck: async () => ({ written: false }),
        steerAutoMerge: async () => ({ state: "off" }),
        planPullRequestFollowUp: async () => ({ kind: "none", reason: "no change request" }),
        readPullRequestMergeability: async () => ({ mergeability: "clean" }),
        takeDeployment: async () => {
          calls.push("take");
          return {
            kind: "recorded",
            notice: "deployed",
            sessionId: "session-1",
            amend: { tenantId: "tenant-1", productId: "product-1", runId: "run-1", afterPublication: { amendedFor: "deploy" } },
          };
        },
        amendProofPack: async () => {
          calls.push("amend");
          return { amended: true };
        },
        postPullRequestNotice: async (input: { body: string }) => {
          calls.push(`notice ${input.body}`);
        },
      },
    });
    const deployed: PullRequestEvent = {
      kind: "deployment_status",
      deliveryId: "github:deploy-1",
      deploymentId: 7,
      environment: "production",
      state: "success",
      sha: "main-later",
      ref: "main",
      environmentUrl: null,
      logUrl: null,
    };
    await worker.runUntil(async () => {
      const handle = await environment.client.workflow.signalWithStart(pullRequestWorkflow, {
        taskQueue,
        workflowId: `pr:tenant-1:acme/api#${randomUUID()}`,
        args: [{ tenantId: "tenant-1", pullRequestId: "pr-4" }],
        signal: pullRequestEventSignal,
        signalArgs: [{ ...merge, deliveryId: "github:close-4" }],
      });
      await waitFor(async () => (await handle.query(pullRequestStateQuery)).state === "merged", "the merge");
      await handle.signal(pullRequestEventSignal, deployed);
      await waitFor(() => calls.length === 3, "the deploy");
      expect((await handle.describe()).status.name).toBe("RUNNING");
      // The workflow stays open for the deploy window, so the test ends it.
      await waitForIdle(handle);
      await handle.terminate("test done");
    });
    expect(calls).toEqual(["take", "amend", "notice deployed"]);
  });

  it("takes a redelivered close once", async () => {
    const taskQueue = `pr-${randomUUID()}`;
    const taken = new Set<string>();
    let closes = 0;
    const worker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue,
      workflowsPath: new URL("../../src/workflows/pr.workflow.ts", import.meta.url).pathname,
      activities: {
        takePullRequestEvent: async (input: { event: PullRequestEvent }) => {
          const isNew = !taken.has(input.event.deliveryId);
          taken.add(input.event.deliveryId);
          return { isNew, state: "open", headSha: "head-1" };
        },
        closePullRequestOfRecord: async () => {
          closes += 1;
          return "closed";
        },
        // docs/specs/pr-live-state.md. The state check is information, and these tests read none.
        writeStateCheck: async () => ({ written: false }),
        steerAutoMerge: async () => ({ state: "off" }),
        planPullRequestFollowUp: async () => ({ kind: "none", reason: "no change request" }),
        readPullRequestMergeability: async () => ({ mergeability: "clean" }),
      },
    });
    // The record already holds the close, so the workflow skips the copy and waits.
    taken.add("github:close-2");
    const closed: PullRequestEvent = { kind: "closed", deliveryId: "github:close-2", merged: false, mergeCommitSha: null, headSha: "head-1" };
    await worker.runUntil(async () => {
      const handle = await environment.client.workflow.signalWithStart(pullRequestWorkflow, {
        taskQueue,
        workflowId: `pr:tenant-1:acme/api#${randomUUID()}`,
        args: [{ tenantId: "tenant-1", pullRequestId: "pr-2" }],
        signal: pullRequestEventSignal,
        signalArgs: [closed],
      });
      await waitFor(async () => (await handle.query(pullRequestStateQuery)).taken === 1, "the duplicate close");
      expect(closes).toBe(0);
      await waitForIdle(handle);
      await handle.terminate("test done");
    });
  });

  // docs/specs/pr-review-merge-and-deploy.md, slice 4, DI-21.117 to DI-21.119.
  it("brings a conflicting pull request current, and starts a PR follow-up run with the conflict", async () => {
    const taskQueue = `pr-${randomUUID()}`;
    const taken: string[] = [];
    const plannedUpdates: { reason: string; triggerKey: string }[] = [];
    const marked: string[] = [];
    const followUps: Record<string, unknown>[] = [];
    let state: PullRequestState = "open";
    let headSha = "head-1";
    const bringCurrentId = `bring-current-${randomUUID()}`;
    let drainChecks = 0;
    const heldLines: string[] = [];
    const followUpId = `pr-follow-up-${randomUUID()}`;
    const worker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue,
      workflowsPath: new URL("./support/pr-with-fake-runs.workflows.ts", import.meta.url).pathname,
      activities: {
        takePullRequestEvent: async (input: { event: PullRequestEvent }) => {
          const isNew = !taken.includes(input.event.deliveryId);
          if (isNew) taken.push(input.event.deliveryId);
          if (isNew && input.event.kind === "synchronized") headSha = input.event.headSha;
          return { isNew, state, headSha };
        },
        closePullRequestOfRecord: async () => {
          state = "closed";
          return state;
        },
        // docs/specs/pr-live-state.md. The state check is information, and these tests read none.
        writeStateCheck: async () => ({ written: false }),
        steerAutoMerge: async () => ({ state: "off" }),
        planPullRequestFollowUp: async () => ({ kind: "none", reason: "no change request" }),
        readPullRequestMergeability: async () => ({ mergeability: "conflict" }),
        planBringCurrent: async (input: { reason: string; triggerKey: string }) => {
          plannedUpdates.push({ reason: input.reason, triggerKey: input.triggerKey });
          return { kind: "start", workflowId: bringCurrentId, input: { bringCurrent: { headSha } } };
        },
        markBringCurrentTried: async (input: { headSha: string }) => {
          marked.push(input.headSha);
        },
        planBaseUpdateFollowUp: async (input: Record<string, unknown>) => {
          followUps.push(input);
          return { kind: "start", workflowId: followUpId, input: { prFollowUp: {} } };
        },
        // docs/specs/drain-mode.md. Drain mode is on at the first check, so the first run waits once.
        isDrainModeOn: async () => {
          drainChecks += 1;
          return drainChecks === 1;
        },
        postElicitation: async (input: { question: string }) => {
          heldLines.push(input.question);
        },
      },
    });

    const result = await worker.runUntil(async () => {
      const handle = await environment.client.workflow.signalWithStart(pullRequestWorkflow, {
        taskQueue,
        workflowId: `pr:tenant-1:acme/api#${randomUUID()}`,
        args: [{ tenantId: "tenant-1", pullRequestId: "pr-3" }],
        signal: pullRequestEventSignal,
        signalArgs: [synchronize],
      });
      // docs/specs/drain-mode.md. The run waits while drain mode is on, and starts at the next check.
      await waitFor(() => heldLines.length === 1, "the held line");
      await environment.sleep("61 seconds");
      await waitFor(async () => followUps.length === 1 && (await handle.query(pullRequestStateQuery)).followUp === null, "the base follow-up run");
      expect(await completedResult(followUpId)).toMatchObject({ status: "READY_FOR_HUMAN" });
      await handle.signal(pullRequestEventSignal, { ...merge, merged: false, mergeCommitSha: null, deliveryId: "github:close-3" });
      return handle.result();
    });

    expect(result).toBe("closed");
    expect(plannedUpdates).toEqual([{ reason: "conflict", triggerKey: "github:sync-1" }]);
    expect(heldLines).toEqual([HELD_LINE]);
    // DI-21.118. The update pushed nothing, so its head takes no second update until the base moves.
    expect(marked).toEqual(["head-2"]);
    expect(followUps).toEqual([
      expect.objectContaining({ headSha: "head-2", baseSha: "base-2", conflicts: ["a.ts"], failure: null, bringCurrentWorkflowId: bringCurrentId }),
    ]);
  });

  // docs/specs/pr-feedback-loop.md, DI-21.209. The reviews of a head settle before the workflow plans.
  const settleWorker = async (pendingReads: number, complete = false) => {
    const taskQueue = `pr-${randomUUID()}`;
    const times: Record<string, number[]> = { take: [], settle: [], plan: [] };
    const planned: unknown[][] = [];
    let reads = 0;
    const now = () => Context.current().info.scheduledTimestampMs;
    const worker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue,
      workflowsPath: new URL("../../src/workflows/pr.workflow.ts", import.meta.url).pathname,
      activities: {
        takePullRequestEvent: async () => {
          times.take?.push(now());
          return { isNew: true, state: "open", headSha: "head-1" };
        },
        // docs/specs/pr-live-state.md. The state check is information, and these tests read none.
        writeStateCheck: async () => ({ written: false }),
        steerAutoMerge: async () => ({ state: "off" }),
        readPullRequestMergeability: async () => ({ mergeability: "clean" }),
        planProofPackAmendment: async () => ({ amend: null }),
        acknowledgeHumanDecision: async () => ({ accepted: true }),
        readReviewSettle: async (input: { openedBy?: string }) => {
          times.settle?.push(now());
          reads += 1;
          return { pending: reads <= pendingReads, complete: complete && input.openedBy === "sayso" && reads > pendingReads };
        },
        planSettledFollowUp: async (input: { decisions: unknown[] }) => {
          times.plan?.push(now());
          planned.push(input.decisions);
          return { kind: "none", reason: "nothing to act on" };
        },
      },
    });
    return { worker, taskQueue, times, planned };
  };

  it("plans once after the quiet window, and waits another window while a review app check runs", async () => {
    // docs/specs/sayso-early-review.md. The first read comes with the event, and the next ones after each window.
    const { worker, taskQueue, times, planned } = await settleWorker(2);
    const botReview: PullRequestEvent = { ...review, deliveryId: "github:review-bot", reviewerLogin: "sayso[bot]", reviewerType: "Bot", body: "" };
    await worker.runUntil(async () => {
      const handle = await environment.client.workflow.signalWithStart(pullRequestWorkflow, {
        taskQueue,
        workflowId: `pr:tenant-1:acme/api#${randomUUID()}`,
        args: [{ tenantId: "tenant-1", pullRequestId: "pr-settle" }],
        signal: pullRequestEventSignal,
        signalArgs: [botReview],
      });
      await waitFor(() => (times.take?.length ?? 0) === 1, "the review");
      await environment.sleep("5 minutes");
      await waitFor(() => planned.length === 1, "the plan");
      await waitForIdle(handle);
      await handle.terminate("test done");
    });
    const start = times.take?.[0] ?? 0;
    expect(times.settle?.map((at) => Math.round((at - start) / 60_000))).toEqual([0, 2, 4]);
    expect(Math.round(((times.plan?.[0] ?? 0) - start) / 60_000)).toBe(4);
    expect(planned).toEqual([[]]);
  });

  // docs/specs/sayso-early-review.md, DI-21.537. The last review app check ends the settle.
  it("plans at the event after which each review app completed its check, and keeps the window for a human", async () => {
    const { worker, taskQueue, times, planned } = await settleWorker(1, true);
    const bot: PullRequestEvent = { ...review, deliveryId: "github:review-bot-2", reviewerLogin: "sayso[bot]", reviewerType: "Bot", body: "" };
    const mention: PullRequestEvent = { kind: "comment", deliveryId: "github:comment-2", commentId: 51, authorLogin: "dana", authorType: "User", body: "@factoreetemp rename it", mentions: true, url: null };
    await worker.runUntil(async () => {
      const handle = await environment.client.workflow.signalWithStart(pullRequestWorkflow, {
        taskQueue,
        workflowId: `pr:tenant-1:acme/api#${randomUUID()}`,
        args: [{ tenantId: "tenant-1", pullRequestId: "pr-settle-3" }],
        signal: pullRequestEventSignal,
        signalArgs: [bot],
      });
      await waitFor(() => times.settle?.length === 1, "the read after the first check");
      await handle.signal(pullRequestEventSignal, { ...bot, deliveryId: "github:review-bot-3" });
      await waitFor(() => planned.length === 1, "the plan at the event");
      await handle.signal(pullRequestEventSignal, mention);
      await waitFor(() => (times.take?.length ?? 0) === 3, "the mention");
      await waitForIdle(handle);
      expect(planned).toHaveLength(1);
      await environment.sleep("3 minutes");
      await waitFor(() => planned.length === 2, "the plan of the mention");
      await waitForIdle(handle);
      await handle.terminate("test done");
    });
    expect((times.plan?.[0] ?? 0) - (times.take?.[1] ?? 0)).toBeLessThan(60_000);
    expect((times.plan?.[1] ?? 0) - (times.take?.[2] ?? 0)).toBeGreaterThanOrEqual(2 * 60_000);
    expect(planned).toEqual([[], [mention]]);
  });

  // DI-21.537. A second CI failure can follow the first one, and one run must take both.
  it("keeps the quiet window of a settle that a failed CI check opened, although each review app completed its check", async () => {
    const { worker, taskQueue, times, planned } = await settleWorker(0, true);
    const failed: PullRequestEvent = {
      kind: "check_run", deliveryId: "github:check-1", action: "completed", checkRunId: 7, name: "test", appSlug: "github-actions", headSha: "head-1", status: "completed", conclusion: "failure", detailsUrl: null,
    };
    const bot: PullRequestEvent = { ...review, deliveryId: "github:review-bot-4", reviewerLogin: "sayso[bot]", reviewerType: "Bot", body: "" };
    await worker.runUntil(async () => {
      const handle = await environment.client.workflow.signalWithStart(pullRequestWorkflow, {
        taskQueue,
        workflowId: `pr:tenant-1:acme/api#${randomUUID()}`,
        args: [{ tenantId: "tenant-1", pullRequestId: "pr-settle-4" }],
        signal: pullRequestEventSignal,
        signalArgs: [failed],
      });
      await waitFor(() => (times.take?.length ?? 0) === 1, "the failed check");
      await handle.signal(pullRequestEventSignal, bot);
      await waitFor(() => (times.take?.length ?? 0) === 2, "the review");
      await environment.sleep("3 minutes");
      await waitFor(() => planned.length === 1, "the plan");
      await waitForIdle(handle);
      await handle.terminate("test done");
    });
    expect((times.plan?.[0] ?? 0) - (times.take?.[1] ?? 0)).toBeGreaterThanOrEqual(2 * 60_000);
    expect(planned).toEqual([[]]);
  });

  it("holds a human decision for the plan, and plans at the upper wait while a check never finishes", async () => {
    const { worker, taskQueue, times, planned } = await settleWorker(Number.MAX_SAFE_INTEGER);
    const mention: PullRequestEvent = {
      kind: "comment",
      deliveryId: "github:comment-1",
      commentId: 50,
      authorLogin: "dana",
      authorType: "User",
      body: "@factoreetemp rename the prop",
      mentions: true,
      url: null,
    };
    await worker.runUntil(async () => {
      const handle = await environment.client.workflow.signalWithStart(pullRequestWorkflow, {
        taskQueue,
        workflowId: `pr:tenant-1:acme/api#${randomUUID()}`,
        args: [{ tenantId: "tenant-1", pullRequestId: "pr-settle-2" }],
        signal: pullRequestEventSignal,
        signalArgs: [mention],
      });
      await waitFor(() => (times.take?.length ?? 0) === 1, "the mention");
      await environment.sleep("35 minutes");
      await waitFor(() => planned.length === 1, "the plan");
      await waitForIdle(handle);
      await handle.terminate("test done");
    });
    const start = times.take?.[0] ?? 0;
    const planAt = Math.round(((times.plan?.[0] ?? 0) - start) / 60_000);
    expect(planAt).toBeGreaterThanOrEqual(30);
    expect(planAt).toBeLessThanOrEqual(32);
    expect(planned).toEqual([[mention]]);
  });
});

/**
 * docs/specs/webhook-recovery.md, DI-21.258. An open pull request with no event for 6 hours is read
 * from GitHub. A lost merge ends the workflow as merged, with the deploy window from `merged_at`, and a
 * late real close after it closes nothing twice.
 */
describe("pullRequestWorkflow re-read", () => {
  // The time-skipping clock runs ahead of the real one, so the re-read takes its time from the server.
  const start = async (rereadEvents: (calls: number, serverNow: number) => PullRequestEvent[], steer?: (input: SteerAutoMergeInput, serverNow: number) => SteerAutoMergeOutput) => {
    const taskQueue = `pr-${randomUUID()}`;
    const taken: string[] = [];
    const closes: { merged: boolean; closedAt?: string }[] = [];
    const intents: string[] = [];
    let state: PullRequestState = "open";
    let rereads = 0;
    const worker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue,
      workflowsPath: new URL("../../src/workflows/pr.workflow.ts", import.meta.url).pathname,
      activities: {
        takePullRequestEvent: async (input: { event: PullRequestEvent }) => {
          const isNew = !taken.includes(input.event.deliveryId);
          if (isNew) taken.push(input.event.deliveryId);
          return { isNew, state, headSha: "head-1", mergedAt: null };
        },
        closePullRequestOfRecord: async (input: { merged: boolean; closedAt?: string }) => {
          closes.push(input);
          state = input.merged ? "merged" : "closed";
          return state;
        },
        // docs/specs/pr-live-state.md. The state check is information, and these tests read none.
        writeStateCheck: async (input: { intent: { kind: string } }) => {
          intents.push(input.intent.kind);
          return { written: false };
        },
        // docs/specs/unattended-runs.md. "Allow auto-merge" is off until the first re-read.
        steerAutoMerge: async (input: SteerAutoMergeInput) => steer !== undefined ? steer(input, Context.current().info.currentAttemptScheduledTimestampMs) : (rereads === 0 ? { state: "unavailable", hold: "The repository does not allow auto-merge." } : { state: "enabled" }),
        readPullRequestMergeability: async () => ({ mergeability: "clean" }),
        rereadPullRequest: async () => {
          rereads += 1;
          return { events: rereadEvents(rereads, Context.current().info.currentAttemptScheduledTimestampMs) };
        },
      },
    });
    const edited: PullRequestEvent = { kind: "edited", deliveryId: "github:edit-1", headSha: "head-1", baseBranch: "main", baseChanged: false, mergeable: true, mergeableState: "clean" };
    return { worker, taskQueue, taken, closes, edited, intents, rereads: () => rereads };
  };

  it("ends as merged when the re-read finds a merge 4 days old, and closes the record at merged_at", async () => {
    let mergedAt = "";
    // The first re-read finds no change, so it queues nothing. The second finds a merge 4 days old.
    const { worker, taskQueue, closes, edited, intents, rereads } = await start((calls, serverNow) => {
      if (calls === 1) return [];
      mergedAt = new Date(serverNow - 4 * 24 * 60 * 60_000).toISOString();
      return [{ kind: "closed", deliveryId: "reread:pr-9:closed", merged: true, mergeCommitSha: "merge-9", headSha: "head-1", mergedAt }];
    });
    let result: unknown = null;
    await worker.runUntil(async () => {
      const handle = await environment.client.workflow.signalWithStart(pullRequestWorkflow, {
        taskQueue,
        workflowId: `pr:tenant-1:acme/api#${randomUUID()}`,
        args: [{ tenantId: "tenant-1", pullRequestId: "pr-9" }],
        signal: pullRequestEventSignal,
        signalArgs: [edited],
      });
      await waitFor(async () => (await handle.query(pullRequestStateQuery)).taken === 1, "the edit");
      await environment.sleep("6 hours");
      await waitFor(() => rereads() === 1, "the first re-read");
      // DI-21.519, DI-21.520. The re-read steers with no event, and the state check drops the hold.
      await waitFor(() => intents.length === 3, "the state check after the re-read");
      expect(intents).toEqual(["waiting", "hold_changed", "hold_changed"]);
      await environment.sleep("6 hours");
      await waitFor(async () => (await handle.query(pullRequestStateQuery)).state === "merged", "the merge the second re-read found");
      // DI-21.121. The 14-day deploy window started at merged_at, 4 days before the re-read.
      await environment.sleep("9 days");
      expect((await handle.describe()).status.name).toBe("RUNNING");
      await environment.sleep("1 day");
      await waitFor(async () => (await handle.describe()).status.name === "COMPLETED", "the end of the deploy window");
      result = await handle.result();
    });
    expect(result).toBe("merged");
    expect(closes).toEqual([{ tenantId: "tenant-1", pullRequestId: "pr-9", merged: true, mergeCommitSha: "merge-9", closedAt: mergedAt }]);
  });

  // docs/specs/unattended-runs.md, DI-21.521. A repository whose checks never start sends no event.
  it("steers again when the grace period of a head with no check ends, and not before the next re-read after it", async () => {
    const steers: { trigger: string; seen: string | null; at: number }[] = [];
    const { worker, taskQueue, edited, rereads } = await start(
      () => [],
      ({ trigger, seenHead }, serverNow) => {
        steers.push({ trigger, seen: seenHead?.sha ?? null, at: serverNow });
        const head = seenHead ?? { sha: "head-1", at: serverNow };
        const recheckAt = head.at + 10 * 60_000;
        return serverNow < recheckAt ? { state: "off", hold: "The checks of the head commit did not start yet.", seenHead: head, recheckAt } : { state: "enabled", seenHead: head };
      },
    );
    await worker.runUntil(async () => {
      const handle = await environment.client.workflow.signalWithStart(pullRequestWorkflow, {
        taskQueue,
        workflowId: `pr:tenant-1:acme/api#${randomUUID()}`,
        args: [{ tenantId: "tenant-1", pullRequestId: "pr-11" }],
        signal: pullRequestEventSignal,
        signalArgs: [edited],
      });
      await waitFor(() => steers.length === 2, "the start and the edit");
      await environment.sleep("11 minutes");
      await waitFor(() => steers.length === 3, "the steer at the end of the grace period");
      expect(steers.map(({ trigger, seen }) => [trigger, seen])).toEqual([["start", null], ["event", "head-1"], ["event", "head-1"]]);
      expect((steers[2]?.at ?? 0) - (steers[0]?.at ?? 0)).toBeGreaterThanOrEqual(10 * 60_000);
      await environment.sleep("1 hour");
      expect(rereads()).toBe(1);
      await waitForIdle(handle);
      await handle.terminate("test done");
    });
  });

  it("closes nothing twice when the real close arrives after the re-read", async () => {
    const { worker, taskQueue, closes, taken, edited } = await start((_, serverNow) => [
      { kind: "closed", deliveryId: "reread:pr-10:closed", merged: true, mergeCommitSha: "merge-10", headSha: "head-1", mergedAt: new Date(serverNow).toISOString() },
    ]);
    await worker.runUntil(async () => {
      const handle = await environment.client.workflow.signalWithStart(pullRequestWorkflow, {
        taskQueue,
        workflowId: `pr:tenant-1:acme/api#${randomUUID()}`,
        args: [{ tenantId: "tenant-1", pullRequestId: "pr-10" }],
        signal: pullRequestEventSignal,
        signalArgs: [edited],
      });
      await waitFor(() => taken.length === 1, "the edit");
      await environment.sleep("6 hours");
      await waitFor(async () => (await handle.query(pullRequestStateQuery)).state === "merged", "the merge the re-read found");
      await handle.signal(pullRequestEventSignal, { ...merge, deliveryId: "github:close-10" });
      await waitFor(() => taken.includes("github:close-10"), "the late close");
      // The deploy window of the first close still runs.
      expect((await handle.describe()).status.name).toBe("RUNNING");
      await waitForIdle(handle);
      await handle.terminate("test done");
    });
    expect(closes).toHaveLength(1);
  });
});

/**
 * docs/specs/webhook-recovery.md, DI-21.259. A PR workflow that 0.25.0 started waits with no timer.
 * The worker of this release replays it, the one wake-up passes the patch, and the re-read comes
 * 6 hours later. A second wake-up changes nothing.
 */
/** The bundle of `pr.workflow.ts` at a release tag, with its relative imports at today's modules. */
const bundleOfRelease = async (tag: string): Promise<string> => {
  const repository = new URL("../../", import.meta.url).pathname;
  const source = execFileSync("git", ["show", `${tag}:src/workflows/pr.workflow.ts`], { cwd: repository, encoding: "utf8" })
    .replaceAll('from "./', `from "${repository}src/workflows/`)
    .replaceAll('from "../', `from "${repository}src/`);
  const file = join(realpathSync(mkdtempSync(join(tmpdir(), `pr-${tag}-`))), "pr.workflow.ts");
  writeFileSync(file, source);
  // The file sits outside the repository, so the packages resolve from its node_modules.
  const modules = `${repository}node_modules`;
  return (
    await bundleWorkflowCode({
      workflowsPath: file,
      webpackConfigHook: (config) => ({ ...config, resolve: { ...config.resolve, modules: [modules, ...(config.resolve?.modules ?? ["node_modules"])] } }),
    })
  ).code;
};

describe("pullRequestWorkflow wake-up of a workflow from 0.25.0", () => {
  const bundleOf025 = () => bundleOfRelease("v0.25.0");

  it("arms the re-read of an old waiting workflow after one wake-up", async () => {
    const taskQueue = `pr-${randomUUID()}`;
    const taken: string[] = [];
    let rereads = 0;
    const activities = {
      takePullRequestEvent: async (input: { event: PullRequestEvent }) => {
        taken.push(input.event.deliveryId);
        return { isNew: true, state: "open", headSha: "head-1", mergedAt: null };
      },
      // docs/specs/pr-live-state.md. The state check is information, and these tests read none.
      writeStateCheck: async () => ({ written: false }),
      steerAutoMerge: async () => ({ state: "off" }),
      readPullRequestMergeability: async () => ({ mergeability: "clean" }),
      rereadPullRequest: async () => {
        rereads += 1;
        return { events: [] };
      },
    };
    const edited: PullRequestEvent = { kind: "edited", deliveryId: "github:edit-old", headSha: "head-1", baseBranch: "main", baseChanged: false, mergeable: true, mergeableState: "clean" };
    const workflowId = `pr:tenant-1:acme/api#${randomUUID()}`;

    // No sticky cache, so the next workflow task goes to the worker of this release.
    const old = await Worker.create({ connection: environment.nativeConnection, taskQueue, workflowBundle: { code: await bundleOf025() }, activities, maxCachedWorkflows: 0 });
    await old.runUntil(async () => {
      await environment.client.workflow.signalWithStart(pullRequestWorkflow, {
        taskQueue,
        workflowId,
        args: [{ tenantId: "tenant-1", pullRequestId: "pr-old" }],
        signal: pullRequestEventSignal,
        signalArgs: [edited],
      });
      await waitFor(() => taken.length === 1, "the edit on 0.25.0");
      // Issue #192. The old worker stops only when the workflow waits. A workflow task it took while
      // it stopped stayed started until its timeout, with the time skipping locked.
      await waitForIdle(environment.client.workflow.getHandle(workflowId));
    });
    const handle = environment.client.workflow.getHandle(workflowId);
    const hasTimer = async (): Promise<boolean> => (await handle.fetchHistory()).events?.some((event) => event.timerStartedEventAttributes) === true;
    expect(await hasTimer()).toBe(false);

    const current = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue,
      workflowsPath: new URL("../../src/workflows/pr.workflow.ts", import.meta.url).pathname,
      activities,
    });
    await current.runUntil(async () => {
      await handle.signal(rereadWakeSignal);
      await handle.signal(rereadWakeSignal);
      await waitFor(hasTimer, "the re-read timer");
      expect(rereads).toBe(0);
      await environment.sleep("6 hours");
      await waitFor(() => rereads === 1, "the re-read");
      expect(taken).toEqual(["github:edit-old"]);
      expect((await handle.describe()).status.name).toBe("RUNNING");
      await waitForIdle(handle);
      await handle.terminate("test done");
    });
  });
});


/**
 * docs/specs/pr-live-state.md, DI-21.404. A PR workflow that 0.33.0 started holds no `pr-state-check`
 * marker. The worker of this release replays its start without a state check, and writes the state
 * only for what happens after the upgrade. A new workflow writes it from its start.
 */
describe("pullRequestWorkflow state check", () => {
  const botReview: PullRequestEvent = { ...review, deliveryId: "github:review-bot", reviewerLogin: "sayso[bot]", reviewerType: "Bot", body: "" };
  const workerActivities = (intents: string[], taken: string[]) => ({
    takePullRequestEvent: async (input: { event: PullRequestEvent }) => {
      taken.push(input.event.deliveryId);
      return { isNew: true, state: "open", headSha: "head-1", mergedAt: null };
    },
    steerAutoMerge: async () => ({ state: "off" }),
    readPullRequestMergeability: async () => ({ mergeability: "clean" }),
    planProofPackAmendment: async () => ({ amend: null }),
    readReviewSettle: async () => ({ pending: false }),
    planSettledFollowUp: async () => ({ kind: "none", reason: "nothing to act on" }),
    writeStateCheck: async (input: { intent: { kind: string } }) => {
      intents.push(input.intent.kind);
      return { written: true };
    },
  });
  const failedTasks = async (workflowId: string): Promise<number> =>
    (await environment.client.workflow.getHandle(workflowId).fetchHistory()).events?.filter((event) => event.workflowTaskFailedEventAttributes).length ?? 0;

  it("replays a workflow of 0.33.0 with no nondeterminism, and shows only the settle that ends after the upgrade", async () => {
    const taskQueue = `pr-${randomUUID()}`;
    const intents: string[] = [];
    const taken: string[] = [];
    const activities = workerActivities(intents, taken);
    const workflowId = `pr:tenant-1:acme/api#${randomUUID()}`;
    // No sticky cache, so the next workflow task goes to the worker of this release.
    const old = await Worker.create({ connection: environment.nativeConnection, taskQueue, workflowBundle: { code: await bundleOfRelease("v0.33.0") }, activities, maxCachedWorkflows: 0 });
    await old.runUntil(async () => {
      await environment.client.workflow.signalWithStart(pullRequestWorkflow, {
        taskQueue,
        workflowId,
        args: [{ tenantId: "tenant-1", pullRequestId: "pr-upgrade" }],
        signal: pullRequestEventSignal,
        signalArgs: [botReview],
      });
      await waitFor(() => taken.length === 1, "the review on 0.33.0");
      await waitForIdle(environment.client.workflow.getHandle(workflowId));
    });
    expect(intents).toEqual([]);

    const current = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue,
      workflowsPath: new URL("../../src/workflows/pr.workflow.ts", import.meta.url).pathname,
      activities,
    });
    await current.runUntil(async () => {
      const handle = environment.client.workflow.getHandle(workflowId);
      await environment.sleep("5 minutes");
      await waitFor(() => intents.length === 1, "the state after the settle");
      await waitForIdle(handle);
      expect((await handle.describe()).status.name).toBe("RUNNING");
      await handle.terminate("test done");
    });
    expect(intents).toEqual(["waiting"]);
    expect(await failedTasks(workflowId)).toBe(0);
  });

  it("shows a new workflow from its start, while the reviews settle, and after the settle", async () => {
    const taskQueue = `pr-${randomUUID()}`;
    const intents: string[] = [];
    const taken: string[] = [];
    const worker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue,
      workflowsPath: new URL("../../src/workflows/pr.workflow.ts", import.meta.url).pathname,
      activities: workerActivities(intents, taken),
    });
    await worker.runUntil(async () => {
      const handle = await environment.client.workflow.signalWithStart(pullRequestWorkflow, {
        taskQueue,
        workflowId: `pr:tenant-1:acme/api#${randomUUID()}`,
        args: [{ tenantId: "tenant-1", pullRequestId: "pr-new" }],
        signal: pullRequestEventSignal,
        signalArgs: [botReview],
      });
      await waitFor(() => taken.length === 1, "the review");
      await environment.sleep("5 minutes");
      await waitFor(() => intents.length === 3, "the state after the settle");
      await waitForIdle(handle);
      await handle.terminate("test done");
    });
    expect(intents).toEqual(["waiting", "settling", "waiting"]);
  });

  // docs/specs/outside-failures.md, DI-21.723. A person ran the check again, and it passed.
  it("writes the state again when a check passes after an outside failure, and not after a new head", async () => {
    const taskQueue = `pr-${randomUUID()}`;
    const intents: string[] = [];
    const taken: string[] = [];
    const passed = (id: number): PullRequestEvent => ({
      kind: "check_run",
      deliveryId: `github:check-${String(id)}`,
      action: "completed",
      checkRunId: id,
      name: "preview",
      status: "completed",
      conclusion: "success",
      headSha: "head-1",
      appSlug: "github-actions",
      detailsUrl: null,
    });
    const worker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue,
      workflowsPath: new URL("../../src/workflows/pr.workflow.ts", import.meta.url).pathname,
      activities: workerActivities(intents, taken),
    });
    await worker.runUntil(async () => {
      const handle = await environment.client.workflow.start(pullRequestWorkflow, {
        taskQueue,
        workflowId: `pr:tenant-1:acme/api#${randomUUID()}`,
        args: [{ tenantId: "tenant-1", pullRequestId: "pr-outside", pending: [passed(1)], shown: { resting: { kind: "waiting" }, hold: null, outsideFailure: true } }],
      });
      await waitFor(() => intents.length === 1, "the state after the passed check");
      await handle.signal(pullRequestEventSignal, { kind: "synchronized", deliveryId: "github:push-1", beforeSha: "head-1", headSha: "head-2", senderLogin: "dana" });
      await waitFor(() => taken.length === 2, "the push");
      await handle.signal(pullRequestEventSignal, passed(2));
      await waitFor(() => taken.length === 3, "the check of the new head");
      await waitForIdle(handle);
      await handle.terminate("test done");
    });
    expect(intents).toEqual(["waiting", "new_head"]);
  });
});

/**
 * docs/specs/pr-comments.md, DI-21.462. A human push to the branch during a PR follow-up run, before the
 * run pushed, stops the run as "the branch moved". One new run takes the new head and the decisions of
 * the stopped run after settle, and only that run answers the decisions.
 */
describe("pullRequestWorkflow human push", () => {
  it("stops the run as the branch moved, and starts one run on the new head with the open decisions", async () => {
    const taskQueue = `pr-${randomUUID()}`;
    let headSha = "head-1";
    const planned: Array<{ headSha: string; decisions: string[] }> = [];
    const pushChecks: string[] = [];
    const answered: string[] = [];
    const runIds: string[] = [];
    const mention: PullRequestEvent = {
      kind: "comment",
      deliveryId: "github:comment-9",
      commentId: 90,
      authorLogin: "dana",
      authorType: "User",
      body: "@factoreetemp rename the prop",
      mentions: true,
      url: null,
    };
    const worker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue,
      workflowsPath: new URL("./support/pr-with-stoppable-run.workflows.ts", import.meta.url).pathname,
      activities: {
        takePullRequestEvent: async (input: { event: PullRequestEvent }) => {
          if (input.event.kind === "synchronized") headSha = input.event.headSha;
          return { isNew: true, state: "open", headSha, mergedAt: null };
        },
        writeStateCheck: async () => ({ written: false }),
        steerAutoMerge: async () => ({ state: "off" }),
        readPullRequestMergeability: async () => ({ mergeability: "clean" }),
        planProofPackAmendment: async () => ({ amend: null }),
        acknowledgeHumanDecision: async () => ({ accepted: true }),
        readReviewSettle: async () => ({ pending: false }),
        isDrainModeOn: async () => false,
        isFactoreePush: async (input: { headSha: string }) => {
          pushChecks.push(input.headSha);
          return { factoree: false };
        },
        planSettledFollowUp: async (input: { decisions: PullRequestEvent[] }) => {
          planned.push({ headSha, decisions: input.decisions.map((event) => event.deliveryId) });
          const workflowId = `pr-follow-up-${randomUUID()}`;
          runIds.push(workflowId);
          const decisions = [{ key: "issue-comment-90", source: "github", author: "dana", body: "@factoreetemp rename the prop", path: null, line: null, commentId: null, url: null }];
          return { kind: "start", workflowId, input: { prFollowUp: { headSha, decisions } } };
        },
        answerDecisionOutcomes: async (input: { workflowId: string }) => {
          answered.push(input.workflowId);
          return { answered: 1 };
        },
      },
    });
    await worker.runUntil(async () => {
      const handle = await environment.client.workflow.signalWithStart(pullRequestWorkflow, {
        taskQueue,
        workflowId: `pr:tenant-1:acme/api#${randomUUID()}`,
        args: [{ tenantId: "tenant-1", pullRequestId: "pr-push" }],
        signal: pullRequestEventSignal,
        signalArgs: [mention],
      });
      await environment.sleep("3 minutes");
      await waitFor(async () => (await handle.query(pullRequestStateQuery)).followUp !== null, "the first run");
      await handle.signal(pullRequestEventSignal, synchronize);
      await environment.sleep("3 minutes");
      await waitFor(() => runIds.length === 2, "the run on the new head", 60_000, () => ({ planned, pushChecks }));
      await waitFor(() => answered.length === 1, "the outcomes of the second run");
      await waitForIdle(handle);
      await handle.terminate("test done");
    });
    expect(pushChecks).toEqual(["head-2"]);
    expect(await completedResult(runIds[0] ?? "")).toMatchObject({ status: "CANCELLED", stoppedFor: "the branch moved" });
    expect(planned).toEqual([
      { headSha: "head-1", decisions: ["github:comment-9"] },
      { headSha: "head-2", decisions: ["github:comment-9"] },
    ]);
    expect(answered).toEqual([runIds[1]]);
  });
});
