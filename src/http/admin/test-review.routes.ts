import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { isMember } from "~/domain/products/membership.js";
import type { ProductRegistry } from "~/domain/products/product-registry.js";
import type { RepositoryRegistry } from "~/domain/products/repository-registry.js";
import type { TenantRegistry } from "~/domain/products/tenant-registry.js";
import { medianOf, totalOf, changePercentOf } from "~/domain/test-review/measurement.js";
import { faultCheckLine } from "~/domain/test-review/proposal-text.js";
import { FAULTS_NEEDED, PROPOSAL_KINDS, PROPOSAL_STATUSES, type TestReviewProposal, type TestReviewRecord } from "~/domain/test-review/test-review.js";
import type { PrismaTestReviewStore } from "~/persistence/prisma/test-review.prisma.js";
import type { Logger } from "~/telemetry/logger.js";
import { principalOf } from "../auth/admin-guard.js";
import { errorSchema, schemaOf, SESSION_SECURITY, useSchemasAsDocumentation } from "../openapi.js";

const TAGS = ["retro"];
const PAGE_SIZE = 25;

const reviewSummarySchema = z.object({
  id: z.string(),
  productId: z.string(),
  productName: z.string(),
  repositoryFullName: z.string(),
  retroId: z.string().nullable(),
  trigger: z.enum(["retro", "manual"]),
  startedBy: z.string().nullable(),
  status: z.enum(["running", "succeeded", "failed"]),
  reason: z.string().nullable(),
  costUsd: z.number().nullable(),
  startedAt: z.string(),
  deadlineAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  proposals: z.object({ pending: z.number(), stands: z.number(), dropped: z.number(), notChecked: z.number() }),
});

const proposalSchema = z.object({
  id: z.string(),
  kind: z.enum(PROPOSAL_KINDS),
  title: z.string(),
  reason: z.string(),
  patch: z.string(),
  status: z.enum(PROPOSAL_STATUSES),
  dropReason: z.string().nullable(),
  /** The wall time of each run with the patch. */
  afterMs: z.array(z.number()),
  /** The change of the median time in percent, or null before the first run. */
  changePercent: z.number().nullable(),
  testsAfter: z.number().nullable(),
  removedTests: z.array(z.string()),
  /** Why line coverage was not compared, or null when it was, or when no check ran. */
  coverageNotCompared: z.string().nullable(),
  noProductCode: z.boolean(),
  faults: z
    .object({
      needed: z.number(),
      line: z.string(),
      caught: z.array(z.object({ file: z.string(), line: z.number(), kind: z.string(), before: z.string(), after: z.string() })),
    })
    .nullable(),
  /** The retro finding of a proposal that stands, with the decision of a person. */
  finding: z
    .object({
      id: z.string(),
      status: z.enum(["proposed", "created", "dismissed", "already_proposed"]),
      linearIssueIdentifier: z.string().nullable(),
      linearIssueUrl: z.string().nullable(),
      decidedBy: z.string().nullable(),
      decidedAt: z.string().nullable(),
    })
    .nullable(),
});

export const testReviewDetailSchema = reviewSummarySchema.extend({
  baseSha: z.string().nullable(),
  runner: z.string().nullable(),
  model: z.string().nullable(),
  effort: z.string().nullable(),
  measurement: z
    .object({
      command: z.string(),
      report: z.string(),
      /** True when `.factoree/config.yaml` names no test report, so the agent named the command. */
      commandFromAgent: z.boolean(),
      beforeMs: z.array(z.number()),
      medianMs: z.number(),
      tests: z.number(),
      testsMs: z.number(),
      unexplainedMs: z.number(),
      untimed: z.number(),
      slowest: z.array(z.object({ id: z.string(), durationMs: z.number() })),
    })
    .nullable(),
  checks: z.array(proposalSchema),
});

const listQuerySchema = z.object({ linearWorkspaceId: z.string().min(1), cursor: z.string().min(1).optional() });
const workspaceQuerySchema = z.object({ linearWorkspaceId: z.string().min(1) });
const startBodySchema = z.object({ linearWorkspaceId: z.string().min(1), repository: z.string().min(1) }).strict();

const toSummary = (review: TestReviewRecord, counts: Record<string, number>) => ({
  id: review.id,
  productId: review.productId,
  productName: review.productName,
  repositoryFullName: review.repositoryFullName,
  retroId: review.retroId,
  trigger: review.trigger,
  startedBy: review.startedBy,
  status: review.status,
  reason: review.reason,
  costUsd: review.costUsd,
  startedAt: review.startedAt.toISOString(),
  deadlineAt: review.deadlineAt?.toISOString() ?? null,
  endedAt: review.endedAt?.toISOString() ?? null,
  proposals: { pending: counts["pending"] ?? 0, stands: counts["stands"] ?? 0, dropped: counts["dropped"] ?? 0, notChecked: counts["not_checked"] ?? 0 },
});

const toCheck = (proposal: TestReviewProposal, beforeMs: readonly number[]) => {
  const { evidence } = proposal;
  const afterMs = evidence.afterMs ?? [];
  return {
    id: proposal.id,
    kind: proposal.kind,
    title: proposal.title,
    reason: proposal.reason,
    patch: proposal.patch,
    status: proposal.status,
    dropReason: proposal.dropReason,
    afterMs,
    changePercent: afterMs.length === 0 ? null : changePercentOf(beforeMs, afterMs),
    testsAfter: evidence.testsAfter ?? null,
    removedTests: evidence.removedTests ?? [],
    coverageNotCompared: evidence.inspection?.coverageNotCompared ?? null,
    noProductCode: evidence.inspection?.noProductCode ?? false,
    faults: evidence.faults === undefined ? null : { needed: FAULTS_NEEDED, line: faultCheckLine(evidence.faults), caught: evidence.faults.caught },
    finding: proposal.finding === null ? null : { ...proposal.finding, decidedAt: proposal.finding.decidedAt?.toISOString() ?? null },
  };
};

export interface TestReviewRouteDependencies {
  tenants: TenantRegistry;
  products: Pick<ProductRegistry, "findById">;
  repositories: Pick<RepositoryRegistry, "findByFullName">;
  reviews: Pick<PrismaTestReviewStore, "start" | "finish" | "list" | "detail">;
  /** Starts the workflow of a review. Null on a server with no Temporal client. */
  startReview: ((reviewId: string) => Promise<void>) | null;
  userName: (userId: string) => Promise<string | null>;
  logger: Logger;
  clock?: () => Date;
}

/** docs/specs/test-review.md. "Start test review" on a repository, and the pages of the reviews. */
export const registerTestReviewRoutes = (app: FastifyInstance, dependencies: TestReviewRouteDependencies): void => {
  useSchemasAsDocumentation(app);
  const tenantOf = async (linearWorkspaceId: unknown) =>
    typeof linearWorkspaceId === "string" && linearWorkspaceId !== "" ? dependencies.tenants.findByWorkspace(linearWorkspaceId) : null;

  app.post<{ Params: { id: string } }>(
    "/admin/products/:id/test-reviews",
    {
      schema: {
        tags: TAGS,
        operationId: "startTestReview",
        summary: "Start a test review",
        description: "Reviews the tests of one repository. It does not need **Automatic test reviews**.",
        security: SESSION_SECURITY,
        params: schemaOf(z.object({ id: z.string() })),
        body: schemaOf(startBodySchema),
        response: { 202: schemaOf(z.object({ reviewId: z.string() })), 400: errorSchema, 404: errorSchema, 409: errorSchema, 503: errorSchema },
      },
    },
    async (request, reply) => {
      const body = startBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const tenant = await tenantOf(body.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const product = await dependencies.products.findById(tenant.id, request.params.id);
      if (!product) return reply.code(404).send({ error: "product not found" });
      const repository = await dependencies.repositories.findByFullName(tenant.id, body.data.repository);
      if (repository === null || repository.productId !== product.id || repository.absentSince !== null || !isMember(repository)) {
        return reply.code(404).send({ error: "the repository is not a member of the product" });
      }
      if (dependencies.startReview === null) return reply.code(503).send({ error: "Temporal is unreachable" });
      const startedBy = await dependencies.userName(principalOf(request).userId);
      const answer = await dependencies.reviews.start({
        tenantId: tenant.id,
        productId: product.id,
        repositoryFullName: repository.fullName,
        trigger: "manual",
        retroId: null,
        startedBy,
        now: dependencies.clock?.() ?? new Date(),
      });
      if (answer.kind !== "started") return reply.code(409).send({ error: "A test review of this repository is running" });
      try {
        await dependencies.startReview(answer.review.id);
      } catch (error) {
        dependencies.logger.warn("the test review did not start", { review_id: answer.review.id, error: String(error) });
        await dependencies.reviews.finish(answer.review.id, "failed", "Temporal was unreachable, so the review did not start.", () => "");
        return reply.code(503).send({ error: "Temporal is unreachable" });
      }
      return reply.code(202).send({ reviewId: answer.review.id });
    },
  );

  app.get<{ Querystring: { linearWorkspaceId: string; cursor?: string } }>(
    "/admin/test-reviews",
    {
      schema: {
        tags: TAGS,
        operationId: "listTestReviews",
        summary: "List the test reviews",
        security: SESSION_SECURITY,
        querystring: schemaOf(listQuerySchema),
        response: { 200: schemaOf(z.object({ reviews: z.array(reviewSummarySchema), nextCursor: z.string().nullable() })), 404: errorSchema },
      },
    },
    async (request, reply) => {
      const tenant = await tenantOf(request.query.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const page = await dependencies.reviews.list(tenant.id, PAGE_SIZE, request.query.cursor);
      return reply.send({ reviews: page.items.map((review) => toSummary(review, review.proposalCounts)), nextCursor: page.nextCursor });
    },
  );

  app.get<{ Params: { id: string }; Querystring: { linearWorkspaceId: string } }>(
    "/admin/test-reviews/:id",
    {
      schema: {
        tags: TAGS,
        operationId: "getTestReview",
        summary: "Read a test review",
        security: SESSION_SECURITY,
        params: schemaOf(z.object({ id: z.string() })),
        querystring: schemaOf(workspaceQuerySchema),
        response: { 200: schemaOf(testReviewDetailSchema), 404: errorSchema },
      },
    },
    async (request, reply) => {
      const tenant = await tenantOf(request.query.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const found = await dependencies.reviews.detail(tenant.id, request.params.id);
      if (!found) return reply.code(404).send({ error: "test review not found" });
      const { review, proposals } = found;
      const counts: Record<string, number> = {};
      for (const { status } of proposals) counts[status] = (counts[status] ?? 0) + 1;
      const { measurement } = review;
      return reply.send({
        ...toSummary(review, counts),
        baseSha: review.baseSha,
        runner: review.runner,
        model: review.model,
        effort: review.effort,
        measurement:
          measurement === null
            ? null
            : {
                command: measurement.command.run,
                report: measurement.command.report,
                commandFromAgent: measurement.command.source === "agent",
                beforeMs: measurement.beforeMs,
                medianMs: medianOf(measurement.beforeMs),
                tests: totalOf(measurement.counts.at(-1) ?? {}),
                testsMs: measurement.times?.testsMs ?? 0,
                unexplainedMs: measurement.times?.unexplainedMs ?? 0,
                untimed: measurement.times?.untimed ?? 0,
                slowest: measurement.times?.slowest ?? [],
              },
        checks: proposals.map((proposal) => toCheck(proposal, measurement?.beforeMs ?? [])),
      });
    },
  );
};
