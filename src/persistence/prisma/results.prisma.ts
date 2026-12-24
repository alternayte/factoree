import { Prisma } from "@prisma/client";
import type { FactoreePrismaClient } from "./client.js";
import { decodeRunCursor, encodeRunCursor } from "~/domain/runs/run-view.js";
import { TERMINAL_RUN_STATUSES } from "~/domain/runs/run-status.js";
import {
  delegationTimeOf,
  type CountedRunRow,
  type DelegatedRow,
  type DelegationRow,
  type DelegationTime,
  type HumanTouchKind,
  type MergedCostRow,
  type PullRequestRow,
  type ResultsRows,
  type TimedRun,
  type TimeWindow,
  type TouchRow,
  type UnmergedRunRow,
} from "~/domain/results/results.js";

/** One row of the Pull requests list. */
export interface PullRequestListItem {
  id: string;
  number: number;
  url: string;
  repositoryFullName: string;
  productId: string;
  productName: string;
  state: string;
  createdAt: Date;
  closedAt: Date | null;
  originRunId: string;
  workItemTitle: string | null;
  workItemUrl: string | null;
  failedDeploy: boolean;
  /** The time from delegation to the pull request, split into factory time and the waits. */
  delegation: DelegationTime | null;
  /** closed_at − created_at of a merged pull request, or null. */
  openToMergeMs: number | null;
  /** The session cost of its work item up to the merge, for a merged pull request, or null. */
  costUsd: number | null;
}

export interface PullRequestListPage {
  items: PullRequestListItem[];
  nextCursor: string | null;
  /** The number of pull requests that match on every page. */
  total: number;
}

/** The tenant, the optional product and the time window of one Results query. */
export interface ResultsScope {
  tenantId: string;
  productId: string | null;
  window: TimeWindow;
}

/**
 * docs/specs/results-page.md. A work item is the Linear issue of a run, or its agent session when
 * the run has no issue. Follow-up runs and PR follow-up runs share it.
 */
const workItemOf = (alias: string): Prisma.Sql =>
  Prisma.raw(
    `(CASE WHEN ${alias}."linearIssueId" IS NOT NULL THEN 'issue:' || ${alias}."linearIssueId" ELSE 'session:' || ${alias}."linearAgentSessionId" END)`,
  );

const productOf = (alias: string, productId: string | null): Prisma.Sql =>
  productId === null ? Prisma.sql`TRUE` : Prisma.sql`${Prisma.raw(`${alias}."productId"`)} = ${productId}`;

/** docs/specs/benchmark.md. A trial of a benchmark is no run of the page. */
const isNoTrial = (alias: string): Prisma.Sql => Prisma.raw(`${alias}."benchmark_trial_id" IS NULL`);

const terminal = Prisma.join(TERMINAL_RUN_STATUSES.map((status) => Prisma.sql`${status}`));

/** A PR follow-up run carries `:pr-follow-up:` as the fourth part of its workflow id (D6). */
const isPrFollowUp = (alias: string): Prisma.Sql => Prisma.raw(`split_part(${alias}."temporalWorkflowId", ':', 4) = 'pr-follow-up'`);

/**
 * docs/specs/results-page.md, DI-21.348. A bring-current run is a PR follow-up run; one that ran no
 * agent session is an update with no work, so no number counts it.
 */
const isBringCurrentWithoutSession = (alias: string): Prisma.Sql =>
  Prisma.sql`(${isPrFollowUp(alias)} AND NOT EXISTS (SELECT 1 FROM "AgentSession" s0 WHERE s0."run_id" = ${Prisma.raw(`${alias}."id"`)}))`;

/**
 * docs/specs/results-page.md. One SQL query per number over the existing tables, read when the
 * page loads. Every query carries the tenant (SDD section 52).
 */
export class PrismaResultsStore {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  /** Every row set of the page, for one scope. */
  async rows(scope: ResultsScope): Promise<ResultsRows> {
    const [counted, delegated, pullRequests, delegation, mergedCosts, unmerged, touches] = await Promise.all([
      this.countedRuns(scope),
      this.delegated(scope),
      this.pullRequests(scope),
      this.delegation(scope),
      this.mergedCosts(scope),
      this.unmergedRuns(scope),
      this.touches(scope),
    ]);
    return { counted, delegated, pullRequests, delegation, mergedCosts, unmerged, touches };
  }

  /** Counted runs: each run that ended in the window, except a bring-current run with no agent session. */
  async countedRuns(scope: ResultsScope): Promise<CountedRunRow[]> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string;
        status: string;
        failureCategory: string | null;
        repairCount: number;
        completedAt: Date;
        prFollowUp: boolean;
        recovery: boolean;
        costUsd: number;
        withoutCost: string[];
      }>
    >`
      SELECT r."id", r."status", r."failureCategory", r."repairCount", r."completedAt",
        ${isPrFollowUp("r")} AS "prFollowUp",
        (r."recovery_of_run_id" IS NOT NULL AND r."startedAt" IS NOT NULL) AS "recovery",
        COALESCE((SELECT SUM(s."cost_usd") FROM "AgentSession" s WHERE s."run_id" = r."id"), 0)::float8 AS "costUsd",
        COALESCE((SELECT array_agg(s."id") FROM "AgentSession" s WHERE s."run_id" = r."id" AND s."cost_usd" IS NULL), '{}') AS "withoutCost"
      FROM "Run" r
      WHERE r."tenantId" = ${scope.tenantId} AND ${productOf("r", scope.productId)} AND ${isNoTrial("r")}
        AND r."status" IN (${terminal})
        AND r."completedAt" >= ${scope.window.from} AND r."completedAt" < ${scope.window.to}
        AND NOT ${isBringCurrentWithoutSession("r")}`;
    return rows.map((row) => ({
      id: row.id,
      status: row.status,
      failureCategory: row.failureCategory,
      repairCount: row.repairCount,
      completedAt: row.completedAt,
      prFollowUp: row.prFollowUp,
      recovery: row.recovery,
      costUsd: row.costUsd,
      sessionsWithoutCost: row.withoutCost,
    }));
  }

  /** Work items delegated: the first run of each work item, when it was created in the window. */
  async delegated(scope: ResultsScope): Promise<DelegatedRow[]> {
    return this.prisma.$queryRaw<DelegatedRow[]>`
      SELECT f."id" AS "runId", f."workItem", f."createdAt" FROM (
        SELECT DISTINCT ON (${workItemOf("r")}) r."id", r."productId", r."createdAt", ${workItemOf("r")} AS "workItem"
        FROM "Run" r WHERE r."tenantId" = ${scope.tenantId} AND ${isNoTrial("r")}
        ORDER BY ${workItemOf("r")}, r."createdAt", r."id"
      ) f
      WHERE ${productOf("f", scope.productId)} AND f."createdAt" >= ${scope.window.from} AND f."createdAt" < ${scope.window.to}`;
  }

  /**
   * Pull requests opened in the window, or merged or closed unmerged in it. The product of a pull
   * request is the product of the run that published it.
   */
  async pullRequests(scope: ResultsScope, ids?: readonly string[]): Promise<PullRequestRow[]> {
    const where =
      ids === undefined
        ? Prisma.sql`${productOf("o", scope.productId)} AND (
            (p."created_at" >= ${scope.window.from} AND p."created_at" < ${scope.window.to})
            OR (p."state" IN ('merged', 'closed') AND p."closed_at" >= ${scope.window.from} AND p."closed_at" < ${scope.window.to}))`
        : Prisma.sql`p."id" IN (${ids.length === 0 ? Prisma.sql`NULL` : Prisma.join(ids)})`;
    return this.prisma.$queryRaw<PullRequestRow[]>`
      SELECT p."id", p."state", p."created_at" AS "createdAt", p."closed_at" AS "closedAt",
        EXISTS (SELECT 1 FROM "pull_request_deploy" d WHERE d."pull_request_id" = p."id" AND d."state" = 'failure') AS "failedDeploy",
        NOT EXISTS (
          SELECT 1 FROM "Run" w WHERE w."tenantId" = p."tenant_id" AND ${workItemOf("w")} = ${workItemOf("o")}
            AND w."createdAt" < p."created_at" AND w."completedAt" IS NULL
        ) AS "settled"
      FROM "pull_request" p JOIN "Run" o ON o."id" = p."origin_run_id"
      WHERE p."tenant_id" = ${scope.tenantId} AND ${where}`;
  }

  /**
   * The time from delegation to each pull request opened in the window, or to each named pull
   * request: the runs of its work item and their status changes, split by delegationTimeOf.
   */
  async delegation(scope: ResultsScope, ids?: readonly string[]): Promise<DelegationRow[]> {
    const where =
      ids === undefined
        ? Prisma.sql`${productOf("o", scope.productId)} AND p."created_at" >= ${scope.window.from} AND p."created_at" < ${scope.window.to}`
        : Prisma.sql`p."id" IN (${ids.length === 0 ? Prisma.sql`NULL` : Prisma.join(ids)})`;
    const rows = await this.prisma.$queryRaw<
      Array<{
        pullRequestId: string;
        pullRequestCreatedAt: Date;
        runId: string;
        createdAt: Date;
        completedAt: Date | null;
        waitedMs: number;
        changes: Array<{ status: string; at: string }> | null;
      }>
    >`
      SELECT p."id" AS "pullRequestId", p."created_at" AS "pullRequestCreatedAt", r."id" AS "runId", r."createdAt", r."completedAt", r."waited_ms" AS "waitedMs",
        (SELECT json_agg(json_build_object('status', c."to_status", 'at', to_char(c."created_at", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY c."created_at", c."id")
          FROM "run_status_change" c WHERE c."run_id" = r."id") AS "changes"
      FROM "pull_request" p
      JOIN "Run" o ON o."id" = p."origin_run_id"
      JOIN "Run" r ON r."tenantId" = p."tenant_id" AND ${workItemOf("r")} = ${workItemOf("o")} AND r."createdAt" < p."created_at"
      WHERE p."tenant_id" = ${scope.tenantId} AND ${where}`;
    const byPull = new Map<string, { createdAt: Date; runs: TimedRun[] }>();
    for (const row of rows) {
      const entry = byPull.get(row.pullRequestId) ?? { createdAt: row.pullRequestCreatedAt, runs: [] };
      entry.runs.push({
        createdAt: row.createdAt,
        completedAt: row.completedAt,
        waitedMs: row.waitedMs,
        changes: (row.changes ?? []).map((change) => ({ status: change.status, at: new Date(change.at) })),
      });
      byPull.set(row.pullRequestId, entry);
    }
    return [...byPull].map(([pullRequestId, entry]) => ({
      pullRequestId,
      createdAt: entry.createdAt,
      time: delegationTimeOf(entry.createdAt, entry.runs),
    }));
  }

  /**
   * docs/specs/results-page.md. The cost of each pull request merged in the window, or of each
   * named merged pull request: every agent session of every run of the work item up to the merge.
   * A session that an earlier merge of the same work item counted does not count again.
   */
  async mergedCosts(scope: ResultsScope, ids?: readonly string[]): Promise<MergedCostRow[]> {
    const where =
      ids === undefined
        ? Prisma.sql`${productOf("m", scope.productId)} AND m."closedAt" >= ${scope.window.from} AND m."closedAt" < ${scope.window.to}`
        : Prisma.sql`m."id" IN (${ids.length === 0 ? Prisma.sql`NULL` : Prisma.join(ids)})`;
    const rows = await this.prisma.$queryRaw<Array<{ pullRequestId: string; closedAt: Date; costUsd: number; withoutCost: string[] }>>`
      WITH merged AS (
        SELECT p."id", p."closed_at" AS "closedAt", o."productId", ${workItemOf("o")} AS "workItem",
          LAG(p."closed_at") OVER (PARTITION BY ${workItemOf("o")} ORDER BY p."closed_at", p."id") AS "previousAt"
        FROM "pull_request" p JOIN "Run" o ON o."id" = p."origin_run_id"
        WHERE p."tenant_id" = ${scope.tenantId} AND p."state" = 'merged' AND p."closed_at" IS NOT NULL
      )
      SELECT m."id" AS "pullRequestId", m."closedAt",
        COALESCE(SUM(s."cost_usd"), 0)::float8 AS "costUsd",
        COALESCE(array_agg(s."id") FILTER (WHERE s."id" IS NOT NULL AND s."cost_usd" IS NULL), '{}') AS "withoutCost"
      FROM merged m
      LEFT JOIN "Run" r ON r."tenantId" = ${scope.tenantId} AND ${workItemOf("r")} = m."workItem"
      LEFT JOIN "AgentSession" s ON s."run_id" = r."id" AND s."created_at" <= m."closedAt"
        AND (m."previousAt" IS NULL OR s."created_at" > m."previousAt")
      WHERE ${where}
      GROUP BY m."id", m."closedAt"`;
    return rows.map((row) => ({ pullRequestId: row.pullRequestId, closedAt: row.closedAt, costUsd: row.costUsd, sessionsWithoutCost: row.withoutCost }));
  }

  /**
   * docs/specs/results-page.md. Each run of each work item that ended in the window with no merged
   * pull request. A work item ends when no run of it is live and none of its pull requests is open,
   * at the latest of those moments. The product filter reads the product of its first run.
   */
  async unmergedRuns(scope: ResultsScope): Promise<UnmergedRunRow[]> {
    const rows = await this.prisma.$queryRaw<Array<{ runId: string; workItem: string; endedAt: Date; costUsd: number; withoutCost: string[] }>>`
      WITH runs AS (
        SELECT r."id", r."productId", r."status", r."createdAt", r."completedAt", r."temporalWorkflowId", ${workItemOf("r")} AS "workItem"
        FROM "Run" r WHERE r."tenantId" = ${scope.tenantId} AND ${isNoTrial("r")}
      ),
      items AS (
        SELECT "workItem", bool_or("status" NOT IN (${terminal}) OR "completedAt" IS NULL) AS "live", MAX("completedAt") AS "lastRunEnd",
          -- DI-21.355. The product of a work item is the product of its first run.
          (array_agg("productId" ORDER BY "createdAt", "id"))[1] AS "productId"
        FROM runs GROUP BY "workItem"
      ),
      pulls AS (
        SELECT ${workItemOf("o")} AS "workItem", bool_or(p."state" = 'open') AS "open", bool_or(p."state" = 'merged') AS "merged", MAX(p."closed_at") AS "lastClose"
        FROM "pull_request" p JOIN "Run" o ON o."id" = p."origin_run_id"
        WHERE p."tenant_id" = ${scope.tenantId}
        GROUP BY 1
      ),
      ended AS (
        SELECT i."workItem", GREATEST(i."lastRunEnd", pl."lastClose") AS "endedAt"
        FROM items i LEFT JOIN pulls pl ON pl."workItem" = i."workItem"
        WHERE ${productOf("i", scope.productId)} AND NOT i."live" AND NOT COALESCE(pl."open", false) AND NOT COALESCE(pl."merged", false)
      )
      SELECT r."id" AS "runId", e."workItem", e."endedAt",
        COALESCE((SELECT SUM(s."cost_usd") FROM "AgentSession" s WHERE s."run_id" = r."id"), 0)::float8 AS "costUsd",
        COALESCE((SELECT array_agg(s."id") FROM "AgentSession" s WHERE s."run_id" = r."id" AND s."cost_usd" IS NULL), '{}') AS "withoutCost"
      FROM ended e JOIN "Run" r ON r."tenantId" = ${scope.tenantId} AND ${workItemOf("r")} = e."workItem"
      WHERE e."endedAt" >= ${scope.window.from} AND e."endedAt" < ${scope.window.to}
        AND NOT ${isBringCurrentWithoutSession("r")}`;
    return rows.map((row) => ({ runId: row.runId, workItem: row.workItem, endedAt: row.endedAt, costUsd: row.costUsd, sessionsWithoutCost: row.withoutCost }));
  }

  /**
   * docs/specs/results-page.md. The human touches recorded in the window. A pull request event
   * belongs to the run that published the pull request (DI-21.351).
   */
  async touches(scope: ResultsScope): Promise<TouchRow[]> {
    const { from, to } = scope.window;
    const run = productOf("r", scope.productId);
    return this.prisma.$queryRaw<Array<{ runId: string; at: Date; kind: HumanTouchKind }>>`
      SELECT c."run_id" AS "runId", c."created_at" AS "at", 'answer' AS "kind"
      FROM "run_status_change" c JOIN "Run" r ON r."id" = c."run_id"
      WHERE c."tenant_id" = ${scope.tenantId} AND ${run}
        AND c."from_status" IN ('WAITING_FOR_INPUT', 'BLOCKED_TARGET') AND c."to_status" NOT IN (${terminal})
        AND c."created_at" >= ${from} AND c."created_at" < ${to}
      UNION ALL
      SELECT r."id", r."createdAt", 'follow_up_reply' FROM "Run" r
      WHERE r."tenantId" = ${scope.tenantId} AND ${run} AND r."follow_up_reply" IS NOT NULL AND r."createdAt" >= ${from} AND r."createdAt" < ${to}
      UNION ALL
      SELECT r."id", r."stop_requested_at", 'stop' FROM "Run" r
      WHERE r."tenantId" = ${scope.tenantId} AND ${run} AND r."stop_requested_at" >= ${from} AND r."stop_requested_at" < ${to}
      UNION ALL
      SELECT r."id", r."draft_requested_at", 'draft_request' FROM "Run" r
      WHERE r."tenantId" = ${scope.tenantId} AND ${run} AND r."draft_requested_at" >= ${from} AND r."draft_requested_at" < ${to}
      UNION ALL
      SELECT r."id", e."received_at",
        CASE WHEN e."kind" = 'linear_reply' THEN 'linear_reply' WHEN e."kind" = 'review' THEN 'changes_requested' ELSE 'mention' END
      FROM "pull_request_event" e
      JOIN "pull_request" p ON p."id" = e."pull_request_id"
      JOIN "Run" r ON r."id" = p."origin_run_id"
      WHERE e."tenant_id" = ${scope.tenantId} AND ${run} AND e."received_at" >= ${from} AND e."received_at" < ${to}
        AND (
          e."kind" = 'linear_reply'
          OR (e."kind" = 'review' AND e."payload" ->> 'action' = 'submitted' AND e."payload" ->> 'state' = 'changes_requested' AND e."payload" ->> 'reviewerType' = 'User')
          OR (e."kind" IN ('comment', 'review_comment') AND e."payload" ->> 'mentions' = 'true' AND e."payload" ->> 'authorType' = 'User')
        )`;
  }

  /**
   * docs/specs/results-page.md. The Pull requests list, newest first: every pull request of the
   * tenant, or only the named ones, with the time, the cost and the deploy state its numbers use.
   */
  async pullRequestPage(query: {
    tenantId: string;
    productId: string | null;
    ids?: readonly string[];
    cursor?: string;
    limit: number;
  }): Promise<PullRequestListPage> {
    const cursor = query.cursor === undefined ? null : decodeRunCursor(query.cursor);
    const filter = {
      tenantId: query.tenantId,
      ...(query.productId === null ? {} : { originRun: { productId: query.productId } }),
      ...(query.ids === undefined ? {} : { id: { in: [...query.ids] } }),
    } satisfies Prisma.PullRequestWhereInput;
    const [rows, total] = await Promise.all([
      this.prisma.pullRequest.findMany({
        where: {
          ...filter,
          ...(cursor === null ? {} : { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] }),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: query.limit + 1,
        select: {
          id: true,
          number: true,
          url: true,
          state: true,
          createdAt: true,
          closedAt: true,
          originRunId: true,
          repository: { select: { fullName: true } },
          originRun: { select: { productId: true, workItemTitle: true, workItemUrl: true, product: { select: { name: true } } } },
          deploys: { where: { state: "failure" }, select: { id: true }, take: 1 },
        },
      }),
      this.prisma.pullRequest.count({ where: filter }),
    ]);
    const page = rows.slice(0, query.limit);
    const ids = page.map((row) => row.id);
    const scope: ResultsScope = { tenantId: query.tenantId, productId: null, window: { from: new Date(0), to: new Date(0) } };
    const mergedIds = page.filter((row) => row.state === "merged").map((row) => row.id);
    const [delegation, costs] = await Promise.all([
      this.delegation(scope, ids),
      mergedIds.length === 0 ? Promise.resolve([]) : this.mergedCosts(scope, mergedIds),
    ]);
    const delegationOf = new Map(delegation.map((row) => [row.pullRequestId, row.time]));
    const costOf = new Map(costs.map((row) => [row.pullRequestId, row.costUsd]));
    const last = page.at(-1);
    return {
      items: page.map((row) => ({
        id: row.id,
        number: row.number,
        url: row.url,
        repositoryFullName: row.repository.fullName,
        productId: row.originRun.productId,
        productName: row.originRun.product.name,
        state: row.state,
        createdAt: row.createdAt,
        closedAt: row.closedAt,
        originRunId: row.originRunId,
        workItemTitle: row.originRun.workItemTitle,
        workItemUrl: row.originRun.workItemUrl,
        failedDeploy: row.deploys.length > 0,
        delegation: delegationOf.get(row.id) ?? null,
        openToMergeMs: row.state === "merged" && row.closedAt !== null ? row.closedAt.getTime() - row.createdAt.getTime() : null,
        costUsd: costOf.get(row.id) ?? null,
      })),
      nextCursor: rows.length > query.limit && last !== undefined ? encodeRunCursor(last.createdAt, last.id) : null,
      total,
    };
  }
}
