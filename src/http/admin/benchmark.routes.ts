import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DEFAULT_TRIALS_PER_PAIR, MAX_CONFIGURATIONS, MAX_PAST_RUNS, MAX_TRIALS_PER_PAIR, MIN_CONFIGURATIONS, proposePastRuns, type BenchmarkConfiguration } from "~/domain/benchmark/benchmark.js";
import { AGENT_RUNNERS, effortProblem, modelProblem, resolveRole } from "~/domain/products/agent-settings.js";
import type { ProductRecord, ProductRegistry } from "~/domain/products/product-registry.js";
import type { RepositoryRegistry } from "~/domain/products/repository-registry.js";
import type { TenantRegistry } from "~/domain/products/tenant-registry.js";
import { hasRoomForTrial } from "~/domain/runs/provider-selection.js";
import type { SandboxProviderStore } from "~/domain/settings/sandbox-providers.js";
import type { BenchmarkView, PastRunCandidate, PrismaBenchmarkStore } from "~/persistence/prisma/benchmark.prisma.js";
import type { Logger } from "~/telemetry/logger.js";
import type { BenchmarkStarter } from "~/temporal/benchmark-starter.js";
import { principalOf } from "../auth/admin-guard.js";
import { errorSchema, schemaOf, SESSION_SECURITY, useSchemasAsDocumentation } from "../openapi.js";

const TAGS = ["benchmark"];

const workspaceQuerySchema = z.object({ linearWorkspaceId: z.string().min(1) });
const workspaceQuery = schemaOf(workspaceQuerySchema);
const workspaceBodySchema = workspaceQuerySchema.strict();
const idParams = schemaOf(z.object({ id: z.string() }));
const listQuerySchema = workspaceQuerySchema.extend({ productId: z.string().min(1).optional() });

const configurationSchema = z.object({
  runner: z.enum(AGENT_RUNNERS),
  /** Null is the default model of the runner. */
  model: z.string().trim().min(1).max(200).nullable(),
  /** Null is the default effort of the model. */
  effort: z.string().trim().min(1).max(50).nullable(),
});

const startBodySchema = workspaceQuerySchema
  .extend({
    /** The configurations to compare with the current one of the product, which Factoree puts first. */
    configurations: z.array(configurationSchema.strict()).min(MIN_CONFIGURATIONS - 1).max(MAX_CONFIGURATIONS - 1),
    trialsPerPair: z.number().int().min(1).max(MAX_TRIALS_PER_PAIR).default(DEFAULT_TRIALS_PER_PAIR),
    costCapUsd: z.number().positive().max(100_000),
    runIds: z.array(z.string().min(1)).min(1).max(MAX_PAST_RUNS),
  })
  .strict();

const pastRunSchema = z.object({
  runId: z.string(),
  title: z.string().nullable(),
  url: z.string().nullable(),
  createdAt: z.string(),
  repositoryFullName: z.string().nullable(),
  repairs: z.number(),
  /** What its implementer and reviewer cost, or null when a session recorded no cost. */
  costUsd: z.number().nullable(),
  /** False for a run from before Factoree counted the messages of a person. */
  messagesRecorded: z.boolean(),
  /** `pending` until Factoree read its input again. */
  result: z.enum(["pending", "qualifies", "refused"]),
  /** Why it is refused, or null. */
  reason: z.string().nullable(),
});

const setupSchema = z.object({
  /** The current implementer of the product, the first configuration of each benchmark. */
  current: configurationSchema,
  /** `none` before the first check, and when Temporal holds no check any more. */
  check: z.enum(["none", "running", "done"]),
  checkedAt: z.string().nullable(),
  pastRuns: z.array(pastRunSchema),
  /** The runs that Factoree proposes, with and without repairs. */
  proposed: z.array(z.string()),
  /** The repositories for which no sandbox provider has room for a trial beside a full run. */
  noRoomFor: z.array(z.string()),
  /** The benchmark of the product that runs now, or null. */
  runningId: z.string().nullable(),
  /** False: the trials keep no transcript. */
  keepTranscripts: z.boolean(),
});

const summarySchema = z.object({
  id: z.string(),
  productId: z.string(),
  productName: z.string(),
  status: z.enum(["running", "finished", "stopped", "failed"]),
  reason: z.string().nullable(),
  configurations: z.array(configurationSchema),
  trialsPerPair: z.number(),
  costCapUsd: z.number(),
  estimatedCostUsd: z.number().nullable(),
  spentUsd: z.number(),
  pastRuns: z.number(),
  trials: z.object({ total: z.number(), open: z.number(), running: z.number(), passed: z.number(), failed: z.number(), notRun: z.number() }),
  startedBy: z.string(),
  stoppedBy: z.string().nullable(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
});

const detailSchema = summarySchema.extend({
  rows: z.array(z.object({ id: z.string(), runId: z.string(), title: z.string().nullable(), url: z.string().nullable(), repairs: z.number(), messagesRecorded: z.boolean() })),
  results: z.array(
    z.object({
      id: z.string(),
      /** The row, as `rows` names it. */
      pastRunId: z.string(),
      /** The column, as the index in `configurations`. */
      configuration: z.number(),
      number: z.number(),
      status: z.enum(["open", "running", "passed", "failed", "not_run"]),
      reason: z.string().nullable(),
      starts: z.number(),
      repairs: z.number().nullable(),
      costUsd: z.number().nullable(),
      durationMs: z.number().nullable(),
      runId: z.string().nullable(),
    }),
  ),
});

const trialSchema = z.object({
  runId: z.string().nullable(),
  /** The diff of its last start, or null when it wrote none or the retention deleted it. */
  patch: z.string().nullable(),
  /** The checks of its last attempt that did not pass. */
  failedChecks: z.array(z.object({ name: z.string(), detail: z.string() })),
});

const toSummary = (view: BenchmarkView): z.infer<typeof summarySchema> => {
  const count = (status: string): number => view.trials.filter((trial) => trial.status === status).length;
  return {
    id: view.id,
    productId: view.productId,
    productName: view.productName,
    status: view.status,
    reason: view.reason,
    configurations: view.configurations,
    trialsPerPair: view.trialsPerPair,
    costCapUsd: view.costCapUsd,
    estimatedCostUsd: view.estimatedCostUsd,
    spentUsd: view.spentUsd,
    pastRuns: view.pastRuns.length,
    trials: { total: view.trials.length, open: count("open"), running: count("running"), passed: count("passed"), failed: count("failed"), notRun: count("not_run") },
    startedBy: view.startedBy,
    stoppedBy: view.stoppedBy,
    startedAt: view.startedAt.toISOString(),
    endedAt: view.endedAt?.toISOString() ?? null,
  };
};

const toDetail = (view: BenchmarkView): z.infer<typeof detailSchema> => ({
  ...toSummary(view),
  rows: view.pastRuns,
  results: view.trials.map(({ lastRunId, ...trial }) => ({ ...trial, runId: lastRunId })),
});

const sameConfiguration = (left: BenchmarkConfiguration, right: BenchmarkConfiguration): boolean => left.runner === right.runner && left.model === right.model && left.effort === right.effort;

export interface BenchmarkRouteDependencies {
  tenants: Pick<TenantRegistry, "findByWorkspace">;
  products: Pick<ProductRegistry, "findById">;
  repositories: Pick<RepositoryRegistry, "findByFullName">;
  sandboxProviders: Pick<SandboxProviderStore, "list">;
  benchmarks: PrismaBenchmarkStore;
  /** Null on a server with no Temporal client, such as the OpenAPI build. */
  starter: BenchmarkStarter | null;
  userName: (userId: string) => Promise<string | null>;
  logger: Logger;
}

/** docs/specs/benchmark.md. The past runs of a product, the start and the stop of a benchmark, and its results. */
export const registerBenchmarkRoutes = (app: FastifyInstance, dependencies: BenchmarkRouteDependencies): void => {
  useSchemasAsDocumentation(app);
  const { benchmarks, logger } = dependencies;

  const tenantOf = (linearWorkspaceId: string) => dependencies.tenants.findByWorkspace(linearWorkspaceId);
  const productOf = async (linearWorkspaceId: string, productId: string): Promise<ProductRecord | null> => {
    const tenant = await tenantOf(linearWorkspaceId);
    return tenant ? dependencies.products.findById(tenant.id, productId) : null;
  };

  /** The repositories of these runs for which no trial can ever start. */
  const noRoomFor = async (product: ProductRecord, runs: readonly PastRunCandidate[]): Promise<string[]> => {
    const providers = await dependencies.sandboxProviders.list();
    const names = [...new Set(runs.flatMap((run) => (run.repositoryFullName === null ? [] : [run.repositoryFullName])))].toSorted();
    const without: string[] = [];
    for (const name of names) {
      const repository = await dependencies.repositories.findByFullName(product.tenantId, name);
      if (!hasRoomForTrial(providers, product.sandboxProviderIds, repository?.sandboxMinimum ?? null)) without.push(name);
    }
    return without;
  };

  app.get<{ Params: { id: string }; Querystring: { linearWorkspaceId: string } }>(
    "/admin/products/:id/benchmark-setup",
    {
      schema: { tags: TAGS, operationId: "readBenchmarkSetup", summary: "Read the options for a benchmark", description: "Answers the past runs and the configurations that a new benchmark can use.", security: SESSION_SECURITY, params: idParams, querystring: workspaceQuery, response: { 200: schemaOf(setupSchema), 404: errorSchema, 502: errorSchema } },
    },
    async (request, reply) => {
      const product = await productOf(request.query.linearWorkspaceId, request.params.id);
      if (product === null) return reply.code(404).send({ error: "product not found" });
      let found: Awaited<ReturnType<BenchmarkStarter["checks"]>> = null;
      try {
        found = (await dependencies.starter?.checks(product.id)) ?? null;
      } catch (error) {
        logger.warn("the check of the past runs did not read", { product_id: product.id, error: String(error) });
        return reply.code(502).send({ error: "Factoree could not read the check of the past runs. The worker must run." });
      }
      const checks = new Map((found?.checks ?? []).map((check) => [check.runId, check]));
      const candidates = found === null ? [] : await benchmarks.candidates(product.tenantId, product.id, new Date());
      const pastRuns = candidates.flatMap((run) => {
        const check = checks.get(run.runId);
        // A run that ended after the check waits for the next one.
        if (check === undefined && (found?.done === true || run.createdAt > found!.startedAt)) return [];
        const result = check === undefined ? ("pending" as const) : check.qualifies ? ("qualifies" as const) : ("refused" as const);
        return [{ ...run, result, reason: check === undefined || check.qualifies ? null : check.reason }];
      });
      const { runner, model, effort } = resolveRole(product, "implementer");
      return reply.send({
        current: { runner, model, effort },
        check: found === null ? "none" : found.done ? "done" : "running",
        checkedAt: found?.startedAt.toISOString() ?? null,
        pastRuns: pastRuns.map(({ runId, title, url, createdAt, repositoryFullName, repairs, costUsd, messagesRecorded, result, reason }) => ({ runId, title, url, createdAt: createdAt.toISOString(), repositoryFullName, repairs, costUsd, messagesRecorded, result, reason })),
        proposed: proposePastRuns(pastRuns.filter((run) => run.result === "qualifies")),
        noRoomFor: await noRoomFor(product, candidates),
        runningId: (await benchmarks.runningOf(product.id))?.id ?? null,
        keepTranscripts: product.keepTranscripts,
      });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/admin/products/:id/benchmark-check",
    {
      schema: { tags: TAGS, operationId: "checkPastRuns", summary: "Check the past runs again", security: SESSION_SECURITY, params: idParams, body: schemaOf(workspaceBodySchema), response: { 202: schemaOf(z.object({ started: z.boolean() })), 400: errorSchema, 404: errorSchema, 502: errorSchema } },
    },
    async (request, reply) => {
      const body = workspaceBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const product = await productOf(body.data.linearWorkspaceId, request.params.id);
      if (product === null) return reply.code(404).send({ error: "product not found" });
      if (dependencies.starter === null) return reply.code(502).send({ error: "this server has no Temporal client" });
      try {
        await dependencies.starter.startCheck({ tenantId: product.tenantId, productId: product.id });
      } catch (error) {
        logger.warn("the check of the past runs did not start", { product_id: product.id, error: String(error) });
        return reply.code(502).send({ error: "Temporal did not start the check" });
      }
      return reply.code(202).send({ started: true });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/admin/products/:id/benchmarks",
    {
      schema: { tags: TAGS, operationId: "startBenchmark", summary: "Start a benchmark", description: "Refuses while a benchmark of the product runs. The trials cost model tokens.", security: SESSION_SECURITY, params: idParams, body: schemaOf(startBodySchema), response: { 202: schemaOf(z.object({ id: z.string() })), 400: errorSchema, 404: errorSchema, 409: errorSchema, 502: errorSchema } },
    },
    async (request, reply) => {
      const body = startBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const { linearWorkspaceId, trialsPerPair, costCapUsd } = body.data;
      const product = await productOf(linearWorkspaceId, request.params.id);
      if (product === null) return reply.code(404).send({ error: "product not found" });
      if (product.status !== "active") return reply.code(409).send({ error: "the product takes no work" });
      if (dependencies.starter === null) return reply.code(502).send({ error: "this server has no Temporal client" });

      const { runner, model, effort } = resolveRole(product, "implementer");
      const configurations: BenchmarkConfiguration[] = [{ runner, model, effort }, ...body.data.configurations];
      for (const [index, configuration] of configurations.entries()) {
        const problem = (configuration.model === null ? null : modelProblem(configuration.runner, configuration.model)) ?? (configuration.effort === null ? null : effortProblem(configuration.runner, configuration.effort));
        if (problem !== null) return reply.code(400).send({ error: problem });
        if (configurations.slice(0, index).some((other) => sameConfiguration(other, configuration))) return reply.code(400).send({ error: "Two configurations are the same. The first one is the current implementer of the product." });
      }

      const runIds = [...new Set(body.data.runIds)];
      const candidates = await benchmarks.candidates(product.tenantId, product.id, new Date(), runIds);
      const byId = new Map(candidates.map((run) => [run.runId, run]));
      const chosen: PastRunCandidate[] = [];
      for (const runId of runIds) {
        const run = byId.get(runId);
        if (run === undefined || run.refusal !== null) return reply.code(409).send({ error: `The run ${runId.slice(0, 8)} does not qualify. ${run?.refusal ?? "It is no run of the last 60 days that passed its checks."}` });
        chosen.push(run);
      }
      const without = await noRoomFor(product, chosen);
      if (without.length > 0) return reply.code(409).send({ error: `No sandbox provider has room for a trial of ${without.join(", ")} beside a full run.` });

      const startedBy = (await dependencies.userName(principalOf(request).userId)) ?? "a workspace admin";
      const benchmark = await benchmarks.create({ tenantId: product.tenantId, productId: product.id, configurations, trialsPerPair, costCapUsd, startedBy, pastRuns: chosen });
      if (benchmark === null) return reply.code(409).send({ error: "a benchmark of this product runs already" });
      try {
        await dependencies.starter.start(benchmark.id);
      } catch (error) {
        logger.warn("a benchmark did not start", { benchmark_id: benchmark.id, error: String(error) });
        await benchmarks.finish(benchmark.id, "failed", "Temporal did not start the benchmark.", new Date());
        return reply.code(502).send({ error: "Temporal did not start the benchmark" });
      }
      return reply.code(202).send({ id: benchmark.id });
    },
  );

  app.get<{ Querystring: { linearWorkspaceId: string; productId?: string } }>(
    "/admin/benchmarks",
    { schema: { tags: TAGS, operationId: "listBenchmarks", summary: "List the benchmarks", security: SESSION_SECURITY, querystring: schemaOf(listQuerySchema), response: { 200: schemaOf(z.object({ benchmarks: z.array(summarySchema) })), 400: errorSchema, 404: errorSchema } } },
    async (request, reply) => {
      const query = listQuerySchema.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      const tenant = await tenantOf(query.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      return reply.send({ benchmarks: (await benchmarks.list(tenant.id, query.data.productId)).map(toSummary) });
    },
  );

  app.get<{ Params: { id: string }; Querystring: { linearWorkspaceId: string } }>(
    "/admin/benchmarks/:id",
    { schema: { tags: TAGS, operationId: "readBenchmark", summary: "Read a benchmark", security: SESSION_SECURITY, params: idParams, querystring: workspaceQuery, response: { 200: schemaOf(detailSchema), 404: errorSchema } } },
    async (request, reply) => {
      const tenant = await tenantOf(request.query.linearWorkspaceId);
      const view = tenant ? await benchmarks.view(tenant.id, request.params.id) : null;
      return view === null ? reply.code(404).send({ error: "benchmark not found" }) : reply.send(toDetail(view));
    },
  );

  app.get<{ Params: { id: string }; Querystring: { linearWorkspaceId: string } }>(
    "/admin/benchmark-trials/:id",
    { schema: { tags: TAGS, operationId: "readBenchmarkTrial", summary: "Read a benchmark trial", description: "Answers the patch and the failed checks.", security: SESSION_SECURITY, params: idParams, querystring: workspaceQuery, response: { 200: schemaOf(trialSchema), 404: errorSchema } } },
    async (request, reply) => {
      const tenant = await tenantOf(request.query.linearWorkspaceId);
      const trial = tenant ? await benchmarks.trialDetail(tenant.id, request.params.id) : null;
      if (trial === null) return reply.code(404).send({ error: "trial not found" });
      return reply.send({ runId: trial.runId, patch: trial.patchBase64 === null ? null : Buffer.from(trial.patchBase64, "base64").toString("utf8"), failedChecks: trial.failedChecks });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/admin/benchmarks/:id/stop",
    { schema: { tags: TAGS, operationId: "stopBenchmark", summary: "Stop a benchmark", description: "Also stops its running trials.", security: SESSION_SECURITY, params: idParams, body: schemaOf(workspaceBodySchema), response: { 202: schemaOf(z.object({ stoppedBy: z.string() })), 400: errorSchema, 404: errorSchema, 409: errorSchema, 502: errorSchema } } },
    async (request, reply) => {
      const body = workspaceBodySchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const tenant = await tenantOf(body.data.linearWorkspaceId);
      const view = tenant ? await benchmarks.view(tenant.id, request.params.id) : null;
      if (view === null) return reply.code(404).send({ error: "benchmark not found" });
      if (view.status !== "running") return reply.code(409).send({ error: "the benchmark ended already" });
      if (dependencies.starter === null) return reply.code(502).send({ error: "this server has no Temporal client" });
      const stoppedBy = (await dependencies.userName(principalOf(request).userId)) ?? "a workspace admin";
      await benchmarks.recordStop(view.id, stoppedBy);
      try {
        // With no workflow, nothing else ends the benchmark. The reaper deletes what it left.
        if (!(await dependencies.starter.stop(view.id))) await benchmarks.finish(view.id, "stopped", null, new Date());
      } catch (error) {
        logger.warn("a benchmark did not stop", { benchmark_id: view.id, error: String(error) });
        return reply.code(502).send({ error: "Temporal did not take the stop" });
      }
      return reply.code(202).send({ stoppedBy });
    },
  );
};
