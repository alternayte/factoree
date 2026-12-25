import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { TenantRegistry } from "~/domain/products/tenant-registry.js";
import type { ProductRegistry } from "~/domain/products/product-registry.js";
import {
  periodOf,
  pullRequestIdsOf,
  PULL_REQUEST_METRICS,
  MIN_RATE_ITEMS,
  RESULT_PERIOD_DAYS,
  resultsOf,
  runIdsOf,
  type PullRequestMetric,
  type ResultBreakdown,
  type ResultListFilter,
  type ResultNumber,
  type RunMetric,
  type TimeWindow,
} from "~/domain/results/results.js";
import type { PrismaResultsStore } from "~/persistence/prisma/results.prisma.js";
import { errorSchema, schemaOf, SESSION_SECURITY, useSchemasAsDocumentation } from "../openapi.js";

/** The most pull requests one page returns. */
export const MAX_PULL_REQUESTS_PER_PAGE = 100;

const resultsQuerySchema = z.object({
  linearWorkspaceId: z.string().min(1),
  productId: z.string().min(1).optional(),
  days: z.coerce
    .number()
    .int()
    .refine((days) => (RESULT_PERIOD_DAYS as readonly number[]).includes(days), { message: "days is 7, 30 or 90" })
    .default(30),
});

/** docs/specs/results-page.md. The filter of a Results list: a metric, its window and the product. */
export const resultListQuerySchema = <Metric extends string>(metrics: readonly [Metric, ...Metric[]]) =>
  z
    .object({
      metric: z.enum(metrics).optional(),
      from: z.iso.datetime().optional(),
      to: z.iso.datetime().optional(),
    })
    .refine((query) => query.metric === undefined || (query.from !== undefined && query.to !== undefined), {
      message: "a metric needs from and to",
    })
    .refine((query) => query.from === undefined || query.to === undefined || Date.parse(query.from) < Date.parse(query.to), {
      message: "from must be before to",
    });

const pullRequestListQuerySchema = z
  .object({
    linearWorkspaceId: z.string().min(1),
    productId: z.string().min(1).optional(),
    cursor: z.string().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(MAX_PULL_REQUESTS_PER_PAGE).default(50),
  })
  .and(resultListQuerySchema(PULL_REQUEST_METRICS));

const listFilterSchema = z.object({
  /** runs: the Runs list. pullRequests: the Pull requests list. */
  list: z.enum(["runs", "pullRequests"]),
  metric: z.string(),
  productId: z.string().nullable(),
  from: z.string(),
  to: z.string(),
  /** A run status, for a number of runs by end state. */
  status: z.string().optional(),
  /** A failure category, for a number of failed runs by category. */
  failureCategory: z.string().optional(),
});

const numberSchema = z.object({
  /** The number, or null when the rows give none, such as a rate over fewer than 5 items. */
  value: z.number().nullable(),
  /** The rows of the list behind the number. */
  count: z.number(),
  list: listFilterSchema,
  weeks: z.array(z.object({ from: z.string(), to: z.string(), value: z.number().nullable(), count: z.number(), list: listFilterSchema })),
});

const breakdownSchema = z.array(z.object({ key: z.string(), number: numberSchema }));

const resultsSchema = z.object({
  from: z.string(),
  to: z.string(),
  days: z.number(),
  productId: z.string().nullable(),
  /** The weekly buckets in UTC, from Monday, cut at the edges of the period. */
  weeks: z.array(z.object({ from: z.string(), to: z.string() })),
  /** A rate over fewer items has no value. */
  minRateItems: z.number(),
  throughput: z.object({
    workItemsDelegated: numberSchema,
    runsEnded: numberSchema,
    runsByEndState: breakdownSchema,
    pullRequestsOpened: numberSchema,
    pullRequestsMerged: numberSchema,
    pullRequestsClosedUnmerged: numberSchema,
    mergeRate: numberSchema,
  }),
  time: z.object({
    delegationToPullRequestMedianMs: numberSchema,
    delegationToPullRequestP90Ms: numberSchema,
    factoryMs: numberSchema,
    humanMs: numberSchema,
    slotMs: numberSchema,
    blockerMs: numberSchema,
    openToMergeMedianMs: numberSchema,
  }),
  quality: z.object({
    firstPassRate: numberSchema,
    repairsPerRun: numberSchema,
    failedRuns: numberSchema,
    failedRunsByCategory: breakdownSchema,
    prFollowUpRuns: numberSchema,
    prFollowUpRunsPerPullRequest: numberSchema,
    /** docs/specs/unattended-runs.md. The recovery runs that ended, and those that ended done. */
    recoveryRuns: numberSchema,
    recoveryRunsSucceeded: numberSchema,
    failedDeployShare: numberSchema,
  }),
  cost: z.object({
    costPerRunUsd: numberSchema,
    costPerMergedPullRequestUsd: numberSchema,
    spentOnUnmergedWorkUsd: numberSchema,
    sessionsWithoutCost: z.number(),
  }),
  humanTouches: z.object({ touches: numberSchema, touchesPerRun: numberSchema }),
});

const delegationSchema = z
  .object({
    totalMs: z.number(),
    factoryMs: z.number(),
    humanMs: z.number(),
    slotMs: z.number(),
    blockerMs: z.number(),
    /** DI-21.358. False while a run of the work item created before the pull request is live: the split is not final. */
    settled: z.boolean(),
  })
  .nullable();

export const pullRequestListItemSchema = z.object({
  id: z.string(),
  number: z.number(),
  url: z.string(),
  repositoryFullName: z.string(),
  productId: z.string(),
  productName: z.string(),
  state: z.string(),
  createdAt: z.string(),
  closedAt: z.string().nullable(),
  originRunId: z.string(),
  workItemTitle: z.string().nullable(),
  workItemUrl: z.string().nullable(),
  failedDeploy: z.boolean(),
  /** From the first run of the work item to the pull request, with the waits apart. */
  delegation: delegationSchema,
  openToMergeMs: z.number().nullable(),
  /** The session cost of the work item up to the merge, for a merged pull request. */
  costUsd: z.number().nullable(),
});

const filterJson = (filter: ResultListFilter) => ({ ...filter, from: filter.from.toISOString(), to: filter.to.toISOString() });

const numberJson = (number: ResultNumber) => ({
  value: number.value,
  count: number.count,
  list: filterJson(number.list),
  weeks: number.weeks.map((week) => ({ ...week, from: week.from.toISOString(), to: week.to.toISOString(), list: filterJson(week.list) })),
});

const breakdownJson = (parts: ResultBreakdown[]) => parts.map((part) => ({ key: part.key, number: numberJson(part.number) }));

const mapValues = <T extends Record<string, ResultNumber>>(numbers: T) =>
  Object.fromEntries(Object.entries(numbers).map(([key, number]) => [key, numberJson(number)])) as { [K in keyof T]: ReturnType<typeof numberJson> };

/**
 * docs/specs/results-page.md. What the factory delivered, and the list behind each number. Every
 * member of the workspace reads it, as the Runs pages. A member of another workspace gets 403
 * from the guard (DI-21.361), and a product of another tenant is not found.
 */
export const registerResultRoutes = (
  app: FastifyInstance,
  dependencies: {
    tenants: TenantRegistry;
    products: Pick<ProductRegistry, "findById">;
    results: PrismaResultsStore;
    now?: () => Date;
  },
): void => {
  useSchemasAsDocumentation(app);
  const now = dependencies.now ?? (() => new Date());

  app.get(
    "/admin/results",
    {
      schema: {
        tags: ["results"],
        operationId: "getResults",
        summary: "Read the results",
        description: "Answers each number of the Results page with its count and its weekly values.",
        security: SESSION_SECURITY,
        querystring: schemaOf(resultsQuerySchema),
        response: { 200: schemaOf(resultsSchema), 400: errorSchema, 403: errorSchema, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const query = resultsQuerySchema.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      const tenant = await dependencies.tenants.findByWorkspace(query.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "not found" });
      const productId = query.data.productId ?? null;
      if (productId !== null && (await dependencies.products.findById(tenant.id, productId)) === null) {
        return reply.code(404).send({ error: "product not found" });
      }
      const window = periodOf(query.data.days as 7 | 30 | 90, now());
      const rows = await dependencies.results.rows({ tenantId: tenant.id, productId, window });
      const results = resultsOf({ window, productId, rows });
      return {
        from: window.from.toISOString(),
        to: window.to.toISOString(),
        days: query.data.days,
        productId,
        weeks: results.weeks.map((week) => ({ from: week.from.toISOString(), to: week.to.toISOString() })),
        minRateItems: MIN_RATE_ITEMS,
        throughput: {
          ...mapValues({
            workItemsDelegated: results.throughput.workItemsDelegated,
            runsEnded: results.throughput.runsEnded,
            pullRequestsOpened: results.throughput.pullRequestsOpened,
            pullRequestsMerged: results.throughput.pullRequestsMerged,
            pullRequestsClosedUnmerged: results.throughput.pullRequestsClosedUnmerged,
            mergeRate: results.throughput.mergeRate,
          }),
          runsByEndState: breakdownJson(results.throughput.runsByEndState),
        },
        time: mapValues(results.time),
        quality: {
          ...mapValues({
            firstPassRate: results.quality.firstPassRate,
            repairsPerRun: results.quality.repairsPerRun,
            failedRuns: results.quality.failedRuns,
            prFollowUpRuns: results.quality.prFollowUpRuns,
            prFollowUpRunsPerPullRequest: results.quality.prFollowUpRunsPerPullRequest,
            recoveryRuns: results.quality.recoveryRuns,
            recoveryRunsSucceeded: results.quality.recoveryRunsSucceeded,
            failedDeployShare: results.quality.failedDeployShare,
          }),
          failedRunsByCategory: breakdownJson(results.quality.failedRunsByCategory),
        },
        cost: {
          ...mapValues({
            costPerRunUsd: results.cost.costPerRunUsd,
            costPerMergedPullRequestUsd: results.cost.costPerMergedPullRequestUsd,
            spentOnUnmergedWorkUsd: results.cost.spentOnUnmergedWorkUsd,
          }),
          sessionsWithoutCost: results.cost.sessionsWithoutCost,
        },
        humanTouches: mapValues(results.humanTouches),
      };
    },
  );

  app.get(
    "/admin/pull-requests",
    {
      schema: {
        tags: ["results"],
        operationId: "listPullRequests",
        summary: "List the pull requests",
        description: "Newest first. With a metric, it lists the pull requests behind that number.",
        security: SESSION_SECURITY,
        querystring: schemaOf(pullRequestListQuerySchema),
        response: {
          200: schemaOf(z.object({ items: z.array(pullRequestListItemSchema), nextCursor: z.string().nullable(), total: z.number() })),
          400: errorSchema,
          403: errorSchema,
          404: errorSchema,
        },
      },
    },
    async (request, reply) => {
      const query = pullRequestListQuerySchema.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      const tenant = await dependencies.tenants.findByWorkspace(query.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "not found" });
      const productId = query.data.productId ?? null;
      if (productId !== null && (await dependencies.products.findById(tenant.id, productId)) === null) {
        return reply.code(404).send({ error: "product not found" });
      }
      const ids =
        query.data.metric === undefined
          ? undefined
          : await pullRequestIdsFor(dependencies.results, {
              tenantId: tenant.id,
              productId,
              metric: query.data.metric,
              window: windowOf(query.data),
            });
      return dependencies.results.pullRequestPage({
        tenantId: tenant.id,
        productId,
        limit: query.data.limit,
        ...(ids === undefined ? {} : { ids }),
        ...(query.data.cursor === undefined ? {} : { cursor: query.data.cursor }),
      });
    },
  );
};

/** The window of a list filter. The query schema holds that a metric has both edges. */
export const windowOf = (query: { from?: string | undefined; to?: string | undefined }): TimeWindow => ({
  from: new Date(query.from ?? 0),
  to: new Date(query.to ?? 0),
});

/** docs/specs/results-page.md. The pull requests behind one number: the rows of its query. */
const pullRequestIdsFor = async (
  results: PrismaResultsStore,
  input: { tenantId: string; productId: string | null; metric: PullRequestMetric; window: TimeWindow },
): Promise<string[]> => {
  const rows = await results.pullRequests({ tenantId: input.tenantId, productId: input.productId, window: input.window });
  return pullRequestIdsOf(input.metric, rows, input.window);
};

/**
 * docs/specs/results-page.md. The runs behind one number, and the human touches of each run for
 * the touched list. Each list runs only the query of its own number.
 */
export const runIdsFor = async (
  results: PrismaResultsStore,
  input: { tenantId: string; productId: string | null; metric: RunMetric; window: TimeWindow },
): Promise<{ ids: string[]; touches: Map<string, number> | null }> => {
  const scope = { tenantId: input.tenantId, productId: input.productId, window: input.window };
  const empty = { counted: [], delegated: [], unmerged: [], touches: [] };
  switch (input.metric) {
    case "delegated":
      return { ids: runIdsOf(input.metric, { ...empty, delegated: await results.delegated(scope) }), touches: null };
    case "counted":
    case "failed":
    case "pr_follow_up":
    case "recovery":
    case "recovery_succeeded":
      return { ids: runIdsOf(input.metric, { ...empty, counted: await results.countedRuns(scope) }), touches: null };
    case "unmerged_work":
      return { ids: runIdsOf(input.metric, { ...empty, unmerged: await results.unmergedRuns(scope) }), touches: null };
    case "touched": {
      const touches = await results.touches(scope);
      const byRun = new Map<string, number>();
      for (const touch of touches) byRun.set(touch.runId, (byRun.get(touch.runId) ?? 0) + 1);
      return { ids: runIdsOf(input.metric, { ...empty, touches }), touches: byRun };
    }
  }
};
