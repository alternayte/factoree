import { Prisma } from "@prisma/client";
import type { FactoreePrismaClient } from "./client.js";
import { decryptSecret, encryptSecret, type MasterKeys } from "~/domain/policy/crypto.js";
import { isAgentRunnerName } from "~/domain/products/agent-settings.js";
import { RETRO_SCHEDULES, type RetroSchedule } from "~/domain/retro/retro-settings.js";
import { TERMINAL_RUN_STATUSES } from "~/domain/runs/run-status.js";
import type { SelfRetroSettings, SelfRetroSettingsInput } from "~/domain/self-retro/self-retro-settings.js";
import type { CheckedSelfFinding, CitedLine, Prediction, SelfFindingCounts, SelfFindingStatus } from "~/domain/self-retro/self-finding.js";
import type { SelfFindingKind } from "~/domain/self-retro/failure-classes.js";
import type { DismissalExport, SelfRunExport } from "~/domain/self-retro/self-export.js";
import type { GroupedSelfMetrics, MetricRun } from "~/domain/self-retro/metrics.js";
import { ECOSYSTEM_HOSTS } from "~/domain/setup/ecosystem-hosts.js";
import { PrismaResultsStore } from "./results.prisma.js";
import { NO_BACKGROUND_RUN } from "./background-run.js";

const ROW_ID = "install";

/**
 * docs/specs/self-retro.md, DI-21.430 and DI-21.431. The self retro settings live on the install
 * settings row. The credential is AES-256-GCM cipher text under the master key.
 */
export class PrismaSelfRetroSettingsStore {
  constructor(
    private readonly prisma: FactoreePrismaClient,
    private readonly masterKey: MasterKeys,
    private readonly onCredential: (value: string) => void = () => undefined,
  ) {}

  async read(): Promise<SelfRetroSettings> {
    const row = await this.prisma.installSettings.upsert({ where: { id: ROW_ID }, create: { id: ROW_ID }, update: {} });
    const credential = row.selfRetroCredentialCipher === null ? null : decryptSecret(row.selfRetroCredentialCipher, this.masterKey);
    if (credential !== null) this.onCredential(credential);
    return {
      schedule: (RETRO_SCHEDULES as readonly string[]).includes(row.selfRetroSchedule) ? (row.selfRetroSchedule as RetroSchedule) : "off",
      weekday: row.selfRetroWeekday,
      hour: row.selfRetroHour,
      timeZone: row.selfRetroTimeZone,
      runner: row.selfRetroRunner !== null && isAgentRunnerName(row.selfRetroRunner) ? row.selfRetroRunner : null,
      model: row.selfRetroModel,
      effort: row.selfRetroEffort,
      costCapUsd: row.selfRetroCostCapUsd,
      credentialName: row.selfRetroCredentialName,
      credential,
      modelHost: row.selfRetroModelHost,
      upstreamReports: row.upstreamReports,
      saved: row.selfRetroSavedAt !== null,
    };
  }

  async write(input: SelfRetroSettingsInput): Promise<SelfRetroSettings> {
    const data = {
      selfRetroSchedule: input.schedule,
      selfRetroWeekday: input.weekday,
      selfRetroHour: input.hour,
      selfRetroTimeZone: input.timeZone,
      selfRetroRunner: input.runner,
      selfRetroModel: input.model,
      selfRetroEffort: input.effort,
      selfRetroCostCapUsd: input.costCapUsd,
      selfRetroCredentialName: input.credentialName,
      selfRetroModelHost: input.modelHost,
      upstreamReports: input.upstreamReports,
      selfRetroSavedAt: new Date(),
      ...(input.credential === undefined ? {} : { selfRetroCredentialCipher: input.credential === null ? null : encryptSecret(input.credential, this.masterKey) }),
    };
    await this.prisma.installSettings.upsert({ where: { id: ROW_ID }, create: { id: ROW_ID, ...data }, update: data });
    return this.read();
  }

  /** docs/specs/self-retro.md. "Share runs with the self retro" of one tenant. Off without a row. */
  async shared(tenantId: string): Promise<boolean> {
    return (await this.prisma.retroSettings.findUnique({ where: { tenantId }, select: { shareWithSelfRetro: true } }))?.shareWithSelfRetro ?? false;
  }

  async setShared(tenantId: string, share: boolean): Promise<void> {
    await this.prisma.retroSettings.upsert({ where: { tenantId }, create: { tenantId, shareWithSelfRetro: share }, update: { shareWithSelfRetro: share } });
  }

  /** The tenants that share their runs, with their names, oldest first. */
  async sharingTenants(): Promise<Array<{ id: string; name: string }>> {
    const rows = await this.prisma.retroSettings.findMany({ where: { shareWithSelfRetro: true }, select: { tenant: { select: { id: true, name: true, createdAt: true } } } });
    return rows.map((row) => row.tenant).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map(({ id, name }) => ({ id, name }));
  }
}

export interface SelfRetroEvent {
  kind: "session_failed" | "session_skipped" | "finding_dropped" | "prediction_checked";
  message: string;
  at: string | null;
}

export interface SelfRetroRecord {
  id: string;
  workflowId: string;
  trigger: string;
  status: "running" | "succeeded" | "failed";
  windowStart: Date | null;
  windowEnd: Date;
  promptVersion: string;
  factoreeVersion: string;
  factoreeCommit: string;
  modifiedBuild: boolean;
  tenantIds: string[];
  runCount: number;
  runner: string | null;
  model: string | null;
  effort: string | null;
  outcome: string | null;
  costUsd: number | null;
  durationMs: number | null;
  findingCount: number;
  failureMessage: string | null;
  events: SelfRetroEvent[];
  metrics: GroupedSelfMetrics | null;
  startedAt: Date;
  endedAt: Date | null;
}

export interface SelfFindingRecord {
  id: string;
  selfRetroId: string;
  kind: SelfFindingKind;
  failureClass: string;
  title: string;
  cause: string;
  change: string;
  outwardTitle: string;
  outwardCause: string;
  outwardChange: string;
  runIds: string[];
  citedLines: CitedLine[];
  prediction: Prediction;
  counts: SelfFindingCounts;
  fingerprint: string;
  protectedCore: boolean;
  status: SelfFindingStatus;
  duplicateOfId: string | null;
  revertOfId: string | null;
  factoreeVersion: string;
  factoreeCommit: string;
  modifiedBuild: boolean;
  linearIssueId: string | null;
  linearIssueIdentifier: string | null;
  linearIssueUrl: string | null;
  delegated: boolean;
  reportedAt: Date | null;
  reportedBy: string | null;
  dismissReason: string | null;
  decidedBy: string | null;
  decidedAt: Date | null;
  predictionRelease: string | null;
  predictionReleaseAt: Date | null;
  predictionState: "held" | "not_held" | "too_few_runs" | null;
  predictionDetail: Record<string, unknown> | null;
  predictionCheckedAt: Date | null;
  notSeenSince: string | null;
  createdAt: Date;
}

/** A finding as the activity stores it: checked, scrubbed, with its status. */
export interface StoredSelfFinding extends CheckedSelfFinding {
  outwardTitle: string;
  outwardCause: string;
  outwardChange: string;
  duplicateOfId: string | null;
  revertOfId: string | null;
}

const toStatus = (value: string): SelfRetroRecord["status"] => (value === "succeeded" || value === "failed" ? value : "running");

const toRecord = (row: Prisma.SelfRetroGetPayload<object>): SelfRetroRecord => ({
  id: row.id,
  workflowId: row.workflowId,
  trigger: row.trigger,
  status: toStatus(row.status),
  windowStart: row.windowStart,
  windowEnd: row.windowEnd,
  promptVersion: row.promptVersion,
  factoreeVersion: row.factoreeVersion,
  factoreeCommit: row.factoreeCommit,
  modifiedBuild: row.modifiedBuild,
  tenantIds: row.tenantIds,
  runCount: row.runCount,
  runner: row.runner,
  model: row.model,
  effort: row.effort,
  outcome: row.outcome,
  costUsd: row.costUsd,
  durationMs: row.durationMs,
  findingCount: row.findingCount,
  failureMessage: row.failureMessage,
  events: Array.isArray(row.events) ? (row.events as unknown as SelfRetroEvent[]) : [],
  metrics: (row.metrics as unknown as GroupedSelfMetrics | null) ?? null,
  startedAt: row.startedAt,
  endedAt: row.endedAt,
});

const toFinding = (row: Prisma.SelfFindingGetPayload<object>): SelfFindingRecord => ({
  id: row.id,
  selfRetroId: row.selfRetroId,
  kind: row.kind as SelfFindingKind,
  failureClass: row.failureClass,
  title: row.title,
  cause: row.cause,
  change: row.change,
  outwardTitle: row.outwardTitle,
  outwardCause: row.outwardCause,
  outwardChange: row.outwardChange,
  runIds: row.runIds,
  citedLines: row.citedLines as unknown as CitedLine[],
  prediction: row.prediction as unknown as Prediction,
  counts: row.counts as unknown as SelfFindingCounts,
  fingerprint: row.fingerprint,
  protectedCore: row.protectedCore,
  status: row.status as SelfFindingStatus,
  duplicateOfId: row.duplicateOfId,
  revertOfId: row.revertOfId,
  factoreeVersion: row.factoreeVersion,
  factoreeCommit: row.factoreeCommit,
  modifiedBuild: row.modifiedBuild,
  linearIssueId: row.linearIssueId,
  linearIssueIdentifier: row.linearIssueIdentifier,
  linearIssueUrl: row.linearIssueUrl,
  delegated: row.delegated,
  reportedAt: row.reportedAt,
  reportedBy: row.reportedBy,
  dismissReason: row.dismissReason,
  decidedBy: row.decidedBy,
  decidedAt: row.decidedAt,
  predictionRelease: row.predictionRelease,
  predictionReleaseAt: row.predictionReleaseAt,
  predictionState: row.predictionState === "held" || row.predictionState === "not_held" || row.predictionState === "too_few_runs" ? row.predictionState : null,
  predictionDetail: (row.predictionDetail as Record<string, unknown> | null) ?? null,
  predictionCheckedAt: row.predictionCheckedAt,
  notSeenSince: row.notSeenSince,
  createdAt: row.createdAt,
});

/** A self finding that waits for a human: proposed, or reported and not yet acted on. */
const OPEN: SelfFindingStatus[] = ["proposed", "reported"];
/** A finding that waits for a human or for its Linear issue: the dedupe compares fingerprints with these. */
const UNDECIDED: SelfFindingStatus[] = [...OPEN, "creating"];

/** The Linear identifier of a work item URL, such as `FAC-12`. */
const issueKeyOf = (url: string | null): string | null => (url === null ? null : (/\/issue\/([A-Za-z0-9]+-\d+)/.exec(url)?.[1] ?? null));

const workItemOf = (run: { linearIssueId: string | null; linearAgentSessionId: string }): string =>
  run.linearIssueId === null ? `session:${run.linearAgentSessionId}` : `issue:${run.linearIssueId}`;

const stringField = (value: unknown, key: string): string | null => {
  if (value === null || typeof value !== "object") return null;
  const field = (value as Record<string, unknown>)[key];
  return typeof field === "string" ? field : null;
};

/** docs/specs/self-retro.md. Self retros, their findings, and the export across the sharing tenants. */
export class PrismaSelfRetroStore {
  private readonly results: PrismaResultsStore;

  constructor(private readonly prisma: FactoreePrismaClient) {
    this.results = new PrismaResultsStore(prisma);
  }

  async running(): Promise<SelfRetroRecord | null> {
    const row = await this.prisma.selfRetro.findFirst({ where: { status: "running" }, orderBy: { startedAt: "desc" } });
    return row === null ? null : toRecord(row);
  }

  async lastSuccessful(): Promise<SelfRetroRecord | null> {
    const row = await this.prisma.selfRetro.findFirst({ where: { status: "succeeded" }, orderBy: { windowEnd: "desc" } });
    return row === null ? null : toRecord(row);
  }

  async latest(): Promise<SelfRetroRecord | null> {
    const row = await this.prisma.selfRetro.findFirst({ orderBy: { startedAt: "desc" } });
    return row === null ? null : toRecord(row);
  }

  async findByWorkflow(workflowId: string): Promise<SelfRetroRecord | null> {
    const row = await this.prisma.selfRetro.findUnique({ where: { workflowId } });
    return row === null ? null : toRecord(row);
  }

  async get(id: string): Promise<SelfRetroRecord | null> {
    const row = await this.prisma.selfRetro.findUnique({ where: { id } });
    return row === null ? null : toRecord(row);
  }

  /** The self retro of one workflow. A Temporal retry of the start reads the same row. */
  async start(input: {
    workflowId: string;
    trigger: string;
    windowStart: Date | null;
    windowEnd: Date;
    promptVersion: string;
    factoreeVersion: string;
    factoreeCommit: string;
    modifiedBuild: boolean;
    tenantIds: string[];
  }): Promise<SelfRetroRecord> {
    const row = await this.prisma.selfRetro.upsert({ where: { workflowId: input.workflowId }, create: { ...input, status: "running" }, update: {} });
    return toRecord(row);
  }

  async addEvents(id: string, events: ReadonlyArray<Omit<SelfRetroEvent, "at">>): Promise<void> {
    if (events.length === 0) return;
    const at = new Date().toISOString();
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.selfRetro.findUniqueOrThrow({ where: { id }, select: { events: true } });
      const current = Array.isArray(row.events) ? row.events : [];
      await tx.selfRetro.update({ where: { id }, data: { events: [...current, ...events.map((event) => ({ ...event, at }))] } });
    });
  }

  async recordSession(
    id: string,
    input: {
      runCount: number;
      runner: string | null;
      model: string | null;
      effort: string | null;
      outcome: string | null;
      costUsd: number | null;
      durationMs: number | null;
      metrics: GroupedSelfMetrics | null;
    },
  ): Promise<void> {
    await this.prisma.selfRetro.update({
      where: { id },
      data: { ...input, metrics: input.metrics === null ? Prisma.DbNull : (input.metrics as unknown as Prisma.InputJsonValue) },
    });
  }

  async finish(id: string, status: "succeeded" | "failed", failureMessage: string | null): Promise<void> {
    const findings = await this.prisma.selfFinding.count({ where: { selfRetroId: id, status: "proposed" } });
    await this.prisma.selfRetro.update({ where: { id }, data: { status, failureMessage, findingCount: findings, endedAt: new Date() } });
  }

  async list(limit: number, cursor?: string): Promise<{ items: SelfRetroRecord[]; nextCursor: string | null }> {
    if (cursor !== undefined && (await this.prisma.selfRetro.count({ where: { id: cursor } })) === 0) return { items: [], nextCursor: null };
    const rows = await this.prisma.selfRetro.findMany({
      orderBy: [{ startedAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      ...(cursor === undefined ? {} : { cursor: { id: cursor }, skip: 1 }),
    });
    const items = rows.slice(0, limit).map(toRecord);
    return { items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
  }

  async findings(selfRetroId: string): Promise<SelfFindingRecord[]> {
    return (await this.prisma.selfFinding.findMany({ where: { selfRetroId }, orderBy: { createdAt: "asc" } })).map(toFinding);
  }

  async finding(id: string): Promise<SelfFindingRecord | null> {
    const row = await this.prisma.selfFinding.findUnique({ where: { id } });
    return row === null ? null : toFinding(row);
  }

  /** "Predictions held: N of M" over every checked prediction. */
  async predictionTally(): Promise<{ held: number; checked: number }> {
    const rows = await this.prisma.selfFinding.groupBy({ by: ["predictionState"], where: { predictionState: { not: null } }, _count: { _all: true } });
    const count = (state: string) => rows.find((row) => row.predictionState === state)?._count._all ?? 0;
    return { held: count("held"), checked: count("held") + count("not_held") };
  }

  /** The open self findings by fingerprint, so a repeated fingerprint reads as already proposed. */
  async openByFingerprint(): Promise<Map<string, string>> {
    const rows = await this.prisma.selfFinding.findMany({ where: { status: { in: UNDECIDED } }, select: { id: true, fingerprint: true }, orderBy: { createdAt: "asc" } });
    const map = new Map<string, string>();
    for (const row of rows) if (!map.has(row.fingerprint)) map.set(row.fingerprint, row.id);
    return map;
  }

  /** Stores the checked findings of one self retro. A retry replaces the findings it made. */
  async storeFindings(input: { selfRetroId: string; factoreeVersion: string; factoreeCommit: string; modifiedBuild: boolean; findings: readonly StoredSelfFinding[] }): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.selfFinding.deleteMany({ where: { selfRetroId: input.selfRetroId } }),
      this.prisma.selfFinding.createMany({ data: input.findings.map((finding) => this.rowOf(input, finding)) }),
    ]);
  }

  /** docs/specs/self-retro.md. The finding that proposes the revert of a prediction that did not hold, once. */
  async addRevertFinding(input: { selfRetroId: string; factoreeVersion: string; factoreeCommit: string; modifiedBuild: boolean; finding: StoredSelfFinding }): Promise<void> {
    const { finding } = input;
    if (finding.revertOfId === null || (await this.prisma.selfFinding.count({ where: { revertOfId: finding.revertOfId } })) > 0) return;
    await this.prisma.selfFinding.create({ data: { ...this.rowOf(input, finding) } });
  }

  private rowOf(input: { selfRetroId: string; factoreeVersion: string; factoreeCommit: string; modifiedBuild: boolean }, finding: StoredSelfFinding) {
    return {
      selfRetroId: input.selfRetroId,
      kind: finding.kind,
      failureClass: finding.failureClass,
      title: finding.title,
      cause: finding.cause,
      change: finding.change,
      outwardTitle: finding.outwardTitle,
      outwardCause: finding.outwardCause,
      outwardChange: finding.outwardChange,
      runIds: finding.runIds,
      citedLines: finding.citedLines as unknown as Prisma.InputJsonValue,
      prediction: finding.prediction as unknown as Prisma.InputJsonValue,
      counts: finding.counts as unknown as Prisma.InputJsonValue,
      fingerprint: finding.fingerprint,
      protectedCore: finding.protectedCore,
      status: finding.duplicateOfId === null ? "proposed" : "already_proposed",
      duplicateOfId: finding.duplicateOfId,
      revertOfId: finding.revertOfId,
      factoreeVersion: input.factoreeVersion,
      factoreeCommit: input.factoreeCommit,
      modifiedBuild: input.modifiedBuild,
    };
  }

  /**
   * DI-21.448. Claims an open finding for "Create issue" before the Linear call, so two requests never
   * create two issues. The answer is the status to restore when the call fails, or null when
   * another request holds or decided the finding.
   */
  async claimForIssue(id: string): Promise<SelfFindingStatus | null> {
    for (const status of OPEN) {
      if ((await this.prisma.selfFinding.updateMany({ where: { id, status }, data: { status: "creating" } })).count > 0) return status;
    }
    return null;
  }

  /** Gives a claimed finding back its status after a failed Linear call. */
  async releaseClaim(id: string, status: SelfFindingStatus): Promise<void> {
    await this.prisma.selfFinding.updateMany({ where: { id, status: "creating" }, data: { status } });
  }

  /** Marks a claimed finding as created. False when it holds no claim. */
  async markCreated(id: string, issue: { id: string; identifier: string; url: string }, delegated: boolean, by: string): Promise<boolean> {
    const updated = await this.prisma.selfFinding.updateMany({
      where: { id, status: "creating" },
      data: { status: "created", linearIssueId: issue.id, linearIssueIdentifier: issue.identifier, linearIssueUrl: issue.url, delegated, decidedBy: by, decidedAt: new Date() },
    });
    return updated.count > 0;
  }

  /** "Report opened": Factoree cannot know whether the form was submitted. */
  async markReported(id: string, by: string): Promise<boolean> {
    const updated = await this.prisma.selfFinding.updateMany({ where: { id, status: { in: OPEN } }, data: { status: "reported", reportedAt: new Date(), reportedBy: by } });
    return updated.count > 0;
  }

  async dismiss(id: string, reason: string, by: string): Promise<boolean> {
    const updated = await this.prisma.selfFinding.updateMany({ where: { id, status: { in: OPEN } }, data: { status: "dismissed", dismissReason: reason, decidedBy: by, decidedAt: new Date() } });
    return updated.count > 0;
  }

  /** The dismissed tenant retro findings of the sharing tenants and every dismissed self finding, newest first. */
  async dismissals(tenantIds: readonly string[], limit = 200): Promise<DismissalExport[]> {
    const [retro, self] = await Promise.all([
      this.prisma.retroFinding.findMany({ where: { tenantId: { in: [...tenantIds] }, status: "dismissed" }, orderBy: { decidedAt: "desc" }, take: limit, select: { kind: true, title: true, decidedAt: true } }),
      this.prisma.selfFinding.findMany({ where: { status: "dismissed" }, orderBy: { decidedAt: "desc" }, take: limit, select: { kind: true, failureClass: true, title: true, dismissReason: true, decidedAt: true } }),
    ]);
    return [
      ...self.map((row) => ({ source: "self" as const, kind: `${row.kind} ${row.failureClass}`, title: row.title, reason: row.dismissReason, at: row.decidedAt?.toISOString() ?? null })),
      ...retro.map((row) => ({ source: "retro" as const, kind: row.kind, title: row.title, reason: null, at: row.decidedAt?.toISOString() ?? null })),
    ];
  }

  /**
   * docs/specs/self-retro.md, DI-21.434. The ended runs of the sharing tenants in the window, newest
   * first, at most `limit`, with the human corrections of each. A tenant that does not share has no
   * run here.
   */
  async exportRuns(tenantIds: readonly string[], windowStart: Date, windowEnd: Date, limit: number): Promise<Array<Omit<SelfRunExport, "transcripts"> & { tenantId: string }>> {
    if (tenantIds.length === 0) return [];
    const rows = await this.prisma.run.findMany({
      where: { tenantId: { in: [...tenantIds] }, ...NO_BACKGROUND_RUN, status: { in: [...TERMINAL_RUN_STATUSES] }, completedAt: { lte: windowEnd, gt: windowStart } },
      orderBy: { completedAt: "desc" },
      take: limit,
      include: {
        stages: { orderBy: { startedAt: "asc" } },
        events: { orderBy: { createdAt: "asc" } },
        reviewFindings: { orderBy: [{ attempt: "asc" }, { findingKey: "asc" }] },
        agentSessions: { orderBy: { createdAt: "asc" } },
        executions: { select: { promptVersion: true } },
        targets: { include: { repository: { select: { fullName: true } } } },
        originOfPullRequests: {
          select: {
            triageDrops: { orderBy: { createdAt: "asc" }, select: { author: true, place: true, body: true, reason: true } },
            events: {
              where: { kind: { in: ["linear_reply", "review", "comment", "review_comment"] } },
              orderBy: { receivedAt: "asc" },
              select: { kind: true, payload: true, receivedAt: true },
            },
          },
        },
      },
    });
    const touches = new Map<string, Array<{ kind: string; at: string }>>();
    const earliest = rows.reduce((min, run) => (run.createdAt < min ? run.createdAt : min), windowEnd);
    for (const tenantId of new Set(rows.map((run) => run.tenantId))) {
      const found = await this.results.touches({ tenantId, productId: null, window: { from: earliest, to: new Date() } });
      for (const touch of found) touches.set(touch.runId, [...(touches.get(touch.runId) ?? []), { kind: touch.kind, at: touch.at.toISOString() }]);
    }
    return rows.map((run) => {
      const proofPack = run.proofPackDocument;
      const needsAttention = proofPack !== null && typeof proofPack === "object" && Array.isArray((proofPack as { needsAttention?: unknown }).needsAttention)
        ? ((proofPack as { needsAttention: unknown[] }).needsAttention.filter((item): item is string => typeof item === "string"))
        : [];
      const humanDecisions = run.originOfPullRequests.flatMap((pullRequest) =>
        pullRequest.events.flatMap((event) => {
          const payload = event.payload;
          const kind = event.kind === "review" ? `review ${stringField(payload, "state") ?? ""}`.trim() : event.kind;
          const human = event.kind === "linear_reply" || stringField(payload, "reviewerType") === "User" || stringField(payload, "authorType") === "User";
          // A comment is a human decision only when it mentions Factoree, as the Results page counts it.
          if ((event.kind === "comment" || event.kind === "review_comment") && (payload as { mentions?: unknown } | null)?.mentions !== true) return [];
          const text = stringField(payload, "body");
          if (!human || text === null || text.trim() === "") return [];
          if (event.kind === "review" && stringField(payload, "state") !== "changes_requested") return [];
          return [{ kind, at: event.receivedAt.toISOString(), text: text.slice(0, 4_000) }];
        }),
      );
      return {
        id: run.id,
        tenantId: run.tenantId,
        status: run.status,
        workItem: workItemOf(run),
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
        promptVersions: [...new Set(run.executions.flatMap((execution) => (execution.promptVersion === null ? [] : [execution.promptVersion])))].sort(),
        humanTouches: touches.get(run.id) ?? [],
        needsAttention,
        triageDrops: run.originOfPullRequests.flatMap((pullRequest) => pullRequest.triageDrops),
        humanDecisions,
      };
    });
  }

  /** The ticket texts of some runs: the work item and goal of each frozen validation contract, and its assertions. */
  async ticketTexts(runIds: readonly string[]): Promise<Map<string, string[]>> {
    const rows = await this.prisma.validationContract.findMany({
      where: { runId: { in: [...runIds] } },
      select: { runId: true, workItem: true, goal: true, assertions: { select: { statement: true, requirement: true } } },
    });
    return new Map(rows.map((row) => [row.runId, [row.workItem, row.goal, ...row.assertions.flatMap((assertion) => [assertion.statement, assertion.requirement])]]));
  }

  /**
   * docs/specs/self-retro.md. Every repository, product, tenant, account and host name that the
   * install knows, and every work item key of the runs, for the outward scrub.
   */
  async knownNames(upstreamRepository: string): Promise<{ names: string[]; identifiers: string[] }> {
    const [repositories, products, tenants, installations, runs, providers] = await Promise.all([
      this.prisma.repository.findMany({ select: { fullName: true } }),
      this.prisma.product.findMany({ select: { name: true, slug: true, linearTeamKey: true, allowedDomains: true } }),
      this.prisma.tenant.findMany({ select: { name: true } }),
      this.prisma.gitHubInstallation.findMany({ select: { accountLogin: true } }),
      this.prisma.run.findMany({ where: { workItemUrl: { not: null } }, select: { workItemUrl: true } }),
      this.prisma.sandboxProvider.findMany({ select: { name: true } }),
    ]);
    const names = [
      ...repositories.flatMap((repository) => [repository.fullName, ...repository.fullName.split("/")]),
      ...products.flatMap((product) => [product.name, product.slug, ...product.allowedDomains]),
      ...tenants.map((tenant) => tenant.name),
      ...installations.map((installation) => installation.accountLogin),
      ...providers.map((provider) => provider.name),
    ];
    const identifiers = [
      ...runs.flatMap((run) => {
        const key = issueKeyOf(run.workItemUrl);
        return key === null ? [] : [key];
      }),
      // A team key alone, as in "FAC", is part of every key.
      ...products.map((product) => product.linearTeamKey),
    ];
    // DI-21.447. Only tenant data is removed: the upstream repository, its owner and name, Factoree
    // itself and the ecosystem hosts are Factoree's own words.
    const own = new Set(
      [upstreamRepository, ...upstreamRepository.split("/"), "factoree", "github.com", ...ECOSYSTEM_HOSTS].map((name) => name.trim().toLowerCase()),
    );
    const tenantData = (name: string) => name.trim() !== "" && !own.has(name.trim().toLowerCase());
    return { names: [...new Set(names)].filter(tenantData), identifiers: [...new Set(identifiers)].filter(tenantData) };
  }

  /**
   * docs/specs/self-retro.md. The Factoree product: the product that owns the repository of the
   * running build. Null on an install with no such product.
   */
  async factoreeProduct(upstreamRepository: string): Promise<{ id: string; tenantId: string; name: string; linearTeamId: string } | null> {
    const repository = await this.prisma.repository.findFirst({
      where: { fullName: { equals: upstreamRepository, mode: "insensitive" }, absentSince: null, product: { status: "active" } },
      orderBy: { discoveredAt: "asc" },
      select: { product: { select: { id: true, tenantId: true, name: true, linearTeamId: true } } },
    });
    return repository?.product ?? null;
  }

  /** The created self findings whose prediction no self retro checked yet. */
  async predictionsToCheck(): Promise<SelfFindingRecord[]> {
    return (await this.prisma.selfFinding.findMany({ where: { status: "created", linearIssueId: { not: null }, predictionState: null }, orderBy: { createdAt: "asc" } })).map(toFinding);
  }

  /** The merge commit of the merged self pull request of a Linear issue, or null while none merged. */
  async mergedSelfPullRequest(linearIssueId: string): Promise<{ mergeCommitSha: string; mergedAt: Date } | null> {
    const row = await this.prisma.pullRequest.findFirst({
      where: { state: "merged", mergeCommitSha: { not: null }, originRun: { linearIssueId } },
      orderBy: { closedAt: "asc" },
      select: { mergeCommitSha: true, closedAt: true, updatedAt: true },
    });
    return row === null || row.mergeCommitSha === null ? null : { mergeCommitSha: row.mergeCommitSha, mergedAt: row.closedAt ?? row.updatedAt };
  }

  async setPredictionRelease(id: string, release: string, at: Date): Promise<void> {
    await this.prisma.selfFinding.updateMany({ where: { id, predictionRelease: null }, data: { predictionRelease: release, predictionReleaseAt: at } });
  }

  async setPredictionResult(id: string, state: "held" | "not_held" | "too_few_runs", detail: Record<string, unknown>, at: Date): Promise<void> {
    await this.prisma.selfFinding.update({ where: { id }, data: { predictionState: state, predictionDetail: detail as Prisma.InputJsonValue, predictionCheckedAt: at } });
  }

  /**
   * The ended runs of the sharing tenants since a time, newest first, at most `limit`, as the
   * prediction check counts them. The check splits them by release.
   */
  async metricRuns(tenantIds: readonly string[], since: Date, limit: number): Promise<MetricRun[]> {
    if (tenantIds.length === 0) return [];
    const rows = await this.prisma.run.findMany({
      where: { tenantId: { in: [...tenantIds] }, ...NO_BACKGROUND_RUN, status: { in: [...TERMINAL_RUN_STATUSES] }, completedAt: { gt: since } },
      orderBy: { completedAt: "desc" },
      take: limit,
      select: {
        id: true,
        tenantId: true,
        status: true,
        repairCount: true,
        failureReason: true,
        factoreeVersion: true,
        factoreeCommit: true,
        completedAt: true,
        createdAt: true,
        events: { select: { stage: true, role: true, kind: true, detail: true } },
        agentSessions: { select: { role: true, outcome: true, costUsd: true } },
        executions: { select: { promptVersion: true } },
      },
    });
    const touches = new Map<string, number>();
    const earliest = rows.reduce((min, run) => (run.createdAt < min ? run.createdAt : min), new Date());
    for (const tenantId of new Set(rows.map((run) => run.tenantId))) {
      for (const touch of await this.results.touches({ tenantId, productId: null, window: { from: earliest, to: new Date() } })) touches.set(touch.runId, (touches.get(touch.runId) ?? 0) + 1);
    }
    return rows.map((run) => {
      const costs = run.agentSessions.flatMap((session) => (session.costUsd === null ? [] : [session.costUsd]));
      return {
        id: run.id,
        status: run.status,
        repairCount: run.repairCount,
        hungSessions: run.agentSessions.filter((session) => session.outcome === "hung").length,
        costUsd: costs.length === 0 ? null : costs.reduce((sum, cost) => sum + cost, 0),
        humanTouches: touches.get(run.id) ?? 0,
        factoreeVersion: run.factoreeVersion,
        factoreeCommit: run.factoreeCommit,
        endedAt: run.completedAt?.toISOString() ?? null,
        promptVersions: [...new Set(run.executions.flatMap((execution) => (execution.promptVersion === null ? [] : [execution.promptVersion])))],
        evidence: {
          failureReason: run.failureReason,
          events: run.events,
          repairCauses: run.events.flatMap((event) => (event.kind === "repair_started" ? [stringField(event.detail, "reason") ?? ""] : [])),
          hungRoles: run.agentSessions.filter((session) => session.outcome === "hung").map((session) => session.role),
        },
      };
    });
  }

  /** The open and created findings, for "Not seen since". */
  async notSeenCandidates(): Promise<Array<{ id: string; failureClass: string; factoreeVersion: string; notSeenSince: string | null }>> {
    return this.prisma.selfFinding.findMany({
      where: { status: { in: [...OPEN, "created"] } },
      select: { id: true, failureClass: true, factoreeVersion: true, notSeenSince: true },
    });
  }

  async setNotSeenSince(id: string, release: string | null): Promise<void> {
    await this.prisma.selfFinding.update({ where: { id }, data: { notSeenSince: release } });
  }

}

/** docs/specs/self-retro.md, DI-21.434. The review app findings that the finding triage dropped. */
export class PrismaTriageDropStore {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  async record(input: { tenantId: string; pullRequestId: string; runId: string; drops: ReadonlyArray<{ findingKey: string; author: string; place: string; body: string; reason: string }> }): Promise<void> {
    await this.prisma.pullRequestTriageDrop.createMany({
      data: input.drops.map((drop) => ({ tenantId: input.tenantId, pullRequestId: input.pullRequestId, runId: input.runId, ...drop })),
      skipDuplicates: true,
    });
  }
}

/** The tenant and the runner and model per role of each run, for "Create issue" and the report. */
export const citedRunFacts = async (
  prisma: FactoreePrismaClient,
  runIds: readonly string[],
): Promise<Array<{ id: string; tenantId: string; sessions: Array<{ role: string; runner: string; model: string | null }> }>> =>
  (
    await prisma.run.findMany({
      where: { id: { in: [...runIds] } },
      select: { id: true, tenantId: true, agentSessions: { select: { role: true, runner: true, model: true } } },
    })
  ).map((run) => ({ id: run.id, tenantId: run.tenantId, sessions: run.agentSessions }));
