import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { OpenErrorTool } from "~/adapters/error-tools/index.js";
import type { LinearIssueCreator } from "~/adapters/linear/linear-issues.js";
import { createProductionErrorIssue } from "~/domain/error-watch/create-issue.js";
import { ErrorToolError } from "~/domain/error-watch/error-tool.js";
import {
  CHOSEN_AS,
  DEPLOY_RESULTS,
  ERROR_STATES,
  ERROR_TOOLS,
  INVESTIGATION_OUTCOMES,
  PRODUCTION_ERROR_LABEL,
  PRODUCTION_ERROR_RISK_CAP,
  REPOSITORY_MATCHES,
  type ErrorInvestigationRecord,
  type ErrorSourceRecord,
} from "~/domain/error-watch/error-watch.js";
import type { ReproductionRecord } from "~/domain/error-watch/investigation.js";
import { repositoryOfService } from "~/domain/error-watch/repository-match.js";
import { errorSourceInputSchema } from "~/domain/error-watch/source-settings.js";
import { isMember } from "~/domain/products/membership.js";
import type { ProductRecord, ProductRegistry } from "~/domain/products/product-registry.js";
import type { RepositoryRegistry } from "~/domain/products/repository-registry.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import type { TenantRegistry } from "~/domain/products/tenant-registry.js";
import { DEFAULT_RISK_CAPS } from "~/domain/refinement/risk.js";
import type { PrismaErrorWatchStore, ProductionErrorView } from "~/persistence/prisma/error-watch.prisma.js";
import type { Logger } from "~/telemetry/logger.js";
import { Redactor } from "~/telemetry/redaction.js";
import type { ErrorWatchScheduler } from "~/temporal/error-watch-schedule.js";
import { principalOf } from "../auth/admin-guard.js";
import { alertUrlOf, newAlertToken } from "../error-alert.routes.js";
import { actorOf } from "./products.routes.js";
import { errorSchema, schemaOf, SESSION_SECURITY, useSchemasAsDocumentation } from "../openapi.js";

const TAGS = ["errors"];
const PAGE_SIZE = 50;

const workspaceQuerySchema = z.object({ linearWorkspaceId: z.string().min(1) });
const workspaceQuery = schemaOf(workspaceQuerySchema);
const workspaceBodySchema = workspaceQuerySchema.strict();
const idParams = schemaOf(z.object({ id: z.string() }));
const sourceParams = schemaOf(z.object({ id: z.string(), sourceId: z.string() }));

const settingsFields = {
  minEvents: z.number().int().min(1).max(100_000),
  dailyIssueCap: z.number().int().min(0).max(100),
  dailyCostCapUsd: z.number().min(0).max(10_000),
};
export const errorWatchSettingsSchema = z.object(settingsFields);
const settingsBodySchema = errorWatchSettingsSchema.extend({ linearWorkspaceId: z.string().min(1) }).strict();
/** The source has one shape per tool, so it stands in its own field next to the workspace. */
const sourceBodySchema = z.object({ linearWorkspaceId: z.string().min(1), source: errorSourceInputSchema }).strict();
const repositoryBodySchema = z.object({ linearWorkspaceId: z.string().min(1), repository: z.string().min(1) }).strict();

const sourceSchema = z.object({
  id: z.string(),
  productId: z.string(),
  name: z.string(),
  tool: z.enum(ERROR_TOOLS),
  /** The settings of the tool: a region and an account, a URL and an organization, or a site. */
  settings: z.record(z.string(), z.union([z.string(), z.number()])),
  /** The product secret that holds each key, by key name. */
  secrets: z.record(z.string(), z.string()),
  environments: z.array(z.string()),
  serviceRules: z.array(z.object({ service: z.string(), repository: z.string() })),
  enabled: z.boolean(),
  connectedAt: z.string(),
  lastCheckAt: z.string().nullable(),
  /** Why the last check failed, or null after a good one. */
  lastError: z.string().nullable(),
  hasAlertUrl: z.boolean(),
});

const watchSchema = z.object({ settings: errorWatchSettingsSchema, sources: z.array(sourceSchema) });
const savedSourceSchema = z.object({
  source: sourceSchema,
  /** Why the check schedule was not saved, or null. The worker saves it at its next start. */
  scheduleError: z.string().nullable(),
});

const testSchema = z.object({
  ok: z.boolean(),
  /** Why the tool did not answer, or null. */
  reason: z.string().nullable(),
  /** The permission or the secret that is missing, or null. */
  missing: z.string().nullable(),
  /** Each service with its repository. A null match waits for the stack trace or for a person. */
  services: z.array(z.object({ name: z.string(), repository: z.string().nullable(), match: z.enum(["link", "rule"]).nullable() })),
  notes: z.array(z.string()),
});

const investigationSchema = z.object({
  id: z.string(),
  status: z.enum(["running", "finished", "failed"]),
  outcome: z.enum(INVESTIGATION_OUTCOMES).nullable(),
  reason: z.string().nullable(),
  repositoryFullName: z.string(),
  baseSha: z.string().nullable(),
  headSha: z.string().nullable(),
  runner: z.string().nullable(),
  model: z.string().nullable(),
  effort: z.string().nullable(),
  costUsd: z.number().nullable(),
  cause: z.string().nullable(),
  citations: z.array(z.object({ file: z.string(), line: z.number(), text: z.string() })),
  reproduced: z.boolean(),
  reproduction: z
    .object({
      entry: z.record(z.string(), z.unknown()),
      testFile: z.object({ path: z.string(), content: z.string() }).nullable(),
      runs: z.array(z.object({ sha: z.string(), result: z.enum(["failed", "passed", "blocked"]), holdsClass: z.boolean(), reason: z.string() })),
    })
    .nullable(),
  linearIssueIdentifier: z.string().nullable(),
  linearIssueUrl: z.string().nullable(),
  issueCreatedAt: z.string().nullable(),
  /** The person who created the issue, or null for Factoree. */
  issueCreatedBy: z.string().nullable(),
  delegated: z.boolean(),
  issueClosedAt: z.string().nullable(),
  measurements: z.array(z.object({ deployedAt: z.string().nullable(), before: z.number().nullable(), after: z.number().nullable(), result: z.enum(DEPLOY_RESULTS), at: z.string() })),
  followUpStarted: z.boolean(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
});

const errorSummarySchema = z.object({
  id: z.string(),
  productId: z.string(),
  productName: z.string(),
  sourceName: z.string().nullable(),
  tool: z.enum(ERROR_TOOLS),
  errorClass: z.string(),
  message: z.string().nullable(),
  service: z.string().nullable(),
  url: z.string().nullable(),
  state: z.enum(ERROR_STATES),
  stateAt: z.string(),
  chosenAs: z.enum(CHOSEN_AS).nullable(),
  /** Why a waiting error does not start, or null. */
  waitReason: z.string().nullable(),
  repositoryFullName: z.string().nullable(),
  repositoryMatch: z.enum(REPOSITORY_MATCHES).nullable(),
  /** The events of the last 14 days. */
  events: z.number(),
  users: z.number(),
  firstSeenAt: z.string(),
  lastSeenAt: z.string(),
  costUsd: z.number(),
  issue: z.object({ identifier: z.string(), url: z.string() }).nullable(),
  deployResult: z.enum(DEPLOY_RESULTS).nullable(),
});

const errorDetailSchema = errorSummarySchema.extend({
  /** The redacted text of one event. It is null after its retention. */
  details: z
    .object({ occurredAt: z.string().nullable(), release: z.string().nullable(), stackTrace: z.string().nullable(), facts: z.string().nullable(), trace: z.string().nullable(), logs: z.string().nullable() })
    .nullable(),
  investigations: z.array(investigationSchema),
  /** The repositories that a person can choose. */
  repositories: z.array(z.string()),
});

const listQuerySchema = z.object({
  linearWorkspaceId: z.string().min(1),
  productId: z.string().min(1).optional(),
  /** One state, or `all`. Absent leaves out the errors with too few events. */
  state: z.enum([...ERROR_STATES, "all"]).optional(),
  offset: z.coerce.number().int().min(0).default(0),
});

const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString());

const toSource = (source: ErrorSourceRecord): z.infer<typeof sourceSchema> => ({
  id: source.id,
  productId: source.productId,
  name: source.name,
  tool: source.tool,
  settings: source.settings as Record<string, string | number>,
  secrets: source.secrets,
  environments: source.environments,
  serviceRules: source.serviceRules,
  enabled: source.enabled,
  connectedAt: source.connectedAt.toISOString(),
  lastCheckAt: iso(source.lastCheckAt),
  lastError: source.lastError,
  hasAlertUrl: source.hasAlertUrl,
});

const toInvestigation = (record: ErrorInvestigationRecord): z.infer<typeof investigationSchema> => {
  const reproduction = record.reproduction as ReproductionRecord | null;
  return {
    id: record.id,
    status: record.status,
    outcome: record.outcome,
    reason: record.reason,
    repositoryFullName: record.repositoryFullName,
    baseSha: record.baseSha,
    headSha: record.headSha,
    runner: record.runner,
    model: record.model,
    effort: record.effort,
    costUsd: record.costUsd,
    cause: record.cause,
    citations: record.citations,
    reproduced: record.reproduced,
    reproduction: reproduction === null ? null : { entry: reproduction.entry, testFile: reproduction.testFile, runs: reproduction.runs },
    linearIssueIdentifier: record.linearIssueIdentifier,
    linearIssueUrl: record.linearIssueUrl,
    issueCreatedAt: iso(record.issueCreatedAt),
    issueCreatedBy: record.issueCreatedBy,
    delegated: record.delegated,
    issueClosedAt: iso(record.issueClosedAt),
    measurements: record.measurements.map(({ deployedAt, before, after, result, at }) => ({ deployedAt, before, after, result, at })),
    followUpStarted: record.followUpWorkflowId !== null,
    startedAt: record.startedAt.toISOString(),
    endedAt: iso(record.endedAt),
  };
};

const toSummary = (error: ProductionErrorView): z.infer<typeof errorSummarySchema> => ({
  id: error.id,
  productId: error.productId,
  productName: error.productName,
  sourceName: error.sourceName,
  tool: error.tool,
  errorClass: error.errorClass,
  message: error.message,
  service: error.service,
  url: error.url,
  state: error.state,
  stateAt: error.stateAt.toISOString(),
  chosenAs: error.chosenAs,
  waitReason: error.waitReason,
  repositoryFullName: error.repositoryFullName,
  repositoryMatch: error.repositoryMatch,
  events: error.events,
  users: error.users,
  firstSeenAt: error.firstSeenAt.toISOString(),
  lastSeenAt: error.lastSeenAt.toISOString(),
  costUsd: error.costUsd,
  issue:
    error.investigation?.linearIssueIdentifier == null || error.investigation.linearIssueUrl === null
      ? null
      : { identifier: error.investigation.linearIssueIdentifier, url: error.investigation.linearIssueUrl },
  deployResult: error.investigation?.deployResult ?? null,
});

const SCHEDULE_NOT_SAVED = "Factoree saved the source, and Temporal did not save its schedule. The worker saves it at its next start.";

export interface ErrorWatchRouteDependencies {
  tenants: Pick<TenantRegistry, "findByWorkspace">;
  products: Pick<ProductRegistry, "findById" | "updatePolicy">;
  repositories: Pick<RepositoryRegistry, "listByProduct">;
  secrets: Pick<SecretStore, "get">;
  errors: PrismaErrorWatchStore;
  openTool: OpenErrorTool;
  /** Null on a server with no Temporal client, such as the OpenAPI build. */
  scheduler: ErrorWatchScheduler | null;
  linearIssues: (tenantId: string) => Promise<Pick<LinearIssueCreator, "createIssue">>;
  publicUrl: string;
  userName: (userId: string) => Promise<string | null>;
  logger: Logger;
}

/** docs/specs/error-watch.md. The error sources and limits of a product, and the Errors page. */
export const registerErrorWatchRoutes = (app: FastifyInstance, dependencies: ErrorWatchRouteDependencies): void => {
  useSchemasAsDocumentation(app);
  const { errors } = dependencies;

  const tenantOf = (linearWorkspaceId: string) => dependencies.tenants.findByWorkspace(linearWorkspaceId);

  const productOf = async (linearWorkspaceId: string, productId: string): Promise<ProductRecord | null> => {
    const tenant = await tenantOf(linearWorkspaceId);
    return tenant ? dependencies.products.findById(tenant.id, productId) : null;
  };

  const nameOf = async (request: FastifyRequest): Promise<string> => (await dependencies.userName(principalOf(request).userId)) ?? "a workspace admin";

  const membersOf = async (tenantId: string, productId: string): Promise<string[]> =>
    (await dependencies.repositories.listByProduct(productId))
      .filter((repository) => repository.tenantId === tenantId && isMember(repository) && repository.absentSince === null)
      .map((repository) => repository.fullName)
      .toSorted();

  /** The schedule follows the stored sources. The stored sources stay when Temporal does not answer. */
  const reconcile = async (productId: string): Promise<string | null> => {
    const watched = (await errors.watchedProducts()).some((product) => product.productId === productId);
    if (dependencies.scheduler === null) return watched ? SCHEDULE_NOT_SAVED : null;
    try {
      await dependencies.scheduler.reconcile(productId, watched);
      return null;
    } catch (error) {
      dependencies.logger.warn("the error watch schedule was not saved", { product_id: productId, error: String(error) });
      return SCHEDULE_NOT_SAVED;
    }
  };

  app.get<{ Params: { id: string }; Querystring: { linearWorkspaceId: string } }>(
    "/admin/products/:id/error-watch",
    { schema: { tags: TAGS, operationId: "readErrorWatch", summary: "Read the error watch settings", description: "Answers the limits and the error sources.", security: SESSION_SECURITY, params: idParams, querystring: workspaceQuery, response: { 200: schemaOf(watchSchema), 404: errorSchema } } },
    async (request, reply) => {
      const product = await productOf(request.query.linearWorkspaceId, request.params.id);
      const settings = product === null ? null : await errors.settings(product.id);
      if (product === null || settings === null) return reply.code(404).send({ error: "product not found" });
      return reply.send({ settings, sources: (await errors.sources(product.tenantId, product.id)).map(toSource) });
    },
  );

  app.put<{ Params: { id: string } }>(
    "/admin/products/:id/error-watch",
    {
      schema: { tags: TAGS, operationId: "updateErrorWatch", summary: "Change the error watch limits", security: SESSION_SECURITY, params: idParams, body: schemaOf(settingsBodySchema), response: { 200: schemaOf(errorWatchSettingsSchema), 400: errorSchema, 404: errorSchema } },
    },
    async (request, reply) => {
      const body = settingsBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const { linearWorkspaceId, ...settings } = body.data;
      const product = await productOf(linearWorkspaceId, request.params.id);
      if (product === null || !(await errors.updateSettings(product.tenantId, product.id, settings))) return reply.code(404).send({ error: "product not found" });
      return reply.send(settings);
    },
  );

  app.post<{ Params: { id: string } }>(
    "/admin/products/:id/error-sources",
    {
      schema: {
        tags: TAGS,
        operationId: "createErrorSource",
        summary: "Add an error source",
        description: "Also updates the schedule.",
        security: SESSION_SECURITY,
        params: idParams,
        body: schemaOf(sourceBodySchema),
        response: { 201: schemaOf(savedSourceSchema), 400: errorSchema, 404: errorSchema, 409: errorSchema },
      },
    },
    async (request, reply) => {
      const body = sourceBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const product = await productOf(body.data.linearWorkspaceId, request.params.id);
      if (product === null) return reply.code(404).send({ error: "product not found" });
      const first = (await errors.sources(product.tenantId, product.id)).length === 0;
      const created = await errors.createSource(product.tenantId, product.id, body.data.source);
      if (created === null) return reply.code(409).send({ error: `the product already has an error source named ${body.data.source.name}` });
      // No person approved the text of an error, so a person merges its fix unless an operator raises the cap.
      const caps = product.riskCaps ?? DEFAULT_RISK_CAPS;
      if (first && !Object.keys(caps).some((label) => label.trim().toLowerCase() === PRODUCTION_ERROR_LABEL)) {
        await dependencies.products.updatePolicy(product.tenantId, product.id, { riskCaps: { ...caps, [PRODUCTION_ERROR_LABEL]: PRODUCTION_ERROR_RISK_CAP } }, actorOf(request));
      }
      return reply.code(201).send({ source: toSource(created), scheduleError: await reconcile(product.id) });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/admin/products/:id/error-sources/test",
    {
      schema: {
        tags: TAGS,
        operationId: "testErrorSource",
        summary: "Test an error source",
        description: "Reads the services with the settings of the body and matches each one to a repository. It saves nothing.",
        security: SESSION_SECURITY,
        params: idParams,
        body: schemaOf(sourceBodySchema),
        response: { 200: schemaOf(testSchema), 400: errorSchema, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const body = sourceBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const product = await productOf(body.data.linearWorkspaceId, request.params.id);
      if (product === null) return reply.code(404).send({ error: "product not found" });
      // A key never reaches the answer, even when the tool echoes it.
      const redactor = new Redactor([]);
      try {
        const tool = await dependencies.openTool(body.data.source, async (name) => {
          const value = await dependencies.secrets.get(product.tenantId, product.id, name);
          if (value !== null) redactor.addSecret(value);
          return value;
        });
        // The services alone need fewer permissions than the errors, so the test reads both.
        const now = new Date();
        await tool.errorsIn({ from: new Date(now.getTime() - 60 * 60_000), to: now });
        const { services, notes } = await tool.services();
        const repositories = await membersOf(product.tenantId, product.id);
        return await reply.send({
          ok: true,
          reason: null,
          missing: null,
          services: services.map((service) => {
            const match = repositoryOfService({ service: service.name, linked: service.repositories, rules: body.data.source.serviceRules, repositories });
            return { name: service.name, repository: match?.repository ?? null, match: match === null ? null : match.match === "link" ? ("link" as const) : ("rule" as const) };
          }),
          notes: notes.map((note) => redactor.redactText(note)),
        });
      } catch (failure) {
        if (!(failure instanceof ErrorToolError)) throw failure;
        return reply.send({ ok: false, reason: redactor.redactText(failure.message), missing: failure.missing, services: [], notes: [] });
      }
    },
  );

  app.put<{ Params: { id: string; sourceId: string } }>(
    "/admin/products/:id/error-sources/:sourceId",
    {
      schema: {
        tags: TAGS,
        operationId: "updateErrorSource",
        summary: "Change an error source",
        description: "Also updates the schedule.",
        security: SESSION_SECURITY,
        params: sourceParams,
        body: schemaOf(sourceBodySchema),
        response: { 200: schemaOf(savedSourceSchema), 400: errorSchema, 404: errorSchema, 409: errorSchema },
      },
    },
    async (request, reply) => {
      const body = sourceBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const source = await sourceOf(body.data.linearWorkspaceId, request.params);
      const updated = source === null ? "not_found" : await errors.updateSource(source.tenantId, source.id, body.data.source);
      if (updated === "not_found") return reply.code(404).send({ error: "error source not found" });
      if (updated === "name_taken") return reply.code(409).send({ error: `the product already has an error source named ${body.data.source.name}` });
      return reply.send({ source: toSource(updated), scheduleError: await reconcile(updated.productId) });
    },
  );

  app.delete<{ Params: { id: string; sourceId: string }; Querystring: { linearWorkspaceId: string } }>(
    "/admin/products/:id/error-sources/:sourceId",
    { schema: { tags: TAGS, operationId: "deleteErrorSource", summary: "Delete an error source", security: SESSION_SECURITY, params: sourceParams, querystring: workspaceQuery, response: { 204: schemaOf(z.null()), 404: errorSchema } } },
    async (request, reply) => {
      const source = await sourceOf(request.query.linearWorkspaceId, request.params);
      if (source === null || !(await errors.removeSource(source.tenantId, source.id))) return reply.code(404).send({ error: "error source not found" });
      await reconcile(source.productId);
      return reply.code(204).send(null);
    },
  );

  app.post<{ Params: { id: string; sourceId: string } }>(
    "/admin/products/:id/error-sources/:sourceId/alert-url",
    {
      schema: {
        tags: TAGS,
        operationId: "createErrorAlertUrl",
        summary: "Create an alert URL",
        description: "Answers the URL one time. The old URL stops working.",
        security: SESSION_SECURITY,
        params: sourceParams,
        body: schemaOf(workspaceBodySchema),
        response: { 201: schemaOf(z.object({ url: z.string() })), 400: errorSchema, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const body = workspaceBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const source = await sourceOf(body.data.linearWorkspaceId, request.params);
      if (source === null) return reply.code(404).send({ error: "error source not found" });
      const { token, sha256 } = newAlertToken();
      await errors.setAlertToken(source.tenantId, source.id, sha256);
      return reply.code(201).send({ url: alertUrlOf(dependencies.publicUrl, source.id, token) });
    },
  );

  app.delete<{ Params: { id: string; sourceId: string }; Querystring: { linearWorkspaceId: string } }>(
    "/admin/products/:id/error-sources/:sourceId/alert-url",
    { schema: { tags: TAGS, operationId: "deleteErrorAlertUrl", summary: "Delete the alert URL", security: SESSION_SECURITY, params: sourceParams, querystring: workspaceQuery, response: { 204: schemaOf(z.null()), 404: errorSchema } } },
    async (request, reply) => {
      const source = await sourceOf(request.query.linearWorkspaceId, request.params);
      if (source === null) return reply.code(404).send({ error: "error source not found" });
      await errors.setAlertToken(source.tenantId, source.id, null);
      return reply.code(204).send(null);
    },
  );

  app.get<{ Querystring: { linearWorkspaceId: string; productId?: string; state?: string; offset?: number } }>(
    "/admin/errors",
    {
      schema: {
        tags: TAGS,
        operationId: "listProductionErrors",
        summary: "List the production errors",
        security: SESSION_SECURITY,
        querystring: schemaOf(listQuerySchema),
        response: { 200: schemaOf(z.object({ errors: z.array(errorSummarySchema), total: z.number(), pageSize: z.number() })), 400: errorSchema, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const query = listQuerySchema.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      const tenant = await tenantOf(query.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const { state, productId, offset } = query.data;
      const states = state === "all" ? undefined : state === undefined ? ERROR_STATES.filter((candidate) => candidate !== "seen") : [state];
      const page = await errors.list(tenant.id, { productId, states, limit: PAGE_SIZE, offset });
      return reply.send({ errors: page.errors.map(toSummary), total: page.total, pageSize: PAGE_SIZE });
    },
  );

  app.get<{ Params: { id: string }; Querystring: { linearWorkspaceId: string } }>(
    "/admin/errors/:id",
    { schema: { tags: TAGS, operationId: "readProductionError", summary: "Read a production error", security: SESSION_SECURITY, params: idParams, querystring: workspaceQuery, response: { 200: schemaOf(errorDetailSchema), 404: errorSchema } } },
    async (request, reply) => {
      const detail = await detailOf(request.query.linearWorkspaceId, request.params.id);
      return detail === null ? reply.code(404).send({ error: "error not found" }) : reply.send(detail);
    },
  );

  const changed = { 200: schemaOf(errorDetailSchema), 400: errorSchema, 404: errorSchema, 409: errorSchema };

  app.post<{ Params: { id: string } }>(
    "/admin/errors/:id/repository",
    { schema: { tags: TAGS, operationId: "chooseErrorRepository", summary: "Set the repository of an error", security: SESSION_SECURITY, params: idParams, body: schemaOf(repositoryBodySchema), response: changed } },
    async (request, reply) => {
      const body = repositoryBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const tenant = await tenantOf(body.data.linearWorkspaceId);
      const error = tenant ? await errors.view(tenant.id, request.params.id) : null;
      if (error === null) return reply.code(404).send({ error: "error not found" });
      if (!(await membersOf(error.tenantId, error.productId)).includes(body.data.repository)) return reply.code(400).send({ error: `${body.data.repository} is no repository of the product` });
      if (!(await errors.chooseRepository(error.tenantId, error.id, body.data.repository, new Date()))) return reply.code(409).send({ error: "this error waits for no repository" });
      return reply.send(await detailOf(body.data.linearWorkspaceId, error.id));
    },
  );

  app.post<{ Params: { id: string } }>(
    "/admin/errors/:id/issue",
    {
      schema: { tags: TAGS, operationId: "createErrorIssue", summary: "Create an issue from an error", description: "Creates the Linear issue of an inconclusive error. It does not delegate it.", security: SESSION_SECURITY, params: idParams, body: schemaOf(workspaceBodySchema), response: { ...changed, 502: errorSchema } },
    },
    async (request, reply) => {
      const body = workspaceBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const tenant = await tenantOf(body.data.linearWorkspaceId);
      const error = tenant ? await errors.view(tenant.id, request.params.id) : null;
      if (error === null) return reply.code(404).send({ error: "error not found" });
      const investigation = error.investigation;
      if (error.state !== "inconclusive" || investigation === null) return reply.code(409).send({ error: "only an inconclusive error takes an issue from a person" });
      const product = await dependencies.products.findById(error.tenantId, error.productId);
      if (product === null) return reply.code(404).send({ error: "product not found" });
      const createdBy = await nameOf(request);
      try {
        await createProductionErrorIssue(
          { errors, linear: await dependencies.linearIssues(error.tenantId), logger: dependencies.logger, now: new Date() },
          { investigation, error, teamId: product.linearTeamId, delegate: false, createdBy },
        );
      } catch (failure) {
        dependencies.logger.warn("the issue of a production error was not created", { error_id: error.id, error: String(failure) });
        return reply.code(502).send({ error: `Linear did not create the issue: ${failure instanceof Error ? failure.message : String(failure)}` });
      }
      return reply.send(await detailOf(body.data.linearWorkspaceId, error.id));
    },
  );

  app.post<{ Params: { id: string } }>(
    "/admin/errors/:id/dismiss",
    { schema: { tags: TAGS, operationId: "dismissProductionError", summary: "Dismiss a production error", security: SESSION_SECURITY, params: idParams, body: schemaOf(workspaceBodySchema), response: changed } },
    async (request, reply) => {
      const body = workspaceBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const tenant = await tenantOf(body.data.linearWorkspaceId);
      const error = tenant ? await errors.view(tenant.id, request.params.id) : null;
      if (error === null) return reply.code(404).send({ error: "error not found" });
      if (!(await errors.dismiss(error.tenantId, error.id, await nameOf(request), new Date()))) return reply.code(409).send({ error: "this error has an issue or a running investigation" });
      return reply.send(await detailOf(body.data.linearWorkspaceId, error.id));
    },
  );

  async function sourceOf(linearWorkspaceId: string, params: { id: string; sourceId: string }): Promise<ErrorSourceRecord | null> {
    const tenant = await tenantOf(linearWorkspaceId);
    const source = tenant ? await errors.source(tenant.id, params.sourceId) : null;
    return source?.productId === params.id ? source : null;
  }

  async function detailOf(linearWorkspaceId: string, errorId: string): Promise<z.infer<typeof errorDetailSchema> | null> {
    const tenant = await tenantOf(linearWorkspaceId);
    const error = tenant ? await errors.view(tenant.id, errorId) : null;
    if (error === null) return null;
    return { ...toSummary(error), details: error.details, investigations: error.investigations.map(toInvestigation), repositories: await membersOf(error.tenantId, error.productId) };
  }
};
