import type { Prisma } from "@prisma/client";
import { chooseWork, sessionBudgetOf, unfinishedWorkReason, usedOf } from "~/domain/qa-sweep/choose-work.js";
import { defaultQaSettings, type QaSettings, type QaSettingsInput } from "~/domain/qa-sweep/qa-settings.js";
import { staleRecheckBefore, SWEEP_DURATION_MS, utcDayStart, type CitedLine, type DismissReason, type ExpectationSource, type FindingKind, type FindingResult, type FindingState, type QaAreaRecord, type QaFindingRecord, type QaRole, type QaSessionRecord, type QaSessionStatus, type QaSweepRecord, type SweepStatus, type SweepTrigger, type SweptRepository, type Verdict } from "~/domain/qa-sweep/qa-sweep.js";
import type { ReplayRun, SettledFinding } from "~/domain/qa-sweep/replay.js";
import type { MappedArea } from "~/domain/qa-sweep/session-results.js";
import type { RetroSchedule } from "~/domain/retro/retro-settings.js";
import type { FactoreePrismaClient } from "./client.js";

type Transaction = Prisma.TransactionClient;

const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;
/** A sweep whose worker is gone ends here, after its own time limit. */
const STALE_SWEEP_MS = SWEEP_DURATION_MS + 60 * 60_000;

const toSettings = (row: Prisma.QaSettingsGetPayload<object>): QaSettings => ({ ...row, schedule: row.schedule as RetroSchedule });

const toSweep = (row: Prisma.QaSweepGetPayload<object>): QaSweepRecord => ({
  id: row.id,
  tenantId: row.tenantId,
  productId: row.productId,
  status: row.status as SweepStatus,
  trigger: row.trigger as SweepTrigger,
  reason: row.reason,
  costCapUsd: row.costCapUsd,
  repositories: row.repositories as unknown as SweptRepository[],
  startedAt: row.startedAt,
  endedAt: row.endedAt,
});

const toSession = (row: Prisma.QaSessionGetPayload<object>): QaSessionRecord => ({
  id: row.id,
  tenantId: row.tenantId,
  productId: row.productId,
  sweepId: row.sweepId,
  role: row.role as QaRole,
  repositoryFullName: row.repositoryFullName,
  sha: row.sha,
  areaId: row.areaId,
  findingId: row.findingId,
  status: row.status as QaSessionStatus,
  budgetUsd: row.budgetUsd,
  costUsd: row.costUsd,
  startedAt: row.startedAt,
});

const toFinding = (row: Prisma.QaFindingGetPayload<object>): QaFindingRecord => ({
  ...row,
  kind: row.kind as FindingKind,
  source: row.source as unknown as ExpectationSource | null,
  entry: row.entry as unknown as QaFindingRecord["entry"],
  replays: row.replays as unknown as ReplayRun[],
  recheckReplays: row.recheckReplays as unknown as ReplayRun[],
  result: row.result as FindingResult | null,
  verdict: row.verdict as Verdict | null,
  citations: row.citations as unknown as CitedLine[],
  state: row.state as FindingState,
  dismissReason: row.dismissReason as DismissReason | null,
});

/** A finding as an explorer wrote it, checked by Factoree. */
export interface NewFinding {
  kind: FindingKind;
  title: string;
  description: string;
  source: ExpectationSource | null;
  entry: QaFindingRecord["entry"];
  replays: ReplayRun[];
  image: Uint8Array | null;
  /** The result that is known before any run, with its signature: a look, or an entry that no plan accepts. */
  known: { result: FindingResult; signature: string } | null;
}

/** What one run showed. Null: nothing new. */
export interface FindingEvidence {
  image: Uint8Array | null;
  video: Uint8Array | null;
}

export type WorkClaim = { kind: "map" | "explore"; sessionId: string } | { kind: "wait" } | { kind: "none"; reason: string | null };

export interface QaSweepView extends QaSweepRecord {
  productName: string;
  costUsd: number;
  areas: string[];
  findings: number;
  /** DI-21.710. What a session that ended well left out, such as a finding that Factoree dropped. */
  notes: Array<{ area: string | null; repositoryFullName: string; note: string }>;
}

const RECHECK_ENDED = { recheckStartedAt: null, recheckOwner: null, recheckBy: null } as const;
const notRechecking = (now: Date) => ({ OR: [{ recheckStartedAt: null }, { recheckStartedAt: { lt: staleRecheckBefore(now) } }] });

/** The origin of the screenshot of the first run that failed. */
const REPLAY = "replay";
/** The origin of the video of a finding, beside its screenshots. */
const VIDEO = "video";
/** A larger video stays out of the database. */
const MAX_VIDEO_BYTES = 16 * 1024 * 1024;

export interface QaFindingView extends QaFindingRecord {
  productName: string;
  areaName: string | null;
  hasImage: boolean;
  hasVideo: boolean;
}

const findingViewIncludes = {
  product: { select: { name: true } },
  area: { select: { name: true } },
  images: { select: { origin: true } },
} satisfies Prisma.QaFindingInclude;

const toFindingView = ({ product, area, images, ...row }: Prisma.QaFindingGetPayload<{ include: typeof findingViewIncludes }>): QaFindingView => ({
  ...toFinding(row),
  productName: product.name,
  areaName: area?.name ?? null,
  hasImage: images.some(({ origin }) => origin !== VIDEO),
  hasVideo: images.some(({ origin }) => origin === VIDEO),
});

/** docs/specs/qa-sweep.md. The settings, the sweeps, the areas, the sessions and the findings. */
export class PrismaQaSweepStore {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  /** Every choice of a sweep and every count of a finding of a product goes one after another. */
  private async lock(tx: Transaction, productId: string): Promise<void> {
    const lockKey = `factoree:qa-sweep:${productId}`;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))::text AS "locked"`;
  }

  // Settings.

  async settings(tenantId: string, productId: string): Promise<QaSettings> {
    const row = await this.prisma.qaSettings.findFirst({ where: { tenantId, productId } });
    return row === null ? defaultQaSettings(tenantId, productId) : toSettings(row);
  }

  async allSettings(): Promise<QaSettings[]> {
    return (await this.prisma.qaSettings.findMany()).map(toSettings);
  }

  async saveSettings(tenantId: string, productId: string, input: QaSettingsInput): Promise<QaSettings> {
    return toSettings(await this.prisma.qaSettings.upsert({ where: { productId }, create: { tenantId, productId, ...input }, update: input }));
  }

  async hasSweeps(tenantId: string, productId: string): Promise<boolean> {
    return (await this.prisma.qaSweep.count({ where: { tenantId, productId } })) > 0;
  }

  // Sweeps.

  /** Opens a sweep, or ends it at once with the reason that holds it. Null while another sweep of the product runs. */
  async claimSweep(input: { tenantId: string; productId: string; trigger: SweepTrigger; costCapUsd: number; held: string | null; now: Date }): Promise<QaSweepRecord | null> {
    const { tenantId, productId, trigger, costCapUsd, held, now } = input;
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, productId);
      const stale = await tx.qaSweep.findMany({ where: { productId, status: "running", startedAt: { lt: new Date(now.getTime() - STALE_SWEEP_MS) } }, select: { id: true } });
      for (const { id } of stale) await this.end(tx, id, "failed", "The sweep stopped without an end. Look at its workflow in Temporal.", now);
      if ((await tx.qaSweep.count({ where: { productId, status: "running" } })) > 0) return null;
      return toSweep(await tx.qaSweep.create({ data: { tenantId, productId, trigger, costCapUsd, startedAt: now, status: held === null ? "running" : "finished", reason: held, endedAt: held === null ? null : now } }));
    });
  }

  async sweep(sweepId: string): Promise<QaSweepRecord | null> {
    const row = await this.prisma.qaSweep.findUnique({ where: { id: sweepId } });
    return row === null ? null : toSweep(row);
  }

  async evictions(sweepId: string): Promise<number> {
    return (await this.prisma.qaSweep.findUnique({ where: { id: sweepId }, select: { evictions: true } }))?.evictions ?? 0;
  }

  async setRepositories(sweepId: string, repositories: readonly SweptRepository[]): Promise<void> {
    await this.prisma.qaSweep.update({ where: { id: sweepId }, data: { repositories: json(repositories) } });
  }

  /** The app of a repository does not start, so the sweep takes no other area of it. */
  async blockRepository(sweepId: string, repositoryFullName: string, reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { productId } = await tx.qaSweep.findUniqueOrThrow({ where: { id: sweepId }, select: { productId: true } });
      await this.lock(tx, productId);
      const { repositories } = await tx.qaSweep.findUniqueOrThrow({ where: { id: sweepId }, select: { repositories: true } });
      const next = (repositories as unknown as SweptRepository[]).map((entry) => (entry.repositoryFullName === repositoryFullName ? { ...entry, reason: entry.reason ?? reason } : entry));
      await tx.qaSweep.update({ where: { id: sweepId }, data: { repositories: json(next) } });
    });
  }

  private async end(tx: Transaction, sweepId: string, status: Exclude<SweepStatus, "running">, reason: string | null, now: Date): Promise<void> {
    await tx.qaSession.updateMany({ where: { sweepId, status: "running" }, data: { status: "failed", reason: "The sweep ended.", endedAt: now } });
    await tx.qaSweep.updateMany({ where: { id: sweepId, status: "running" }, data: { status, reason: reason?.slice(0, 2_000) ?? null, endedAt: now } });
  }

  async endSweep(sweepId: string, status: Exclude<SweepStatus, "running">, reason: string | null, now: Date): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      // A sweep that finished with a reason stopped at a limit, and that reason says it.
      const lost = status === "finished" && reason === null ? await tx.qaSession.findMany({ where: { sweepId }, orderBy: [{ startedAt: "asc" }, { id: "asc" }] }) : [];
      await this.end(tx, sweepId, status, reason ?? unfinishedWorkReason(lost.map((row) => ({ ...toSession(row), reason: row.reason }))), now);
    });
  }

  // Areas.

  async areas(tenantId: string, productId: string, activeOnly: boolean): Promise<QaAreaRecord[]> {
    return this.prisma.qaArea.findMany({ where: { tenantId, productId, ...(activeOnly ? { active: true } : {}) }, orderBy: [{ repositoryFullName: "asc" }, { rank: "asc" }, { name: "asc" }] });
  }

  async setChanged(changedIds: readonly string[], unchangedIds: readonly string[]): Promise<void> {
    await this.prisma.qaArea.updateMany({ where: { id: { in: [...changedIds] } }, data: { changed: true } });
    await this.prisma.qaArea.updateMany({ where: { id: { in: [...unchangedIds] } }, data: { changed: false } });
  }

  /** Stores the list of the mapper. An area keeps its history by its name, and one that the list no longer holds goes out of use. */
  async saveAreas(session: QaSessionRecord, areas: readonly MappedArea[], isChanged: (area: MappedArea, lastExploredSha: string) => boolean): Promise<void> {
    const { tenantId, productId, repositoryFullName } = session;
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, productId);
      const known = await tx.qaArea.findMany({ where: { productId, repositoryFullName } });
      const kept = new Set<string>();
      for (const [index, area] of areas.entries()) {
        const old = known.find((candidate) => candidate.name.toLowerCase() === area.name.toLowerCase());
        const data = { purpose: area.purpose, routes: area.routes, sourcePaths: area.sourcePaths, rank: index + 1, active: true };
        if (old === undefined) {
          await tx.qaArea.create({ data: { ...data, tenantId, productId, repositoryFullName, name: area.name } });
          continue;
        }
        kept.add(old.id);
        await tx.qaArea.update({ where: { id: old.id }, data: { ...data, changed: old.lastExploredSha !== null && isChanged(area, old.lastExploredSha) } });
      }
      await tx.qaArea.updateMany({ where: { id: { in: known.filter((area) => !kept.has(area.id)).map((area) => area.id) } }, data: { active: false } });
    });
  }

  // Sessions.

  /** Opens the next session of a sweep, or says that none starts now. The budget of a running session stays reserved. */
  async claimWork(sweepId: string, monthLeftUsd: number, now: Date): Promise<WorkClaim> {
    const found = await this.prisma.qaSweep.findUniqueOrThrow({ where: { id: sweepId }, select: { productId: true } });
    return this.prisma.$transaction(async (tx): Promise<WorkClaim> => {
      await this.lock(tx, found.productId);
      const sweep = toSweep(await tx.qaSweep.findUniqueOrThrow({ where: { id: sweepId } }));
      if (sweep.status !== "running") return { kind: "none", reason: sweep.reason };
      const { tenantId, productId } = sweep;
      const swept = sweep.repositories.flatMap(({ repositoryFullName, sha, reason }) => (reason === null && sha !== null ? [{ repositoryFullName, sha }] : []));
      const names = swept.map((repository) => repository.repositoryFullName);
      const sessions = (await tx.qaSession.findMany({ where: { sweepId } })).map(toSession);
      const maps = await tx.qaSession.findMany({ where: { productId, role: "mapper", status: "finished", repositoryFullName: { in: names } }, orderBy: { startedAt: "desc" }, distinct: ["repositoryFullName"], select: { repositoryFullName: true, sha: true } });
      const turns = await tx.qaSession.groupBy({ by: ["repositoryFullName"], where: { productId, role: "explorer", repositoryFullName: { in: names } }, _max: { startedAt: true } });
      const choice = chooseWork({
        repositories: swept.map((repository) => ({
          ...repository,
          mappedSha: maps.find((map) => map.repositoryFullName === repository.repositoryFullName)?.sha ?? null,
          lastExplorerAt: turns.find((turn) => turn.repositoryFullName === repository.repositoryFullName)?._max.startedAt ?? null,
        })),
        areas: await tx.qaArea.findMany({ where: { productId, active: true, repositoryFullName: { in: names } } }),
        sessions,
        explorersBefore: await tx.qaSession.count({ where: { productId, role: "explorer", status: { not: "taken" } } }),
      });
      if (choice.kind === "wait") return { kind: "wait" };
      if (choice.kind === "none") return { kind: "none", reason: null };
      const role = choice.kind === "map" ? ("mapper" as const) : ("explorer" as const);
      const budgetUsd = sessionBudgetOf(role, this.left(sweep, sessions, monthLeftUsd));
      if (budgetUsd === null) {
        if (sessions.some((session) => session.status === "running")) return { kind: "wait" };
        return { kind: "none", reason: `The sweep used ${usedOf(sessions).toFixed(2)} USD of its ${sweep.costCapUsd.toFixed(2)} USD, or the product has no monthly budget left. The next sweep goes on.` };
      }
      const session = await tx.qaSession.create({
        data: { tenantId, productId, sweepId, role, repositoryFullName: choice.repository.repositoryFullName, sha: choice.repository.sha, areaId: choice.kind === "explore" ? choice.area.id : null, status: "running", budgetUsd, startedAt: now },
      });
      return { kind: choice.kind, sessionId: session.id };
    });
  }

  private left(sweep: QaSweepRecord, sessions: readonly QaSessionRecord[], monthLeftUsd: number): number {
    const reserved = sessions.filter((session) => session.status === "running").reduce((sum, session) => sum + Math.max(0, session.budgetUsd - (session.costUsd ?? 0)), 0);
    return Math.min(sweep.costCapUsd - usedOf(sessions), monthLeftUsd - reserved);
  }

  /** Opens the refuter session of a finding. `wait`: a running session holds the money that it needs. Null: the sweep has none left. */
  async claimRefuter(sweepId: string, findingId: string, monthLeftUsd: number, now: Date): Promise<{ sessionId: string } | "wait" | null> {
    const finding = await this.prisma.qaFinding.findUniqueOrThrow({ where: { id: findingId } });
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, finding.productId);
      const sweep = toSweep(await tx.qaSweep.findUniqueOrThrow({ where: { id: sweepId } }));
      const sessions = (await tx.qaSession.findMany({ where: { sweepId } })).map(toSession);
      if (sweep.status !== "running") return null;
      const budgetUsd = sessionBudgetOf("refuter", this.left(sweep, sessions, monthLeftUsd));
      if (budgetUsd === null) return sessions.some((session) => session.status === "running") ? "wait" : null;
      const session = await tx.qaSession.create({
        data: { tenantId: finding.tenantId, productId: finding.productId, sweepId, role: "refuter", repositoryFullName: finding.repositoryFullName, sha: finding.sha, areaId: finding.areaId, findingId, status: "running", budgetUsd, startedAt: now },
      });
      return { sessionId: session.id };
    });
  }

  async session(sessionId: string): Promise<{ session: QaSessionRecord; sweep: QaSweepRecord; area: QaAreaRecord | null; finding: QaFindingRecord | null }> {
    const row = await this.prisma.qaSession.findUniqueOrThrow({ where: { id: sessionId }, include: { sweep: true, area: true, finding: true } });
    return { session: toSession(row), sweep: toSweep(row.sweep), area: row.area, finding: row.finding === null ? null : toFinding(row.finding) };
  }

  async sessionStarts(sessionId: string, settings: { runner: string; model: string | null; effort: string | null; promptVersion: string }): Promise<void> {
    await this.prisma.qaSession.update({ where: { id: sessionId }, data: settings });
  }

  async addCost(sessionId: string, costUsd: number): Promise<void> {
    await this.prisma.$executeRaw`UPDATE "qa_session" SET "cost_usd" = coalesce("cost_usd", 0) + ${costUsd} WHERE "id" = ${sessionId}`;
  }

  /** Ends a session once. `started: false`: no agent ran, so it used nothing of the cost cap. */
  async endSession(sessionId: string, end: { status: Exclude<QaSessionStatus, "running">; reason: string | null; started: boolean }, now: Date): Promise<void> {
    await this.prisma.qaSession.updateMany({
      where: { id: sessionId, status: "running" },
      data: { status: end.status, reason: end.reason?.slice(0, 2_000) ?? null, endedAt: now, ...(end.started ? {} : { budgetUsd: 0 }) },
    });
  }

  /** Opens the second start of a session whose sandbox a run took. Null when it had its starts, or the money is gone. */
  async startAgain(sessionId: string, maxStarts: number, monthLeftUsd: number, now: Date): Promise<string | null> {
    const old = await this.prisma.qaSession.findUniqueOrThrow({ where: { id: sessionId } });
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, old.productId);
      const sweep = toSweep(await tx.qaSweep.findUniqueOrThrow({ where: { id: old.sweepId } }));
      const { sweepId, role, repositoryFullName, areaId, findingId, tenantId, productId, sha } = old;
      const starts = await tx.qaSession.count({ where: { sweepId, role, repositoryFullName, areaId, findingId } });
      const sessions = (await tx.qaSession.findMany({ where: { sweepId } })).map(toSession);
      const budgetUsd = sessionBudgetOf(role as QaRole, this.left(sweep, sessions, monthLeftUsd));
      if (sweep.status !== "running" || starts >= maxStarts || budgetUsd === null) return null;
      return (await tx.qaSession.create({ data: { tenantId, productId, sweepId, role, repositoryFullName, sha, areaId, findingId, status: "running", budgetUsd, startedAt: now } })).id;
    });
  }

  /** Stores what an explorer found, and marks its area as explored at this commit. One write, so a repeat finds both or none. */
  async saveExploration(session: QaSessionRecord, findings: readonly NewFinding[], now: Date): Promise<string[]> {
    const { tenantId, productId, sweepId, areaId, repositoryFullName, sha } = session;
    return this.prisma.$transaction(async (tx) => {
      const ids: string[] = [];
      for (const { image, known, source, entry, replays, ...finding } of findings) {
        const row = await tx.qaFinding.create({
          data: {
            ...finding,
            tenantId,
            productId,
            sweepId,
            sessionId: session.id,
            areaId,
            repositoryFullName,
            sha,
            replays: json(replays),
            stateAt: now,
            lastSeenAt: now,
            createdAt: now,
            ...(source === null ? {} : { source: json(source) }),
            ...(entry === null ? {} : { entry: json(entry) }),
            ...(known ?? {}),
            ...(image === null ? {} : { images: { create: { tenantId, origin: "explorer", contentType: "image/png", bytes: Uint8Array.from(image) } } }),
          },
        });
        ids.push(row.id);
      }
      if (areaId !== null) await tx.qaArea.update({ where: { id: areaId }, data: { lastExploredSha: sha, lastExploredAt: now, changed: false } });
      return ids;
    });
  }

  // Findings.

  async finding(findingId: string): Promise<QaFindingRecord | null> {
    const row = await this.prisma.qaFinding.findUnique({ where: { id: findingId } });
    return row === null ? null : toFinding(row);
  }

  /** The findings of earlier sweeps whose runs or whose refuter did not end. */
  async unsettled(productId: string): Promise<string[]> {
    const rows = await this.prisma.qaFinding.findMany({
      where: { productId, state: "open", OR: [{ result: null }, { signature: { not: null }, result: { in: ["proven"] }, verdict: null, kind: { not: "look" } }] },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  async saveReplays(findingId: string, runs: readonly ReplayRun[], evidence: FindingEvidence): Promise<void> {
    await this.prisma.qaFinding.update({ where: { id: findingId }, data: { replays: json(runs) } });
    await this.saveEvidence(findingId, evidence);
  }

  private async saveEvidence(findingId: string, { image, video }: FindingEvidence): Promise<void> {
    const { tenantId } = await this.prisma.qaFinding.findUniqueOrThrow({ where: { id: findingId }, select: { tenantId: true } });
    // Each origin is unique per finding, so the files of the first run that failed stay.
    const data = [
      ...(image === null ? [] : [{ tenantId, findingId, origin: REPLAY, contentType: "image/png", bytes: Uint8Array.from(image) }]),
      ...(video === null || video.byteLength > MAX_VIDEO_BYTES ? [] : [{ tenantId, findingId, origin: VIDEO, contentType: "video/webm", bytes: Uint8Array.from(video) }]),
    ];
    if (data.length > 0) await this.prisma.qaFindingImage.createMany({ data, skipDuplicates: true });
  }

  /**
   * docs/specs/qa-sweep.md, "Prove". Stores the result of a finding. A finding with the repository, kind
   * and signature of a known one counts there: an open one, one with an open issue, or one that a person
   * dismissed. A proven finding takes the place of an open one that no check proved. True when it counts elsewhere.
   */
  async settle(findingId: string, settled: SettledFinding, now: Date): Promise<boolean> {
    const { productId } = await this.prisma.qaFinding.findUniqueOrThrow({ where: { id: findingId }, select: { productId: true } });
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, productId);
      const row = await tx.qaFinding.update({ where: { id: findingId }, data: settled });
      if (row.state !== "open") return row.state === "counted";
      const known = await tx.qaFinding.findFirst({
        where: { productId, repositoryFullName: row.repositoryFullName, kind: row.kind, signature: settled.signature, result: { not: null }, state: { in: ["open", "issue", "dismissed"] }, id: { not: findingId } },
        orderBy: { createdAt: "asc" },
      });
      if (known === null) return false;
      const replaces = known.state === "open" && known.result !== "proven" && settled.result === "proven";
      const [kept, counted] = replaces ? [row, known] : [known, row];
      await tx.qaFinding.update({ where: { id: kept.id }, data: { seen: kept.seen + counted.seen, lastSeenAt: now } });
      await tx.qaFinding.update({ where: { id: counted.id }, data: { state: "counted", stateAt: now, countedOnId: kept.id } });
      await tx.qaFinding.updateMany({ where: { countedOnId: counted.id }, data: { countedOnId: kept.id } });
      return !replaces;
    });
  }

  async saveVerdict(findingId: string, verdict: { verdict: Verdict; reason: string; citations: CitedLine[] }): Promise<void> {
    await this.prisma.qaFinding.update({ where: { id: findingId }, data: { verdict: verdict.verdict, verdictReason: verdict.reason, citations: json(verdict.citations) } });
  }

  /** What an explorer must not report again. */
  async knownFindings(productId: string, repositoryFullName: string, limit: number): Promise<QaFindingRecord[]> {
    const rows = await this.prisma.qaFinding.findMany({ where: { productId, repositoryFullName, state: { in: ["open", "issue", "dismissed"] }, result: { in: ["proven", "shown"] } }, orderBy: { lastSeenAt: "desc" }, take: limit });
    return rows.map(toFinding);
  }

  async image(tenantId: string, findingId: string): Promise<{ contentType: string; bytes: Uint8Array } | null> {
    // The screenshot of the first run that failed shows the defect itself, so it comes before the explorer's.
    const row = await this.prisma.qaFindingImage.findFirst({ where: { tenantId, findingId, origin: { not: VIDEO } }, orderBy: { origin: "desc" }, select: { contentType: true, bytes: true } });
    return row;
  }

  async video(tenantId: string, findingId: string): Promise<{ contentType: string; bytes: Uint8Array } | null> {
    return this.prisma.qaFindingImage.findFirst({ where: { tenantId, findingId, origin: VIDEO }, select: { contentType: true, bytes: true } });
  }

  // Issues.

  /** The findings that get an issue with no person, the oldest first. */
  async automatic(productId: string): Promise<string[]> {
    const rows = await this.prisma.qaFinding.findMany({ where: { productId, state: "open", kind: "fault", result: "proven", verdict: "real" }, orderBy: { createdAt: "asc" }, select: { id: true } });
    return rows.map((row) => row.id);
  }

  /** Takes one of the automatic issues of this UTC day. False when the day has its cap. A repeat keeps its place. */
  async takeIssueSlot(findingId: string, dailyIssueCap: number, now: Date): Promise<boolean> {
    const { productId } = await this.prisma.qaFinding.findUniqueOrThrow({ where: { id: findingId }, select: { productId: true } });
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, productId);
      const row = await tx.qaFinding.findUniqueOrThrow({ where: { id: findingId } });
      if (row.issueCreatedAt !== null) return true;
      const today = await tx.qaFinding.count({ where: { productId, issueCreatedAt: { gte: utcDayStart(now) }, issueCreatedBy: null } });
      if (today >= dailyIssueCap) return false;
      await tx.qaFinding.update({ where: { id: findingId }, data: { issueCreatedAt: now } });
      return true;
    });
  }

  async giveIssueSlotBack(findingId: string, problem: string): Promise<void> {
    await this.prisma.qaFinding.updateMany({ where: { id: findingId, linearIssueId: null }, data: { issueCreatedAt: null, issueProblem: problem } });
  }

  async recordIssue(findingId: string, issue: { id: string; identifier: string; url: string; createdBy: string | null; delegated: boolean }, now: Date): Promise<void> {
    await this.prisma.qaFinding.update({
      where: { id: findingId },
      data: { linearIssueId: issue.id, linearIssueIdentifier: issue.identifier, linearIssueUrl: issue.url, issueCreatedAt: now, issueCreatedBy: issue.createdBy, issueProblem: null, delegated: issue.delegated, state: "issue", stateAt: now, ...RECHECK_ENDED, recheckNote: null },
    });
  }

  // Re-checks, docs/specs/qa-finding-recheck.md.

  /** A person asks for the issue of a proven finding. False when the finding ended or a re-check runs. */
  async requestRecheck(tenantId: string, findingId: string, request: { by: string; owner: string }, now: Date): Promise<boolean> {
    const changed = await this.prisma.qaFinding.updateMany({
      where: { id: findingId, tenantId, state: "open", result: "proven", ...notRechecking(now) },
      data: { recheckStartedAt: now, recheckOwner: request.owner, recheckBy: request.by, recheckSha: null, recheckReplays: [], recheckNote: null, issueCreatedAt: null, issueProblem: null },
    });
    return changed.count > 0;
  }

  /** The default branch moved, so the runs start at its head. */
  async beginRecheck(findingId: string, recheck: { owner: string; sha: string }, now: Date): Promise<boolean> {
    const changed = await this.prisma.qaFinding.updateMany({
      where: { id: findingId, state: "open", OR: [...notRechecking(now).OR, { recheckOwner: recheck.owner }] },
      data: { recheckStartedAt: now, recheckOwner: recheck.owner, recheckSha: recheck.sha, recheckReplays: [], recheckNote: null },
    });
    return changed.count > 0;
  }

  async saveRecheckRuns(findingId: string, runs: readonly ReplayRun[]): Promise<void> {
    await this.prisma.qaFinding.update({ where: { id: findingId }, data: { recheckReplays: json(runs) } });
  }

  async recheckEvictions(findingId: string): Promise<number> {
    return (await this.prisma.qaFinding.findUnique({ where: { id: findingId }, select: { recheckEvictions: true } }))?.recheckEvictions ?? 0;
  }

  /** The newer commit still shows the finding, so its proof moves there. The re-check stays open until the issue exists. */
  async moveProof(finding: QaFindingRecord, evidence: FindingEvidence): Promise<void> {
    await this.prisma.qaFinding.update({
      where: { id: finding.id },
      data: { sha: finding.recheckSha!, replays: json(finding.recheckReplays), ...(finding.verdict === null ? {} : { verdictSha: finding.verdictSha ?? finding.sha }) },
    });
    await this.replaceEvidence(finding.id, evidence);
  }

  private async replaceEvidence(findingId: string, evidence: FindingEvidence): Promise<void> {
    const origins = [...(evidence.image === null ? [] : [REPLAY]), ...(evidence.video === null || evidence.video.byteLength > MAX_VIDEO_BYTES ? [] : [VIDEO])];
    await this.prisma.qaFindingImage.deleteMany({ where: { findingId, origin: { in: origins } } });
    await this.saveEvidence(findingId, evidence);
  }

  /** Ends the re-check of one owner with no issue, and gives the issue slot of the day back. */
  async endRecheck(findingId: string, owner: string, note: string | null, end: Prisma.QaFindingUpdateManyMutationInput = {}): Promise<void> {
    await this.prisma.qaFinding.updateMany({
      where: { id: findingId, recheckOwner: owner, state: "open" },
      data: { ...RECHECK_ENDED, issueCreatedAt: null, recheckNote: note, ...end },
    });
  }

  /** The check passed on the default branch, so the defect is gone. */
  async endRecheckFixed(findingId: string, owner: string, note: string, now: Date): Promise<void> {
    await this.endRecheck(findingId, owner, note, { state: "fixed", stateAt: now });
  }

  /** The newer commit gives another result. A finding that fails in another way has no verdict of the refuter for it. */
  async endRecheckChanged(finding: QaFindingRecord, owner: string, note: string, settled: SettledFinding): Promise<void> {
    await this.endRecheck(finding.id, owner, note, {
      sha: finding.recheckSha!,
      replays: json(finding.recheckReplays),
      result: settled.result,
      ...(finding.verdict === null ? {} : { verdictSha: finding.verdictSha ?? finding.sha }),
      ...(settled.result === "proven" ? { signature: settled.signature, verdict: "unsure", verdictReason: "The check fails in another way since the refuter read the code.", citations: [] } : {}),
    });
  }

  async openIssues(productId: string): Promise<Array<{ findingId: string; linearIssueId: string }>> {
    const rows = await this.prisma.qaFinding.findMany({ where: { productId, state: "issue", linearIssueId: { not: null } }, select: { id: true, linearIssueId: true } });
    return rows.map((row) => ({ findingId: row.id, linearIssueId: row.linearIssueId! }));
  }

  /** The issue ended in Linear: done, or canceled by a person, which is a dismissal. */
  async closeIssue(findingId: string, end: "fixed" | "canceled", now: Date): Promise<void> {
    await this.prisma.qaFinding.updateMany({
      where: { id: findingId, state: "issue" },
      data: end === "fixed" ? { state: "fixed", stateAt: now } : { state: "dismissed", stateAt: now, dismissReason: "will_not_fix", dismissedBy: "a person who canceled the issue" },
    });
  }

  /** A finding is fixed when a pull request of a run of its issue merged. */
  async markMerged(tenantId: string, now: Date): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "qa_finding" f SET "state" = 'fixed', "state_at" = ${now}
      WHERE f."tenant_id" = ${tenantId} AND f."state" = 'issue' AND EXISTS (
        SELECT 1 FROM "pull_request" p JOIN "Run" r ON r."id" = p."origin_run_id"
        WHERE p."tenant_id" = f."tenant_id" AND p."state" = 'merged' AND r."linearIssueId" = f."linear_issue_id")`;
  }

  /** The finding behind a Linear issue, or null for an issue that no sweep created. */
  async ofIssue(tenantId: string, linearIssueId: string): Promise<QaFindingRecord | null> {
    const row = await this.prisma.qaFinding.findFirst({ where: { tenantId, linearIssueId } });
    return row === null ? null : toFinding(row);
  }

  /** The finding of the issue of a run, and whether its fix is on the default branch already. */
  async ofRun(runId: string): Promise<{ finding: QaFindingRecord; merged: boolean } | null> {
    const run = await this.prisma.run.findUnique({ where: { id: runId }, select: { tenantId: true, linearIssueId: true } });
    if (run?.linearIssueId == null) return null;
    const finding = await this.ofIssue(run.tenantId, run.linearIssueId);
    if (finding === null) return null;
    const merged = await this.prisma.pullRequest.count({ where: { tenantId: run.tenantId, state: "merged", originRun: { linearIssueId: run.linearIssueId } } });
    return { finding, merged: merged > 0 };
  }

  // The page.

  async list(tenantId: string, filter: { productId?: string | undefined; states?: readonly FindingState[] | undefined; limit: number; offset: number }): Promise<{ findings: QaFindingView[]; total: number }> {
    const where: Prisma.QaFindingWhereInput = {
      tenantId,
      state: { in: [...(filter.states ?? ["open", "issue", "fixed", "dismissed"])] },
      ...(filter.productId === undefined ? {} : { productId: filter.productId }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.qaFinding.findMany({ where, include: findingViewIncludes, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: filter.limit, skip: filter.offset }),
      this.prisma.qaFinding.count({ where }),
    ]);
    return { findings: rows.map(toFindingView), total };
  }

  async view(tenantId: string, findingId: string): Promise<QaFindingView | null> {
    const row = await this.prisma.qaFinding.findFirst({ where: { id: findingId, tenantId }, include: findingViewIncludes });
    return row === null ? null : toFindingView(row);
  }

  /** How the findings of a tenant or of one product ended. A finding that counts on another one is not counted. */
  async counts(tenantId: string, productId: string | undefined): Promise<Record<"open" | "issue" | "fixed" | "dismissed" | "flaky" | "stepFailed" | "notReproduced", number>> {
    const rows = await this.prisma.qaFinding.groupBy({ by: ["state", "result"], where: { tenantId, state: { not: "counted" }, ...(productId === undefined ? {} : { productId }) }, _count: { _all: true } });
    const sum = (of: (row: { state: string; result: string | null }) => boolean): number => rows.filter(of).reduce((total, row) => total + row._count._all, 0);
    return {
      open: sum((row) => row.state === "open"),
      issue: sum((row) => row.state === "issue"),
      fixed: sum((row) => row.state === "fixed"),
      dismissed: sum((row) => row.state === "dismissed"),
      flaky: sum((row) => row.result === "flaky"),
      stepFailed: sum((row) => row.result === "step_failed"),
      notReproduced: sum((row) => row.result === "not_reproduced"),
    };
  }

  async sweeps(tenantId: string, productId: string | undefined, limit: number): Promise<QaSweepView[]> {
    const rows = await this.prisma.qaSweep.findMany({
      where: { tenantId, ...(productId === undefined ? {} : { productId }) },
      orderBy: { startedAt: "desc" },
      take: limit,
      include: { product: { select: { name: true } }, sessions: { select: { role: true, costUsd: true, status: true, reason: true, repositoryFullName: true, area: { select: { name: true } } } }, _count: { select: { findings: true } } },
    });
    return rows.map((row) => ({
      ...toSweep(row),
      productName: row.product.name,
      costUsd: row.sessions.reduce((sum, session) => sum + (session.costUsd ?? 0), 0),
      areas: [...new Set(row.sessions.flatMap((session) => (session.role === "explorer" && session.status === "finished" && session.area !== null ? [session.area.name] : [])))],
      findings: row._count.findings,
      notes: row.sessions.flatMap(({ status, reason, repositoryFullName, area }) => (status === "finished" && reason !== null ? [{ area: area?.name ?? null, repositoryFullName, note: reason }] : [])),
    }));
  }

  async dismiss(tenantId: string, findingId: string, reason: DismissReason, by: string, now: Date): Promise<boolean> {
    const changed = await this.prisma.qaFinding.updateMany({
      where: { id: findingId, tenantId, state: "open", result: { not: null }, issueCreatedAt: null, ...notRechecking(now) },
      data: { state: "dismissed", stateAt: now, dismissReason: reason, dismissedBy: by },
    });
    return changed.count > 0;
  }

  /** The screenshots of findings that ended leave with the retro data. The rows stay, so a dismissed finding does not return. */
  async deleteExpired(now: Date): Promise<number> {
    let images = 0;
    for (const product of await this.prisma.product.findMany({ where: { qaFindings: { some: {} } }, select: { id: true, retroRetentionDays: true } })) {
      const before = new Date(now.getTime() - product.retroRetentionDays * 24 * 60 * 60_000);
      images += (await this.prisma.qaFindingImage.deleteMany({ where: { finding: { productId: product.id, state: { in: ["fixed", "dismissed", "counted"] }, stateAt: { lt: before } } } })).count;
    }
    return images;
  }
}
