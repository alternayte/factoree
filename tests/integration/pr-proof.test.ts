import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrProofActivities, type PrProofActivityDependencies } from "~/activities/pr-proof.activities.js";
import type { ProofPullRequest, TrackedIssue } from "~/domain/pr-proof/ports.js";
import { PR_PROOF_STARTS, prProofRunId, TAKEN_REASON } from "~/domain/pr-proof/pr-proof.js";
import { PrismaBaseOutcomeStore } from "~/persistence/prisma/base-outcome.prisma.js";
import { createPrismaClient, type FactoreePrismaClient } from "~/persistence/prisma/client.js";
import { PrismaEvidenceStore } from "~/persistence/prisma/evidence.prisma.js";
import { PrismaPrProofStore } from "~/persistence/prisma/pr-proof.prisma.js";
import { PrismaProductRegistry, PrismaRepositoryRegistry } from "~/persistence/prisma/product-registry.prisma.js";
import { PrismaRunRepository } from "~/persistence/prisma/run-repository.prisma.js";
import { PrismaValidationContractStore } from "~/persistence/prisma/validation-contract.prisma.js";
import { PrismaValidationResultStore } from "~/persistence/prisma/validation-result.prisma.js";
import { createLogger } from "~/telemetry/logger.js";
import { Redactor } from "~/telemetry/redaction.js";
import { startDatabase } from "./support/database.js";

// docs/specs/pr-proof.md, against PostgreSQL: which head gets a proof, what one proof writes to GitHub,
// and how it starts again after a run took its sandbox.

const HEAD = "d".repeat(40);
const MERGE_BASE = "a".repeat(40);

let prisma: FactoreePrismaClient;
let stop: () => Promise<void>;
let proofs: PrismaPrProofStore;
let tenantId: string;
let productId: string;
let sequence = 0;

beforeAll(async () => {
  const database = await startDatabase();
  stop = database.stop;
  prisma = createPrismaClient(database.url);
  proofs = new PrismaPrProofStore(prisma);
  tenantId = (await prisma.tenant.create({ data: { linearWorkspaceId: "ws-proof", name: "T" } })).id;
  productId = (await prisma.product.create({ data: { tenantId, slug: "shop", name: "Shop", linearTeamKey: "SHO", linearTeamId: "team-shop" } })).id;
});

afterAll(async () => {
  await prisma.$disconnect();
  await stop();
});

const setup = async (input: { pullRequest?: Partial<ProofPullRequest>; failsCheck?: boolean; budgetSpent?: boolean } = {}) => {
  sequence += 1;
  const repository = await prisma.repository.create({
    data: { tenantId, productId, fullName: `acme/app-${String(sequence)}`, defaultBranch: "main", configSha: "a", githubInstallationId: "1", membership: "accepted", prProofMode: "automatic", prProofFailsCheck: input.failsCheck ?? false },
  });
  const pullRequest: ProofPullRequest = { open: true, draft: false, fork: false, authorLogin: "dana", title: "Show the total", description: "Fixes #12", branch: "feature", headSha: HEAD, baseBranch: "main", url: `https://github.com/${repository.fullName}/pull/7`, ...input.pullRequest };
  const issue: TrackedIssue = { id: null, reference: `${repository.fullName}#12`, url: `https://github.com/${repository.fullName}/issues/12`, title: "Show the total", description: "The cart page shows the total.", author: "writer", editedAt: "2027-01-01T10:00:00Z" };
  const checks: string[] = [];
  const comments: Array<{ id: string | null; body: string }> = [];
  const gitHub = { down: false };
  const logger = createLogger({ level: "error", redactor: new Redactor() });
  const dependencies: PrProofActivityDependencies = {
    proofs,
    github: {
      pullRequest: () => Promise.resolve(pullRequest),
      mergeBase: () => Promise.resolve(MERGE_BASE),
      canWrite: (_slug, login) => Promise.resolve(login === "writer"),
      issue: () => Promise.resolve(issue),
      writeCheck: ({ view }) => {
        if (gitHub.down) return Promise.reject(new Error("GitHub answered 502"));
        checks.push(`${view.conclusion ?? view.status}: ${view.title}`);
        return Promise.resolve({ kind: "written" });
      },
      writeComment: ({ commentId, body }) => {
        comments.push({ id: commentId, body });
        return Promise.resolve(commentId ?? "9001");
      },
    },
    workspaceIssue: () => Promise.resolve(null),
    appSlug: () => Promise.resolve("factoree"),
    products: new PrismaProductRegistry(prisma),
    repositories: new PrismaRepositoryRegistry(prisma),
    repositoryBaseUrl: () => Promise.resolve("https://github.com"),
    pageUrl: () => null,
    discoveryClient: { readConfig: () => Promise.resolve({ content: "version: 1", sha: "c" }) },
    runs: new PrismaRunRepository(prisma),
    validationContracts: new PrismaValidationContractStore(prisma, logger),
    validationResults: new PrismaValidationResultStore(prisma),
    evidence: new PrismaEvidenceStore(prisma),
    baseOutcomes: new PrismaBaseOutcomeStore(prisma),
    leases: { sandboxesOf: () => Promise.resolve([]) } as unknown as PrProofActivityDependencies["leases"],
    sandbox: {} as PrProofActivityDependencies["sandbox"],
    budget: { heldLineOf: () => Promise.resolve(input.budgetSpent === true ? "The budget is spent." : null) },
    secrets: { listNames: () => Promise.resolve(["SHOP_KEY"]), get: () => Promise.resolve("s3cr3t-of-the-shop") } as unknown as PrProofActivityDependencies["secrets"],
    redactor: new Redactor(),
    logger,
  };
  const activities = createPrProofActivities(dependencies);
  const plan = (trigger: "automatic" | "asked" = "automatic", proofId: string = randomUUID()) => activities.planPrProof({ proofId, liveProofId: null, repositoryId: repository.id, number: 7, trigger, askedBy: trigger === "asked" ? "writer" : null });
  const start = async (proofId: string): Promise<string> => {
    const runId = prProofRunId(randomUUID());
    expect(await activities.startPrProof({ proofId, runId })).toEqual({ kind: "started" });
    return runId;
  };
  const planned = async (trigger?: "automatic" | "asked"): Promise<string> => {
    const answer = await plan(trigger);
    if (answer.kind !== "start") throw new Error(`the proof answered ${answer.kind}`);
    return answer.proofId;
  };
  const page = () => proofs.list({ tenantId, productId, repositoryId: repository.id, cursor: null });
  return { repository, pullRequest, issue, gitHub, checks, comments, activities, plan, planned, start, page };
};

describe("PR proofs", () => {
  it("writes a grey check with no run and no comment for an automatic proof with no linked issue", async () => {
    const { plan, checks, comments, page } = await setup({ pullRequest: { description: "See #12" } });
    expect(await plan()).toEqual({ kind: "ended" });
    expect(checks).toEqual(["neutral: No requirements found"]);
    expect(comments).toEqual([]);
    expect((await page()).proofs).toMatchObject([{ status: "finished", conclusion: "neutral", result: "No requirements found", costUsd: 0, issue: null }]);
    expect(await plan()).toEqual({ kind: "skip" });
  });

  it("starts nothing for a reader, a draft or a fork, and answers a comment on a fork", async () => {
    const { activities, repository, pullRequest, plan, comments } = await setup({ pullRequest: { fork: true } });
    expect(await activities.admitPrProof({ repositoryId: repository.id, login: "reader" })).toBe(false);
    expect(await plan()).toEqual({ kind: "skip" });
    expect(await plan("asked")).toEqual({ kind: "ended" });
    expect(comments[0]?.body).toContain("comes from a fork");
    Object.assign(pullRequest, { fork: false, draft: true });
    expect(await plan()).toEqual({ kind: "skip" });
    expect((await plan("asked")).kind).toBe("start");
  });

  it("proves each criterion, keeps one comment, and turns red only with the switch on", async () => {
    const { planned, start, activities, checks, comments, page, pullRequest, issue, plan } = await setup({ failsCheck: true });
    const runId = await start(await planned());
    await prisma.validationContract.create({
      data: {
        tenantId,
        runId,
        version: 1,
        sha256: "v",
        document: "d",
        workItem: "w",
        goal: "g",
        passingPlan: { version: 1, entries: [{ assertionId: "VAL-1", kind: "http", request: { method: "GET", path: "/cart", body: null, expectStatus: 200, expectBodyContains: "Total" } }] },
        assertions: { create: [{ tenantId, assertionKey: "VAL-1", requirement: "AC-1", statement: "The cart page shows the total with s3cr3t-of-the-shop.", method: "http", evidence: [], preconditions: [], onBase: "fails" }] },
      },
    });
    const assertion = await prisma.validationAssertion.findFirstOrThrow({ where: { validationContract: { runId } } });
    await new PrismaBaseOutcomeStore(prisma).save(tenantId, runId, [{ assertionKey: "VAL-1", validationAssertionId: assertion.id, attempt: 1, round: 1, outcome: "fails_on_base", buildNotChecked: false, reason: "No total.", evidence: {} }]);
    await prisma.agentSession.create({ data: { tenantId, runId, role: "validator", attempt: 1, runner: "claude", outcome: "finished", costUsd: 0.5, idempotencyKey: randomUUID() } });
    await activities.freezePrProof({ runId, remarks: { unclear: [], forYourEye: [{ id: "E-1", statement: "The total is easy to read.", route: "/cart" }], unchecked: ["The total is easy to read."], notes: [] }, contractRunId: runId });
    await prisma.run.update({ where: { id: runId }, data: { status: "READY_FOR_HUMAN" } });
    expect(await activities.finishPrProof({ runId, fault: null, facts: { results: [{ assertionId: "VAL-1", result: "FAIL", reason: "No total on the page." }], testFiles: ["tests/s3cr3t-of-the-shop.test.ts"], weakened: [] } })).toEqual({ again: false });
    expect(checks).toEqual(["in_progress: Factoree proves the requirements", "failure: 0 of 2 requirements proven: 1 failed, 1 needs a person"]);
    expect(comments.map((comment) => comment.id)).toEqual([null, "9001"]);
    expect(comments[1]?.body).toContain("Send `GET /cart`");
    expect(comments[1]?.body).not.toContain("s3cr3t-of-the-shop");
    expect((await page()).proofs).toMatchObject([{ status: "finished", conclusion: "failure", costUsd: 0.5 }]);

    // The next head takes the frozen criteria. A changed issue does not.
    expect(await plan()).toEqual({ kind: "skip" });
    Object.assign(pullRequest, { headSha: "e".repeat(40) });
    const second = await start(await planned());
    expect((await activities.openPrProof({ runId: second }))?.frozen).toMatchObject({ contractRunId: runId });
    Object.assign(issue, { description: "The cart page shows the total and the tax." });
    const third = await start(await planned("asked"));
    expect((await activities.openPrProof({ runId: third }))?.frozen).toBeNull();
    expect((await page()).proofs.map((proof) => proof.status)).toEqual(["running", "cancelled", "finished"]);
    // The old start ends after the new one began on the same head, and says nothing any more.
    const before = comments.length;
    expect(await activities.finishPrProof({ runId: second, facts: null, fault: null })).toEqual({ again: false });
    expect(comments).toHaveLength(before);
  });

  // GitHub is written after the row, so the retry of a step finds a row that says the step is done.
  it("starts, stops and ends a proof whose first write to GitHub failed", async () => {
    const { plan, start, activities, repository, gitHub, checks } = await setup();
    const refused = async (step: () => Promise<unknown>): Promise<void> => {
      gitHub.down = true;
      await expect(step()).rejects.toThrow("502");
      gitHub.down = false;
    };
    const proofId = randomUUID();
    await refused(() => plan("automatic", proofId));
    expect(await plan("automatic", proofId)).toEqual({ kind: "start", proofId });
    const cancel = () => activities.cancelPrProof({ repositoryId: repository.id, number: 7, reason: "A new push replaced this commit." });
    await refused(cancel);
    await cancel();
    const again = randomUUID();
    await plan("asked", again);
    const runId = await start(again);
    const finish = () => activities.finishPrProof({ runId, facts: null, fault: "the worker stopped" });
    await refused(finish);
    await finish();
    expect(checks).toEqual(["in_progress: Factoree proves the requirements", "neutral: Stopped", "in_progress: Factoree proves the requirements", "neutral: No result"]);
  });

  it("says that the budget is spent, also after GitHub refused the first write", async () => {
    const { planned, activities, gitHub, checks } = await setup({ budgetSpent: true });
    const proofId = await planned();
    const begin = () => activities.startPrProof({ proofId, runId: prProofRunId(randomUUID()) });
    gitHub.down = true;
    await expect(begin()).rejects.toThrow("502");
    gitHub.down = false;
    expect(await begin()).toEqual({ kind: "end" });
    expect(checks.at(-1)).toBe("neutral: No result");
  });

  it("starts again when a run took the sandbox of the old code after the new code passed", async () => {
    const { planned, start, activities, checks } = await setup();
    const runId = await start(await planned());
    await prisma.run.update({ where: { id: runId }, data: { status: "READY_FOR_HUMAN" } });
    await proofs.markTaken(runId);
    expect(await activities.finishPrProof({ runId, fault: null, facts: { results: [], testFiles: [], weakened: [] } })).toEqual({ again: true });
    expect(checks).toHaveLength(1);
  });

  it("proves a head again when its open proof has no workflow", async () => {
    const { planned, page } = await setup();
    await planned();
    await planned("asked");
    expect((await page()).proofs.map((proof) => proof.status)).toEqual(["waiting", "cancelled"]);
  });

  it("closes the check of an old head that a new proof replaces, or whose stop did not reach GitHub", async () => {
    const { planned, start, activities, repository, pullRequest, gitHub, checks, comments } = await setup();
    await planned();
    Object.assign(pullRequest, { headSha: "e".repeat(40) });
    const runId = await start(await planned());
    expect(checks).toEqual(["in_progress: Factoree proves the requirements", "neutral: Stopped", "in_progress: Factoree proves the requirements"]);
    gitHub.down = true;
    await expect(activities.cancelPrProof({ repositoryId: repository.id, number: 7, reason: "The pull request closed." })).rejects.toThrow("502");
    gitHub.down = false;
    await proofs.markTaken(runId);
    expect(await activities.finishPrProof({ runId, facts: null, fault: null })).toEqual({ again: false });
    expect(checks.at(-1)).toBe("neutral: Stopped");
    expect(comments.at(-1)?.body).toContain("The pull request closed.");
  });

  it("lists nothing for a cursor of another repository", async () => {
    const [one, other] = [await setup(), await setup()];
    await one.planned();
    const cursor = await other.planned();
    expect(await proofs.list({ tenantId, productId, repositoryId: one.repository.id, cursor })).toEqual({ proofs: [], nextCursor: null });
  });

  it("starts again after a run took its sandbox, and gives up after the last start", async () => {
    const { planned, start, activities, page } = await setup();
    const proofId = await planned();
    for (let count = 1; count <= PR_PROOF_STARTS; count += 1) {
      const runId = await start(proofId);
      await proofs.markTaken(runId);
      expect(await proofs.isTaken(runId)).toBe(true);
      expect(await activities.finishPrProof({ runId, facts: null, fault: null })).toEqual({ again: count < PR_PROOF_STARTS });
    }
    expect((await page()).proofs).toMatchObject([{ status: "finished", conclusion: "neutral", result: TAKEN_REASON }]);
  });
});
