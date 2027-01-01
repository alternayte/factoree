import { Prisma } from "@prisma/client";
import { TERMINAL_RUN_STATUSES } from "~/domain/runs/run-status.js";
import {
  SLOW_TEST_COMMAND_MS,
  SLOW_TEST_MIN_RUNS,
  TEST_COMMAND,
  TEST_REVIEW_DURATION_MS,
  TEST_REVIEW_INTERVAL_MS,
  testReviewSandboxPrefix,
  type NewTestProposal,
  type ProposalEvidence,
  type RemovalCommands,
  type TestCommandTimes,
  type TestFinding,
  type TestProposalKind,
  type TestProposalStatus,
  type TestReviewMeasurement,
  type TestReviewProposal,
  type TestReviewRecord,
  type TestReviewStatus,
  type TestReviewTrigger,
} from "~/domain/test-review/test-review.js";
import { medianOf } from "~/domain/test-review/measurement.js";
import type { TestRemovalLookup } from "~/domain/validation/original-tests.js";
import type { FactoreePrismaClient } from "./client.js";
import { isNoBackgroundRun } from "./background-run.js";

const withProduct = { product: { select: { name: true } } } as const;
const withFinding = { finding: { select: { id: true, status: true, linearIssueIdentifier: true, linearIssueUrl: true, decidedBy: true, decidedAt: true } } } as const;
type ReviewRow = Prisma.TestReviewGetPayload<{ include: typeof withProduct }>;
type ProposalRow = Prisma.TestReviewProposalGetPayload<{ include: typeof withFinding }>;

const toReview = (row: ReviewRow): TestReviewRecord => ({
  id: row.id,
  tenantId: row.tenantId,
  productId: row.productId,
  productName: row.product.name,
  repositoryFullName: row.repositoryFullName,
  retroId: row.retroId,
  trigger: row.trigger === "retro" ? "retro" : "manual",
  startedBy: row.startedBy,
  status: row.status as TestReviewStatus,
  reason: row.reason,
  baseSha: row.baseSha,
  sandboxProviderId: row.sandboxProviderId,
  promptVersion: row.promptVersion,
  runner: row.runner,
  model: row.model,
  effort: row.effort,
  costUsd: row.costUsd,
  measurement: row.measurement as unknown as TestReviewMeasurement | null,
  startedAt: row.startedAt,
  deadlineAt: row.deadlineAt,
  endedAt: row.endedAt,
});

const toProposal = (row: ProposalRow): TestReviewProposal => ({
  id: row.id,
  reviewId: row.reviewId,
  ordinal: row.ordinal,
  kind: row.kind as TestProposalKind,
  title: row.title,
  reason: row.reason,
  patch: row.patch,
  commands: row.commands as unknown as RemovalCommands | null,
  status: row.status as TestProposalStatus,
  dropReason: row.dropReason,
  evidence: row.evidence as unknown as ProposalEvidence,
  finding: row.finding === null ? null : { ...row.finding, status: row.finding.status as TestFinding["status"] },
});

const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

/** After this a review whose workflow is gone no longer holds its repository. The grace covers its last writes. */
const STALE_REVIEW_MS = TEST_REVIEW_DURATION_MS + 30 * 60_000;

export interface StartTestReviewInput {
  tenantId: string;
  productId: string;
  repositoryFullName: string;
  trigger: TestReviewTrigger;
  retroId: string | null;
  startedBy: string | null;
  now: Date;
}

/** docs/specs/test-review.md. The test reviews, their proposals and the findings of the ones that stand. */
export class PrismaTestReviewStore implements TestRemovalLookup {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  /**
   * Opens a review. One runs at a time per repository, and a retro starts one only when no review of
   * the repository started in the last 30 days. A retry of the same retro reads the review it opened.
   */
  async start(input: StartTestReviewInput): Promise<{ kind: "started"; review: TestReviewRecord } | { kind: "running"; reviewId: string } | { kind: "recent" }> {
    return this.prisma.$transaction(async (tx) => {
      const lockKey = `factoree:test-review:${input.tenantId}:${input.repositoryFullName}`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))::text AS "locked"`;
      const where = { tenantId: input.tenantId, repositoryFullName: input.repositoryFullName };
      await tx.testReview.updateMany({
        where: { ...where, status: "running", startedAt: { lt: new Date(input.now.getTime() - STALE_REVIEW_MS) } },
        data: { status: "failed", reason: "The review stopped without an end. Look at its workflow in Temporal.", endedAt: input.now },
      });
      const running = await tx.testReview.findFirst({ where: { ...where, status: "running" }, include: withProduct });
      if (running !== null) {
        return input.retroId !== null && running.retroId === input.retroId ? { kind: "started" as const, review: toReview(running) } : { kind: "running" as const, reviewId: running.id };
      }
      if (input.trigger === "retro") {
        // A failed review with no deadline never started: its workflow pinned no commit.
        const recent = await tx.testReview.count({
          where: { ...where, startedAt: { gt: new Date(input.now.getTime() - TEST_REVIEW_INTERVAL_MS) }, NOT: { status: "failed", deadlineAt: null } },
        });
        if (recent > 0) return { kind: "recent" as const };
      }
      const row = await tx.testReview.create({
        data: { ...where, productId: input.productId, trigger: input.trigger, retroId: input.retroId, startedBy: input.startedBy, status: "running", startedAt: input.now },
        include: withProduct,
      });
      return { kind: "started" as const, review: toReview(row) };
    });
  }

  async find(reviewId: string): Promise<TestReviewRecord | null> {
    const row = await this.prisma.testReview.findUnique({ where: { id: reviewId }, include: withProduct });
    return row === null ? null : toReview(row);
  }

  /** The facts a running review learns. A review that ended keeps its record. */
  async update(
    reviewId: string,
    data: Partial<Pick<TestReviewRecord, "baseSha" | "sandboxProviderId" | "promptVersion" | "runner" | "model" | "effort" | "deadlineAt">> & { measurement?: TestReviewMeasurement },
  ): Promise<void> {
    const { measurement, ...fields } = data;
    await this.prisma.testReview.updateMany({
      where: { id: reviewId, status: "running" },
      data: { ...fields, ...(measurement === undefined ? {} : { measurement: json(measurement) }) },
    });
  }

  /** Adds the cost of one session. A review that ended meanwhile still spent it. */
  async addCost(reviewId: string, costUsd: number): Promise<void> {
    await this.prisma.$executeRaw`UPDATE "test_review" SET "cost_usd" = COALESCE("cost_usd", 0) + ${costUsd} WHERE "id" = ${reviewId}`;
  }

  /** Stores the proposals of the agent once. A retry of the session finds them and changes nothing. */
  async addProposals(reviewId: string, proposals: readonly NewTestProposal[]): Promise<void> {
    const { tenantId } = await this.prisma.testReview.findUniqueOrThrow({ where: { id: reviewId }, select: { tenantId: true } });
    await this.prisma.testReviewProposal.createMany({
      data: proposals.map((proposal, ordinal) => ({
        tenantId,
        reviewId,
        ordinal,
        kind: proposal.kind,
        title: proposal.title,
        reason: proposal.reason,
        patch: proposal.patch,
        commands: proposal.commands === null ? Prisma.DbNull : json(proposal.commands),
        status: proposal.dropReason === null ? "pending" : "dropped",
        dropReason: proposal.dropReason,
      })),
      skipDuplicates: true,
    });
  }

  async proposals(reviewId: string): Promise<TestReviewProposal[]> {
    const rows = await this.prisma.testReviewProposal.findMany({ where: { reviewId }, include: withFinding, orderBy: { ordinal: "asc" } });
    return rows.map(toProposal);
  }

  async proposal(proposalId: string): Promise<TestReviewProposal | null> {
    const row = await this.prisma.testReviewProposal.findUnique({ where: { id: proposalId }, include: withFinding });
    return row === null ? null : toProposal(row);
  }

  async saveEvidence(proposalId: string, evidence: ProposalEvidence): Promise<void> {
    await this.prisma.testReviewProposal.updateMany({ where: { id: proposalId, status: "pending", review: { status: "running" } }, data: { evidence: json(evidence) } });
  }

  /** `not_checked` is for a fault of the check itself, which says nothing about the proposal. */
  async drop(proposalId: string, reason: string, status: "dropped" | "not_checked" = "dropped"): Promise<void> {
    await this.prisma.testReviewProposal.updateMany({ where: { id: proposalId, status: "pending" }, data: { status, dropReason: reason } });
  }

  /** The proposal stands, and one retro finding of kind `test` holds its numbers. */
  async stand(review: TestReviewRecord, proposalId: string, finding: { title: string; description: string }): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.testReviewProposal.updateMany({ where: { id: proposalId, status: "pending", review: { status: "running" } }, data: { status: "stands" } });
      if (updated.count === 0) return;
      await tx.retroFinding.create({
        data: {
          tenantId: review.tenantId,
          productId: review.productId,
          retroId: null,
          testReviewProposalId: proposalId,
          kind: "test",
          title: finding.title,
          description: finding.description,
          runIds: [],
          signalResultIds: [],
          webResultIds: [],
          repositories: [review.repositoryFullName],
          status: "proposed",
        },
      });
    });
  }

  /** Ends a review once. `unchecked` is the reason of each proposal that Factoree did not finish. */
  async finish(reviewId: string, status: Exclude<TestReviewStatus, "running">, reason: string | null, unchecked: (proposal: TestReviewProposal) => string): Promise<void> {
    const pending = (await this.proposals(reviewId)).filter((proposal) => proposal.status === "pending");
    await this.prisma.$transaction(async (tx) => {
      for (const proposal of pending) {
        await tx.testReviewProposal.updateMany({ where: { id: proposal.id, status: "pending" }, data: { status: "not_checked", dropReason: unchecked(proposal) } });
      }
      await tx.testReview.updateMany({ where: { id: reviewId, status: "running" }, data: { status, reason, endedAt: new Date() } });
    });
  }

  /** One page of the tenant's reviews, newest first, with the count of proposals per status. */
  async list(tenantId: string, limit: number, cursor?: string): Promise<{ items: Array<TestReviewRecord & { proposalCounts: Record<string, number> }>; nextCursor: string | null }> {
    if (cursor !== undefined && (await this.prisma.testReview.count({ where: { id: cursor, tenantId } })) === 0) return { items: [], nextCursor: null };
    const rows = await this.prisma.testReview.findMany({
      where: { tenantId },
      include: { ...withProduct, proposals: { select: { status: true } } },
      omit: { measurement: true },
      orderBy: [{ startedAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      ...(cursor === undefined ? {} : { cursor: { id: cursor }, skip: 1 }),
    });
    const items = rows.slice(0, limit).map((row) => {
      const proposalCounts: Record<string, number> = {};
      for (const { status } of row.proposals) proposalCounts[status] = (proposalCounts[status] ?? 0) + 1;
      return { ...toReview({ ...row, measurement: null }), proposalCounts };
    });
    return { items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
  }

  async detail(tenantId: string, reviewId: string): Promise<{ review: TestReviewRecord; proposals: TestReviewProposal[] } | null> {
    const review = await this.find(reviewId);
    return review === null || review.tenantId !== tenantId ? null : { review, proposals: await this.proposals(reviewId) };
  }

  /** The newest review of each repository of a product, by repository name. */
  async latestByRepository(productId: string): Promise<Map<string, { id: string; status: TestReviewStatus; startedAt: Date }>> {
    const rows = await this.prisma.testReview.findMany({
      where: { productId },
      distinct: ["repositoryFullName"],
      orderBy: [{ repositoryFullName: "asc" }, { startedAt: "desc" }],
      select: { id: true, status: true, startedAt: true, repositoryFullName: true },
    });
    return new Map(rows.map((row) => [row.repositoryFullName, { id: row.id, status: row.status as TestReviewStatus, startedAt: row.startedAt }]));
  }

  /**
   * The times of the verify command `test` of each repository of a product over the ended runs since
   * `since`: the last pass of each run. A run of a change set names the command `<owner/repo>: test`.
   */
  async testCommandTimes(productId: string, since: Date): Promise<TestCommandTimes[]> {
    const suffix = `: ${TEST_COMMAND}`;
    const rows = await this.prisma.$queryRaw<Array<{ repository: string; duration: number }>>`
      SELECT DISTINCT ON (r."id", repo."fullName") repo."fullName" AS "repository", (e."metadata" ->> 'durationMs')::float8 AS "duration"
      FROM "Run" r
      JOIN "RunTarget" t ON t."runId" = r."id"
      JOIN "Repository" repo ON repo."id" = t."repositoryId"
      JOIN "Evidence" e ON e."runId" = r."id" AND e."kind" = 'deterministic_check'
        AND e."source" IN ('verify:' || ${TEST_COMMAND}, 'verify:' || repo."fullName" || ${suffix})
      WHERE r."productId" = ${productId} AND ${isNoBackgroundRun("r")} AND r."completedAt" > ${since} AND r."status" IN (${Prisma.join([...TERMINAL_RUN_STATUSES])})
        AND (e."metadata" ->> 'passed') = 'true' AND (e."metadata" ->> 'durationMs') IS NOT NULL
      ORDER BY r."id", repo."fullName", e."createdAt" DESC`;
    const byRepository = new Map<string, number[]>();
    for (const row of rows) byRepository.set(row.repository, [...(byRepository.get(row.repository) ?? []), row.duration]);
    return [...byRepository.entries()].map(([repositoryFullName, durationsMs]) => ({ repositoryFullName, durationsMs })).sort((a, b) => (a.repositoryFullName < b.repositoryFullName ? -1 : 1));
  }

  /** The sandboxes of one review, or of one part of its work, that a create returned. */
  async sandboxesOf(prefix: string): Promise<Array<{ adapter: string; sandboxId: string }>> {
    const rows = await this.prisma.sandboxLease.findMany({ where: { runId: { startsWith: prefix }, sandboxId: { not: null } }, select: { adapter: true, sandboxId: true } });
    return rows.flatMap((row) => (row.sandboxId === null ? [] : [{ adapter: row.adapter, sandboxId: row.sandboxId }]));
  }

  allSandboxesOf(reviewId: string): Promise<Array<{ adapter: string; sandboxId: string }>> {
    return this.sandboxesOf(testReviewSandboxPrefix(reviewId));
  }

  /** How many sandboxes of the review a run took so far. */
  async evictionsOf(reviewId: string): Promise<number> {
    return (await this.prisma.testReview.findUniqueOrThrow({ where: { id: reviewId }, select: { evictions: true } })).evictions;
  }

  /**
   * DI-21.568. It reads the stored finding, never the text or a label of the issue, which a person can
   * edit. Each follow-up run and bring-current run has the work item of the run it follows.
   */
  async isTestRemoval(tenantId: string, runId: string): Promise<boolean> {
    const { linearIssueId } = await this.prisma.run.findFirstOrThrow({ where: { id: runId, tenantId }, select: { linearIssueId: true } });
    if (linearIssueId === null) return false;
    return (await this.prisma.retroFinding.count({ where: { tenantId, linearIssueId, kind: "test", testReviewProposal: { kind: "removal" } } })) > 0;
  }

  /** False once another sandbox took the slot of this one, so a failed command there proves nothing. */
  async holdsSandbox(adapter: string, sandboxId: string): Promise<boolean> {
    return (await this.prisma.sandboxLease.count({ where: { adapter, sandboxId, evictingSince: null } })) > 0;
  }
}

/** docs/specs/test-review.md. The repositories whose median `test` time is over the limit, across enough runs. */
export const slowRepositoriesOf = (times: readonly TestCommandTimes[]): string[] =>
  times.filter((entry) => entry.durationsMs.length >= SLOW_TEST_MIN_RUNS && medianOf(entry.durationsMs) > SLOW_TEST_COMMAND_MS).map((entry) => entry.repositoryFullName);
