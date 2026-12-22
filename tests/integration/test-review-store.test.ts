import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { TEST_REVIEW_INTERVAL_MS, testReviewSandboxRunId } from "~/domain/test-review/test-review.js";
import type { SlotLimits } from "~/domain/runs/sandbox-slots.js";
import type { FactoreePrismaClient } from "~/persistence/prisma/client.js";
import { PrismaRecoveryRunStore } from "~/persistence/prisma/recovery-run.prisma.js";
import { PrismaRetroStore } from "~/persistence/prisma/retro.prisma.js";
import { PrismaSandboxLeaseStore } from "~/persistence/prisma/sandbox-lease.prisma.js";
import { PrismaTestReviewStore, slowRepositoriesOf } from "~/persistence/prisma/test-review.prisma.js";
import { seedTenantProjectAndRun, withDatabase } from "./support/database.js";

const REPOSITORY = "acme/shop";
const live = (maxLive: number): SlotLimits => ({ maxLive, memoryBudgetMb: null, memoryMb: 4096, fallbackMemoryMb: 4096 });

const openReview = async (prisma: FactoreePrismaClient, ids: { tenantId: string; productId: string }, repositoryFullName = REPOSITORY): Promise<string> => {
  const store = new PrismaTestReviewStore(prisma);
  const answer = await store.start({ ...ids, repositoryFullName, trigger: "manual", retroId: null, startedBy: "an admin", now: new Date() });
  if (answer.kind !== "started") throw new Error(answer.kind);
  await store.update(answer.review.id, { deadlineAt: new Date(Date.now() + 60_000) });
  return answer.review.id;
};

/** Stores a proposal that stands, with the Linear issue that an admin created from its finding. */
const createdIssue = async (prisma: FactoreePrismaClient, ids: { tenantId: string; productId: string }, kind: "speed_up" | "removal", issueId: string): Promise<void> => {
  const store = new PrismaTestReviewStore(prisma);
  const reviewId = await openReview(prisma, ids, `acme/${issueId}`);
  await store.addProposals(reviewId, [{ kind, title: issueId, reason: "r", patch: "diff", commands: null, dropReason: null }]);
  const [proposal] = await store.proposals(reviewId);
  await store.stand((await store.find(reviewId))!, proposal!.id, { title: issueId, description: "d" });
  const finding = (await store.proposals(reviewId))[0]!.finding!;
  await new PrismaRetroStore(prisma).markCreated(ids.tenantId, finding.id, { id: issueId, identifier: "FAC-1", url: "https://linear.invalid/FAC-1" }, "an admin");
};

/** docs/specs/test-review.md, against PostgreSQL. */
describe("the test review store", () => {
  it("starts one review at a time, and one from a retro in 30 days", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId } = await seedTenantProjectAndRun(prisma);
      const store = new PrismaTestReviewStore(prisma);
      const now = new Date("2026-12-01T09:00:00Z");
      const input = { tenantId, productId, repositoryFullName: REPOSITORY, startedBy: null };
      const [first, second] = await Promise.all([
        store.start({ ...input, trigger: "retro", retroId: null, now }),
        store.start({ ...input, trigger: "manual", retroId: null, now }),
      ]);
      expect([first.kind, second.kind].sort()).toEqual(["running", "started"]);
      const open = first.kind === "started" ? first : second;
      if (open.kind !== "started") throw new Error("no review started");
      // A review whose workflow never started holds back no retro.
      await store.finish(open.review.id, "failed", "The review did not start.", () => "");
      const next = await store.start({ ...input, trigger: "retro", retroId: null, now });
      if (next.kind !== "started") throw new Error(next.kind);
      await store.update(next.review.id, { deadlineAt: now });
      await store.finish(next.review.id, "succeeded", null, () => "");

      const inside = new Date(now.getTime() + TEST_REVIEW_INTERVAL_MS - 1_000);
      expect((await store.start({ ...input, trigger: "retro", retroId: null, now: inside })).kind).toBe("recent");
      expect((await store.start({ ...input, trigger: "retro", retroId: null, now: new Date(inside.getTime() + 2_000) })).kind).toBe("started");
    });
  });

  it("finds a repository whose `test` command has a median over 5 minutes across 5 runs", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId } = await seedTenantProjectAndRun(prisma);
      const repository = await prisma.repository.create({ data: { tenantId, productId, fullName: REPOSITORY, githubInstallationId: "1", configSha: "c".repeat(40) } });
      const completedAt = new Date("2026-12-01T09:00:00Z");
      const addRun = async (minutes: number, source: string): Promise<void> => {
        const id = randomUUID();
        const run = await prisma.run.create({ data: { tenantId, productId, linearAgentSessionId: id, temporalWorkflowId: id, status: "FAILED", autonomyLevel: "L2", completedAt } });
        await prisma.runTarget.create({ data: { tenantId, runId: run.id, repositoryId: repository.id, selectionReason: "the only one", baseSha: "a".repeat(40) } });
        await prisma.evidence.create({ data: { tenantId, runId: run.id, kind: "deterministic_check", source, sha256: "0".repeat(64), idempotencyKey: id, metadata: { name: "test", attempt: 1, durationMs: minutes * 60_000, passed: true } } });
      };
      const store = new PrismaTestReviewStore(prisma);
      const slow = async () => slowRepositoriesOf(await store.testCommandTimes(productId, new Date("2026-11-20T09:00:00Z")));
      for (const minutes of [8, 8, 2, 8]) await addRun(minutes, "verify:test");
      expect(await slow()).toEqual([]);
      // A run of a change set names the command with its repository.
      await addRun(2, `verify:${REPOSITORY}: test`);
      expect(await slow()).toEqual([REPOSITORY]);
      const [exported] = await new PrismaRetroStore(prisma).exportRuns(tenantId, productId, new Date("2026-11-20T09:00:00Z"), new Date("2026-12-02T09:00:00Z"), 200);
      expect(exported?.verifyCommands).toEqual([expect.objectContaining({ name: "test", passed: true })]);
    });
  });

  it("makes one finding of kind test from a proposal that stands", async () => {
    await withDatabase(async (prisma) => {
      const ids = await seedTenantProjectAndRun(prisma);
      const store = new PrismaTestReviewStore(prisma);
      const reviewId = await openReview(prisma, ids);
      await store.addProposals(reviewId, [
        { kind: "speed_up", title: "Run in parallel", reason: "r", patch: "diff", commands: null, dropReason: null },
        { kind: "speed_up", title: "Unfinished", reason: "r", patch: "diff", commands: null, dropReason: null },
      ]);
      const [proposal] = await store.proposals(reviewId);
      const review = (await store.find(reviewId))!;
      await store.stand(review, proposal!.id, { title: "Run in parallel", description: "numbers" });
      await store.stand(review, proposal!.id, { title: "Run in parallel", description: "numbers" });
      await store.finish(reviewId, "succeeded", null, () => "The review ended first.");

      const [stands, unfinished] = await store.proposals(reviewId);
      expect(unfinished).toMatchObject({ status: "not_checked", dropReason: "The review ended first." });
      expect(await prisma.retroFinding.count()).toBe(1);
      expect(await new PrismaRetroStore(prisma).finding(ids.tenantId, stands!.finding!.id)).toMatchObject({ kind: "test", retroId: null, testReviewId: reviewId, patch: "diff", status: "proposed" });
    });
  });
});

// DI-21.568. The original tests run marks the edited test files of such a run, so a person merges it.
describe("the run of a removal issue", () => {
  it("is known by its work item, also in a follow-up run and a recovery run, and a speed-up, an ordinary issue and another tenant are not", async () => {
    await withDatabase(async (prisma) => {
      const ids = await seedTenantProjectAndRun(prisma);
      const store = new PrismaTestReviewStore(prisma);
      await createdIssue(prisma, ids, "removal", "issue-removal");
      await createdIssue(prisma, ids, "speed_up", "issue-speed-up");
      const runOf = async (linearIssueId: string | null, owner = ids, followUpOfRunId: string | null = null): Promise<string> => {
        const id = randomUUID();
        return (await prisma.run.create({ data: { tenantId: owner.tenantId, productId: owner.productId, linearIssueId, linearAgentSessionId: id, temporalWorkflowId: id, status: "REVIEWING", autonomyLevel: "L4", followUpOfRunId } })).id;
      };
      const first = await runOf("issue-removal");
      expect(await store.isTestRemoval(ids.tenantId, first)).toBe(true);
      expect(await store.isTestRemoval(ids.tenantId, await runOf("issue-removal", ids, first))).toBe(true);
      // docs/specs/unattended-runs.md. The recovery run of a failed removal run makes the same removal.
      await prisma.run.update({ where: { id: first }, data: { status: "FAILED" } });
      const plan = await new PrismaRecoveryRunStore(prisma).plan({ tenantId: ids.tenantId, failedRunId: first, startInput: { autonomyLevel: "L4" } as never, workflowId: randomUUID(), dueAt: new Date() });
      if (plan.kind !== "planned") throw new Error(plan.reason);
      expect(await store.isTestRemoval(ids.tenantId, plan.runId)).toBe(true);
      for (const issue of ["issue-speed-up", "issue-ordinary", null]) expect(await store.isTestRemoval(ids.tenantId, await runOf(issue))).toBe(false);
      const other = await seedTenantProjectAndRun(prisma);
      expect(await store.isTestRemoval(other.tenantId, await runOf("issue-removal", other))).toBe(false);
      await expect(store.isTestRemoval(other.tenantId, first)).rejects.toThrow();
    });
  });
});

// docs/specs/test-review.md. "A test review never holds a sandbox slot that a waiting run needs to start."
describe("the sandbox slots of a test review", () => {
  it("gives no slot while a run waits, and gives its newest sandbox to a run that needs the room", async () => {
    await withDatabase(async (prisma) => {
      const ids = await seedTenantProjectAndRun(prisma);
      const leases = new PrismaSandboxLeaseStore(prisma);
      const reviewId = await openReview(prisma, ids);
      // docs/specs/unattended-runs.md. A recovery run that is due waits for no slot until it starts.
      await prisma.run.update({ where: { id: ids.runId }, data: { status: "WAITING_FOR_RECOVERY", recoveryDueAt: new Date(0) } });
      for (const part of ["one", "two"]) {
        const lease = await leases.reserve({ adapter: "kiln", runId: testReviewSandboxRunId(reviewId, part), ...live(3) });
        if (lease.kind !== "granted") throw new Error(lease.kind);
        await leases.bind(lease.leaseId, `sprite-${part}`);
      }

      await prisma.run.update({ where: { id: ids.runId }, data: { status: "PREPARING" } });
      expect(await leases.reserve({ adapter: "kiln", runId: testReviewSandboxRunId(reviewId, "three"), ...live(3) })).toMatchObject({ kind: "full" });

      // The run holds 3 slots. A provider that can never fit it takes nothing from the review.
      expect(await leases.hold({ adapter: "kiln", runId: ids.runId, count: 3, ...live(2) })).toMatchObject({ kind: "full" });
      const answer = await leases.hold({ adapter: "kiln", runId: ids.runId, count: 3, ...live(3) });
      expect(answer).toMatchObject({ kind: "evict", victim: { sandboxId: "sprite-two" } });
      const reviews = new PrismaTestReviewStore(prisma);
      // The activity that prepares the sandbox reads the count, because its lease goes with the sandbox.
      expect(await reviews.evictionsOf(reviewId)).toBe(1);
      expect(await reviews.holdsSandbox("kiln", "sprite-two")).toBe(false);
      expect(await reviews.holdsSandbox("kiln", "sprite-one")).toBe(true);
    });
  });

  it("deletes no kept sandbox of a run for a review", async () => {
    await withDatabase(async (prisma) => {
      const ids = await seedTenantProjectAndRun(prisma);
      const leases = new PrismaSandboxLeaseStore(prisma);
      const reviewId = await openReview(prisma, ids);
      const kept = await leases.reserve({ adapter: "kiln", runId: ids.runId, ...live(1) });
      if (kept.kind !== "granted") throw new Error(kept.kind);
      await leases.bind(kept.leaseId, "sprite-run");
      await prisma.run.update({ where: { id: ids.runId }, data: { status: "FAILED", spriteId: "sprite-run", spriteAdapter: "kiln" } });
      expect(await leases.reserve({ adapter: "kiln", runId: testReviewSandboxRunId(reviewId, "one"), ...live(1) })).toMatchObject({ kind: "full" });
      // A run still takes the room of a kept sandbox.
      expect(await leases.reserve({ adapter: "kiln", runId: "another-run", ...live(1) })).toMatchObject({ kind: "evict", victim: { sandboxId: "sprite-run" } });
    });
  });

  it("hands the sandbox of an ended review to the reaper", async () => {
    await withDatabase(async (prisma) => {
      const ids = await seedTenantProjectAndRun(prisma);
      const leases = new PrismaSandboxLeaseStore(prisma);
      const reviewId = await openReview(prisma, ids);
      const lease = await leases.reserve({ adapter: "e2b", runId: testReviewSandboxRunId(reviewId, "one"), ...live(3) });
      if (lease.kind !== "granted") throw new Error(lease.kind);
      await leases.bind(lease.leaseId, "sandbox-1");
      expect(await leases.failedDestroys(10)).toEqual([]);
      await new PrismaTestReviewStore(prisma).finish(reviewId, "failed", "stopped", () => "");
      expect(await leases.failedDestroys(10)).toEqual([{ adapter: "e2b", sandboxId: "sandbox-1" }]);
    });
  });
});
