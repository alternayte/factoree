import type { Prisma } from "@prisma/client";
import {
  benchmarkTrialWorkflowId,
  CAP_REASON,
  capPermits,
  CHECKED_PAST_RUNS,
  estimateUsd,
  PAST_RUN_DAYS,
  stoppedReason,
  trialOrder,
  type BenchmarkConfiguration,
  type BenchmarkStatus,
  type TrialEnd,
  type TrialStatus,
} from "~/domain/benchmark/benchmark.js";
import { decisionsBeforeImplementation, type FactoreeDecision } from "~/domain/runs/factoree-decision.js";
import type { FactoreeBuild } from "~/domain/runs/run-repository.js";
import { TERMINAL_RUN_STATUSES, type RunFailureReason, type RunStatus } from "~/domain/runs/run-status.js";
import type { WarmSnapshot, WarmSnapshotStore } from "~/domain/runs/warm-snapshot.js";
import type { FactoreePrismaClient } from "./client.js";
import { NO_BACKGROUND_RUN } from "./background-run.js";

type Transaction = Prisma.TransactionClient;

const DAY_MS = 24 * 60 * 60_000;
const NOT_OVER = { notIn: [...TERMINAL_RUN_STATUSES] };

export interface BenchmarkRecord {
  id: string;
  tenantId: string;
  productId: string;
  status: BenchmarkStatus;
  reason: string | null;
  configurations: BenchmarkConfiguration[];
  trialsPerPair: number;
  costCapUsd: number;
  estimatedCostUsd: number | null;
  startedBy: string;
  stoppedBy: string | null;
  startedAt: Date;
  endedAt: Date | null;
}

/** One finished run of the product that a benchmark can use, or why it cannot. */
export interface PastRunCandidate {
  runId: string;
  title: string | null;
  url: string | null;
  createdAt: Date;
  /** Null when the run changed no repository, or more than one. */
  repositoryFullName: string | null;
  repairs: number;
  /** The implementer and reviewer cost, or null when a session recorded none. */
  costUsd: number | null;
  messagesRecorded: boolean;
  refusal: string | null;
}

/** The stored input of a past run, for the check of it and for the start of a trial. */
export interface PastRunFacts {
  runId: string;
  tenantId: string;
  productId: string;
  linearIssueId: string;
  title: string;
  url: string | null;
  /** The moment up to which the run read the comments of the ticket. */
  readUntil: string;
  workItemSha256: string | null;
  messagesRecorded: boolean;
  decisions: FactoreeDecision[];
  organizationSkillsSha: string | null;
  skillResolutionId: string | null;
  repositoryId: string;
  repositoryFullName: string;
  baseSha: string;
}

export interface TrialView {
  id: string;
  pastRunId: string;
  configuration: number;
  number: number;
  status: TrialStatus;
  reason: string | null;
  starts: number;
  repairs: number | null;
  costUsd: number | null;
  /** The time that the last start worked, without its waits. */
  durationMs: number | null;
  lastRunId: string | null;
}

export interface BenchmarkView extends BenchmarkRecord {
  productName: string;
  spentUsd: number;
  pastRuns: Array<{ id: string; runId: string; title: string | null; url: string | null; repairs: number; messagesRecorded: boolean }>;
  trials: TrialView[];
}

export type NextTrial =
  /** `configuration` and the repository name what the provider must hold. */
  | { kind: "trial"; trialId: string; tenantId: string; productId: string; repositoryFullName: string }
  | { kind: "wait" }
  | { kind: "end"; reason: string }
  | { kind: "none" };

const toRecord = (row: Prisma.BenchmarkGetPayload<object>): BenchmarkRecord => ({
  id: row.id,
  tenantId: row.tenantId,
  productId: row.productId,
  status: row.status as BenchmarkStatus,
  reason: row.reason,
  configurations: row.configurations as unknown as BenchmarkConfiguration[],
  trialsPerPair: row.trialsPerPair,
  costCapUsd: row.costCapUsd,
  estimatedCostUsd: row.estimatedCostUsd,
  startedBy: row.startedBy,
  stoppedBy: row.stoppedBy,
  startedAt: row.startedAt,
  endedAt: row.endedAt,
});

const candidateFields = {
  id: true,
  linearIssueId: true,
  workItemTitle: true,
  workItemUrl: true,
  createdAt: true,
  repairCount: true,
  followUpOfRunId: true,
  recoveryOfRunId: true,
  temporalWorkflowId: true,
  humanMessages: true,
  contextContractVersion: true,
  targets: { select: { baseSha: true, repository: { select: { fullName: true } } } },
  validationContract: { select: { passingPlan: true } },
  agentSessions: { where: { role: { in: ["implementer", "reviewer"] } }, select: { costUsd: true } },
  statusChanges: { where: { toStatus: { in: ["WAITING_FOR_INPUT", "BLOCKED_TARGET"] } }, select: { id: true }, take: 1 },
} satisfies Prisma.RunSelect;

type CandidateRow = Prisma.RunGetPayload<{ select: typeof candidateFields }>;

const earlyDecisions = (stored: Prisma.JsonValue): FactoreeDecision[] => decisionsBeforeImplementation((stored as unknown as FactoreeDecision[] | null) ?? []);

/** What the database alone says against a past run. The check of its input comes after it. */
const refusalOf = (row: CandidateRow, firstRunId: string | undefined): string | null => {
  if (row.linearIssueId === null) return "The run has no Linear issue.";
  if (row.followUpOfRunId !== null || row.recoveryOfRunId !== null || firstRunId !== row.id) return "The run is not the first run of its work item.";
  if (row.targets.length !== 1) return "The run changed more than one repository.";
  if (row.targets[0]!.baseSha === null || row.contextContractVersion === null) return "The run stored no base commit or no context contract.";
  if (row.validationContract === null || row.validationContract.passingPlan === null) return "The run stored no passing checks.";
  if (row.statusChanges.length > 0) return "A person answered a question of the run.";
  if (row.humanMessages !== null && row.humanMessages > 0) return "A person sent a message to the run.";
  return null;
};

const costOf = (sessions: ReadonlyArray<{ costUsd: number | null }>): number | null =>
  sessions.length === 0 || sessions.some((session) => session.costUsd === null) ? null : sessions.reduce((sum, session) => sum + (session.costUsd ?? 0), 0);

/** docs/specs/benchmark.md. The benchmarks, their past runs, their trials and their snapshots. */
export class PrismaBenchmarkStore {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  /** Every start of a benchmark of a product and every start of a trial goes one after another. */
  private async lock(tx: Transaction, key: string): Promise<void> {
    const lockKey = `factoree:benchmark:${key}`;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))::text AS "locked"`;
  }

  // Past runs.

  /** The first run of each work item. A trial is no run of one. */
  private async firstRuns(tenantId: string, issueIds: string[]): Promise<Map<string, string>> {
    const rows = await this.prisma.run.findMany({
      where: { tenantId, linearIssueId: { in: issueIds }, ...NO_BACKGROUND_RUN },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      distinct: ["linearIssueId"],
      select: { id: true, linearIssueId: true },
    });
    return new Map(rows.map((row) => [row.linearIssueId!, row.id]));
  }

  /** The newest runs of the window that passed their checks, each with what the database says against it. */
  async candidates(tenantId: string, productId: string, now: Date, runIds?: readonly string[]): Promise<PastRunCandidate[]> {
    const rows = await this.prisma.run.findMany({
      where: {
        tenantId,
        productId,
        ...NO_BACKGROUND_RUN,
        status: "READY_FOR_HUMAN",
        createdAt: { gte: new Date(now.getTime() - PAST_RUN_DAYS * DAY_MS) },
        ...(runIds === undefined ? {} : { id: { in: [...runIds] } }),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: runIds === undefined ? CHECKED_PAST_RUNS : runIds.length,
      select: candidateFields,
    });
    const first = await this.firstRuns(tenantId, rows.flatMap((row) => (row.linearIssueId === null ? [] : [row.linearIssueId])));
    return rows.map((row) => ({
      runId: row.id,
      title: row.workItemTitle,
      url: row.workItemUrl,
      createdAt: row.createdAt,
      repositoryFullName: row.targets.length === 1 ? row.targets[0]!.repository.fullName : null,
      repairs: row.repairCount,
      costUsd: costOf(row.agentSessions),
      messagesRecorded: row.humanMessages !== null,
      refusal: refusalOf(row, row.linearIssueId === null ? undefined : first.get(row.linearIssueId)),
    }));
  }

  /** The stored input of a past run, or why the database alone refuses it. */
  async pastRun(tenantId: string, runId: string): Promise<PastRunFacts | { refusal: string }> {
    const row = await this.prisma.run.findFirst({
      where: { id: runId, tenantId, ...NO_BACKGROUND_RUN, status: "READY_FOR_HUMAN" },
      select: {
        ...candidateFields,
        productId: true,
        waitingStartInput: true,
        workItemSha256: true,
        decisions: true,
        organizationSkillsSha: true,
        skillResolutionId: true,
        targets: { select: { baseSha: true, repositoryId: true, repository: { select: { fullName: true } } } },
      },
    });
    if (row === null) return { refusal: "Factoree no longer holds this run as a run that passed its checks." };
    const refusal = refusalOf(row, row.linearIssueId === null ? undefined : (await this.firstRuns(tenantId, [row.linearIssueId])).get(row.linearIssueId));
    if (refusal !== null) return { refusal };
    const target = row.targets[0]!;
    const waited = (row.waitingStartInput as { delegatedAt?: string } | null)?.delegatedAt;
    return {
      runId: row.id,
      tenantId,
      productId: row.productId,
      linearIssueId: row.linearIssueId!,
      title: row.workItemTitle ?? "",
      url: row.workItemUrl,
      readUntil: waited ?? row.createdAt.toISOString(),
      workItemSha256: row.workItemSha256,
      messagesRecorded: row.humanMessages !== null,
      decisions: earlyDecisions(row.decisions),
      organizationSkillsSha: row.organizationSkillsSha,
      skillResolutionId: row.skillResolutionId,
      repositoryId: target.repositoryId,
      repositoryFullName: target.repository.fullName,
      baseSha: target.baseSha!,
    };
  }

  // Benchmarks.

  /** Starts a benchmark with its trials, or answers null when one of the product still runs. */
  async create(input: {
    tenantId: string;
    productId: string;
    configurations: BenchmarkConfiguration[];
    trialsPerPair: number;
    costCapUsd: number;
    startedBy: string;
    pastRuns: Array<{ runId: string; costUsd: number | null }>;
  }): Promise<BenchmarkRecord | null> {
    const { tenantId, productId, configurations, trialsPerPair, costCapUsd, startedBy, pastRuns } = input;
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, productId);
      if ((await tx.benchmark.count({ where: { productId, status: "running" } })) > 0) return null;
      const benchmark = await tx.benchmark.create({
        data: {
          tenantId,
          productId,
          role: "implementer",
          status: "running",
          configurations: configurations as unknown as Prisma.InputJsonValue,
          trialsPerPair,
          costCapUsd,
          estimatedCostUsd: estimateUsd(pastRuns.map((run) => run.costUsd), configurations.length, trialsPerPair),
          startedBy,
        },
      });
      for (const [position, run] of pastRuns.entries()) {
        const pastRun = await tx.benchmarkPastRun.create({ data: { tenantId, benchmarkId: benchmark.id, runId: run.runId, position, estimatedCostUsd: run.costUsd } });
        await tx.benchmarkTrial.createMany({
          data: configurations.flatMap((_, configuration) =>
            Array.from({ length: trialsPerPair }, (_unused, index) => ({
              tenantId,
              benchmarkId: benchmark.id,
              pastRunId: pastRun.id,
              configuration,
              number: index + 1,
              judgedBy: "stored_checks",
              status: "open",
            })),
          ),
        });
      }
      return toRecord(benchmark);
    });
  }

  async benchmark(id: string): Promise<BenchmarkRecord | null> {
    const row = await this.prisma.benchmark.findUnique({ where: { id } });
    return row === null ? null : toRecord(row);
  }

  /** The benchmark of the product that runs now, or null. */
  async runningOf(productId: string): Promise<BenchmarkRecord | null> {
    const row = await this.prisma.benchmark.findFirst({ where: { productId, status: "running" } });
    return row === null ? null : toRecord(row);
  }

  async pastRunsOf(benchmarkId: string): Promise<Array<{ id: string; runId: string }>> {
    return this.prisma.benchmarkPastRun.findMany({ where: { benchmarkId }, orderBy: { position: "asc" }, select: { id: true, runId: true } });
  }

  async recordStop(id: string, by: string): Promise<void> {
    await this.prisma.benchmark.updateMany({ where: { id, status: "running" }, data: { stoppedBy: by } });
  }

  /**
   * Ends the benchmark. The trials with no result read "not run", with the reason. No trial stays open,
   * and the snapshots go to the reaper, which deletes each retired snapshot at its provider and tries
   * again while the provider refuses. The answer names every run of the benchmark that this call ended.
   */
  async finish(id: string, status: Exclude<BenchmarkStatus, "running">, reason: string | null, now: Date): Promise<{ runIds: string[] }> {
    return this.prisma.$transaction(async (tx) => {
      const { stoppedBy } = await tx.benchmark.findUniqueOrThrow({ where: { id }, select: { stoppedBy: true } });
      const why = status === "stopped" ? stoppedReason(stoppedBy ?? "A person") : reason;
      const open = await tx.run.findMany({ where: { benchmarkTrial: { benchmarkId: id }, status: NOT_OVER }, select: { id: true } });
      const runIds = open.map((run) => run.id);
      await tx.run.updateMany({ where: { id: { in: runIds } }, data: { status: "CANCELLED", failureReason: "STOPPED_BY_HUMAN", completedAt: now } });
      await tx.benchmarkTrial.updateMany({ where: { benchmarkId: id, status: { in: ["open", "running"] } }, data: { status: "not_run", reason: why ?? "The benchmark ended." } });
      await tx.benchmark.updateMany({ where: { id, status: "running" }, data: { status, reason: why, endedAt: now } });
      const snapshots = await tx.benchmarkSnapshot.findMany({ where: { pastRun: { benchmarkId: id } } });
      await tx.retiredWarmSnapshot.createMany({ data: snapshots.map(({ tenantId, adapter, snapshotId }) => ({ tenantId, adapter, snapshotId })), skipDuplicates: true });
      await tx.benchmarkSnapshot.deleteMany({ where: { pastRun: { benchmarkId: id } } });
      return { runIds };
    });
  }

  /** The trials of a past run that no longer qualifies do not run. */
  async refusePastRun(pastRunId: string, reason: string): Promise<void> {
    await this.prisma.benchmarkTrial.updateMany({ where: { pastRunId, status: "open" }, data: { status: "not_run", reason: `The past run does not qualify any more. ${reason}` } });
  }

  // Trials.

  /** What the runs of the trials of a benchmark spent. */
  private async spentOf(db: Transaction | FactoreePrismaClient, benchmarkId: string): Promise<number> {
    const { _sum } = await db.agentSession.aggregate({ where: { run: { benchmarkTrial: { benchmarkId } } }, _sum: { costUsd: true } });
    return _sum.costUsd ?? 0;
  }

  /** The next trial that may start, inside the caller's lock, or why none may. */
  private async choose(db: Transaction | FactoreePrismaClient, benchmarkId: string): Promise<NextTrial> {
    const benchmark = await db.benchmark.findUniqueOrThrow({
      where: { id: benchmarkId },
      include: { trials: { where: { status: { in: ["open", "running"] } }, include: { runs: { where: { status: { in: ["RECEIVED", "PREPARING"] } }, select: { id: true } }, pastRun: { select: { position: true, estimatedCostUsd: true, run: { select: { targets: { select: { repository: { select: { fullName: true } } } } } } } } } } },
    });
    if (benchmark.status !== "running") return { kind: "none" };
    const open = benchmark.trials.filter((trial) => trial.status === "open").sort((left, right) => trialOrder({ ...left, position: left.pastRun.position }, { ...right, position: right.pastRun.position }));
    if (open.length === 0) return { kind: "none" };
    // The first trial of a past run saves the snapshot that the others fork from, so they wait for it.
    const preparing = new Set(benchmark.trials.filter((trial) => trial.status === "running" && trial.runs.length > 0).map((trial) => trial.pastRunId));
    const next = open.find((trial) => !preparing.has(trial.pastRunId));
    if (next === undefined) return { kind: "wait" };
    const running = benchmark.trials.filter((trial) => trial.status === "running");
    const costs = benchmark.trials.flatMap((trial) => (trial.pastRun.estimatedCostUsd === null ? [] : [trial.pastRun.estimatedCostUsd]));
    const mean = costs.length === 0 ? 0 : costs.reduce((sum, cost) => sum + cost, 0) / costs.length;
    const permit = capPermits(benchmark.costCapUsd, await this.spentOf(db, benchmarkId), running.reduce((sum, trial) => sum + (trial.pastRun.estimatedCostUsd ?? mean), 0));
    // A trial that still runs can end under its estimate, so nothing ends before it does.
    if (permit === "reached") return running.length > 0 ? { kind: "wait" } : { kind: "end", reason: CAP_REASON };
    if (permit === "wait") return { kind: "wait" };
    return {
      kind: "trial",
      trialId: next.id,
      tenantId: benchmark.tenantId,
      productId: benchmark.productId,
      repositoryFullName: next.pastRun.run.targets[0]?.repository.fullName ?? "",
    };
  }

  nextTrial(benchmarkId: string): Promise<NextTrial> {
    return this.choose(this.prisma, benchmarkId);
  }

  /** True when an earlier call of the same activity already started the trial of this run. */
  async isStarted(runId: string): Promise<boolean> {
    return (await this.prisma.run.count({ where: { id: runId } })) > 0;
  }

  /** Marks the trial as running and creates its run. False when another lane took it, or the cap closed in between. */
  async startTrial(input: { benchmarkId: string; trialId: string; runId: string; sandboxProviderId: string | null; build: FactoreeBuild }): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, input.benchmarkId);
      const next = await this.choose(tx, input.benchmarkId);
      if (next.kind !== "trial" || next.trialId !== input.trialId) return false;
      const trial = await tx.benchmarkTrial.update({ where: { id: input.trialId }, data: { status: "running" }, include: { pastRun: { include: { run: { include: { targets: true } } } } } });
      const source = trial.pastRun.run;
      const target = source.targets[0];
      if (target === undefined) throw new Error(`the past run ${source.id} has no target`);
      await tx.run.create({
        data: {
          id: input.runId,
          tenantId: trial.tenantId,
          productId: next.productId,
          benchmarkTrialId: trial.id,
          linearIssueId: null,
          linearAgentSessionId: input.runId,
          temporalWorkflowId: benchmarkTrialWorkflowId(input.runId),
          status: "RECEIVED",
          autonomyLevel: "L3",
          workItemTitle: source.workItemTitle,
          sandboxProviderId: input.sandboxProviderId,
          decisions: earlyDecisions(source.decisions) as unknown as Prisma.InputJsonValue,
          skillRegistrySet: source.skillRegistrySet,
          skillResolutionId: source.skillResolutionId,
          factoreeVersion: input.build.version,
          factoreeCommit: input.build.commit,
          targets: { create: { tenantId: trial.tenantId, repositoryId: target.repositoryId, selectionReason: "The past run changed this repository.", baseSha: target.baseSha } },
        },
      });
      const skills = await tx.runSkill.findMany({ where: { runId: source.id } });
      await tx.runSkill.createMany({
        data: skills.map(({ tenantId, source: scope, name, path, version, sha256, listed }) => ({ tenantId, runId: input.runId, source: scope, name, path, version, sha256, listed })),
      });
      return true;
    });
  }

  /** The past run and the configuration of the trial that a run is one start of. */
  async trialOfRun(runId: string): Promise<{ tenantId: string; trialId: string; benchmarkId: string; pastRunId: string; sourceRunId: string; configuration: BenchmarkConfiguration } | null> {
    const run = await this.prisma.run.findUnique({ where: { id: runId }, select: { benchmarkTrial: { include: { benchmark: true, pastRun: true } } } });
    const trial = run?.benchmarkTrial ?? null;
    if (trial === null) return null;
    const configuration = (trial.benchmark.configurations as unknown as BenchmarkConfiguration[])[trial.configuration];
    if (configuration === undefined) throw new Error(`the benchmark ${trial.benchmarkId} has no configuration ${String(trial.configuration)}`);
    return { tenantId: trial.tenantId, trialId: trial.id, benchmarkId: trial.benchmarkId, pastRunId: trial.pastRunId, sourceRunId: trial.pastRun.runId, configuration };
  }

  async markTaken(runId: string): Promise<void> {
    await this.prisma.benchmarkTrial.updateMany({ where: { runs: { some: { id: runId } } }, data: { takenRunId: runId } });
  }

  /** True when a run of the product took the sandbox of this start of a trial. */
  async isTaken(runId: string): Promise<boolean> {
    return (await this.prisma.benchmarkTrial.count({ where: { takenRunId: runId } })) > 0;
  }

  /** How one start of a trial ended. `starts` counts it. */
  async endOf(runId: string): Promise<{ tenantId: string; trialId: string; taken: boolean; starts: number; benchmarkStopped: boolean; end: TrialEnd; sandbox: { id: string; adapter: string } | null }> {
    const run = await this.prisma.run.findUniqueOrThrow({
      where: { id: runId },
      include: {
        benchmarkTrial: { include: { _count: { select: { runs: true } }, benchmark: { select: { stoppedBy: true } } } },
        agentSessions: { where: { outcome: "hung" }, orderBy: { createdAt: "desc" }, take: 1, select: { role: true } },
      },
    });
    const trial = run.benchmarkTrial;
    if (trial === null) throw new Error(`the run ${runId} is no trial`);
    return {
      tenantId: run.tenantId,
      trialId: trial.id,
      taken: trial.takenRunId === runId,
      starts: trial._count.runs,
      benchmarkStopped: trial.benchmark.stoppedBy !== null,
      end: {
        status: run.status as RunStatus,
        failureReason: run.failureReason as RunFailureReason | null,
        failureMessage: run.failureMessage,
        hungRole: run.agentSessions[0]?.role ?? null,
      },
      sandbox: run.spriteId === null || run.spriteAdapter === null ? null : { id: run.spriteId, adapter: run.spriteAdapter },
    };
  }

  /**
   * Writes the result of a trial, or opens it again. A trial that the end of the benchmark settled keeps
   * that, and so does one that already started again after this start.
   */
  async settle(trialId: string, runId: string, result: { status: Exclude<TrialStatus, "running">; reason: string | null }): Promise<void> {
    const last = await this.prisma.run.findFirst({ where: { benchmarkTrialId: trialId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true } });
    if (last?.id !== runId) return;
    await this.prisma.benchmarkTrial.updateMany({ where: { id: trialId, status: "running" }, data: result });
  }

  // Snapshots.

  /** The snapshots of one past run, in the form that the sandbox manager reads a warm snapshot. */
  snapshotsOf(pastRunId: string, retired: Pick<WarmSnapshotStore, "retire" | "dropRetired" | "listRetired">): WarmSnapshotStore {
    const keyOf = (key: { adapter: string; repositoryUrl: string }) => ({ pastRunId_adapter_repositoryUrl: { pastRunId, adapter: key.adapter, repositoryUrl: key.repositoryUrl } });
    const toSnapshot = (row: Prisma.BenchmarkSnapshotGetPayload<object>): WarmSnapshot => ({
      tenantId: row.tenantId,
      adapter: row.adapter,
      repositoryUrl: row.repositoryUrl,
      template: row.template,
      bootstrapKey: row.bootstrapKey,
      warmCommandExitCode: row.warmCommandExitCode,
      snapshotId: row.snapshotId,
    });
    return {
      find: async (key) => {
        const row = await this.prisma.benchmarkSnapshot.findUnique({ where: keyOf(key) });
        return row === null ? null : toSnapshot(row);
      },
      save: async (snapshot) => {
        const { tenantId, adapter, repositoryUrl, template, bootstrapKey, warmCommandExitCode, snapshotId } = snapshot;
        const fields = { template, bootstrapKey, warmCommandExitCode, snapshotId };
        return this.prisma.$transaction(async (tx) => {
          const previous = await tx.benchmarkSnapshot.findUnique({ where: keyOf(snapshot) });
          await tx.benchmarkSnapshot.upsert({ where: keyOf(snapshot), create: { tenantId, pastRunId, adapter, repositoryUrl, ...fields }, update: fields });
          return previous === null || previous.snapshotId === snapshotId ? null : toSnapshot(previous);
        });
      },
      forget: async ({ adapter, repositoryUrl, snapshotId }) => {
        await this.prisma.benchmarkSnapshot.deleteMany({ where: { pastRunId, adapter, repositoryUrl, snapshotId } });
      },
      retire: (snapshot) => retired.retire(snapshot),
      listRetired: (limit) => retired.listRetired(limit),
      dropRetired: (snapshot) => retired.dropRetired(snapshot),
    };
  }

  // Views.

  private async views(where: Prisma.BenchmarkWhereInput, take: number): Promise<BenchmarkView[]> {
    const rows = await this.prisma.benchmark.findMany({
      where,
      orderBy: [{ startedAt: "desc" }, { id: "desc" }],
      take,
      include: {
        product: { select: { name: true } },
        pastRuns: { orderBy: { position: "asc" }, include: { run: { select: { workItemTitle: true, workItemUrl: true, repairCount: true, humanMessages: true } } } },
        trials: {
          include: {
            runs: {
              orderBy: [{ createdAt: "asc" }, { id: "asc" }],
              select: { id: true, repairCount: true, startedAt: true, completedAt: true, waitedMs: true, agentSessions: { select: { costUsd: true } } },
            },
          },
        },
      },
    });
    return rows.map(({ product, pastRuns, trials, ...row }) => {
      const views = trials.map((trial): TrialView => {
        const last = trial.runs.at(-1);
        const costs = trial.runs.flatMap((run) => run.agentSessions.flatMap((session) => (session.costUsd === null ? [] : [session.costUsd])));
        return {
          id: trial.id,
          pastRunId: trial.pastRunId,
          configuration: trial.configuration,
          number: trial.number,
          status: trial.status as TrialStatus,
          reason: trial.reason,
          starts: trial.runs.length,
          repairs: last?.repairCount ?? null,
          costUsd: costs.length === 0 ? null : costs.reduce((sum, cost) => sum + cost, 0),
          durationMs: last === undefined || last.startedAt === null || last.completedAt === null ? null : Math.max(0, last.completedAt.getTime() - last.startedAt.getTime() - last.waitedMs),
          lastRunId: last?.id ?? null,
        };
      });
      return {
        ...toRecord(row),
        productName: product.name,
        spentUsd: views.reduce((sum, trial) => sum + (trial.costUsd ?? 0), 0),
        pastRuns: pastRuns.map((pastRun) => ({
          id: pastRun.id,
          runId: pastRun.runId,
          title: pastRun.run.workItemTitle,
          url: pastRun.run.workItemUrl,
          repairs: pastRun.run.repairCount,
          messagesRecorded: pastRun.run.humanMessages !== null,
        })),
        trials: views.sort((left, right) => left.configuration - right.configuration || left.number - right.number),
      };
    });
  }

  list(tenantId: string, productId?: string): Promise<BenchmarkView[]> {
    return this.views({ tenantId, ...(productId === undefined ? {} : { productId }) }, 50);
  }

  async view(tenantId: string, id: string): Promise<BenchmarkView | null> {
    return (await this.views({ tenantId, id }, 1))[0] ?? null;
  }

  /** What a cell opens of one trial: the patch of its last start and the checks that did not pass. */
  async trialDetail(tenantId: string, trialId: string): Promise<{ productId: string; runId: string | null; patchBase64: string | null; failedChecks: Array<{ name: string; detail: string }> } | null> {
    const trial = await this.prisma.benchmarkTrial.findFirst({
      where: { id: trialId, tenantId },
      include: {
        benchmark: { select: { productId: true } },
        runs: {
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: 1,
          select: {
            id: true,
            targets: { select: { lastPatchBase64: true } },
            validationResults: { orderBy: [{ attempt: "desc" }, { createdAt: "asc" }] },
            reviewFindings: { where: { blocking: true }, orderBy: [{ attempt: "desc" }, { createdAt: "asc" }] },
            events: { where: { kind: "command_failed" }, orderBy: { createdAt: "desc" } },
          },
        },
      },
    });
    if (trial === null) return null;
    const run = trial.runs[0];
    if (run === undefined) return { productId: trial.benchmark.productId, runId: null, patchBase64: null, failedChecks: [] };
    const attempts = [...run.validationResults, ...run.reviewFindings, ...run.events].map((row) => row.attempt);
    const last = attempts.length === 0 ? 0 : Math.max(...attempts);
    return {
      productId: trial.benchmark.productId,
      runId: run.id,
      patchBase64: run.targets[0]?.lastPatchBase64 ?? null,
      failedChecks: [
        ...run.events.filter((event) => event.attempt === last).map((event) => ({ name: (event.detail as { command?: string }).command ?? "command", detail: event.message })),
        ...run.validationResults.filter((result) => result.attempt === last && result.result !== "PASS").map((result) => ({ name: result.assertionKey, detail: `${result.result}: ${result.reason}` })),
        ...run.reviewFindings.filter((finding) => finding.attempt === last).map((finding) => ({ name: `review ${finding.findingKey}`, detail: finding.description })),
      ],
    };
  }

  /**
   * Clears the patches of the trials that ended before the retro data retention of their product. The
   * numbers stay. The transcripts of a trial go with the kept transcripts of the product.
   */
  async dropExpiredPatches(now: Date): Promise<number> {
    let dropped = 0;
    for (const product of await this.prisma.product.findMany({ where: { benchmarks: { some: {} } }, select: { id: true, retroRetentionDays: true } })) {
      const before = new Date(now.getTime() - product.retroRetentionDays * DAY_MS);
      const { count } = await this.prisma.runTarget.updateMany({
        where: { lastPatchBase64: { not: null }, run: { productId: product.id, benchmarkTrialId: { not: null }, completedAt: { lt: before } } },
        data: { lastPatchBase64: null },
      });
      dropped += count;
    }
    return dropped;
  }
}
