import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { LinearIssueCreator } from "~/adapters/linear/linear-issues.js";
import type { BuildInfo } from "~/config/build-info.js";
import { AGENT_RUNNERS } from "~/domain/products/agent-settings.js";
import type { TenantRegistry } from "~/domain/products/tenant-registry.js";
import { RETRO_SCHEDULES } from "~/domain/retro/retro-settings.js";
import { SELF_FINDING_KINDS } from "~/domain/self-retro/failure-classes.js";
import { outwardScrub, removalCount } from "~/domain/self-retro/outward-scrub.js";
import { PREDICTION_METRICS, SELF_FINDING_STATUSES } from "~/domain/self-retro/self-finding.js";
import { SELF_IMPROVEMENT_LABEL, selfIssueText } from "~/domain/self-retro/self-improvement.js";
import {
  effectiveSelfRetroCredential,
  selfRetroSettingsInputSchema,
  selfRetroSettingsProblems,
  type SelfRetroCredentialEnv,
  type SelfRetroSettings,
} from "~/domain/self-retro/self-retro-settings.js";
import { modelFamilyOf, renderReport, reportBodyOf, reportFieldsOf, reportSearchUrlOf, reportUrlOf } from "~/domain/self-retro/upstream-report.js";
import type { FactoreePrismaClient } from "~/persistence/prisma/client.js";
import { citedRunFacts, type PrismaSelfRetroSettingsStore, type PrismaSelfRetroStore, type SelfFindingRecord, type SelfRetroRecord } from "~/persistence/prisma/self-retro.prisma.js";
import type { SelfRetroScheduler } from "~/temporal/self-retro-schedule.js";
import type { Logger } from "~/telemetry/logger.js";
import { principalOf } from "../auth/admin-guard.js";
import { errorSchema, schemaOf, SESSION_SECURITY, useSchemasAsDocumentation } from "../openapi.js";

const TAGS = ["self-retro"];
const idParams = schemaOf(z.object({ id: z.string() }));
const PAGE_SIZE = 25;
const TEMPORAL_UNREACHABLE = "Schedule not saved: Temporal is unreachable";
const ADMIN_ONLY = "only a Linear admin of the setup workspace reads or changes the self retro";

const settingsSchema = z.object({
  schedule: z.enum(RETRO_SCHEDULES),
  weekday: z.number(),
  hour: z.number(),
  timeZone: z.string(),
  runner: z.enum(AGENT_RUNNERS).nullable(),
  model: z.string().nullable(),
  effort: z.string().nullable(),
  costCapUsd: z.number(),
  credentialName: z.string().nullable(),
  /** True when a credential is stored or set by FACTOREE_SELF_RETRO_CREDENTIAL. The value never leaves. */
  credentialSet: z.boolean(),
  /** True when FACTOREE_SELF_RETRO_CREDENTIAL sets the credential and locks its fields. */
  credentialLocked: z.boolean(),
  modelHost: z.string().nullable(),
  upstreamReports: z.boolean(),
});

const summarySchema = z.object({
  id: z.string(),
  trigger: z.string(),
  status: z.enum(["running", "succeeded", "failed"]),
  windowStart: z.string().nullable(),
  windowEnd: z.string(),
  promptVersion: z.string(),
  factoreeVersion: z.string(),
  modifiedBuild: z.boolean(),
  tenantCount: z.number(),
  runCount: z.number(),
  costUsd: z.number().nullable(),
  findingCount: z.number(),
  failureMessage: z.string().nullable(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
});

const viewSchema = z.object({
  settings: settingsSchema,
  saved: z.boolean(),
  nextRunAt: z.string().nullable(),
  scheduleError: z.string().nullable(),
  running: summarySchema.nullable(),
  last: summarySchema.nullable(),
  /** The tenants that share their runs. Empty shows "No tenant shares its runs". */
  sharingTenants: z.array(z.object({ id: z.string(), name: z.string() })),
  /** "Predictions held: N of M". */
  predictions: z.object({ held: z.number(), checked: z.number() }),
  /** The product that owns the repository of the running build, or null. Only then "Create issue". */
  factoreeProduct: z.object({ id: z.string(), name: z.string() }).nullable(),
  build: z.object({ version: z.string(), commit: z.string(), upstreamRepository: z.string(), modifiedBuild: z.boolean() }),
});

const metricsSchema = z.object({
  runs: z.number(),
  firstPassRate: z.number().nullable(),
  repairsPerRun: z.number().nullable(),
  hungSessionsPerRun: z.number().nullable(),
  costPerRun: z.number().nullable(),
  humanTouchesPerRun: z.number().nullable(),
});

const findingSchema = z.object({
  id: z.string(),
  selfRetroId: z.string(),
  kind: z.enum(SELF_FINDING_KINDS),
  failureClass: z.string(),
  title: z.string(),
  cause: z.string(),
  change: z.string(),
  runIds: z.array(z.string()),
  citedLines: z.array(z.object({ path: z.string(), line: z.number(), text: z.string() })),
  prediction: z.object({ metric: z.enum(PREDICTION_METRICS), direction: z.enum(["up", "down"]), amount: z.number(), regressions: z.string() }),
  counts: z.object({ runs: z.number(), workItems: z.number(), repairs: z.number(), humanTouches: z.number() }),
  fingerprint: z.string(),
  protectedCore: z.boolean(),
  status: z.enum(SELF_FINDING_STATUSES),
  duplicateOfId: z.string().nullable(),
  revertOfId: z.string().nullable(),
  factoreeVersion: z.string(),
  modifiedBuild: z.boolean(),
  linearIssueIdentifier: z.string().nullable(),
  linearIssueUrl: z.string().nullable(),
  delegated: z.boolean(),
  reportedAt: z.string().nullable(),
  reportedBy: z.string().nullable(),
  dismissReason: z.string().nullable(),
  decidedBy: z.string().nullable(),
  decidedAt: z.string().nullable(),
  predictionRelease: z.string().nullable(),
  predictionState: z.enum(["held", "not_held", "too_few_runs"]).nullable(),
  predictionDetail: z.record(z.string(), z.unknown()).nullable(),
  notSeenSince: z.string().nullable(),
  createdAt: z.string(),
});

const detailSchema = summarySchema.extend({
  factoreeCommit: z.string(),
  runner: z.string().nullable(),
  model: z.string().nullable(),
  outcome: z.string().nullable(),
  durationMs: z.number().nullable(),
  events: z.array(z.object({ kind: z.string(), message: z.string(), at: z.string().nullable() })),
  metrics: z
    .object({
      overall: metricsSchema,
      byRelease: z.array(metricsSchema.extend({ release: z.string().nullable() })),
      byPromptVersion: z.array(metricsSchema.extend({ promptVersion: z.string() })),
    })
    .nullable(),
  findings: z.array(findingSchema),
});

const reportSchema = z.object({
  title: z.string(),
  body: z.string(),
  /** The count of `[removed]` marks, which the dialog highlights. */
  removed: z.number(),
  searchUrl: z.string(),
  upstreamRepository: z.string(),
});

const settingsBodySchema = selfRetroSettingsInputSchema;
const reportBodySchema = z.object({ title: z.string().min(1).max(256), body: z.string().max(60_000) }).strict();
const dismissBodySchema = z.object({ reason: z.string().trim().min(1).max(2_000) }).strict();
const shareQuerySchema = z.object({ linearWorkspaceId: z.string().min(1) });
const shareBodySchema = z.object({ linearWorkspaceId: z.string().min(1), share: z.boolean() }).strict();

const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString());

const toSummary = (retro: SelfRetroRecord) => ({
  id: retro.id,
  trigger: retro.trigger,
  status: retro.status,
  windowStart: iso(retro.windowStart),
  windowEnd: retro.windowEnd.toISOString(),
  promptVersion: retro.promptVersion,
  factoreeVersion: retro.factoreeVersion,
  modifiedBuild: retro.modifiedBuild,
  tenantCount: retro.tenantIds.length,
  runCount: retro.runCount,
  costUsd: retro.costUsd,
  findingCount: retro.findingCount,
  failureMessage: retro.failureMessage,
  startedAt: retro.startedAt.toISOString(),
  endedAt: iso(retro.endedAt),
});

const toFinding = (finding: SelfFindingRecord) => ({
  id: finding.id,
  selfRetroId: finding.selfRetroId,
  kind: finding.kind,
  failureClass: finding.failureClass,
  title: finding.title,
  cause: finding.cause,
  change: finding.change,
  runIds: finding.runIds,
  citedLines: finding.citedLines,
  prediction: finding.prediction,
  counts: finding.counts,
  fingerprint: finding.fingerprint,
  protectedCore: finding.protectedCore,
  status: finding.status,
  duplicateOfId: finding.duplicateOfId,
  revertOfId: finding.revertOfId,
  factoreeVersion: finding.factoreeVersion,
  modifiedBuild: finding.modifiedBuild,
  linearIssueIdentifier: finding.linearIssueIdentifier,
  linearIssueUrl: finding.linearIssueUrl,
  delegated: finding.delegated,
  reportedAt: iso(finding.reportedAt),
  reportedBy: finding.reportedBy,
  dismissReason: finding.dismissReason,
  decidedBy: finding.decidedBy,
  decidedAt: iso(finding.decidedAt),
  predictionRelease: finding.predictionRelease,
  predictionState: finding.predictionState,
  predictionDetail: finding.predictionDetail,
  notSeenSince: finding.notSeenSince,
  createdAt: finding.createdAt.toISOString(),
});

export interface SelfRetroRouteDependencies {
  prisma: FactoreePrismaClient;
  tenants: TenantRegistry;
  settings: PrismaSelfRetroSettingsStore;
  selfRetros: PrismaSelfRetroStore;
  /** Null on a server with no Temporal client: the schedule and Run now answer 503. */
  scheduler: SelfRetroScheduler | null;
  linearIssues: (tenantId: string) => Promise<Pick<LinearIssueCreator, "createIssue">>;
  credentialEnv: SelfRetroCredentialEnv;
  build: BuildInfo;
  redactor: { redactText: (text: string) => string };
  publicUrl: string;
  userName: (userId: string) => Promise<string | null>;
  logger: Logger;
}

/**
 * docs/specs/self-retro.md. The self retro settings and page under Install settings, for an install
 * admin, and the "Share runs with the self retro" switch of each tenant, for its admin. Factoree
 * calls no GitHub API here: "Open on GitHub" is a URL the admin's browser opens.
 */
export const registerSelfRetroRoutes = (app: FastifyInstance, dependencies: SelfRetroRouteDependencies): void => {
  useSchemasAsDocumentation(app);
  const base = dependencies.publicUrl.replace(/\/+$/, "");
  const upstream = dependencies.build.upstreamRepository;

  const denied = (request: FastifyRequest, reply: FastifyReply): FastifyReply | null =>
    principalOf(request).operatorAdmin ? null : reply.code(403).send({ error: ADMIN_ONLY });

  const settingsOf = (settings: SelfRetroSettings) => {
    const credential = effectiveSelfRetroCredential(settings, dependencies.credentialEnv);
    return {
      schedule: settings.schedule,
      weekday: settings.weekday,
      hour: settings.hour,
      timeZone: settings.timeZone,
      runner: settings.runner,
      model: settings.model,
      effort: settings.effort,
      costCapUsd: settings.costCapUsd,
      credentialName: credential?.name ?? settings.credentialName,
      credentialSet: credential !== null,
      credentialLocked: credential?.locked ?? false,
      modelHost: settings.modelHost,
      upstreamReports: settings.upstreamReports,
    };
  };

  const factoreeProduct = () => dependencies.selfRetros.factoreeProduct(upstream);

  const view = async (settings: SelfRetroSettings, scheduleError: string | null) => {
    let nextRunAt: string | null = null;
    let error = scheduleError;
    if (dependencies.scheduler !== null && settings.schedule !== "off") {
      try {
        nextRunAt = iso(await dependencies.scheduler.nextRun());
      } catch {
        error ??= "The schedule could not be read: Temporal is unreachable";
      }
    }
    const [running, last, sharing, predictions, product] = await Promise.all([
      dependencies.selfRetros.running(),
      dependencies.selfRetros.latest(),
      dependencies.settings.sharingTenants(),
      dependencies.selfRetros.predictionTally(),
      factoreeProduct(),
    ]);
    return {
      settings: settingsOf(settings),
      saved: settings.saved,
      nextRunAt,
      scheduleError: error,
      running: running === null ? null : toSummary(running),
      last: last === null ? null : toSummary(last),
      sharingTenants: sharing,
      predictions,
      factoreeProduct: product === null ? null : { id: product.id, name: product.name },
      build: { version: dependencies.build.version, commit: dependencies.build.commit, upstreamRepository: upstream, modifiedBuild: dependencies.build.modifiedBuild },
    };
  };

  const reconcile = async (settings: SelfRetroSettings): Promise<string | null> => {
    if (dependencies.scheduler === null) return settings.schedule === "off" ? null : TEMPORAL_UNREACHABLE;
    try {
      await dependencies.scheduler.reconcile(settings);
      return null;
    } catch (error) {
      dependencies.logger.warn("the self retro schedule was not saved", { error: String(error) });
      return TEMPORAL_UNREACHABLE;
    }
  };

  const byName = async (request: FastifyRequest) => (await dependencies.userName(principalOf(request).userId)) ?? "an admin";

  app.get(
    "/admin/self-retro/settings",
    { schema: { tags: TAGS, operationId: "getSelfRetroSettings", summary: "Read the self retro settings", access: "install-admin", security: SESSION_SECURITY, response: { 200: schemaOf(viewSchema), 403: errorSchema } } },
    async (request, reply) => denied(request, reply) ?? reply.send(await view(await dependencies.settings.read(), null)),
  );

  app.put(
    "/admin/self-retro/settings",
    {
      schema: {
        tags: TAGS,
        operationId: "putSelfRetroSettings",
        summary: "Change the self retro settings",
        description: "Also updates the schedule.",
        access: "install-admin",
        security: SESSION_SECURITY,
        body: schemaOf(settingsBodySchema),
        response: { 200: schemaOf(viewSchema), 400: errorSchema, 403: errorSchema },
      },
    },
    async (request, reply) => {
      if (denied(request, reply) !== null) return reply;
      const body = settingsBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const locked = dependencies.credentialEnv.value !== undefined && dependencies.credentialEnv.value !== "";
      const problems = selfRetroSettingsProblems(body.data, locked);
      if (Object.keys(problems).length > 0) return reply.code(400).send({ error: { fieldErrors: problems } });
      // A locked credential keeps the stored fields as they are.
      const input = locked ? { ...body.data, credential: undefined, credentialName: (await dependencies.settings.read()).credentialName } : body.data;
      const settings = await dependencies.settings.write(input);
      return reply.send(await view(settings, await reconcile(settings)));
    },
  );

  app.post(
    "/admin/self-retro/settings/schedule",
    {
      schema: { tags: TAGS, operationId: "retrySelfRetroSchedule", summary: "Save the self retro schedule again", description: "Use it after Temporal was unreachable during a save.", access: "install-admin", security: SESSION_SECURITY, response: { 200: schemaOf(viewSchema), 403: errorSchema } },
    },
    async (request, reply) => {
      if (denied(request, reply) !== null) return reply;
      const settings = await dependencies.settings.read();
      return reply.send(await view(settings, await reconcile(settings)));
    },
  );

  app.post(
    "/admin/self-retro/run",
    {
      schema: { tags: TAGS, operationId: "runSelfRetroNow", summary: "Start a self retro", access: "install-admin", security: SESSION_SECURITY, response: { 202: schemaOf(z.object({ workflowId: z.string() })), 403: errorSchema, 409: errorSchema, 503: errorSchema } },
    },
    async (request, reply) => {
      if (denied(request, reply) !== null) return reply;
      if ((await dependencies.selfRetros.running()) !== null) return reply.code(409).send({ error: "A self retro is running" });
      if (dependencies.scheduler === null) return reply.code(503).send({ error: "Temporal is unreachable" });
      try {
        const started = await dependencies.scheduler.startNow(new Date());
        if (!started.started) return reply.code(409).send({ error: "A self retro is running" });
        return reply.code(202).send({ workflowId: started.workflowId });
      } catch (error) {
        dependencies.logger.warn("the self retro did not start", { error: String(error) });
        return reply.code(503).send({ error: "Temporal is unreachable" });
      }
    },
  );

  app.get<{ Querystring: { cursor?: string } }>(
    "/admin/self-retros",
    {
      schema: {
        tags: TAGS,
        operationId: "listSelfRetros",
        summary: "List the self retros",
        access: "install-admin",
        security: SESSION_SECURITY,
        querystring: schemaOf(z.object({ cursor: z.string().min(1).optional() })),
        response: { 200: schemaOf(z.object({ selfRetros: z.array(summarySchema), nextCursor: z.string().nullable() })), 403: errorSchema },
      },
    },
    async (request, reply) => {
      if (denied(request, reply) !== null) return reply;
      const page = await dependencies.selfRetros.list(PAGE_SIZE, request.query.cursor);
      return reply.send({ selfRetros: page.items.map(toSummary), nextCursor: page.nextCursor });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/admin/self-retros/:id",
    { schema: { tags: TAGS, operationId: "getSelfRetro", summary: "Read a self retro", access: "install-admin", security: SESSION_SECURITY, params: idParams, response: { 200: schemaOf(detailSchema), 403: errorSchema, 404: errorSchema } } },
    async (request, reply) => {
      if (denied(request, reply) !== null) return reply;
      const retro = await dependencies.selfRetros.get(request.params.id);
      if (retro === null) return reply.code(404).send({ error: "self retro not found" });
      const findings = await dependencies.selfRetros.findings(retro.id);
      return reply.send({
        ...toSummary(retro),
        factoreeCommit: retro.factoreeCommit,
        runner: retro.runner,
        model: retro.model,
        outcome: retro.outcome,
        durationMs: retro.durationMs,
        events: retro.events,
        metrics: retro.metrics,
        findings: findings.map(toFinding),
      });
    },
  );

  const openFinding = async (id: string, reply: FastifyReply): Promise<SelfFindingRecord | null> => {
    const finding = await dependencies.selfRetros.finding(id);
    if (finding === null) {
      await reply.code(404).send({ error: "finding not found" });
      return null;
    }
    if (finding.status !== "proposed" && finding.status !== "reported") {
      await reply.code(409).send({ error: `the finding is ${finding.status.replace("_", " ")}` });
      return null;
    }
    return finding;
  };

  app.post<{ Params: { id: string } }>(
    "/admin/self-retro/findings/:id/issue",
    {
      schema: {
        tags: TAGS,
        operationId: "createSelfFindingIssue",
        summary: "Create an issue from a self finding",
        description: "Creates the issue in the team of the product that owns Factoree. Factoree does not delegate a finding about its protected core.",
        access: "install-admin",
        security: SESSION_SECURITY,
        params: idParams,
        response: { 201: schemaOf(findingSchema), 403: errorSchema, 404: errorSchema, 409: errorSchema, 422: errorSchema, 502: errorSchema },
      },
    },
    async (request, reply) => {
      if (denied(request, reply) !== null) return reply;
      const finding = await openFinding(request.params.id, reply);
      if (finding === null) return reply;
      const product = await factoreeProduct();
      if (product === null) return reply.code(422).send({ error: `No product of this install owns ${upstream}, so "Create issue" is not offered. Use "Report to Factoree".` });
      const runs = await citedRunFacts(dependencies.prisma, finding.runIds);
      // Run links stay for the runs of the Factoree product's own tenant. Other text is scrubbed.
      const runLinks = runs.filter((run) => run.tenantId === product.tenantId).map((run) => `${base}/runs/${run.id}`);
      const text = selfIssueText({
        title: finding.outwardTitle,
        cause: finding.outwardCause,
        change: finding.outwardChange,
        kind: finding.kind,
        failureClass: finding.failureClass,
        fingerprint: finding.fingerprint,
        prediction: finding.prediction,
        citedLines: finding.citedLines,
        protectedCore: finding.protectedCore,
        factoreeVersion: finding.factoreeVersion,
        factoreeCommit: finding.factoreeCommit,
        runLinks,
        selfRetroUrl: `${base}/settings/self-retro/${finding.selfRetroId}`,
      });
      const delegate = !finding.protectedCore;
      // DI-21.448. The claim comes first, so a second request never creates a second issue.
      const previous = await dependencies.selfRetros.claimForIssue(finding.id);
      if (previous === null) return reply.code(409).send({ error: "another request decided the finding first" });
      let issue;
      try {
        issue = await (await dependencies.linearIssues(product.tenantId)).createIssue({ teamId: product.linearTeamId, ...text, delegate, labels: [SELF_IMPROVEMENT_LABEL] });
      } catch (error) {
        await dependencies.selfRetros.releaseClaim(finding.id, previous);
        dependencies.logger.warn("the self finding issue was not created", { finding_id: finding.id, error: String(error) });
        return reply.code(502).send({ error: dependencies.redactor.redactText(error instanceof Error ? error.message : String(error)) });
      }
      if (!(await dependencies.selfRetros.markCreated(finding.id, issue, delegate, await byName(request)))) return reply.code(409).send({ error: "the finding lost its claim before the issue was recorded" });
      return reply.code(201).send(toFinding((await dependencies.selfRetros.finding(finding.id))!));
    },
  );

  /** The report of a finding: the typed fields as they are, the prose scrubbed again for the names the install knows now. */
  const renderedReport = async (finding: SelfFindingRecord) => {
    const known = await dependencies.selfRetros.knownNames(upstream);
    const scrub = (text: string) =>
      outwardScrub(text, { identifiers: [...known.identifiers, ...finding.runIds], names: known.names, sources: [], redact: (value) => dependencies.redactor.redactText(value) });
    const runs = await citedRunFacts(dependencies.prisma, finding.runIds);
    const roles = [...new Set(runs.flatMap((run) => run.sessions.map((session) => `${session.role}: ${session.runner}, ${modelFamilyOf(session.model)}`)))].sort();
    return renderReport(upstream, {
      kind: finding.kind,
      failureClass: finding.failureClass,
      fingerprint: finding.fingerprint,
      factoreeVersion: finding.factoreeVersion,
      factoreeCommit: finding.factoreeCommit,
      modifiedBuild: finding.modifiedBuild,
      title: scrub(finding.outwardTitle),
      cause: scrub(finding.outwardCause),
      change: scrub(finding.outwardChange),
      citedLines: finding.citedLines,
      counts: finding.counts,
      prediction: finding.prediction,
      roles,
    });
  };

  app.get<{ Params: { id: string } }>(
    "/admin/self-retro/findings/:id/report",
    {
      schema: {
        tags: TAGS,
        operationId: "getSelfFindingReport",
        summary: "Preview the upstream report",
        description: "Answers the report with the data of the install removed.",
        access: "install-admin",
        security: SESSION_SECURITY,
        params: idParams,
        response: { 200: schemaOf(reportSchema), 403: errorSchema, 404: errorSchema, 409: errorSchema },
      },
    },
    async (request, reply) => {
      if (denied(request, reply) !== null) return reply;
      if (!(await dependencies.settings.read()).upstreamReports) return reply.code(409).send({ error: "Reports to the Factoree upstream are off in Install settings." });
      const finding = await openFinding(request.params.id, reply);
      if (finding === null) return reply;
      const report = await renderedReport(finding);
      const body = reportBodyOf(report.fields);
      return reply.send({ title: report.title, body, removed: removalCount(`${report.title}\n${body}`), searchUrl: reportSearchUrlOf(upstream, finding.fingerprint), upstreamRepository: upstream });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/admin/self-retro/findings/:id/report",
    {
      schema: {
        tags: TAGS,
        operationId: "openSelfFindingReport",
        summary: "Open the upstream report",
        description: "Answers the GitHub URL that the browser opens. Factoree sends nothing to GitHub.",
        access: "install-admin",
        security: SESSION_SECURITY,
        params: idParams,
        body: schemaOf(reportBodySchema),
        response: { 200: schemaOf(z.object({ url: z.string(), cut: z.boolean(), finding: findingSchema })), 400: errorSchema, 403: errorSchema, 404: errorSchema, 409: errorSchema },
      },
    },
    async (request, reply) => {
      if (denied(request, reply) !== null) return reply;
      const body = reportBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      if (!(await dependencies.settings.read()).upstreamReports) return reply.code(409).send({ error: "Reports to the Factoree upstream are off in Install settings." });
      const finding = await openFinding(request.params.id, reply);
      if (finding === null) return reply;
      const fields = reportFieldsOf(body.data.body);
      // The marker line stays, whatever the admin edited: the upstream triage reads it.
      fields.marker = (await renderedReport(finding)).fields.marker;
      const url = reportUrlOf(upstream, body.data.title, fields);
      if (finding.status === "proposed" && !(await dependencies.selfRetros.markReported(finding.id, await byName(request)))) {
        return reply.code(409).send({ error: "another request decided the finding first" });
      }
      return reply.send({ ...url, finding: toFinding((await dependencies.selfRetros.finding(finding.id))!) });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/admin/self-retro/findings/:id/dismiss",
    {
      schema: {
        tags: TAGS,
        operationId: "dismissSelfFinding",
        summary: "Dismiss a self finding",
        access: "install-admin",
        security: SESSION_SECURITY,
        params: idParams,
        body: schemaOf(dismissBodySchema),
        response: { 200: schemaOf(findingSchema), 400: errorSchema, 403: errorSchema, 409: errorSchema },
      },
    },
    async (request, reply) => {
      if (denied(request, reply) !== null) return reply;
      const body = dismissBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      if (!(await dependencies.selfRetros.dismiss(request.params.id, dependencies.redactor.redactText(body.data.reason), await byName(request)))) {
        return reply.code(409).send({ error: "the finding is not open" });
      }
      return reply.send(toFinding((await dependencies.selfRetros.finding(request.params.id))!));
    },
  );

  // docs/specs/self-retro.md. "Share runs with the self retro", per tenant. The admin guard lets only
  // a Linear admin of the workspace change it.
  app.get<{ Querystring: { linearWorkspaceId: string } }>(
    "/admin/retro/share",
    {
      schema: {
        tags: TAGS,
        operationId: "getSelfRetroShare",
        summary: "Read the self retro share switch",
        security: SESSION_SECURITY,
        querystring: schemaOf(shareQuerySchema),
        response: { 200: schemaOf(z.object({ share: z.boolean() })), 404: errorSchema },
      },
    },
    async (request, reply) => {
      const tenant = await dependencies.tenants.findByWorkspace(request.query.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      return reply.send({ share: await dependencies.settings.shared(tenant.id) });
    },
  );

  app.put(
    "/admin/retro/share",
    {
      schema: {
        tags: TAGS,
        operationId: "putSelfRetroShare",
        summary: "Change the self retro share switch",
        description: "Decides whether the self retro reads the runs of the workspace.",
        security: SESSION_SECURITY,
        body: schemaOf(shareBodySchema),
        response: { 200: schemaOf(z.object({ share: z.boolean() })), 400: errorSchema, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const body = shareBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const tenant = await dependencies.tenants.findByWorkspace(body.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      await dependencies.settings.setShared(tenant.id, body.data.share);
      return reply.send({ share: body.data.share });
    },
  );
};
