import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { isMember } from "~/domain/products/membership.js";
import type { ProductRecord, ProductRegistry } from "~/domain/products/product-registry.js";
import type { RepositoryRegistry } from "~/domain/products/repository-registry.js";
import type { TenantRegistry } from "~/domain/products/tenant-registry.js";
import { findingWords } from "~/domain/qa-sweep/finding-words.js";
import { createFindingIssue, type QaIssuePort } from "~/domain/qa-sweep/issue.js";
import { qaSettingsInputSchema, type QaSettings } from "~/domain/qa-sweep/qa-settings.js";
import { DISMISS_REASONS, FINDING_KINDS, FINDING_RESULTS, FINDING_STATES, isDelegable, isRechecking, qaRecheckWorkflowId, VERDICTS } from "~/domain/qa-sweep/qa-sweep.js";
import { routeOfEntry } from "~/domain/qa-sweep/replay.js";
import type { PrismaQaSweepStore, QaFindingView } from "~/persistence/prisma/qa-sweep.prisma.js";
import type { Logger } from "~/telemetry/logger.js";
import type { QaSweepScheduler } from "~/temporal/qa-sweep-schedule.js";
import { principalOf } from "../auth/admin-guard.js";
import { errorSchema, schemaOf, SESSION_SECURITY, useSchemasAsDocumentation } from "../openapi.js";

const TAGS = ["qa"];
const PAGE_SIZE = 50;
const MAX_SWEEPS = 20;

const workspaceQuerySchema = z.object({ linearWorkspaceId: z.string().min(1) });
const workspaceQuery = schemaOf(workspaceQuerySchema);
const workspaceBodySchema = workspaceQuerySchema.strict();
const idParams = schemaOf(z.object({ id: z.string() }));

const settingsBodySchema = qaSettingsInputSchema.extend({ linearWorkspaceId: z.string().min(1) }).strict();
const settingsSchema = qaSettingsInputSchema.extend({
  /** The next scheduled sweep, or null. */
  nextRunAt: z.string().nullable(),
  /** The repositories that a sweep can cover. */
  repositories: z.array(z.string()),
});
const savedSettingsSchema = z.object({ settings: settingsSchema, scheduleError: z.string().nullable() });
const dismissBodySchema = workspaceQuerySchema.extend({ reason: z.enum(DISMISS_REASONS) }).strict();

const sweepSchema = z.object({
  id: z.string(),
  productId: z.string(),
  productName: z.string(),
  status: z.enum(["running", "finished", "failed"]),
  trigger: z.enum(["schedule", "manual"]),
  reason: z.string().nullable(),
  costUsd: z.number(),
  costCapUsd: z.number(),
  /** Each repository with its commit. One with a reason was not swept, or its app did not start. */
  repositories: z.array(z.object({ repositoryFullName: z.string(), sha: z.string().nullable(), reason: z.string().nullable() })),
  /** The names of the areas that it explored. */
  areas: z.array(z.string()),
  findings: z.number(),
  /** What Factoree left out of the result of an area, with the reason. An entry with no area is about the list of areas. */
  notes: z.array(z.object({ area: z.string().nullable(), repositoryFullName: z.string(), note: z.string() })),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
});

const areaSchema = z.object({
  id: z.string(),
  repositoryFullName: z.string(),
  name: z.string(),
  purpose: z.string(),
  rank: z.number(),
  routes: z.array(z.string()),
  sourcePaths: z.array(z.string()),
  /** Its files changed after its last exploration. */
  changed: z.boolean(),
  lastExploredSha: z.string().nullable(),
  lastExploredAt: z.string().nullable(),
});

const findingSummarySchema = z.object({
  id: z.string(),
  productId: z.string(),
  productName: z.string(),
  areaName: z.string().nullable(),
  repositoryFullName: z.string(),
  sha: z.string(),
  kind: z.enum(FINDING_KINDS),
  title: z.string(),
  route: z.string().nullable(),
  /** Null while Factoree still runs its reproduction. */
  result: z.enum(FINDING_RESULTS).nullable(),
  verdict: z.enum(VERDICTS).nullable(),
  state: z.enum(FINDING_STATES),
  seen: z.number(),
  lastSeenAt: z.string(),
  issue: z.object({ identifier: z.string(), url: z.string() }).nullable(),
  createdAt: z.string(),
});

const findingDetailSchema = findingSummarySchema.extend({
  /** The finding in the words of a person, which Factoree writes from the check that it ran. */
  words: z.object({
    verdict: z.string(),
    /** Null when no check states it. */
    expected: z.string().nullable(),
    /** Null before a run of Factoree showed it. */
    actual: z.string().nullable(),
    steps: z.array(z.string()),
  }),
  description: z.string(),
  source: z.object({ kind: z.enum(["goal", "doc", "issue"]), name: z.string(), quote: z.string() }).nullable(),
  entry: z.record(z.string(), z.unknown()).nullable(),
  replays: z.array(z.object({ result: z.enum(["failed", "passed", "other", "unstable", "blocked"]), reason: z.string() })),
  verdictReason: z.string().nullable(),
  citations: z.array(z.object({ file: z.string(), line: z.number(), text: z.string() })),
  stateAt: z.string(),
  dismissReason: z.enum(DISMISS_REASONS).nullable(),
  dismissedBy: z.string().nullable(),
  /** The person who created the issue, or null for Factoree. */
  issueCreatedBy: z.string().nullable(),
  /** Why Factoree could not create the issue at its last try. */
  issueProblem: z.string().nullable(),
  issueCreatedAt: z.string().nullable(),
  /** Factoree started a run for the issue. Before an issue exists: it will. */
  delegated: z.boolean(),
  hasImage: z.boolean(),
  hasVideo: z.boolean(),
  countedOnId: z.string().nullable(),
  /** Set while Factoree repeats the check before it creates the issue, with the runs that ended. */
  recheck: z.object({ branch: z.string(), runs: z.number() }).nullable(),
  /** What the last re-check showed. */
  recheckNote: z.string().nullable(),
  /** The commit that the refuter read, when a re-check moved the finding to a newer one. */
  verdictSha: z.string().nullable(),
});

const listQuerySchema = z.object({
  linearWorkspaceId: z.string().min(1),
  productId: z.string().min(1).optional(),
  /** Absent: every finding that does not count on another one. */
  state: z.enum(FINDING_STATES).optional(),
  offset: z.coerce.number().int().min(0).default(0),
});
const pageQuerySchema = z.object({ linearWorkspaceId: z.string().min(1), productId: z.string().min(1).optional() });

/** The one part that a Range header names, or null for the whole file: no header, or one of another form. */
const byteRangeOf = (header: string | undefined, length: number): { start: number; end: number } | "unsatisfiable" | null => {
  const parts = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (parts === null || (parts[1] === "" && parts[2] === "")) return null;
  const start = parts[1] === "" ? Math.max(0, length - Number(parts[2])) : Number(parts[1]);
  const end = parts[1] === "" || parts[2] === "" ? length - 1 : Math.min(length - 1, Number(parts[2]));
  return start > end ? "unsatisfiable" : { start, end };
};

const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString());

const toSummary = (finding: QaFindingView): z.infer<typeof findingSummarySchema> => ({
  id: finding.id,
  productId: finding.productId,
  productName: finding.productName,
  areaName: finding.areaName,
  repositoryFullName: finding.repositoryFullName,
  sha: finding.sha,
  kind: finding.kind,
  title: finding.title,
  route: finding.entry === null ? null : routeOfEntry(finding.entry),
  result: finding.result,
  verdict: finding.verdict,
  state: finding.state,
  seen: finding.seen,
  lastSeenAt: finding.lastSeenAt.toISOString(),
  issue: finding.linearIssueIdentifier === null || finding.linearIssueUrl === null ? null : { identifier: finding.linearIssueIdentifier, url: finding.linearIssueUrl },
  createdAt: finding.createdAt.toISOString(),
});

const toDetail = (finding: QaFindingView, defaultBranch: string): z.infer<typeof findingDetailSchema> => ({
  ...toSummary(finding),
  words: findingWords(finding),
  description: finding.description,
  source: finding.source,
  entry: finding.entry,
  replays: finding.replays.map(({ result, reason }) => ({ result, reason })),
  verdictReason: finding.verdictReason,
  citations: finding.citations,
  stateAt: finding.stateAt.toISOString(),
  dismissReason: finding.dismissReason,
  dismissedBy: finding.dismissedBy,
  issueCreatedBy: finding.issueCreatedBy,
  issueProblem: finding.issueProblem,
  issueCreatedAt: iso(finding.issueCreatedAt),
  delegated: finding.linearIssueId === null ? isDelegable(finding) : finding.delegated,
  hasImage: finding.hasImage,
  hasVideo: finding.hasVideo,
  countedOnId: finding.countedOnId,
  recheck: isRechecking(finding, new Date()) ? { branch: defaultBranch, runs: finding.recheckReplays.length } : null,
  recheckNote: finding.recheckNote,
  verdictSha: finding.verdictSha,
});

const SCHEDULE_NOT_SAVED = "Factoree saved the settings, and Temporal did not save the schedule. The worker saves it at its next start.";

export interface QaRouteDependencies {
  tenants: Pick<TenantRegistry, "findByWorkspace">;
  products: Pick<ProductRegistry, "findById">;
  repositories: Pick<RepositoryRegistry, "listByProduct">;
  sweeps: PrismaQaSweepStore;
  /** Null on a server with no Temporal client, such as the OpenAPI build. */
  scheduler: QaSweepScheduler | null;
  linearIssues: (tenantId: string) => Promise<QaIssuePort>;
  uploadFile: (tenantId: string, file: { name: string; contentType: string; bytes: Uint8Array }) => Promise<string>;
  publicUrl: string;
  userName: (userId: string) => Promise<string | null>;
  logger: Logger;
}

/** docs/specs/qa-sweep.md. The sweep settings of a product, "Run now", and the QA page. */
export const registerQaRoutes = (app: FastifyInstance, dependencies: QaRouteDependencies): void => {
  useSchemasAsDocumentation(app);
  const { sweeps, logger } = dependencies;

  const tenantOf = (linearWorkspaceId: string) => dependencies.tenants.findByWorkspace(linearWorkspaceId);
  const productOf = async (linearWorkspaceId: string, productId: string): Promise<ProductRecord | null> => {
    const tenant = await tenantOf(linearWorkspaceId);
    return tenant ? dependencies.products.findById(tenant.id, productId) : null;
  };
  const viewOf = async (linearWorkspaceId: string, findingId: string): Promise<QaFindingView | null> => {
    const tenant = await tenantOf(linearWorkspaceId);
    return tenant ? sweeps.view(tenant.id, findingId) : null;
  };
  const detailOf = async (finding: QaFindingView): Promise<z.infer<typeof findingDetailSchema>> => {
    const repository = (await dependencies.repositories.listByProduct(finding.productId)).find(({ fullName }) => fullName === finding.repositoryFullName);
    return toDetail(finding, repository?.defaultBranch ?? "the default branch");
  };
  const nameOf = async (request: FastifyRequest): Promise<string> => (await dependencies.userName(principalOf(request).userId)) ?? "a workspace admin";

  const settingsOf = async (product: ProductRecord, settings: QaSettings): Promise<z.infer<typeof settingsSchema>> => {
    const { schedule, weekday, hour, timeZone, costCapUsd, dailyIssueCap, excludedRepositories } = settings;
    const repositories = (await dependencies.repositories.listByProduct(product.id)).filter((repository) => repository.tenantId === product.tenantId && isMember(repository) && repository.absentSince === null);
    let nextRunAt: string | null = null;
    try {
      nextRunAt = iso((await dependencies.scheduler?.nextRun(product.id)) ?? null);
    } catch (error) {
      logger.warn("the next QA sweep did not read", { product_id: product.id, error: String(error) });
    }
    return { schedule, weekday, hour, timeZone, costCapUsd, dailyIssueCap, excludedRepositories, nextRunAt, repositories: repositories.map((repository) => repository.fullName).toSorted() };
  };

  app.get<{ Params: { id: string }; Querystring: { linearWorkspaceId: string } }>(
    "/admin/products/:id/qa-sweep",
    { schema: { tags: TAGS, operationId: "readQaSettings", summary: "Read the QA sweep settings", security: SESSION_SECURITY, params: idParams, querystring: workspaceQuery, response: { 200: schemaOf(settingsSchema), 404: errorSchema } } },
    async (request, reply) => {
      const product = await productOf(request.query.linearWorkspaceId, request.params.id);
      if (product === null) return reply.code(404).send({ error: "product not found" });
      return reply.send(await settingsOf(product, await sweeps.settings(product.tenantId, product.id)));
    },
  );

  app.put<{ Params: { id: string } }>(
    "/admin/products/:id/qa-sweep",
    { schema: { tags: TAGS, operationId: "updateQaSettings", summary: "Change the QA sweep settings", description: "Also updates the schedule.", security: SESSION_SECURITY, params: idParams, body: schemaOf(settingsBodySchema), response: { 200: schemaOf(savedSettingsSchema), 400: errorSchema, 404: errorSchema } } },
    async (request, reply) => {
      const body = settingsBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const { linearWorkspaceId, ...input } = body.data;
      const product = await productOf(linearWorkspaceId, request.params.id);
      if (product === null) return reply.code(404).send({ error: "product not found" });
      const saved = await sweeps.saveSettings(product.tenantId, product.id, input);
      let scheduleError: string | null = null;
      try {
        if (dependencies.scheduler === null) throw new Error("this server has no Temporal client");
        await dependencies.scheduler.reconcile(saved);
      } catch (error) {
        logger.warn("the QA sweep schedule was not saved", { product_id: product.id, error: String(error) });
        scheduleError = SCHEDULE_NOT_SAVED;
      }
      return reply.send({ settings: await settingsOf(product, saved), scheduleError });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/admin/products/:id/qa-sweep/run",
    {
      schema: { tags: TAGS, operationId: "startQaSweep", summary: "Start a QA sweep", security: SESSION_SECURITY, params: idParams, body: schemaOf(workspaceBodySchema), response: { 202: schemaOf(z.object({ workflowId: z.string() })), 400: errorSchema, 404: errorSchema, 409: errorSchema, 502: errorSchema } },
    },
    async (request, reply) => {
      const body = workspaceBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const product = await productOf(body.data.linearWorkspaceId, request.params.id);
      if (product === null) return reply.code(404).send({ error: "product not found" });
      if (product.status !== "active") return reply.code(409).send({ error: "the product takes no work" });
      const [newest] = await sweeps.sweeps(product.tenantId, product.id, 1);
      if (newest?.status === "running") return reply.code(409).send({ error: "a QA sweep of this product runs already" });
      if (dependencies.scheduler === null) return reply.code(502).send({ error: "this server has no Temporal client" });
      try {
        const { workflowId } = await dependencies.scheduler.startNow({ tenantId: product.tenantId, productId: product.id }, new Date());
        return await reply.code(202).send({ workflowId });
      } catch (error) {
        logger.warn("a QA sweep did not start", { product_id: product.id, error: String(error) });
        return reply.code(502).send({ error: "Temporal did not start the sweep" });
      }
    },
  );

  app.get<{ Querystring: { linearWorkspaceId: string; productId?: string } }>(
    "/admin/qa/sweeps",
    {
      schema: {
        tags: TAGS,
        operationId: "listQaSweeps",
        summary: "List the QA sweeps",
        security: SESSION_SECURITY,
        querystring: schemaOf(pageQuerySchema),
        response: {
          200: schemaOf(z.object({ sweeps: z.array(sweepSchema), counts: z.object({ open: z.number(), issue: z.number(), fixed: z.number(), dismissed: z.number(), flaky: z.number(), stepFailed: z.number(), notReproduced: z.number() }) })),
          400: errorSchema,
          404: errorSchema,
        },
      },
    },
    async (request, reply) => {
      const query = pageQuerySchema.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      const tenant = await tenantOf(query.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const rows = await sweeps.sweeps(tenant.id, query.data.productId, MAX_SWEEPS);
      return reply.send({
        sweeps: rows.map(({ id, productId, productName, status, trigger, reason, costUsd, costCapUsd, repositories, areas, findings, notes, startedAt, endedAt }) => ({ id, productId, productName, status, trigger, reason, costUsd, costCapUsd, repositories, areas, findings, notes, startedAt: startedAt.toISOString(), endedAt: iso(endedAt) })),
        counts: await sweeps.counts(tenant.id, query.data.productId),
      });
    },
  );

  app.get<{ Querystring: { linearWorkspaceId: string; productId: string } }>(
    "/admin/qa/areas",
    {
      schema: {
        tags: TAGS,
        operationId: "listQaAreas",
        summary: "List the areas of a product",
        security: SESSION_SECURITY,
        querystring: schemaOf(pageQuerySchema.required({ productId: true })),
        response: { 200: schemaOf(z.object({ areas: z.array(areaSchema) })), 400: errorSchema, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const query = pageQuerySchema.required({ productId: true }).safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      const product = await productOf(query.data.linearWorkspaceId, query.data.productId);
      if (product === null) return reply.code(404).send({ error: "product not found" });
      const areas = await sweeps.areas(product.tenantId, product.id, true);
      return reply.send({
        areas: areas.map(({ id, repositoryFullName, name, purpose, rank, routes, sourcePaths, changed, lastExploredSha, lastExploredAt }) => ({ id, repositoryFullName, name, purpose, rank, routes, sourcePaths, changed, lastExploredSha, lastExploredAt: iso(lastExploredAt) })),
      });
    },
  );

  app.get<{ Querystring: { linearWorkspaceId: string; productId?: string; state?: string; offset?: number } }>(
    "/admin/qa/findings",
    {
      schema: {
        tags: TAGS,
        operationId: "listQaFindings",
        summary: "List the QA findings",
        security: SESSION_SECURITY,
        querystring: schemaOf(listQuerySchema),
        response: { 200: schemaOf(z.object({ findings: z.array(findingSummarySchema), total: z.number(), pageSize: z.number() })), 400: errorSchema, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const query = listQuerySchema.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      const tenant = await tenantOf(query.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const { productId, state, offset } = query.data;
      const page = await sweeps.list(tenant.id, { productId, states: state === undefined ? undefined : [state], limit: PAGE_SIZE, offset });
      return reply.send({ findings: page.findings.map(toSummary), total: page.total, pageSize: PAGE_SIZE });
    },
  );

  app.get<{ Params: { id: string }; Querystring: { linearWorkspaceId: string } }>(
    "/admin/qa/findings/:id",
    { schema: { tags: TAGS, operationId: "readQaFinding", summary: "Read a QA finding", security: SESSION_SECURITY, params: idParams, querystring: workspaceQuery, response: { 200: schemaOf(findingDetailSchema), 404: errorSchema } } },
    async (request, reply) => {
      const finding = await viewOf(request.query.linearWorkspaceId, request.params.id);
      return finding === null ? reply.code(404).send({ error: "finding not found" }) : reply.send(await detailOf(finding));
    },
  );

  app.get<{ Params: { id: string }; Querystring: { linearWorkspaceId: string } }>(
    "/admin/qa/findings/:id/image",
    { schema: { tags: TAGS, operationId: "readQaFindingImage", summary: "Read the screenshot of a finding", description: "Answers a PNG.", security: SESSION_SECURITY, params: idParams, querystring: workspaceQuery, response: { 404: errorSchema } } },
    async (request, reply) => {
      const tenant = await tenantOf(request.query.linearWorkspaceId);
      const image = tenant ? await sweeps.image(tenant.id, request.params.id) : null;
      if (image === null) return reply.code(404).send({ error: "this finding holds no screenshot" });
      return reply.header("content-type", image.contentType).header("x-content-type-options", "nosniff").header("cache-control", "private, max-age=3600").send(Buffer.from(image.bytes));
    },
  );

  app.get<{ Params: { id: string }; Querystring: { linearWorkspaceId: string } }>(
    "/admin/qa/findings/:id/video",
    { schema: { tags: TAGS, operationId: "readQaFindingVideo", summary: "Read the video of a finding", description: "Answers a WebM video, or the part that a Range header names.", security: SESSION_SECURITY, params: idParams, querystring: workspaceQuery, response: { 404: errorSchema } } },
    async (request, reply) => {
      const tenant = await tenantOf(request.query.linearWorkspaceId);
      const video = tenant ? await sweeps.video(tenant.id, request.params.id) : null;
      if (video === null) return reply.code(404).send({ error: "this finding holds no video" });
      const bytes = Buffer.from(video.bytes);
      void reply.header("content-type", video.contentType).header("x-content-type-options", "nosniff").header("cache-control", "private, max-age=3600").header("accept-ranges", "bytes");
      // Safari plays no video from a server that ignores its Range header.
      const range = byteRangeOf(request.headers.range, bytes.length);
      if (range === null) return reply.send(bytes);
      if (range === "unsatisfiable") return reply.code(416).header("content-range", `bytes */${String(bytes.length)}`).send();
      return reply.code(206).header("content-range", `bytes ${String(range.start)}-${String(range.end)}/${String(bytes.length)}`).send(bytes.subarray(range.start, range.end + 1));
    },
  );

  const changed = { 200: schemaOf(findingDetailSchema), 400: errorSchema, 404: errorSchema, 409: errorSchema };

  app.post<{ Params: { id: string } }>(
    "/admin/qa/findings/:id/issue",
    {
      schema: { tags: TAGS, operationId: "createQaFindingIssue", summary: "Create an issue from a QA finding", description: "A proven finding also starts a run. When the default branch moved since the proof, Factoree repeats the check there first.", security: SESSION_SECURITY, params: idParams, body: schemaOf(workspaceBodySchema), response: { ...changed, 502: errorSchema, 503: errorSchema } },
    },
    async (request, reply) => {
      const body = workspaceBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const finding = await viewOf(body.data.linearWorkspaceId, request.params.id);
      if (finding === null) return reply.code(404).send({ error: "finding not found" });
      if (finding.state !== "open" || finding.result === null) return reply.code(409).send({ error: "only an open finding with a result takes an issue" });
      const product = await dependencies.products.findById(finding.tenantId, finding.productId);
      if (product === null) return reply.code(404).send({ error: "product not found" });
      if (isRechecking(finding, new Date())) return reply.code(409).send({ error: "Factoree repeats the check of this finding now" });
      // docs/specs/qa-finding-recheck.md. A run can start from it, so the check must still fail on the default branch.
      if (isDelegable(finding)) {
        if (dependencies.scheduler === null) return reply.code(503).send({ error: "Temporal is unreachable" });
        const [by, owner] = [await nameOf(request), qaRecheckWorkflowId(finding.id)];
        if (!(await sweeps.requestRecheck(finding.tenantId, finding.id, { by, owner }, new Date()))) return reply.code(409).send({ error: "Factoree repeats the check of this finding now" });
        try {
          await dependencies.scheduler.startRecheck(finding.id, by);
        } catch (failure) {
          await sweeps.endRecheck(finding.id, owner, null);
          logger.warn("the re-check of a QA finding did not start", { finding_id: finding.id, error: String(failure) });
          return reply.code(503).send({ error: "Temporal is unreachable" });
        }
        return reply.send(await detailOf((await viewOf(body.data.linearWorkspaceId, finding.id))!));
      }
      try {
        await createFindingIssue(
          { findings: sweeps, linear: await dependencies.linearIssues(finding.tenantId), upload: dependencies.uploadFile, publicUrl: dependencies.publicUrl, logger, now: new Date() },
          { finding, areaName: finding.areaName, teamId: product.linearTeamId, createdBy: await nameOf(request) },
        );
      } catch (failure) {
        logger.warn("the issue of a QA finding was not created", { finding_id: finding.id, error: String(failure) });
        return reply.code(502).send({ error: `Linear did not create the issue: ${failure instanceof Error ? failure.message : String(failure)}` });
      }
      return reply.send(await detailOf((await viewOf(body.data.linearWorkspaceId, finding.id))!));
    },
  );

  app.post<{ Params: { id: string } }>(
    "/admin/qa/findings/:id/dismiss",
    { schema: { tags: TAGS, operationId: "dismissQaFinding", summary: "Dismiss a QA finding", description: "A later sweep does not show the finding again.", security: SESSION_SECURITY, params: idParams, body: schemaOf(dismissBodySchema), response: changed } },
    async (request, reply) => {
      const body = dismissBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const finding = await viewOf(body.data.linearWorkspaceId, request.params.id);
      if (finding === null) return reply.code(404).send({ error: "finding not found" });
      if (!(await sweeps.dismiss(finding.tenantId, finding.id, body.data.reason, await nameOf(request), new Date()))) return reply.code(409).send({ error: "only an open finding with a result, no issue and no running check can be dismissed" });
      return reply.send(await detailOf((await viewOf(body.data.linearWorkspaceId, finding.id))!));
    },
  );
};
