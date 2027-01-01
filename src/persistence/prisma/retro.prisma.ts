import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { createGunzip, gunzipSync, gzipSync } from "node:zlib";
import { Prisma } from "@prisma/client";
import type { FactoreePrismaClient } from "./client.js";
import { isAgentRunnerName } from "~/domain/products/agent-settings.js";
import { defaultRetroSettings, RETRO_SCHEDULES, type RetroSchedule, type RetroSettings, type RetroSettingsInput } from "~/domain/retro/retro-settings.js";
import { bearerSecretOf, signalHeadersOfRow } from "~/domain/retro/signal-headers.js";
import { signalQuerySchema, type SignalSourceInput, type SignalSourceKind, type SignalSourceRecord } from "~/domain/retro/signal-source.js";
import type { CheckedFinding, RetroFindingKind, RetroFindingStatus } from "~/domain/retro/retro-finding.js";
import { titleKeyOf } from "~/domain/retro/retro-finding.js";
import { runVersionRangeOf, type RetroMetrics, type RetroRunExport, type RunVersionRange } from "~/domain/retro/retro-export.js";
import type { FetchedSignal } from "~/domain/retro/signal-fetch.js";
import {
  assignTranscriptNumbers,
  MAX_READ_TRANSCRIPT_BYTES,
  transcriptObjectKey,
  UNNUMBERED_TRANSCRIPT,
  type KeptTranscript,
  type TranscriptNumbers,
  type TranscriptRead,
  type TranscriptStore,
  type TranscriptSummary,
} from "~/domain/retro/transcript.js";
import type { ObjectStore } from "~/adapters/s3/s3-object-store.js";
import { TERMINAL_RUN_STATUSES } from "~/domain/runs/run-status.js";
import { NO_BACKGROUND_RUN } from "./background-run.js";

/** docs/specs/retro-agent.md. The retro settings of a tenant. A tenant with no row has the defaults. */
export class PrismaRetroSettingsStore {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  private toSettings(row: Prisma.RetroSettingsGetPayload<object>): RetroSettings {
    return {
      tenantId: row.tenantId,
      schedule: (RETRO_SCHEDULES as readonly string[]).includes(row.schedule) ? (row.schedule as RetroSchedule) : "off",
      weekday: row.weekday,
      hour: row.hour,
      timeZone: row.timeZone,
      productIds: row.productIds,
      runner: row.runner !== null && isAgentRunnerName(row.runner) ? row.runner : null,
      model: row.model,
      effort: row.effort,
      costCapUsd: row.costCapUsd,
    };
  }

  /** True when the tenant saved its retro settings at least once. */
  async saved(tenantId: string): Promise<boolean> {
    return (await this.prisma.retroSettings.count({ where: { tenantId } })) > 0;
  }

  async read(tenantId: string): Promise<RetroSettings> {
    const row = await this.prisma.retroSettings.findUnique({ where: { tenantId } });
    return row === null ? defaultRetroSettings(tenantId) : this.toSettings(row);
  }

  async write(tenantId: string, input: RetroSettingsInput): Promise<RetroSettings> {
    const row = await this.prisma.retroSettings.upsert({ where: { tenantId }, create: { tenantId, ...input }, update: input });
    return this.toSettings(row);
  }

  /** Every stored settings row, for the schedule reconcile at worker start. */
  async listAll(): Promise<RetroSettings[]> {
    return (await this.prisma.retroSettings.findMany()).map((row) => this.toSettings(row));
  }
}

const toSignalSource = (row: Prisma.SignalSourceGetPayload<object>): SignalSourceRecord => ({
  id: row.id,
  tenantId: row.tenantId,
  productId: row.productId,
  name: row.name,
  kind: row.kind === "analytics" ? "analytics" : "errors",
  endpoint: row.endpoint,
  headers: signalHeadersOfRow(row),
  enabled: row.enabled,
  tickedTools: row.tickedTools,
  // A stored query that no longer parses is left out: it cannot run.
  queries: (Array.isArray(row.queries) ? row.queries : []).flatMap((query) => {
    const parsed = signalQuerySchema.safeParse(query);
    return parsed.success ? [parsed.data] : [];
  }),
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

/** The column secret_name keeps the bearer secret for the pods of the previous release during an upgrade. */
const signalSourceData = (input: SignalSourceInput) => ({
  ...input,
  headers: input.headers as unknown as Prisma.InputJsonValue,
  secretName: bearerSecretOf(input.headers),
  queries: input.queries as Prisma.InputJsonValue,
});

/** docs/specs/retro-agent.md. The signal sources of a product. */
export class PrismaSignalSourceStore {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  async list(tenantId: string, productId: string): Promise<SignalSourceRecord[]> {
    const rows = await this.prisma.signalSource.findMany({ where: { tenantId, productId }, orderBy: { createdAt: "asc" } });
    return rows.map(toSignalSource);
  }

  async create(tenantId: string, productId: string, input: SignalSourceInput): Promise<SignalSourceRecord> {
    const row = await this.prisma.signalSource.create({
      data: { tenantId, productId, ...signalSourceData(input) },
    });
    return toSignalSource(row);
  }

  async update(tenantId: string, productId: string, id: string, input: SignalSourceInput): Promise<SignalSourceRecord | null> {
    const updated = await this.prisma.signalSource.updateMany({
      where: { id, tenantId, productId },
      data: signalSourceData(input),
    });
    if (updated.count === 0) return null;
    return toSignalSource(await this.prisma.signalSource.findUniqueOrThrow({ where: { id } }));
  }

  async remove(tenantId: string, productId: string, id: string): Promise<boolean> {
    return (await this.prisma.signalSource.deleteMany({ where: { id, tenantId, productId } })).count > 0;
  }
}

export type RetroStatus = "running" | "succeeded" | "failed";

export interface RetroEvent {
  kind: "signal_skipped" | "session_failed" | "session_skipped" | "finding_dropped" | "gateway_refused" | "gateway_unreachable";
  productId: string | null;
  message: string;
  /** When Factoree recorded the event. Null on an event recorded before 0.23.1. */
  at: string | null;
}

export interface RetroSessionRecord {
  productId: string;
  productName: string;
  status: string;
  runCount: number;
  runner: string | null;
  model: string | null;
  effort: string | null;
  outcome: string | null;
  costUsd: number | null;
  durationMs: number | null;
  metrics: RetroMetrics | null;
  failureMessage: string | null;
}

export interface RetroFindingRecord {
  id: string;
  /** Null for a finding of a test review, which holds its own page. */
  retroId: string | null;
  /** docs/specs/test-review.md. The test review and the measured patch of a finding of kind `test`, or null. */
  testReviewId: string | null;
  patch: string | null;
  productId: string;
  productName: string;
  kind: RetroFindingKind;
  title: string;
  description: string;
  runIds: string[];
  signalResultIds: string[];
  webResultIds: string[];
  repositories: string[];
  status: RetroFindingStatus;
  duplicateOfId: string | null;
  /** The retro of the finding that this one repeats, or null. */
  duplicateOfRetroId: string | null;
  linearIssueIdentifier: string | null;
  linearIssueUrl: string | null;
  decidedBy: string | null;
  decidedAt: Date | null;
  createdAt: Date;
}

export interface RetroRecord {
  id: string;
  tenantId: string;
  workflowId: string;
  trigger: string;
  status: RetroStatus;
  windowStart: Date | null;
  windowEnd: Date;
  promptVersion: string;
  productIds: string[];
  costUsd: number | null;
  findingCount: number;
  failureMessage: string | null;
  events: RetroEvent[];
  startedAt: Date;
  endedAt: Date | null;
}

export interface RetroDetail extends RetroRecord {
  sessions: RetroSessionRecord[];
  /**
   * DI-21.412. Each finding with the Factoree release range of the runs it cites, computed from the
   * runs at read time. Null for a finding that cites no run.
   */
  findings: Array<RetroFindingRecord & { runVersionRange: RunVersionRange | null }>;
  signalResults: Array<{ id: string; productId: string; sourceName: string; sourceKind: SignalSourceKind; queryName: string; bytes: number; live: boolean }>;
  /** docs/specs/retro-web-research.md. The searches and pages of the retro, without their text. */
  webResults: Array<{ id: string; productId: string; kind: "search" | "page"; query: string | null; url: string; title: string | null; publishedDate: string | null; bytes: number }>;
}

const toStatus = (value: string): RetroStatus => (value === "succeeded" || value === "failed" ? value : "running");

const toRetro = (row: Prisma.RetroGetPayload<object>): RetroRecord => ({
  id: row.id,
  tenantId: row.tenantId,
  workflowId: row.workflowId,
  trigger: row.trigger,
  status: toStatus(row.status),
  windowStart: row.windowStart,
  windowEnd: row.windowEnd,
  promptVersion: row.promptVersion,
  productIds: row.productIds,
  costUsd: row.costUsd,
  findingCount: row.findingCount,
  failureMessage: row.failureMessage,
  events: Array.isArray(row.events)
    ? (row.events as unknown as Array<Omit<RetroEvent, "at"> & { at?: string }>).map((event) => ({ ...event, at: event.at ?? null }))
    : [],
  startedAt: row.startedAt,
  endedAt: row.endedAt,
});

/** What `toFinding` reads beside the row: the product name, and the test review of a finding of kind `test`. */
const FINDING_INCLUDE = { product: { select: { name: true } }, testReviewProposal: { select: { reviewId: true, patch: true } } } as const;

const toFinding = (row: Prisma.RetroFindingGetPayload<{ include: typeof FINDING_INCLUDE }>): RetroFindingRecord => ({
  id: row.id,
  retroId: row.retroId,
  testReviewId: row.testReviewProposal?.reviewId ?? null,
  patch: row.testReviewProposal?.patch ?? null,
  productId: row.productId,
  productName: row.product.name,
  kind: row.kind as RetroFindingKind,
  title: row.title,
  description: row.description,
  runIds: row.runIds,
  signalResultIds: row.signalResultIds,
  webResultIds: row.webResultIds,
  repositories: row.repositories,
  status: row.status as RetroFindingStatus,
  duplicateOfId: row.duplicateOfId,
  duplicateOfRetroId: null,
  linearIssueIdentifier: row.linearIssueIdentifier,
  linearIssueUrl: row.linearIssueUrl,
  decidedBy: row.decidedBy,
  decidedAt: row.decidedAt,
  createdAt: row.createdAt,
});

/** The time of a verify command from the metadata of its evidence. An older row can lack a field. */
const verifyCommandOf = (metadata: Prisma.JsonValue): RetroRunExport["verifyCommands"] => {
  if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) return [];
  const { name, attempt, durationMs, passed } = metadata;
  return typeof name === "string" && typeof durationMs === "number" ? [{ name, attempt: typeof attempt === "number" ? attempt : 1, durationMs, passed: passed === true }] : [];
};

const OPEN_FINDING: RetroFindingStatus[] = ["proposed"];

/** docs/specs/retro-agent.md. Retros, their sessions, signal results and findings. */
export class PrismaRetroStore {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  async running(tenantId: string): Promise<RetroRecord | null> {
    const row = await this.prisma.retro.findFirst({ where: { tenantId, status: "running" }, orderBy: { startedAt: "desc" } });
    return row === null ? null : toRetro(row);
  }

  async lastSuccessful(tenantId: string): Promise<RetroRecord | null> {
    const row = await this.prisma.retro.findFirst({ where: { tenantId, status: "succeeded" }, orderBy: { windowEnd: "desc" } });
    return row === null ? null : toRetro(row);
  }

  async latest(tenantId: string): Promise<RetroRecord | null> {
    const row = await this.prisma.retro.findFirst({ where: { tenantId }, orderBy: { startedAt: "desc" } });
    return row === null ? null : toRetro(row);
  }

  /** The retro of one workflow. A Temporal retry of the start reads the same row. */
  async start(input: {
    tenantId: string;
    workflowId: string;
    trigger: string;
    windowStart: Date | null;
    windowEnd: Date;
    promptVersion: string;
    productIds: string[];
  }): Promise<RetroRecord> {
    const row = await this.prisma.retro.upsert({
      where: { workflowId: input.workflowId },
      create: { ...input, status: "running" },
      update: {},
    });
    return toRetro(row);
  }

  async findByWorkflow(workflowId: string): Promise<RetroRecord | null> {
    const row = await this.prisma.retro.findUnique({ where: { workflowId } });
    return row === null ? null : toRetro(row);
  }

  async addEvents(retroId: string, events: ReadonlyArray<Omit<RetroEvent, "at">>): Promise<void> {
    if (events.length === 0) return;
    const at = new Date().toISOString();
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.retro.findUniqueOrThrow({ where: { id: retroId }, select: { events: true } });
      const current = Array.isArray(row.events) ? row.events : [];
      const stamped = events.map((event) => ({ ...event, at }));
      await tx.retro.update({ where: { id: retroId }, data: { events: [...current, ...stamped] } });
    });
  }

  async recordSession(input: {
    tenantId: string;
    retroId: string;
    productId: string;
    status: "finished" | "failed" | "skipped";
    runCount: number;
    runner: string | null;
    model: string | null;
    effort: string | null;
    outcome: string | null;
    costUsd: number | null;
    durationMs: number | null;
    metrics: RetroMetrics | null;
    failureMessage: string | null;
  }): Promise<void> {
    const data = { ...input, metrics: input.metrics === null ? Prisma.DbNull : (input.metrics as unknown as Prisma.InputJsonValue) };
    await this.prisma.retroSession.upsert({
      where: { retroId_productId: { retroId: input.retroId, productId: input.productId } },
      create: data,
      update: data,
    });
  }

  /** The cost the sessions of a retro spent so far. */
  async spent(retroId: string): Promise<number> {
    const sum = await this.prisma.retroSession.aggregate({ where: { retroId }, _sum: { costUsd: true } });
    return sum._sum.costUsd ?? 0;
  }

  /**
   * Stores the signal results of one product session and returns each with its id. A retry of the
   * session replaces the results it stored before, so the ids the prompt names are the stored ones.
   */
  async storeSignalResults(tenantId: string, retroId: string, productId: string, results: readonly FetchedSignal[]): Promise<Array<FetchedSignal & { id: string }>> {
    const rows = results.map((result) => ({ ...result, id: randomUUID() }));
    await this.prisma.$transaction([
      this.prisma.signalResult.deleteMany({ where: { retroId, productId, live: false } }),
      this.prisma.signalResult.createMany({ data: rows.map((row) => ({ ...row, tenantId, retroId, productId })) }),
    ]);
    return rows;
  }

  async signalResult(tenantId: string, id: string) {
    return this.prisma.signalResult.findFirst({ where: { id, tenantId } });
  }

  /** The open findings of a product by title key, so a repeated title reads as already proposed. */
  async openFindingsByTitle(tenantId: string, productId: string): Promise<Map<string, string>> {
    const rows = await this.prisma.retroFinding.findMany({ where: { tenantId, productId, status: { in: OPEN_FINDING } }, select: { id: true, title: true } });
    return new Map(rows.map((row) => [titleKeyOf(row.title), row.id]));
  }

  /** Stores the checked findings of one product session. A retry replaces them. */
  async storeFindings(input: {
    tenantId: string;
    retroId: string;
    productId: string;
    findings: ReadonlyArray<CheckedFinding & { duplicateOfId: string | null }>;
  }): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.retroFinding.deleteMany({ where: { retroId: input.retroId, productId: input.productId } }),
      this.prisma.retroFinding.createMany({
        data: input.findings.map((finding) => ({
          tenantId: input.tenantId,
          retroId: input.retroId,
          productId: input.productId,
          kind: finding.kind,
          title: finding.title,
          description: finding.description,
          runIds: finding.runIds,
          signalResultIds: finding.signalResultIds,
          webResultIds: finding.webResultIds,
          repositories: finding.repositories,
          status: finding.duplicateOfId === null ? "proposed" : "already_proposed",
          duplicateOfId: finding.duplicateOfId,
        })),
      }),
    ]);
  }

  async finish(retroId: string, status: "succeeded" | "failed", failureMessage: string | null): Promise<void> {
    const [cost, findings] = await Promise.all([
      this.prisma.retroSession.aggregate({ where: { retroId }, _sum: { costUsd: true } }),
      this.prisma.retroFinding.count({ where: { retroId, status: "proposed" } }),
    ]);
    await this.prisma.retro.update({
      where: { id: retroId },
      data: { status, failureMessage, costUsd: cost._sum.costUsd, findingCount: findings, endedAt: new Date() },
    });
  }

  /** One page of the tenant's retros, newest first. The cursor is the id of the last retro of the page before. */
  async list(tenantId: string, limit: number, cursor?: string): Promise<{ items: RetroRecord[]; nextCursor: string | null }> {
    if (cursor !== undefined && (await this.prisma.retro.count({ where: { id: cursor, tenantId } })) === 0) {
      return { items: [], nextCursor: null };
    }
    const rows = await this.prisma.retro.findMany({
      where: { tenantId },
      orderBy: [{ startedAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      ...(cursor === undefined ? {} : { cursor: { id: cursor }, skip: 1 }),
    });
    const items = rows.slice(0, limit).map(toRetro);
    return { items, nextCursor: rows.length > limit ? (items[items.length - 1]?.id ?? null) : null };
  }

  async detail(tenantId: string, id: string): Promise<RetroDetail | null> {
    const row = await this.prisma.retro.findFirst({
      where: { id, tenantId },
      include: {
        sessions: { include: { product: { select: { name: true } } }, orderBy: { createdAt: "asc" } },
        findings: { include: FINDING_INCLUDE, orderBy: { createdAt: "asc" } },
        signalResults: { select: { id: true, productId: true, sourceName: true, sourceKind: true, queryName: true, bytes: true, live: true }, orderBy: { createdAt: "asc" } },
        webResults: {
          select: { id: true, productId: true, kind: true, query: true, url: true, title: true, publishedDate: true, bytes: true },
          orderBy: { createdAt: "asc" },
        },
      },
    });
    if (row === null) return null;
    const duplicateOfIds = [...new Set(row.findings.flatMap((finding) => (finding.duplicateOfId === null ? [] : [finding.duplicateOfId])))];
    const originals =
      duplicateOfIds.length === 0
        ? []
        : await this.prisma.retroFinding.findMany({ where: { tenantId, id: { in: duplicateOfIds } }, select: { id: true, retroId: true } });
    const retroOf = new Map(originals.map((original) => [original.id, original.retroId]));
    const citedRunIds = [...new Set(row.findings.flatMap((finding) => finding.runIds))];
    const citedRuns =
      citedRunIds.length === 0
        ? []
        : await this.prisma.run.findMany({ where: { tenantId, id: { in: citedRunIds } }, select: { id: true, factoreeVersion: true } });
    const versionOf = new Map(citedRuns.map((run) => [run.id, run.factoreeVersion]));
    return {
      ...toRetro(row),
      sessions: row.sessions.map((session) => ({
        productId: session.productId,
        productName: session.product.name,
        status: session.status,
        runCount: session.runCount,
        runner: session.runner,
        model: session.model,
        effort: session.effort,
        outcome: session.outcome,
        costUsd: session.costUsd,
        durationMs: session.durationMs,
        metrics: (session.metrics as unknown as RetroMetrics | null) ?? null,
        failureMessage: session.failureMessage,
      })),
      findings: row.findings.map((finding) => ({
        ...toFinding(finding),
        duplicateOfRetroId: finding.duplicateOfId === null ? null : (retroOf.get(finding.duplicateOfId) ?? null),
        // A cited run that no longer exists counts as unknown.
        runVersionRange: finding.runIds.length === 0 ? null : runVersionRangeOf(finding.runIds.map((runId) => versionOf.get(runId) ?? null)),
      })),
      signalResults: row.signalResults.map((result) => ({ ...result, sourceKind: result.sourceKind === "analytics" ? "analytics" : "errors" })),
      webResults: row.webResults.map((result) => ({ ...result, kind: result.kind === "page" ? "page" : "search" })),
    };
  }

  async finding(tenantId: string, id: string): Promise<RetroFindingRecord | null> {
    const row = await this.prisma.retroFinding.findFirst({ where: { id, tenantId }, include: FINDING_INCLUDE });
    return row === null ? null : toFinding(row);
  }

  /** Marks a proposed finding as created. False when another request decided it first. */
  async markCreated(tenantId: string, id: string, issue: { id: string; identifier: string; url: string }, by: string): Promise<boolean> {
    const updated = await this.prisma.retroFinding.updateMany({
      where: { id, tenantId, status: "proposed" },
      data: { status: "created", linearIssueId: issue.id, linearIssueIdentifier: issue.identifier, linearIssueUrl: issue.url, decidedBy: by, decidedAt: new Date() },
    });
    return updated.count > 0;
  }

  async dismiss(tenantId: string, id: string, by: string): Promise<boolean> {
    const updated = await this.prisma.retroFinding.updateMany({
      where: { id, tenantId, status: "proposed" },
      data: { status: "dismissed", decidedBy: by, decidedAt: new Date() },
    });
    return updated.count > 0;
  }

  /**
   * The ended runs of a product in the window, newest first, at most `limit`, as the retro agent
   * reads them. Every text here is a redacted record Factoree wrote itself. `since` is the read
   * start of retroReadStartOf, which bounds a first retro too (DI-21.411).
   */
  async exportRuns(tenantId: string, productId: string, since: Date, windowEnd: Date, limit: number): Promise<Omit<RetroRunExport, "transcripts">[]> {
    const rows = await this.prisma.run.findMany({
      where: {
        tenantId,
        productId,
        ...NO_BACKGROUND_RUN,
        status: { in: [...TERMINAL_RUN_STATUSES] },
        completedAt: { lte: windowEnd, gt: since },
      },
      orderBy: { completedAt: "desc" },
      take: limit,
      include: {
        stages: { orderBy: { startedAt: "asc" } },
        events: { orderBy: { createdAt: "asc" } },
        reviewFindings: { orderBy: [{ attempt: "asc" }, { findingKey: "asc" }] },
        agentSessions: { orderBy: { createdAt: "asc" } },
        targets: { include: { repository: { select: { fullName: true } } } },
        evidence: { where: { kind: "deterministic_check", source: { startsWith: "verify:" } }, select: { metadata: true }, orderBy: { createdAt: "asc" } },
      },
    });
    return rows.map((run) => ({
      id: run.id,
      status: run.status,
      workItemTitle: run.workItemTitle,
      workItemUrl: run.workItemUrl,
      autonomyLevel: run.autonomyLevel,
      failureReason: run.failureReason,
      failureMessage: run.failureMessage,
      repairCount: run.repairCount,
      factoreeVersion: run.factoreeVersion,
      factoreeCommit: run.factoreeCommit,
      createdAt: run.createdAt.toISOString(),
      completedAt: run.completedAt?.toISOString() ?? null,
      followUpOfRunId: run.followUpOfRunId,
      followUpReply: run.followUpReply,
      repositories: [...new Set(run.targets.map((target) => target.repository.fullName))],
      stages: run.stages.map((stage) => ({ stage: stage.stage, attempt: stage.attempt, durationMs: stage.endedAt.getTime() - stage.startedAt.getTime() })),
      verifyCommands: run.evidence.flatMap(({ metadata }) => verifyCommandOf(metadata)),
      events: run.events.map((event) => ({ stage: event.stage, attempt: event.attempt, role: event.role, kind: event.kind, message: event.message, detail: event.detail })),
      reviewFindings: run.reviewFindings.map((finding) => ({
        source: finding.source,
        attempt: finding.attempt,
        severity: finding.severity,
        category: finding.category,
        description: finding.description,
        blocking: finding.blocking,
        decisionReason: finding.decisionReason,
      })),
      sessions: run.agentSessions.map((session) => ({
        role: session.role,
        attempt: session.attempt,
        runner: session.runner,
        model: session.model,
        outcome: session.outcome,
        costUsd: session.costUsd,
        durationMs: session.durationMs,
      })),
    }));
  }

  /**
   * docs/specs/retro-agent.md, SDD section 51. Deletes the kept transcripts and signal results of
   * each product older than its retro data retention. Bucket objects go first, so a failed delete
   * leaves the row and the next pass tries again.
   */
  async deleteExpired(now: Date, bucket: ObjectStore | null): Promise<{ transcripts: number; signalResults: number; webResults: number }> {
    const products = await this.prisma.product.findMany({ select: { id: true, retroRetentionDays: true } });
    let transcripts = 0;
    let signalResults = 0;
    let webResults = 0;
    for (const product of products) {
      const before = new Date(now.getTime() - product.retroRetentionDays * 24 * 60 * 60_000);
      const stored = await this.prisma.agentTranscript.findMany({ where: { productId: product.id, createdAt: { lt: before } }, select: { id: true, objectKey: true } });
      const removable: string[] = [];
      for (const row of stored) {
        if (row.objectKey !== null) {
          if (bucket === null) continue;
          try {
            await bucket.delete(row.objectKey);
          } catch {
            continue;
          }
        }
        removable.push(row.id);
      }
      transcripts += (await this.prisma.agentTranscript.deleteMany({ where: { id: { in: removable } } })).count;
      signalResults += (await this.prisma.signalResult.deleteMany({ where: { productId: product.id, createdAt: { lt: before } } })).count;
      // docs/specs/retro-web-research.md. A gateway session goes with its web results.
      webResults += (await this.prisma.webResult.deleteMany({ where: { productId: product.id, createdAt: { lt: before } } })).count;
      await this.prisma.retroGatewaySession.deleteMany({ where: { productId: product.id, createdAt: { lt: before } } });
    }
    return { transcripts, signalResults, webResults };
  }
}

/**
 * docs/specs/retro-agent.md. Kept transcripts, gzipped in Postgres, or in the bucket when one is
 * set. The bucket is read for each write, so a change in Settings applies to the next transcript.
 */
export class PrismaTranscriptStore implements TranscriptStore {
  constructor(
    private readonly prisma: FactoreePrismaClient,
    private readonly bucket: () => Promise<ObjectStore | null>,
  ) {}

  /**
   * The rows of one run without their bytes, oldest first, each with a number of its own. A row with
   * no number, or with the number of another row, gets one here for good, so an address that
   * Factoree listed once never moves and never names another transcript (DI-21.591).
   */
  private async rows(tenantId: string, runId: string) {
    const read = async (client: Pick<FactoreePrismaClient, "run" | "agentTranscript">) => {
      const run = await client.run.findFirst({ where: { tenantId, id: runId }, select: { transcriptNumbers: true } });
      const rows = await client.agentTranscript.findMany({
        where: { tenantId, runId },
        select: { id: true, productId: true, role: true, attempt: true, bytes: true, objectKey: true, createdAt: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      return { stored: rows, ...assignTranscriptNumbers(rows, (run?.transcriptNumbers ?? {}) as TranscriptNumbers) };
    };
    const seen = await read(this.prisma);
    if (seen.settled) return seen.rows;
    return await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`agent-transcript:${runId}`}))::text AS "locked"`;
      const locked = await read(tx);
      if (locked.settled) return locked.rows;
      for (const [index, row] of locked.rows.entries()) {
        if (row === locked.stored[index]) continue;
        await tx.agentTranscript.updateMany({ where: { id: row.id }, data: { attempt: row.attempt } });
      }
      await tx.run.updateMany({ where: { tenantId, id: runId }, data: { transcriptNumbers: { ...locked.highest } } });
      return locked.rows;
    });
  }

  async keep(transcript: KeptTranscript): Promise<void> {
    const { tenantId, productId, runId, role, idempotencyKey } = transcript;
    const where = { tenantId_idempotencyKey: { tenantId, idempotencyKey } };
    const gzip = gzipSync(Buffer.from(transcript.text, "utf8"));
    // The same invocation keeps its row, so its object is written over and none is left behind.
    const id = (await this.prisma.agentTranscript.findUnique({ where, select: { id: true } }))?.id ?? randomUUID();
    const bucket = await this.bucket();
    const objectKey = bucket === null ? null : transcriptObjectKey(tenantId, runId, id);
    if (bucket !== null && objectKey !== null) await bucket.put(objectKey, gzip, "application/gzip");
    const data = { bytes: gzip.byteLength, gzip: objectKey === null ? new Uint8Array(gzip) : null, objectKey };
    // The bytes go in first, in one statement with no lock and no transaction limit. The number
    // follows under the lock, which then holds for a few small rows only.
    await this.prisma.agentTranscript.upsert({
      where,
      create: { id, tenantId, productId, runId, role, attempt: UNNUMBERED_TRANSCRIPT, idempotencyKey, ...data },
      update: data,
    });
    // The transcript is stored whole by now. After a crash or an error here, the next read gives the number.
    await this.rows(tenantId, runId).catch(() => undefined);
  }

  async forRun(tenantId: string, runId: string): Promise<Array<{ role: string; attempt: number; text: string }>> {
    const rows = await this.rows(tenantId, runId);
    const stored = new Map((await this.prisma.agentTranscript.findMany({ where: { tenantId, runId }, select: { id: true, gzip: true } })).map((row) => [row.id, row.gzip]));
    const bucket = rows.some((row) => row.objectKey !== null) ? await this.bucket() : null;
    const texts: Array<{ role: string; attempt: number; text: string }> = [];
    for (const row of rows) {
      const gzip = stored.get(row.id) ?? null;
      const bytes = gzip !== null ? Buffer.from(gzip) : row.objectKey !== null && bucket !== null ? await bucket.get(row.objectKey).catch(() => null) : null;
      if (bytes === null) continue;
      texts.push({ role: row.role, attempt: row.attempt, text: gunzipSync(bytes).toString("utf8") });
    }
    return texts;
  }

  /** docs/specs/read-transcripts.md. The kept transcripts of one run, oldest first. */
  async list(tenantId: string, runId: string): Promise<TranscriptSummary[]> {
    return (await this.rows(tenantId, runId)).map(({ role, attempt, bytes, createdAt }) => ({ role, attempt, bytes, createdAt }));
  }

  /** docs/specs/read-transcripts.md. The redacted text of one transcript, as the worker stored it. */
  async read(tenantId: string, runId: string, role: string, attempt: number): Promise<TranscriptRead> {
    const row = (await this.rows(tenantId, runId)).find((entry) => entry.role === role && entry.attempt === attempt);
    if (row === undefined) return { status: "unknown" };
    let bytes: Buffer | null = null;
    if (row.objectKey === null) {
      const stored = await this.prisma.agentTranscript.findUnique({ where: { id: row.id }, select: { gzip: true } });
      // The retention pass can delete the row between the two reads.
      if (stored === null) return { status: "unknown" };
      bytes = stored.gzip === null ? null : Buffer.from(stored.gzip);
    } else {
      const bucket = await this.bucket();
      if (bucket === null) return { status: "unavailable", reason: "the object store in Install settings is not complete" };
      try {
        bytes = await bucket.get(row.objectKey);
      } catch (error) {
        return { status: "unavailable", reason: error instanceof Error ? error.message : String(error) };
      }
    }
    if (bytes === null) return { status: "gone" };
    try {
      const { text, cut } = await gunzipCapped(bytes, MAX_READ_TRANSCRIPT_BYTES);
      return {
        status: "read",
        transcript: { role: row.role, attempt: row.attempt, bytes: row.bytes, createdAt: row.createdAt, productId: row.productId },
        text,
        cut,
      };
    } catch (error) {
      return { status: "unavailable", reason: `the stored bytes did not unpack: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
}

/** Unpacks at most `limit` bytes. A cut text ends at its last complete line, when it has one. */
const gunzipCapped = async (bytes: Buffer, limit: number): Promise<{ text: string; cut: boolean }> => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of Readable.from([bytes]).pipe(createGunzip()) as AsyncIterable<Buffer>) {
    chunks.push(chunk);
    size += chunk.byteLength;
    if (size > limit) {
      const text = Buffer.concat(chunks).subarray(0, limit).toString("utf8");
      const end = text.lastIndexOf("\n");
      return { text: end < 0 ? text : text.slice(0, end), cut: true };
    }
  }
  return { text: Buffer.concat(chunks).toString("utf8"), cut: false };
};

/** docs/specs/retro-web-research.md. The retro gateway access of one retro session. */
export interface GatewaySessionRecord {
  id: string;
  tenantId: string;
  retroId: string;
  productId: string;
  webResearch: boolean;
  costLeftUsd: number;
  spentUsd: number;
  expiresAt: Date;
  endedAt: Date | null;
}

export type GatewayCounter = "searches" | "pages" | "signalCalls";

const COUNTER_COLUMN: Record<GatewayCounter, string> = { searches: "searches", pages: "pages", signalCalls: "signal_calls" };

export interface StoredWebResult {
  id: string;
  kind: "search" | "page";
  query: string | null;
  url: string;
  title: string | null;
  publishedDate: string | null;
  content: string;
  bytes: number;
}

/**
 * docs/specs/retro-web-research.md. Gateway sessions, their web results and their live signal
 * calls. Only the SHA-256 of a token is stored.
 */
export class PrismaRetroGatewayStore {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  async open(input: {
    tenantId: string;
    retroId: string;
    productId: string;
    tokenSha256: string;
    webResearch: boolean;
    costLeftUsd: number;
    expiresAt: Date;
  }): Promise<string> {
    return (await this.prisma.retroGatewaySession.create({ data: input, select: { id: true } })).id;
  }

  async byToken(tokenSha256: string): Promise<GatewaySessionRecord | null> {
    return this.prisma.retroGatewaySession.findUnique({
      where: { tokenSha256 },
      select: { id: true, tenantId: true, retroId: true, productId: true, webResearch: true, costLeftUsd: true, spentUsd: true, expiresAt: true, endedAt: true },
    });
  }

  async end(id: string, at: Date): Promise<void> {
    await this.prisma.retroGatewaySession.updateMany({ where: { id, endedAt: null }, data: { endedAt: at } });
  }

  /**
   * Takes one call of a counter and its cost in one statement, so two calls at once cannot pass a
   * limit. False when the session ended, expired, reached the limit, or would pass the cost cap.
   */
  async reserve(id: string, counter: GatewayCounter, limit: number, costUsd: number, now: Date): Promise<boolean> {
    const column = Prisma.raw(`"${COUNTER_COLUMN[counter]}"`);
    const count = await this.prisma.$executeRaw`
      UPDATE "retro_gateway_session"
      SET ${column} = ${column} + 1, "spent_usd" = "spent_usd" + ${costUsd}
      WHERE "id" = ${id} AND "ended_at" IS NULL AND "expires_at" > ${now}
        AND ${column} < ${limit} AND "spent_usd" + ${costUsd} <= "cost_left_usd"`;
    return count > 0;
  }

  async storeWebResults(
    session: Pick<GatewaySessionRecord, "id" | "tenantId" | "retroId" | "productId">,
    results: ReadonlyArray<Omit<StoredWebResult, "id" | "bytes"> & { sha256: string }>,
  ): Promise<StoredWebResult[]> {
    const rows = results.map((result) => ({ ...result, id: randomUUID(), bytes: Buffer.byteLength(result.content, "utf8") }));
    await this.prisma.webResult.createMany({
      data: rows.map((row) => ({ ...row, tenantId: session.tenantId, retroId: session.retroId, productId: session.productId, gatewaySessionId: session.id })),
    });
    return rows.map((row) => ({ id: row.id, kind: row.kind, query: row.query, url: row.url, title: row.title, publishedDate: row.publishedDate, content: row.content, bytes: row.bytes }));
  }

  /** True when a web_search of this session returned the URL. */
  async searched(sessionId: string, url: string): Promise<boolean> {
    return (await this.prisma.webResult.count({ where: { gatewaySessionId: sessionId, kind: "search", url } })) > 0;
  }

  async storeLiveSignal(
    session: Pick<GatewaySessionRecord, "id" | "tenantId" | "retroId" | "productId">,
    result: FetchedSignal & { arguments: Record<string, unknown> },
  ): Promise<string> {
    const id = randomUUID();
    await this.prisma.signalResult.create({
      data: {
        id,
        tenantId: session.tenantId,
        retroId: session.retroId,
        productId: session.productId,
        sourceName: result.sourceName,
        sourceKind: result.sourceKind,
        queryName: result.queryName,
        content: result.content,
        sha256: result.sha256,
        bytes: result.bytes,
        live: true,
        arguments: result.arguments as Prisma.InputJsonValue,
        gatewaySessionId: session.id,
      },
    });
    return id;
  }

  /** What a session received through the gateway: its web results and its live signal calls with their kinds. */
  async evidence(sessionId: string): Promise<{ webResultIds: string[]; liveSignals: Map<string, SignalSourceKind>; spentUsd: number }> {
    const [web, live, session] = await Promise.all([
      this.prisma.webResult.findMany({ where: { gatewaySessionId: sessionId }, select: { id: true } }),
      this.prisma.signalResult.findMany({ where: { gatewaySessionId: sessionId }, select: { id: true, sourceKind: true } }),
      this.prisma.retroGatewaySession.findUnique({ where: { id: sessionId }, select: { spentUsd: true } }),
    ]);
    return {
      webResultIds: web.map((row) => row.id),
      liveSignals: new Map(live.map((row) => [row.id, row.sourceKind === "analytics" ? "analytics" : "errors"])),
      spentUsd: session?.spentUsd ?? 0,
    };
  }

  async webResult(tenantId: string, id: string) {
    return this.prisma.webResult.findFirst({ where: { id, tenantId } });
  }
}
