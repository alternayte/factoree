import type { FastifyInstance } from "fastify";
import type { PrismaContextGatewayStore } from "~/persistence/prisma/context-gateway.prisma.js";
import { z } from "zod";
import { isBenchmarkRunId } from "~/domain/benchmark/benchmark.js";
import type { PrismaStoredArtifactStore } from "~/persistence/prisma/stored-artifact.prisma.js";
import type { TenantRegistry } from "~/domain/products/tenant-registry.js";
import type { RunViewReader } from "~/domain/runs/run-view.js";
import type { StopRequest } from "~/domain/runs/run-stop.js";
import type { DraftRequest } from "~/domain/runs/run-draft.js";
import type { DraftOutcome } from "~/domain/runs/delegation-service.js";
import { principalOf } from "../auth/admin-guard.js";
import { errorSchema, schemaOf, SESSION_SECURITY, useSchemasAsDocumentation } from "../openapi.js";
import type { RunEventStore } from "~/domain/diagnostics/run-event.js";
import { runDiagnosisOf } from "~/domain/diagnostics/diagnosis.js";
import { RUN_METRICS } from "~/domain/results/results.js";
import { REVIEW_FINDING_SOURCES } from "~/domain/review/review-finding-store.js";
import type { PrismaResultsStore } from "~/persistence/prisma/results.prisma.js";
import type { ProductRegistry } from "~/domain/products/product-registry.js";
import { resultListQuerySchema, runIdsFor, windowOf } from "./results.routes.js";
import { diagnosisSchema, eventsQuerySchema, runEventPageSchema, toDiagnosisJson, toEventJson } from "./run-events.schemas.js";
import { isPrProofRunId } from "~/domain/pr-proof/pr-proof.js";

/** The most runs one page returns. */
export const MAX_RUNS_PER_PAGE = 100;

const TAGS = ["runs"];

const listQuerySchema = z
  .object({
    linearWorkspaceId: z.string().min(1),
    productId: z.string().min(1).optional(),
    status: z.string().min(1).optional(),
    /** docs/specs/results-page.md. The failure category of a number of failed runs by category. */
    failureCategory: z.string().min(1).optional(),
    cursor: z.string().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(MAX_RUNS_PER_PAGE).default(50),
  })
  .and(resultListQuerySchema(RUN_METRICS));

const detailQuerySchema = z.object({ linearWorkspaceId: z.string().min(1) });
const stopBodySchema = z.object({ linearWorkspaceId: z.string().min(1) });

export const runListItemSchema = z.object({
  id: z.string(),
  productId: z.string(),
  productSlug: z.string(),
  productName: z.string(),
  status: z.string(),
  failureReason: z.string().nullable(),
  failureMessage: z.string().nullable(),
  workItemTitle: z.string().nullable(),
  workItemUrl: z.string().nullable(),
  /**
   * docs/specs/change-sets.md. Each repository the run changes, with its base, its pull request and
   * the state of that pull request: open, merged or closed, or null before it exists.
   */
  targets: z.array(
    z.object({
      repositoryFullName: z.string(),
      baseSha: z.string().nullable(),
      patchSha256: z.string().nullable(),
      commitSha: z.string().nullable(),
      pullRequestUrl: z.string().nullable(),
      pullRequestState: z.string().nullable(),
      mergeOrder: z.number().nullable(),
    }),
  ),
  repairCount: z.number(),
  repairLimit: z.number().nullable(),
  costUsd: z.number().nullable(),
  createdAt: z.string(),
  completedAt: z.string().nullable(),
  durationMs: z.number().nullable(),
  waitedMs: z.number(),
  /** docs/specs/sandbox-provider-spillover.md. The sandbox provider of the run, or null. */
  sandboxProvider: z.string().nullable(),
  /**
   * docs/specs/blocked-by-wait.md. Each blocker as the last read saw it, with its Linear state type
   * and the pull requests of its newest Factoree run. Null when the run never waited.
   */
  blockers: z
    .array(
      z.object({
        identifier: z.string(),
        url: z.string().nullable(),
        state: z.string(),
        pullRequestUrls: z.array(z.string()),
      }),
    )
    .nullable(),
});

export const runDetailSchema = runListItemSchema.extend({
  /**
   * docs/specs/run-diagnostics.md. How a failed run ended and the run event that caused it, with
   * its log tail, denied hosts and host hints. Null for a run that did not fail.
   */
  diagnosis: diagnosisSchema,
  temporalWorkflowId: z.string(),
  /** The final response a run that ended REPORTED or ANSWERED posted to Linear, redacted, or null. */
  finalResponse: z.string().nullable(),
  /** Issue #45. True when the status is terminal, so the run takes no stop. */
  terminal: z.boolean(),
  /** Issue #45, DI-21.65. The first stop that reached the workflow, or null. */
  stopRequestedAt: z.string().nullable(),
  /** "linear" or "factoree_ui", or null when nobody stopped the run. */
  stopSource: z.string().nullable(),
  /** The admin who stopped the run from the Factoree UI, or null. */
  stopRequestedBy: z.string().nullable(),
  /** docs/specs/draft-of-failed-run.md. True when a draft request would start the draft now. */
  draftQualifies: z.boolean(),
  /** DI-21.79. The request that started the draft workflow, or null. */
  draftRequestedAt: z.string().nullable(),
  /** "linear" or "factoree_ui", or null when nobody asked for a draft. */
  draftSource: z.string().nullable(),
  /** The Linear user or the admin who asked for the draft, or null. */
  draftRequestedBy: z.string().nullable(),
  /** The sandbox retention of the product, in hours. */
  sandboxRetentionHours: z.number(),
  autonomyLevel: z.string(),
  followUpOfRunId: z.string().nullable(),
  /** docs/specs/unattended-runs.md. The failed run this recovery run recovers, or null. */
  recoveryOfRunId: z.string().nullable(),
  /** The recovery run of this failed run, or null. */
  recoveryRunId: z.string().nullable(),
  skillRegistrySet: z.string().nullable(),
  skillResolutionId: z.string().nullable(),
  proofPackPostedAt: z.string().nullable(),
  /** The proof-pack.json document an agent reads, or null before a proof pack exists. */
  proofPackDocument: z.unknown(),
  stages: z.array(
    z.object({
      stage: z.string(),
      attempt: z.number(),
      sandboxId: z.string().nullable(),
      startedAt: z.string(),
      endedAt: z.string(),
    }),
  ),
  sessions: z.array(
    z.object({
      role: z.string(),
      attempt: z.number(),
      runner: z.string(),
      model: z.string().nullable(),
      effort: z.string().nullable(),
      outcome: z.string(),
      /** docs/specs/agent-reattach.md. Null while the session runs. */
      durationMs: z.number().nullable(),
      inputTokens: z.number().nullable(),
      outputTokens: z.number().nullable(),
      reasoningTokens: z.number().nullable(),
      cacheReadTokens: z.number().nullable(),
      cacheWriteTokens: z.number().nullable(),
      costUsd: z.number().nullable(),
      turns: z.number().nullable(),
      modelMs: z.number().nullable(),
      toolMs: z.number().nullable(),
      createdAt: z.string(),
    }),
  ),
  assertions: z.array(
    z.object({
      key: z.string(),
      attempt: z.number(),
      method: z.string(),
      statement: z.string(),
      result: z.string(),
      reason: z.string(),
    }),
  ),
  findings: z.array(
    z.object({
      source: z.enum(REVIEW_FINDING_SOURCES),
      attempt: z.number(),
      key: z.string(),
      severity: z.string(),
      category: z.string(),
      evidence: z.string(),
      description: z.string(),
      blocking: z.boolean(),
      decisionReason: z.string(),
    }),
  ),
  skills: z.array(
    z.object({
      source: z.string(),
      name: z.string(),
      version: z.number().nullable(),
      listed: z.boolean(),
      activated: z.boolean(),
    }),
  ),
  skillProposals: z.array(
    z.object({
      name: z.string(),
      source: z.string(),
      state: z.string(),
      url: z.string().nullable(),
      reason: z.string().nullable(),
    }),
  ),
  /** Each decision that Factoree took without a person, as one sentence with its reason. */
  decisions: z.array(z.string()),
});

const runArtifactSchema = z.object({
  id: z.string(),
  kind: z.string(),
  source: z.string(),
  sha256: z.string(),
  link: z.string(),
  store: z.enum(["s3", "linear", "filesystem"]),
  bytes: z.number().nullable(),
  /** docs/specs/s3-object-store.md. Set when the product's Evidence retention deleted the object. */
  deletedAt: z.string().nullable(),
  deletedAfterDays: z.number().nullable(),
  createdAt: z.string(),
});

/**
 * docs/specs/run-visibility.md. The read model of the Runs pages. Every member of the workspace
 * reads it. Issue #45: only the stop route changes a run, and the admin guard limits it to a
 * Linear admin of the workspace, as for every other change.
 */
/** docs/specs/refiner-context-search.md. One suggestion, search hit, read or refusal of the context gateway. */
const contextSearchEntrySchema = z.object({
  kind: z.enum(["suggestion", "hit", "read", "refused"]),
  query: z.string().nullable(),
  sourceId: z.string().nullable(),
  ref: z.string().nullable(),
  title: z.string().nullable(),
  authority: z.string().nullable(),
  contentSha256: z.string().nullable(),
  bytes: z.number().nullable(),
  message: z.string().nullable(),
  selected: z.boolean().nullable(),
  at: z.string(),
});

export const registerRunRoutes = (
  app: FastifyInstance,
  dependencies: {
    tenants: TenantRegistry;
    runViews: RunViewReader;
    /** The stop path of a Linear stop: DelegationService.stopRun. */
    stopRun: (input: { tenantId: string; runId: string; workflowId: string; request: StopRequest }) => Promise<boolean>;
    /** The name, or else the email, of a user, for the stop message and the stop record. */
    userName: (userId: string) => Promise<string | null>;
    /** docs/specs/draft-of-failed-run.md. The draft path of a Linear reply: DelegationService.requestDraft. */
    requestDraft: (input: { tenantId: string; runId: string; request: DraftRequest }) => Promise<DraftOutcome>;
    /** docs/specs/run-diagnostics.md. The run events of each run. */
    events: RunEventStore;
    /** docs/specs/s3-object-store.md. The stored evidence of a run. */
    artifacts: Pick<PrismaStoredArtifactStore, "runArtifacts">;
    /** docs/specs/refiner-context-search.md. The context gateway log of each run. */
    contextGateway: Pick<PrismaContextGatewayStore, "log">;
    /** docs/specs/results-page.md. The rows behind each Results number, for a list with a metric. */
    results: PrismaResultsStore;
    /** docs/specs/results-page.md. A metric list checks that its product belongs to the tenant. */
    products: Pick<ProductRegistry, "findById">;
  },
): void => {
  useSchemasAsDocumentation(app);

  app.get(
    "/admin/runs",
    {
      schema: {
        tags: TAGS,
        operationId: "listRuns",
        summary: "List the runs",
        security: SESSION_SECURITY,
        querystring: schemaOf(listQuerySchema),
        response: {
          200: schemaOf(
            z.object({
              items: z.array(
                runListItemSchema.extend({
                  /** docs/specs/results-page.md. The human touches of the run in the window of the touched list, or null. */
                  humanTouches: z.number().nullable(),
                }),
              ),
              nextCursor: z.string().nullable(),
              /** docs/specs/results-page.md. The runs of a list with a metric on every page, or null without a metric. */
              total: z.number().nullable(),
            }),
          ),
          400: errorSchema,
          404: errorSchema,
        },
      },
    },
    async (request, reply) => {
      const query = listQuerySchema.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      const tenant = await dependencies.tenants.findByWorkspace(query.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      // docs/specs/results-page.md. A metric names the runs behind one Results number. A product of
      // another tenant is not found, as on GET /admin/results.
      if (
        query.data.metric !== undefined &&
        query.data.productId !== undefined &&
        (await dependencies.products.findById(tenant.id, query.data.productId)) === null
      ) {
        return reply.code(404).send({ error: "product not found" });
      }
      const metric =
        query.data.metric === undefined
          ? null
          : await runIdsFor(dependencies.results, {
              tenantId: tenant.id,
              productId: query.data.productId ?? null,
              metric: query.data.metric,
              window: windowOf(query.data),
            });
      const page = await dependencies.runViews.list({
        tenantId: tenant.id,
        limit: query.data.limit,
        ...(query.data.productId === undefined ? {} : { productId: query.data.productId }),
        ...(query.data.status === undefined ? {} : { status: query.data.status }),
        ...(query.data.failureCategory === undefined ? {} : { failureCategory: query.data.failureCategory }),
        ...(metric === null ? {} : { ids: metric.ids }),
        ...(query.data.cursor === undefined ? {} : { cursor: query.data.cursor }),
      });
      return {
        ...page,
        items: page.items.map((item) => ({ ...item, humanTouches: metric?.touches?.get(item.id) ?? null })),
      };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/admin/runs/:id",
    {
      schema: {
        tags: TAGS,
        operationId: "getRun",
        summary: "Read a run",
        security: SESSION_SECURITY,
        params: schemaOf(z.object({ id: z.string() })),
        querystring: schemaOf(detailQuerySchema),
        response: { 200: schemaOf(runDetailSchema), 400: errorSchema, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const query = detailQuerySchema.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      const tenant = await dependencies.tenants.findByWorkspace(query.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const run = await dependencies.runViews.detail(tenant.id, request.params.id);
      if (!run) return reply.code(404).send({ error: "run not found" });
      const diagnosis = await runDiagnosisOf(dependencies.events, tenant.id, run);
      return { ...run, diagnosis: toDiagnosisJson(diagnosis) };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/admin/runs/:id/artifacts",
    {
      schema: {
        tags: TAGS,
        operationId: "listRunArtifacts",
        summary: "List the evidence of a run",
        description: "Answers the store and the size of each artifact, and when retention deleted it.",
        security: SESSION_SECURITY,
        params: schemaOf(z.object({ id: z.string() })),
        querystring: schemaOf(detailQuerySchema),
        response: { 200: schemaOf(z.object({ items: z.array(runArtifactSchema) })), 400: errorSchema, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const query = detailQuerySchema.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      const tenant = await dependencies.tenants.findByWorkspace(query.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const run = await dependencies.runViews.detail(tenant.id, request.params.id);
      if (!run) return reply.code(404).send({ error: "run not found" });
      const items = await dependencies.artifacts.runArtifacts(tenant.id, run.id);
      return { items: items.map((item) => ({ ...item, deletedAt: item.deletedAt?.toISOString() ?? null, createdAt: item.createdAt.toISOString() })) };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/admin/runs/:id/context-search",
    {
      schema: {
        tags: TAGS,
        operationId: "listRunContextSearch",
        summary: "List the context searches",
        description: "Lists the suggestions, the searches and the reads of the refiner.",
        security: SESSION_SECURITY,
        params: schemaOf(z.object({ id: z.string() })),
        querystring: schemaOf(detailQuerySchema),
        response: {
          200: schemaOf(
            z.object({
              items: z.array(contextSearchEntrySchema),
              // docs/specs/sandbox-url.md. The work sprite could not reach the context gateway. Null when it could.
              unreachable: z.object({ url: z.string(), error: z.string(), at: z.string() }).nullable(),
            }),
          ),
          400: errorSchema,
          404: errorSchema,
        },
      },
    },
    async (request, reply) => {
      const query = detailQuerySchema.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      const tenant = await dependencies.tenants.findByWorkspace(query.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const run = await dependencies.runViews.detail(tenant.id, request.params.id);
      if (!run) return reply.code(404).send({ error: "run not found" });
      const unreachable = await dependencies.events.newest(tenant.id, { runId: run.id }, ["context_gateway_unreachable"]);
      const detail = unreachable?.kind === "context_gateway_unreachable" ? unreachable.detail : null;
      return {
        items: await dependencies.contextGateway.log(tenant.id, run.id),
        unreachable: unreachable === null || detail === null ? null : { url: detail.url, error: detail.error, at: unreachable.createdAt.toISOString() },
      };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/admin/runs/:id/events",
    {
      schema: {
        tags: TAGS,
        operationId: "listRunEvents",
        summary: "List the events of a run",
        description: "Lists the faults and the decisions of the run, in order.",
        security: SESSION_SECURITY,
        params: schemaOf(z.object({ id: z.string() })),
        querystring: schemaOf(eventsQuerySchema),
        response: { 200: schemaOf(runEventPageSchema), 400: errorSchema, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const query = eventsQuerySchema.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      const tenant = await dependencies.tenants.findByWorkspace(query.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const run = await dependencies.runViews.detail(tenant.id, request.params.id);
      if (!run) return reply.code(404).send({ error: "run not found" });
      const page = await dependencies.events.list({
        tenantId: tenant.id,
        subject: { runId: run.id },
        limit: query.data.limit,
        ...(query.data.cursor === undefined ? {} : { cursor: query.data.cursor }),
      });
      return { items: page.items.map(toEventJson), nextCursor: page.nextCursor };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/admin/runs/:id/stop",
    {
      schema: {
        tags: TAGS,
        operationId: "stopRun",
        summary: "Stop a run",
        description: "Refuses a run that already ended.",
        security: SESSION_SECURITY,
        params: schemaOf(z.object({ id: z.string() })),
        body: schemaOf(stopBodySchema),
        response: {
          202: schemaOf(z.object({ stopRequestedBy: z.string().nullable() })),
          400: errorSchema,
          404: errorSchema,
          409: errorSchema,
        },
      },
    },
    async (request, reply) => {
      const body = stopBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const tenant = await dependencies.tenants.findByWorkspace(body.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const run = await dependencies.runViews.detail(tenant.id, request.params.id);
      if (!run) return reply.code(404).send({ error: "run not found" });
      if (run.terminal) return reply.code(409).send({ error: `the run already ended as ${run.status}` });
      if (isBenchmarkRunId(run.id)) return reply.code(409).send({ error: "this run is a trial of a benchmark. Stop the benchmark" });
      if (isPrProofRunId(run.id)) return reply.code(409).send({ error: "this run is a PR proof. A new push of the pull request or its close stops it" });
      const by = await dependencies.userName(principalOf(request).userId);
      const signalled = await dependencies.stopRun({
        tenantId: tenant.id,
        runId: run.id,
        workflowId: run.temporalWorkflowId,
        request: { source: "factoree_ui", by },
      });
      // DI-21.65. A run row that is not terminal while its workflow is gone takes no signal, so
      // nothing can stop it from here.
      if (!signalled) return reply.code(409).send({ error: "the workflow of the run is not running" });
      return reply.code(202).send({ stopRequestedBy: by });
    },
  );
  /**
   * docs/specs/draft-of-failed-run.md. A workspace admin asks for the draft of a failed run, on the
   * path of the Linear reply. 202 names the started or running draft workflow, or the pull request
   * of a draft that is already open. 409 names why Factoree refuses it.
   */
  app.post<{ Params: { id: string } }>(
    "/admin/runs/:id/draft",
    {
      schema: {
        tags: TAGS,
        operationId: "publishRunDraft",
        summary: "Publish a failed run as draft",
        description: "Opens a draft pull request from the last patch of the run. It answers 409 with the reason when it cannot.",
        security: SESSION_SECURITY,
        params: schemaOf(z.object({ id: z.string() })),
        body: schemaOf(stopBodySchema),
        response: {
          202: schemaOf(z.object({ workflowId: z.string().nullable(), pullRequestUrl: z.string().nullable() })),
          400: errorSchema,
          404: errorSchema,
          409: errorSchema,
        },
      },
    },
    async (request, reply) => {
      const body = stopBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const tenant = await dependencies.tenants.findByWorkspace(body.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const by = await dependencies.userName(principalOf(request).userId);
      const outcome = await dependencies.requestDraft({
        tenantId: tenant.id,
        runId: request.params.id,
        request: { source: "factoree_ui", by },
      });
      switch (outcome.kind) {
        case "not_found":
          return reply.code(404).send({ error: "run not found" });
        case "refused":
          return reply.code(409).send({ error: outcome.reason });
        case "published":
          return reply.code(202).send({ workflowId: null, pullRequestUrl: outcome.pullRequestUrl });
        case "started":
        case "in_progress":
          return reply.code(202).send({ workflowId: outcome.workflowId, pullRequestUrl: null });
      }
    },
  );
};
