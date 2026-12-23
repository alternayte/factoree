import { Prisma } from "@prisma/client";
import {
  chooseError,
  compareWaiting,
  eventsInWindow,
  type HourCount,
} from "~/domain/error-watch/choose.js";
import {
  ALERT_INTERVAL_MS,
  COUNT_RETENTION_MS,
  dayStart,
  hourStart,
  INVESTIGATION_DURATION_MS,
  type ChosenAs,
  type Citation,
  type DeployMeasurement,
  type DeployResult,
  type ErrorInvestigationRecord,
  type ErrorSourceRecord,
  type ErrorState,
  type ErrorToolName,
  type InvestigationOutcome,
  type ProductionErrorRecord,
  type RepositoryMatch,
  type ServiceRule,
  type StoredErrorDetails,
} from "~/domain/error-watch/error-watch.js";
import type { TimeRange, ToolError } from "~/domain/error-watch/error-tool.js";
import type { FixPullRequest } from "~/domain/error-watch/after-deploy.js";
import type { ReproductionRecord } from "~/domain/error-watch/investigation.js";
import type { ErrorSourceInput } from "~/domain/error-watch/source-settings.js";
import type { RunStatus } from "~/domain/runs/run-status.js";
import type { FactoreePrismaClient } from "./client.js";

type SourceRow = Prisma.ErrorSourceGetPayload<object>;
type ErrorRow = Prisma.ProductionErrorGetPayload<object>;
type InvestigationRow = Prisma.ErrorInvestigationGetPayload<object>;

const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

const toSource = (row: SourceRow): ErrorSourceRecord => ({
  id: row.id,
  tenantId: row.tenantId,
  productId: row.productId,
  name: row.name,
  tool: row.tool as ErrorToolName,
  settings: row.settings,
  secrets: row.secrets as unknown as Record<string, string>,
  environments: row.environments,
  serviceRules: row.serviceRules as unknown as ServiceRule[],
  enabled: row.enabled,
  connectedAt: row.connectedAt,
  readPosition: row.readPosition,
  lastCheckAt: row.lastCheckAt,
  lastError: row.lastError,
  hasAlertUrl: row.alertTokenSha256 !== null,
});

const toError = (row: ErrorRow): ProductionErrorRecord => ({
  id: row.id,
  tenantId: row.tenantId,
  productId: row.productId,
  sourceId: row.sourceId,
  tool: row.tool as ErrorToolName,
  toolErrorId: row.toolErrorId,
  service: row.service,
  errorClass: row.errorClass,
  message: row.message,
  url: row.url,
  firstSeenAt: row.firstSeenAt,
  lastSeenAt: row.lastSeenAt,
  users: row.users,
  events: row.events,
  existedBefore: row.existedBefore,
  state: row.state as ErrorState,
  stateAt: row.stateAt,
  chosenAs: row.chosenAs as ChosenAs | null,
  waitReason: row.waitReason,
  repositoryFullName: row.repositoryFullName,
  repositoryMatch: row.repositoryMatch as RepositoryMatch | null,
  details: row.details as unknown as StoredErrorDetails | null,
  deployedCommit: row.deployedCommit,
});

const toInvestigation = (row: InvestigationRow): ErrorInvestigationRecord => ({
  id: row.id,
  tenantId: row.tenantId,
  productId: row.productId,
  errorId: row.errorId,
  status: row.status as ErrorInvestigationRecord["status"],
  outcome: row.outcome as InvestigationOutcome | null,
  reason: row.reason,
  repositoryFullName: row.repositoryFullName,
  baseSha: row.baseSha,
  headSha: row.headSha,
  promptVersion: row.promptVersion,
  runner: row.runner,
  model: row.model,
  effort: row.effort,
  costUsd: row.costUsd,
  cause: row.cause,
  citations: row.citations as unknown as Citation[],
  reproduction: row.reproduction,
  reproduced: row.reproduced,
  linearIssueId: row.linearIssueId,
  linearIssueIdentifier: row.linearIssueIdentifier,
  linearIssueUrl: row.linearIssueUrl,
  issueCreatedAt: row.issueCreatedAt,
  issueCreatedBy: row.issueCreatedBy,
  delegated: row.delegated,
  issueClosedAt: row.issueClosedAt,
  measurements: row.measurements as unknown as DeployMeasurement[],
  deployResult: row.deployResult as DeployResult | null,
  followUpWorkflowId: row.followUpWorkflowId,
  startedAt: row.startedAt,
  endedAt: row.endedAt,
});

export interface ErrorWatchSettings {
  minEvents: number;
  dailyIssueCap: number;
  dailyCostCapUsd: number;
}

export interface ProductionErrorView extends ProductionErrorRecord {
  productName: string;
  sourceName: string | null;
  /** The newest investigation, or null. */
  investigation: ErrorInvestigationRecord | null;
  /** The cost of all investigations of the error. */
  costUsd: number;
}

/** What a person or the claim changes when the error moves to a state. */
const inState = (state: ErrorState, now: Date): { state: string; stateAt: Date; waitReason: null } => ({ state, stateAt: now, waitReason: null });

/** An investigation whose workflow is gone holds its product no longer than this. */
const STALE_INVESTIGATION_MS = INVESTIGATION_DURATION_MS + 30 * 60_000;

/** One error of a read: its events by the first hour of each range, and the newest facts of the tool. */
interface MergedError {
  error: ToolError;
  counts: HourCount[];
}

const mergeReads = (reads: ReadonlyArray<{ range: TimeRange; errors: readonly ToolError[] }>): MergedError[] => {
  const merged = new Map<string, MergedError>();
  for (const { range, errors } of reads) {
    for (const error of errors) {
      const known = merged.get(error.id);
      const count = { hour: hourStart(range.from), events: error.events };
      if (known === undefined) {
        merged.set(error.id, { error: { ...error }, counts: [count] });
        continue;
      }
      known.counts.push(count);
      known.error = {
        ...error,
        users: Math.max(known.error.users, error.users),
        firstSeenAt: known.error.firstSeenAt < error.firstSeenAt ? known.error.firstSeenAt : error.firstSeenAt,
        lastSeenAt: known.error.lastSeenAt > error.lastSeenAt ? known.error.lastSeenAt : error.lastSeenAt,
      };
    }
  }
  return [...merged.values()];
};

/** docs/specs/error-watch.md. The error sources, the errors that Factoree read and their investigations. */
export class PrismaErrorWatchStore {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  async sources(tenantId: string, productId: string): Promise<ErrorSourceRecord[]> {
    return (await this.prisma.errorSource.findMany({ where: { tenantId, productId }, orderBy: { name: "asc" } })).map(toSource);
  }

  async source(tenantId: string, sourceId: string): Promise<ErrorSourceRecord | null> {
    const row = await this.prisma.errorSource.findFirst({ where: { id: sourceId, tenantId } });
    return row === null ? null : toSource(row);
  }

  /** The active products with an enabled source, so each has a schedule. */
  async watchedProducts(): Promise<Array<{ tenantId: string; productId: string }>> {
    const rows = await this.prisma.errorSource.findMany({
      where: { enabled: true, product: { status: "active" } },
      distinct: ["productId"],
      select: { tenantId: true, productId: true },
    });
    return rows;
  }

  /** Each product that has a source, and whether a schedule must watch it. */
  async productsWithSources(): Promise<Array<{ productId: string; watched: boolean }>> {
    const watched = new Set((await this.watchedProducts()).map((product) => product.productId));
    const rows = await this.prisma.errorSource.findMany({ distinct: ["productId"], select: { productId: true } });
    return rows.map(({ productId }) => ({ productId, watched: watched.has(productId) }));
  }

  /** Null when the product has a source with this name. */
  async createSource(tenantId: string, productId: string, input: ErrorSourceInput): Promise<ErrorSourceRecord | null> {
    try {
      return toSource(
        await this.prisma.errorSource.create({
          data: { tenantId, productId, name: input.name, tool: input.tool, settings: json(input.settings), secrets: json(input.secrets), environments: input.environments, serviceRules: json(input.serviceRules), enabled: input.enabled },
        }),
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
      throw error;
    }
  }

  /**
   * Another account or other environments hold other events, so the source then reads its whole window
   * again. The errors that it knew stay.
   */
  async updateSource(tenantId: string, sourceId: string, input: ErrorSourceInput): Promise<ErrorSourceRecord | "not_found" | "name_taken"> {
    const current = await this.prisma.errorSource.findFirst({ where: { id: sourceId, tenantId } });
    if (current === null) return "not_found";
    const moved = JSON.stringify([current.tool, current.settings, current.environments]) !== JSON.stringify([input.tool, input.settings, input.environments]);
    try {
      return toSource(
        await this.prisma.errorSource.update({
          where: { id: sourceId },
          data: {
            name: input.name,
            tool: input.tool,
            settings: json(input.settings),
            secrets: json(input.secrets),
            environments: input.environments,
            serviceRules: json(input.serviceRules),
            enabled: input.enabled,
            lastError: null,
            ...(moved ? { readPosition: null } : {}),
          },
        }),
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return "name_taken";
      throw error;
    }
  }

  async removeSource(tenantId: string, sourceId: string): Promise<boolean> {
    return (await this.prisma.errorSource.deleteMany({ where: { id: sourceId, tenantId } })).count > 0;
  }

  async setAlertToken(tenantId: string, sourceId: string, tokenSha256: string | null): Promise<boolean> {
    return (await this.prisma.errorSource.updateMany({ where: { id: sourceId, tenantId }, data: { alertTokenSha256: tokenSha256, alertCheckAt: null } })).count > 0;
  }

  /** Takes the one early check of these 5 minutes. A wrong token and a disabled source take nothing. */
  async claimAlert(sourceId: string, tokenSha256: string, now: Date): Promise<{ kind: "unauthorized" | "limited" } | { kind: "claimed"; productId: string }> {
    const row = await this.prisma.errorSource.findFirst({ where: { id: sourceId, alertTokenSha256: tokenSha256 }, select: { productId: true } });
    if (row === null) return { kind: "unauthorized" };
    const claimed = await this.prisma.errorSource.updateMany({
      where: { id: sourceId, enabled: true, OR: [{ alertCheckAt: null }, { alertCheckAt: { lte: new Date(now.getTime() - ALERT_INTERVAL_MS) } }] },
      data: { alertCheckAt: now },
    });
    return claimed.count === 0 ? { kind: "limited" } : { kind: "claimed", productId: row.productId };
  }

  async settings(productId: string): Promise<ErrorWatchSettings | null> {
    const row = await this.prisma.product.findUnique({ where: { id: productId }, select: { errorMinEvents: true, errorDailyIssueCap: true, errorDailyCostCapUsd: true } });
    return row === null ? null : { minEvents: row.errorMinEvents, dailyIssueCap: row.errorDailyIssueCap, dailyCostCapUsd: row.errorDailyCostCapUsd };
  }

  async updateSettings(tenantId: string, productId: string, settings: ErrorWatchSettings): Promise<boolean> {
    const changed = await this.prisma.product.updateMany({
      where: { id: productId, tenantId },
      data: { errorMinEvents: settings.minEvents, errorDailyIssueCap: settings.dailyIssueCap, errorDailyCostCapUsd: settings.dailyCostCapUsd },
    });
    return changed.count > 0;
  }

  async checkFailed(sourceId: string, reason: string, now: Date): Promise<void> {
    await this.prisma.errorSource.updateMany({ where: { id: sourceId }, data: { lastCheckAt: now, lastError: reason.slice(0, 1000) } });
  }

  /**
   * Stores one successful read and decides each error of it. The count of an hour replaces the old
   * one, so a second read of the same hour changes nothing. The position moves last: a worker that
   * stops before it reads the same range again. An edit of the source during the read keeps the
   * position of the edit.
   */
  async applyRead(input: {
    source: ErrorSourceRecord;
    reads: ReadonlyArray<{ range: TimeRange; errors: readonly ToolError[] }>;
    minEvents: number;
    now: Date;
  }): Promise<{ errors: number; chosen: number }> {
    const { source, now } = input;
    let chosen = 0;
    const merged = mergeReads(input.reads);
    for (const entry of merged) if (await this.applyError(source, entry, input.minEvents, now)) chosen += 1;
    await this.prisma.errorSource.updateMany({ where: { id: source.id, readPosition: source.readPosition }, data: { readPosition: now, lastCheckAt: now, lastError: null } });
    return { errors: merged.length, chosen };
  }

  /** One transaction per error, so its last event before this read and the choice from it stay together. */
  private async applyError(source: ErrorSourceRecord, { error, counts }: MergedError, minEvents: number, now: Date): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const key = { productId: source.productId, tool: source.tool, toolErrorId: error.id };
      const lockKey = `factoree:production-error:${source.productId}:${source.tool}:${error.id}`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))::text AS "locked"`;
      const known = await tx.productionError.findUnique({ where: { productId_tool_toolErrorId: key } });
      const facts = { sourceId: source.id, service: error.service, errorClass: error.errorClass.slice(0, 300), message: error.message?.slice(0, 2000) ?? null, url: error.url };
      const row =
        known ??
        (await tx.productionError.create({
          data: { ...key, ...facts, tenantId: source.tenantId, firstSeenAt: error.firstSeenAt, lastSeenAt: error.lastSeenAt, users: error.users, existedBefore: error.firstSeenAt < source.connectedAt, stateAt: now },
        }));
      for (const count of counts) {
        await tx.productionErrorCount.upsert({
          where: { errorId_hour: { errorId: row.id, hour: count.hour } },
          create: { tenantId: row.tenantId, errorId: row.id, ...count },
          update: { events: count.events },
        });
      }
      const stored = await tx.productionErrorCount.findMany({ where: { errorId: row.id }, select: { hour: true, events: true } });
      const lastSeenAt = known !== null && known.lastSeenAt > error.lastSeenAt ? known.lastSeenAt : error.lastSeenAt;
      const issue = row.state === "issue" ? await tx.errorInvestigation.findFirst({ where: { errorId: row.id, linearIssueId: { not: null } }, orderBy: { startedAt: "desc" } }) : null;
      const measured = (issue?.measurements ?? []) as unknown as DeployMeasurement[];
      const choice = chooseError({
        state: row.state as ErrorState,
        stateAt: row.stateAt,
        existedBefore: row.existedBefore,
        previousLastSeenAt: known?.lastSeenAt ?? null,
        lastSeenAt,
        counts: stored,
        issue:
          issue === null
            ? null
            : {
                closedAt: issue.issueClosedAt,
                canceled: issue.reason === CANCELED,
                measurementPending: await this.hasUnmeasuredFix(tx, issue, measured),
                lastMeasurement: measured.at(-1) ?? null,
              },
        minEvents,
        now,
      });
      await tx.productionError.update({
        where: { id: row.id },
        data: {
          ...facts,
          lastSeenAt,
          firstSeenAt: row.firstSeenAt < error.firstSeenAt ? row.firstSeenAt : error.firstSeenAt,
          users: Math.max(row.users, error.users),
          events: eventsInWindow(stored, now),
          // An error that a person gave a repository keeps it when it returns.
          ...(choice.kind === "choose" ? { ...inState("waiting", now), chosenAs: choice.as, ...(row.repositoryMatch === "person" ? {} : { repositoryFullName: null, repositoryMatch: null }) } : {}),
          ...(choice.kind === "dismiss" ? inState("dismissed", now) : {}),
        },
      });
      return choice.kind === "choose";
    });
  }

  private async hasUnmeasuredFix(tx: Prisma.TransactionClient, issue: InvestigationRow, measured: readonly DeployMeasurement[]): Promise<boolean> {
    const done = measured.flatMap((measurement) => measurement.pullRequestIds);
    return (await tx.pullRequest.count({ where: { tenantId: issue.tenantId, state: "merged", id: { notIn: done }, originRun: { linearIssueId: issue.linearIssueId } } })) > 0;
  }

  /** The chosen errors with no repository. */
  async toMatch(productId: string): Promise<ProductionErrorRecord[]> {
    const rows = await this.prisma.productionError.findMany({ where: { productId, OR: [{ state: "waiting", repositoryFullName: null }, { state: "choose_repository" }] } });
    return rows.map(toError);
  }

  /** The match of one error, or null when a person must choose the repository. */
  async setMatch(errorId: string, match: { repository: string; match: RepositoryMatch } | null, now: Date): Promise<void> {
    if (match === null) {
      await this.prisma.productionError.updateMany({ where: { id: errorId, state: "waiting", repositoryFullName: null }, data: inState("choose_repository", now) });
      return;
    }
    await this.prisma.productionError.updateMany({
      where: { id: errorId, state: { in: ["waiting", "choose_repository"] }, repositoryFullName: null },
      data: { ...inState("waiting", now), repositoryFullName: match.repository, repositoryMatch: match.match },
    });
  }

  async saveDetails(errorId: string, details: StoredErrorDetails, deployedCommit: string | null, now: Date): Promise<void> {
    await this.prisma.productionError.update({ where: { id: errorId }, data: { details: json(details), detailsAt: now, deployedCommit } });
  }

  /** Why no waiting error of the product starts now. */
  async setWaitReason(productId: string, reason: string): Promise<void> {
    await this.prisma.productionError.updateMany({ where: { productId, state: "waiting", repositoryFullName: { not: null } }, data: { waitReason: reason } });
  }

  /**
   * Opens the investigation of the next waiting error, or says why none starts. One runs at a time per
   * product, so the caps hold. Only the issues that Factoree created by itself count for the issue cap.
   */
  async claimNext(productId: string, settings: ErrorWatchSettings, now: Date): Promise<{ kind: "started"; investigation: ErrorInvestigationRecord } | { kind: "none" } | { kind: "waiting"; reason: string }> {
    return this.prisma.$transaction(async (tx) => {
      const lockKey = `factoree:error-investigation:${productId}`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))::text AS "locked"`;
      const stale = await tx.errorInvestigation.findMany({ where: { productId, status: "running", startedAt: { lt: new Date(now.getTime() - STALE_INVESTIGATION_MS) } } });
      for (const row of stale) {
        await tx.errorInvestigation.update({ where: { id: row.id }, data: { status: "failed", outcome: "inconclusive", reason: "The investigation stopped without an end. Look at its workflow in Temporal.", endedAt: now } });
        await tx.productionError.updateMany({ where: { id: row.errorId, state: "investigating" }, data: inState("inconclusive", now) });
      }
      if ((await tx.errorInvestigation.count({ where: { productId, status: "running" } })) > 0) return { kind: "none" as const };
      const waiting = await tx.productionError.findMany({ where: { productId, state: "waiting", repositoryFullName: { not: null } } });
      const next = waiting.map(toError).sort(compareWaiting)[0];
      if (next === undefined) return { kind: "none" as const };
      const today = dayStart(now);
      const issues = await tx.errorInvestigation.count({ where: { productId, issueCreatedAt: { gte: today }, issueCreatedBy: null } });
      const cost = await tx.errorInvestigation.aggregate({ where: { productId, startedAt: { gte: today } }, _sum: { costUsd: true } });
      const spent = cost._sum.costUsd ?? 0;
      const reason =
        issues >= settings.dailyIssueCap
          ? `The product has its ${String(settings.dailyIssueCap)} error issues of today. The investigation starts on the next day (UTC).`
          : spent >= settings.dailyCostCapUsd
            ? `The investigations of today cost ${spent.toFixed(2)} USD of ${settings.dailyCostCapUsd.toFixed(2)} USD. The investigation starts on the next day (UTC).`
            : null;
      if (reason !== null) {
        await tx.productionError.updateMany({ where: { productId, state: "waiting", repositoryFullName: { not: null } }, data: { waitReason: reason } });
        return { kind: "waiting" as const, reason };
      }
      await tx.productionError.update({ where: { id: next.id }, data: inState("investigating", now) });
      const row = await tx.errorInvestigation.create({
        data: { tenantId: next.tenantId, productId, errorId: next.id, status: "running", repositoryFullName: next.repositoryFullName!, startedAt: now },
      });
      return { kind: "started" as const, investigation: toInvestigation(row) };
    });
  }

  async investigation(investigationId: string): Promise<{ investigation: ErrorInvestigationRecord; error: ProductionErrorRecord } | null> {
    const row = await this.prisma.errorInvestigation.findUnique({ where: { id: investigationId }, include: { error: true } });
    return row === null ? null : { investigation: toInvestigation(row), error: toError(row.error) };
  }

  /** The issue of the error before this investigation, which a new issue links. */
  async previousIssue(investigationId: string, errorId: string): Promise<{ identifier: string; url: string } | null> {
    const row = await this.prisma.errorInvestigation.findFirst({
      where: { errorId, id: { not: investigationId }, linearIssueId: { not: null } },
      orderBy: { startedAt: "desc" },
      select: { linearIssueIdentifier: true, linearIssueUrl: true },
    });
    return row?.linearIssueIdentifier == null || row.linearIssueUrl === null ? null : { identifier: row.linearIssueIdentifier, url: row.linearIssueUrl };
  }

  async update(
    investigationId: string,
    data: Partial<Pick<ErrorInvestigationRecord, "baseSha" | "headSha" | "promptVersion" | "runner" | "model" | "effort" | "cause" | "reproduced" | "reason">> & { citations?: Citation[]; reproduction?: ReproductionRecord | null },
  ): Promise<void> {
    const { citations, reproduction, ...fields } = data;
    await this.prisma.errorInvestigation.updateMany({
      where: { id: investigationId, status: "running" },
      data: {
        ...fields,
        ...(citations === undefined ? {} : { citations: json(citations) }),
        ...(reproduction === undefined ? {} : { reproduction: reproduction === null ? Prisma.DbNull : json(reproduction) }),
      },
    });
  }

  async addCost(investigationId: string, costUsd: number): Promise<void> {
    await this.prisma.$executeRaw`UPDATE "error_investigation" SET "cost_usd" = coalesce("cost_usd", 0) + ${costUsd} WHERE "id" = ${investigationId}`;
  }

  /** How many of its sandboxes a run took, so an activity that lost one tries again. */
  async evictions(investigationId: string): Promise<number> {
    return (await this.prisma.errorInvestigation.findUnique({ where: { id: investigationId }, select: { evictions: true } }))?.evictions ?? 0;
  }

  /** The live sandboxes of one part of an investigation, or of all its parts. */
  async sandboxesOf(prefix: string): Promise<Array<{ adapter: string; sandboxId: string }>> {
    const rows = await this.prisma.sandboxLease.findMany({ where: { runId: { startsWith: prefix }, sandboxId: { not: null } }, select: { adapter: true, sandboxId: true } });
    return rows.map((row) => ({ adapter: row.adapter, sandboxId: row.sandboxId! }));
  }

  /** False when a run took the sandbox. */
  async holdsSandbox(adapter: string, sandboxId: string): Promise<boolean> {
    return (await this.prisma.sandboxLease.count({ where: { adapter, sandboxId, evictingSince: null } })) > 0;
  }

  /** The cost cap that is left today, for the budget of one session. */
  async leftToday(productId: string, capUsd: number, now: Date): Promise<number> {
    const cost = await this.prisma.errorInvestigation.aggregate({ where: { productId, startedAt: { gte: dayStart(now) } }, _sum: { costUsd: true } });
    return Math.max(0, capUsd - (cost._sum.costUsd ?? 0));
  }

  async recordIssue(
    investigationId: string,
    issue: { id: string; identifier: string; url: string; createdBy: string | null; delegated: boolean },
    now: Date,
  ): Promise<void> {
    const row = await this.prisma.errorInvestigation.update({
      where: { id: investigationId },
      data: { linearIssueId: issue.id, linearIssueIdentifier: issue.identifier, linearIssueUrl: issue.url, issueCreatedAt: now, issueCreatedBy: issue.createdBy, delegated: issue.delegated },
    });
    await this.prisma.productionError.update({ where: { id: row.errorId }, data: inState("issue", now) });
  }

  /** Ends an investigation once. An error whose issue exists stays with its issue. */
  async finish(investigationId: string, end: { status: "finished" | "failed"; outcome: InvestigationOutcome; reason: string | null }, now: Date): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const ended = await tx.errorInvestigation.updateMany({ where: { id: investigationId, status: "running" }, data: { ...end, reason: end.reason?.slice(0, 4000) ?? null, endedAt: now } });
      if (ended.count === 0) return;
      const row = await tx.errorInvestigation.findUniqueOrThrow({ where: { id: investigationId } });
      if (row.linearIssueId !== null) return;
      const state: ErrorState = end.outcome === "fixed_on_default_branch" ? "fixed_on_default_branch" : "inconclusive";
      await tx.productionError.updateMany({ where: { id: row.errorId, state: "investigating" }, data: inState(state, now) });
    });
  }

  /** The issues whose state in Linear Factoree must read: the newest one of each error that is not closed. */
  async openIssues(productId: string): Promise<Array<{ investigationId: string; linearIssueId: string }>> {
    const rows = await this.prisma.errorInvestigation.findMany({
      where: { productId, linearIssueId: { not: null }, issueClosedAt: null, error: { state: "issue" } },
      select: { id: true, linearIssueId: true },
    });
    return rows.map((row) => ({ investigationId: row.id, linearIssueId: row.linearIssueId! }));
  }

  async setIssueClosed(investigationId: string, closed: { at: Date; canceled: boolean } | null): Promise<void> {
    await this.prisma.errorInvestigation.update({
      where: { id: investigationId },
      data: closed === null ? { issueClosedAt: null } : { issueClosedAt: closed.at, ...(closed.canceled ? { reason: CANCELED } : {}) },
    });
  }

  /** Each issue of the product with its error and its pull requests, for the comparison after a deploy. */
  async fixes(productId: string): Promise<Array<{ investigation: ErrorInvestigationRecord; error: ProductionErrorRecord; source: ErrorSourceRecord | null; pullRequests: FixPullRequest[] }>> {
    const rows = await this.prisma.errorInvestigation.findMany({
      where: { productId, linearIssueId: { not: null }, error: { state: { in: ["issue", "dismissed"] } } },
      include: { error: { include: { source: true } } },
    });
    const pullRequests = await this.prisma.pullRequest.findMany({
      where: { tenantId: { in: [...new Set(rows.map((row) => row.tenantId))] }, originRun: { linearIssueId: { in: rows.map((row) => row.linearIssueId!) } } },
      include: { deploys: true, originRun: { select: { linearIssueId: true } } },
    });
    return rows.flatMap((row) => {
      const own = pullRequests.filter((pullRequest) => pullRequest.originRun.linearIssueId === row.linearIssueId);
      if (own.length === 0) return [];
      return [
        {
          investigation: toInvestigation(row),
          error: toError(row.error),
          source: row.error.source === null ? null : toSource(row.error.source),
          pullRequests: own.map((pullRequest) => ({
            id: pullRequest.id,
            state: pullRequest.state as FixPullRequest["state"],
            closedAt: pullRequest.closedAt,
            deploys: pullRequest.deploys.map((deploy) => ({ environment: deploy.environment, state: deploy.state as "success" | "failure", createdAt: deploy.createdAt })),
          })),
        },
      ];
    });
  }

  /**
   * Adds one measurement, and answers false when another check already holds it. The second pass over
   * the same pull requests then posts and starts nothing.
   */
  async addMeasurement(investigationId: string, measurement: DeployMeasurement): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const lockKey = `factoree:error-measurement:${investigationId}`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))::text AS "locked"`;
      const row = await tx.errorInvestigation.findUniqueOrThrow({ where: { id: investigationId }, select: { measurements: true } });
      const held = row.measurements as unknown as DeployMeasurement[];
      if (held.some((other) => other.pullRequestIds.some((id) => measurement.pullRequestIds.includes(id)))) return false;
      await tx.errorInvestigation.update({ where: { id: investigationId }, data: { measurements: json([...held, measurement]), deployResult: measurement.result } });
      return true;
    });
  }

  async setFollowUp(investigationId: string, workflowId: string): Promise<void> {
    await this.prisma.errorInvestigation.update({ where: { id: investigationId }, data: { followUpWorkflowId: workflowId, issueClosedAt: null } });
  }

  /** The newest run of an issue, which a follow-up run follows. */
  async newestRunOf(tenantId: string, linearIssueId: string): Promise<{ id: string; linearAgentSessionId: string; status: RunStatus } | null> {
    const run = await this.prisma.run.findFirst({ where: { tenantId, linearIssueId }, orderBy: { createdAt: "desc" }, select: { id: true, linearAgentSessionId: true, status: true } });
    return run === null ? null : { ...run, status: run.status as RunStatus };
  }

  /** The production error behind a Linear issue, or null for an issue that error watch did not create. */
  async ofIssue(tenantId: string, linearIssueId: string): Promise<{ investigation: ErrorInvestigationRecord; error: ProductionErrorRecord } | null> {
    const row = await this.prisma.errorInvestigation.findFirst({ where: { tenantId, linearIssueId }, orderBy: { startedAt: "desc" }, include: { error: true } });
    return row === null ? null : { investigation: toInvestigation(row), error: toError(row.error) };
  }

  /** The production error of the issue of a run, or null. */
  async ofRun(runId: string): Promise<{ investigation: ErrorInvestigationRecord; error: ProductionErrorRecord } | null> {
    const run = await this.prisma.run.findUnique({ where: { id: runId }, select: { tenantId: true, linearIssueId: true } });
    return run?.linearIssueId == null ? null : this.ofIssue(run.tenantId, run.linearIssueId);
  }

  /** The errors of the page, the newest state change first. `seen` errors have too few events and stand last. */
  async list(tenantId: string, filter: { productId?: string | undefined; states?: readonly ErrorState[] | undefined; limit: number; offset: number }): Promise<{ errors: ProductionErrorView[]; total: number }> {
    const where: Prisma.ProductionErrorWhereInput = {
      tenantId,
      ...(filter.productId === undefined ? {} : { productId: filter.productId }),
      ...(filter.states === undefined ? {} : { state: { in: [...filter.states] } }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.productionError.findMany({ where, include: viewIncludes, orderBy: [{ stateAt: "desc" }, { id: "asc" }], take: filter.limit, skip: filter.offset }),
      this.prisma.productionError.count({ where }),
    ]);
    return { errors: rows.map(toView), total };
  }

  async view(tenantId: string, errorId: string): Promise<(ProductionErrorView & { investigations: ErrorInvestigationRecord[] }) | null> {
    const row = await this.prisma.productionError.findFirst({ where: { id: errorId, tenantId }, include: viewIncludes });
    return row === null ? null : { ...toView(row), investigations: row.investigations.map(toInvestigation) };
  }

  /** A person chose the repository of an error that matched none. */
  async chooseRepository(tenantId: string, errorId: string, repository: string, now: Date): Promise<boolean> {
    const changed = await this.prisma.productionError.updateMany({
      where: { id: errorId, tenantId, state: "choose_repository" },
      data: { ...inState("waiting", now), repositoryFullName: repository, repositoryMatch: "person" },
    });
    return changed.count > 0;
  }

  /** A person ended an error that has no open issue and no running investigation. */
  async dismiss(tenantId: string, errorId: string, by: string, now: Date): Promise<boolean> {
    const changed = await this.prisma.productionError.updateMany({
      where: { id: errorId, tenantId, state: { in: ["seen", "waiting", "choose_repository", "inconclusive", "fixed_on_default_branch"] } },
      data: { ...inState("dismissed", now), dismissedBy: by },
    });
    return changed.count > 0;
  }

  /**
   * docs/specs/error-watch.md. Production data can hold personal data, so the texts of an error and of
   * its investigations leave with the retro data. The rows stay, so no later read opens a second issue.
   */
  async deleteExpired(now: Date): Promise<{ details: number; counts: number }> {
    let details = 0;
    for (const product of await this.prisma.product.findMany({ where: { productionErrors: { some: {} } }, select: { id: true, retroRetentionDays: true } })) {
      const before = new Date(now.getTime() - product.retroRetentionDays * 24 * 60 * 60_000);
      details += (
        await this.prisma.productionError.updateMany({
          where: { productId: product.id, OR: [{ detailsAt: { lt: before } }, { detailsAt: null, lastSeenAt: { lt: before }, message: { not: null } }] },
          data: { details: Prisma.DbNull, detailsAt: null, message: null },
        })
      ).count;
      // The cause, the cited lines and the reproduction can repeat the error text. The numbers stay.
      await this.prisma.errorInvestigation.updateMany({
        where: { productId: product.id, endedAt: { lt: before }, OR: [{ linearIssueId: null }, { issueClosedAt: { lt: before } }], cause: { not: null } },
        data: { cause: null, citations: [], reproduction: Prisma.DbNull },
      });
    }
    const counts = await this.prisma.productionErrorCount.deleteMany({ where: { hour: { lt: new Date(now.getTime() - COUNT_RETENTION_MS) } } });
    return { details, counts: counts.count };
  }
}

/** The reason of an investigation whose issue a person canceled in Linear. */
const CANCELED = "A person canceled the issue in Linear.";

const viewIncludes = {
  product: { select: { name: true } },
  source: { select: { name: true } },
  investigations: { orderBy: { startedAt: "desc" } },
} satisfies Prisma.ProductionErrorInclude;

const toView = (row: Prisma.ProductionErrorGetPayload<{ include: typeof viewIncludes }>): ProductionErrorView => ({
  ...toError(row),
  productName: row.product.name,
  sourceName: row.source?.name ?? null,
  investigation: row.investigations[0] === undefined ? null : toInvestigation(row.investigations[0]),
  costUsd: row.investigations.reduce((total, investigation) => total + (investigation.costUsd ?? 0), 0),
});
