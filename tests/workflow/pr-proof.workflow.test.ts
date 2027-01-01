import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { ApplicationFailure } from "@temporalio/common";
import type { ProofBrief, ProofFacts, ProofRequest } from "~/activities/pr-proof.activities.js";
import type { PrProofEvent } from "~/domain/pr-proof/pr-proof.js";
import { PR_PROOF_QUIET_MS } from "~/domain/pr-proof/pr-proof.js";
import { prProofEventSignal, prProofWorkflow } from "~/workflows/pr-proof.workflow.js";
import { createWorkflowHarness, waitFor } from "./support/harness.js";

let environment: TestWorkflowEnvironment;

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createTimeSkipping();
});

afterAll(async () => {
  await environment.teardown();
});

const MERGE_BASE = "a".repeat(40);
const HEAD = "d".repeat(40);

/** The activities of a proof over the fakes of the run harness, and what each call received. */
const setup = (frozen: ProofBrief["frozen"] = null) => {
  const harness = createWorkflowHarness(() => environment);
  const calls: string[] = [];
  const facts: Array<ProofFacts | null> = [];
  const prepared: Array<{ primary: { ref: string }; pullRequestHead: string; workItemImages?: unknown[] }> = [];
  const adopted: string[] = [];
  const activities = {
    ...harness.activities,
    claimRunSlot: () => Promise.reject(new Error("a proof takes no run slot")),
    implement: () => Promise.reject(new Error("a proof has no implementer")),
    proposeRefinement: async (input: Parameters<typeof harness.activities.proposeRefinement>[0]) => ({
      ...(await harness.activities.proposeRefinement(input)),
      accepted: [{ id: "AC-R1", statement: "The page shows the total.", source: "issue" }],
    }),
    admitPrProof: ({ login }: { login: string }) => Promise.resolve(login === "writer"),
    planPrProof: (request: ProofRequest): Promise<object> => {
      calls.push(`plan ${request.trigger}`);
      return Promise.resolve({ kind: "start", proofId: `proof-${String(calls.length)}` });
    },
    cancelPrProof: ({ reason }: { reason: string }) => Promise.resolve(void calls.push(`cancel ${reason}`)),
    startPrProof: (): Promise<object> => Promise.resolve({ kind: "started" }),
    openPrProof: ({ runId }: { runId: string }): Promise<object> =>
      Promise.resolve({
        input: { ...harness.input(runId), linearIssueId: null, workItem: { ...harness.workItemInput, issueId: null } },
        repository: { id: "repository-1", fullName: "acme/primary", githubInstallationId: "install-1" },
        mergeBaseSha: MERGE_BASE,
        headSha: HEAD,
        frozen,
      }),
    freezePrProof: ({ contractRunId }: { contractRunId: string | null }) => Promise.resolve(void calls.push(`freeze ${contractRunId === null ? "no check" : "checks"}`)),
    adoptValidationContract: ({ fromRunId }: { fromRunId: string }) => {
      adopted.push(fromRunId);
      return harness.activities.adoptValidationContract();
    },
    prepareProofSandbox: (input: (typeof prepared)[number] & { runId: string }): Promise<object> => {
      prepared.push(input);
      return harness.activities.prepareBringCurrentSandbox(input as never);
    },
    finishPrProof: (input: { facts: ProofFacts | null }) => {
      facts.push(input.facts);
      calls.push("finish");
      return Promise.resolve({ again: false });
    },
    failPrProof: ({ reason }: { reason: string }) => Promise.resolve(void calls.push(`fail ${reason}`)),
  };
  return { harness, calls, facts, prepared, adopted, activities };
};

const prove = async (activities: object, first: PrProofEvent, during?: (send: (event: PrProofEvent) => Promise<void>) => Promise<void>): Promise<number> => {
  const taskQueue = `pr-proof-${randomUUID()}`;
  const worker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue,
    workflowsPath: new URL("../../src/workflows/index.ts", import.meta.url).pathname,
    activities,
  });
  return worker.runUntil(async () => {
    const handle = await environment.client.workflow.signalWithStart(prProofWorkflow, {
      taskQueue,
      workflowId: taskQueue,
      args: [{ repositoryId: "repository-1", number: 7 }],
      signal: prProofEventSignal,
      signalArgs: [first],
    });
    await during?.((event) => handle.signal(prProofEventSignal, event));
    await handle.result();
    const { startTime, closeTime } = await handle.describe();
    return (closeTime?.getTime() ?? 0) - startTime.getTime();
  });
};

describe("prProofWorkflow (docs/specs/pr-proof.md)", () => {
  it("proves a head after the quiet time, and a failed check reaches the result with no repair", async () => {
    const { harness, calls, facts, prepared, activities } = setup();
    const took = await prove(
      {
        ...activities,
        userValidate: async (input: Parameters<typeof harness.activities.userValidate>[0]) => ({
          ...(await harness.activities.userValidate(input)),
          passed: false,
          hasFailure: true,
          results: [{ assertionId: "VAL-1", result: "FAIL", reason: "The page shows no total." }],
        }),
      },
      { kind: "automatic", pushed: false },
    );
    expect(took).toBeGreaterThanOrEqual(PR_PROOF_QUIET_MS);
    expect(calls).toEqual(["plan automatic", "freeze checks", "finish"]);
    expect(facts).toEqual([{ results: [{ assertionId: "VAL-1", result: "FAIL", reason: "The page shows no total." }], testFiles: [], weakened: [] }]);
    // The refiner reads the old code, and the check sprite starts from it with the diff to the head.
    expect(harness.refinerCalls).toHaveLength(1);
    expect(harness.refinerCalls[0]).toMatchObject({ proof: true });
    expect(harness.userValidateCalls[0]).toMatchObject({ proof: true });
    expect(prepared).toMatchObject([{ pullRequestHead: HEAD }]);
    expect(harness.postedProgress).toEqual([]);
  });

  it("takes the frozen criteria of an earlier proof and the images of the issue, with no refiner", async () => {
    const { harness, facts, prepared, adopted, activities } = setup({ remarks: { unclear: [], forYourEye: [], unchecked: [], notes: [] }, contractRunId: "pr-proof:earlier" });
    const image = { n: 1, url: "https://example.com/mockup.png", sha256: "0", contentType: "image/png", extension: "png", byteLength: 1, caption: "", origin: "description" };
    await prove(
      { ...activities, readWorkItemContent: async (input: Parameters<typeof harness.activities.readWorkItemContent>[0]) => ({ ...(await harness.activities.readWorkItemContent(input)), images: [image] }) },
      { kind: "asked", login: "writer" },
    );
    expect(adopted).toEqual(["pr-proof:earlier"]);
    expect(harness.refinerCalls).toHaveLength(0);
    expect(prepared).toMatchObject([{ primary: { ref: MERGE_BASE }, pullRequestHead: HEAD, workItemImages: [image] }]);
    expect(facts).toHaveLength(1);
    expect(facts[0]).not.toBeNull();
  });

  it("starts nothing for a user who cannot write", async () => {
    const { calls, activities } = setup();
    await prove(activities, { kind: "asked", login: "reader" });
    expect(calls).toEqual([]);
  });

  it("stops the open proof on a push, and proves the new head after it", async () => {
    const { calls, facts, activities } = setup();
    // GitHub does not take the news of the stop. The proof stops all the same.
    const cancelPrProof = async (input: { reason: string }): Promise<void> => {
      await activities.cancelPrProof(input);
      throw ApplicationFailure.nonRetryable("GitHub answered 502");
    };
    let reached = (): void => undefined;
    const validating = new Promise<void>((resolve) => (reached = resolve));
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let first = true;
    await prove(
      {
        ...activities,
        cancelPrProof,
        prepareProofSandbox: async (input: Parameters<typeof activities.prepareProofSandbox>[0]) => {
          if (first) {
            first = false;
            reached();
            await held;
          }
          return activities.prepareProofSandbox(input);
        },
      },
      { kind: "asked", login: "writer" },
      async (send) => {
        await validating;
        await send({ kind: "automatic", pushed: true });
        await waitFor(() => Promise.resolve(calls.some((call) => call.startsWith("cancel"))), "the cancel of the old proof");
        release();
      },
    );
    expect(calls).toEqual(["plan asked", "freeze checks", "cancel A new push replaced this commit.", "finish", "plan automatic", "freeze checks", "finish"]);
    expect(facts[0]).toBeNull();
    expect(facts[1]).not.toBeNull();
  });
});
