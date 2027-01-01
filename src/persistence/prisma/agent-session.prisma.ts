import type { PrismaClient } from "@prisma/client";
import type {
  AgentSessionOutcome,
  AgentSessionRecord,
  AgentSessionRole,
  AgentSessionStore,
  ProductAgentSessionReader,
  RecordAgentSessionInput,
  RunningAgentSession,
  StartAgentSessionInput,
} from "~/domain/runs/agent-session.js";
import type { RunCost } from "~/domain/runs/cost-limits.js";
import { NO_BACKGROUND_RUN } from "./background-run.js";

/** docs/specs/agent-session-usage-and-hangs.md. The `AgentSession` table. */
export class PrismaAgentSessionStore implements AgentSessionStore, ProductAgentSessionReader {
  constructor(private readonly prisma: PrismaClient) {}

  async record(input: RecordAgentSessionInput): Promise<AgentSessionRecord> {
    const usage = input.usage;
    const ended = {
      cliSessionId: input.cliSessionId,
      model: input.model,
      effort: input.effort,
      inputTokens: usage?.inputTokens ?? null,
      outputTokens: usage?.outputTokens ?? null,
      reasoningTokens: usage?.reasoningTokens ?? null,
      cacheReadTokens: usage?.cacheReadTokens ?? null,
      cacheWriteTokens: usage?.cacheWriteTokens ?? null,
      costUsd: usage?.costUsd ?? null,
      turns: usage?.turns ?? null,
      durationMs: Math.round(input.durationMs),
      longestTurnMs: usage?.longestTurnMs ?? null,
      modelMs: usage?.modelMs ?? null,
      toolMs: usage?.toolMs ?? null,
      outcome: input.outcome,
      ...(input.processId === undefined || input.processId === null ? {} : { processId: input.processId }),
      ...(input.sandboxId === undefined || input.sandboxId === null ? {} : { sandboxId: input.sandboxId }),
    };
    // docs/specs/agent-reattach.md. The running row of the session takes its end. Only a running
    // row changes, so a retry of an ended session writes nothing new.
    await this.prisma.agentSession.updateMany({
      where: { tenantId: input.tenantId, idempotencyKey: input.idempotencyKey, outcome: "running" },
      data: ended,
    });
    // A retried Temporal activity records the same session again with the same key. The unique
    // constraint on (tenant, key) makes the write collide, and the upsert returns the row that
    // already exists rather than creating a second one.
    const row = await this.prisma.agentSession.upsert({
      where: { tenantId_idempotencyKey: { tenantId: input.tenantId, idempotencyKey: input.idempotencyKey } },
      update: {},
      create: {
        tenantId: input.tenantId,
        runId: input.runId,
        role: input.role,
        attempt: input.attempt,
        runner: input.runner,
        ...ended,
        idempotencyKey: input.idempotencyKey,
      },
    });
    return toRecord(row);
  }

  async start(input: StartAgentSessionInput): Promise<void> {
    // A later process of the same session names itself on the running row.
    const updated = await this.prisma.agentSession.updateMany({
      where: { tenantId: input.tenantId, idempotencyKey: input.idempotencyKey, outcome: "running" },
      data: { processId: input.processId, sandboxId: input.sandboxId, processStartedAt: input.processStartedAt },
    });
    if (updated.count > 0) return;
    // A row that already ended stays as it is: the upsert then changes nothing.
    await this.prisma.agentSession.upsert({
      where: { tenantId_idempotencyKey: { tenantId: input.tenantId, idempotencyKey: input.idempotencyKey } },
      update: {},
      create: {
        tenantId: input.tenantId,
        runId: input.runId,
        role: input.role,
        attempt: input.attempt,
        runner: input.runner,
        durationMs: null,
        outcome: "running",
        processId: input.processId,
        sandboxId: input.sandboxId,
        processStartedAt: input.processStartedAt,
        idempotencyKey: input.idempotencyKey,
      },
    });
  }

  async findRunning(tenantId: string, idempotencyKey: string): Promise<RunningAgentSession | null> {
    const row = await this.prisma.agentSession.findFirst({ where: { tenantId, idempotencyKey, outcome: "running", processId: { not: null } } });
    return row === null ? null : runningOf(row);
  }

  async newestRunning(tenantId: string, runId: string, role: AgentSessionRole, attempt: number): Promise<RunningAgentSession | null> {
    const row = await this.prisma.agentSession.findFirst({
      where: { tenantId, runId, role, attempt, outcome: "running", processId: { not: null } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    return row === null ? null : runningOf(row);
  }

  async closeRunning(tenantId: string, runId: string, processId: string): Promise<void> {
    const rows = await this.prisma.agentSession.findMany({ where: { tenantId, runId, processId, outcome: "running" }, select: { id: true, createdAt: true } });
    for (const row of rows) {
      await this.prisma.agentSession.updateMany({
        where: { id: row.id, outcome: "running" },
        data: { outcome: "failed", durationMs: Math.max(0, Date.now() - row.createdAt.getTime()) },
      });
    }
  }

  async listForRun(tenantId: string, runId: string): Promise<AgentSessionRecord[]> {
    // The tenant filter is part of the query. SDD section 52 forbids relying on the caller.
    const rows = await this.prisma.agentSession.findMany({
      where: { tenantId, runId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return rows.map(toRecord);
  }

  async runCost(tenantId: string, runId: string, excludeKeys: readonly string[] = []): Promise<RunCost> {
    // docs/specs/cost-limits.md. The cap is read now, so a raise during the run counts at the next session.
    const run = await this.prisma.run.findFirst({
      where: { id: runId, tenantId },
      select: { recoveryOfRunId: true, product: { select: { maxRunCostUsd: true } } },
    });
    const sum = await this.prisma.agentSession.aggregate({
      where: { tenantId, runId, ...(excludeKeys.length === 0 ? {} : { idempotencyKey: { notIn: [...excludeKeys] } }) },
      _sum: { costUsd: true },
    });
    const spentUsd = sum._sum.costUsd ?? 0;
    const capUsd = run?.product.maxRunCostUsd ?? null;
    if (capUsd === null || run === null || run.recoveryOfRunId === null) return { capUsd, spentUsd };
    // docs/specs/unattended-runs.md. The cost cap of a recovery run is what the failed run left.
    const failed = await this.prisma.agentSession.aggregate({ where: { tenantId, runId: run.recoveryOfRunId }, _sum: { costUsd: true } });
    return { capUsd: Math.max(0, capUsd - (failed._sum.costUsd ?? 0)), spentUsd };
  }

  async listRecentForProduct(tenantId: string, productId: string, limit: number): Promise<AgentSessionRecord[]> {
    // The tenant filter sits on the session and on its Run. SDD section 52.
    const rows = await this.prisma.agentSession.findMany({
      where: { tenantId, run: { tenantId, productId, ...NO_BACKGROUND_RUN } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit,
    });
    return rows.map(toRecord);
  }
}

interface Row {
  id: string;
  tenantId: string;
  runId: string;
  role: string;
  attempt: number;
  runner: string;
  cliSessionId: string | null;
  model: string | null;
  effort: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  costUsd: number | null;
  turns: number | null;
  durationMs: number | null;
  longestTurnMs: number | null;
  modelMs: number | null;
  toolMs: number | null;
  outcome: string;
  idempotencyKey: string;
  processId: string | null;
  sandboxId: string | null;
  processStartedAt: Date | null;
  createdAt: Date;
}

const runningOf = (row: Row): RunningAgentSession => ({
  idempotencyKey: row.idempotencyKey,
  processId: row.processId ?? "",
  sandboxId: row.sandboxId,
  processStartedAt: row.processStartedAt,
  createdAt: row.createdAt,
});

// This store is the only writer of the table, and it writes only the declared roles and
// outcomes. The casts below assume that rather than check it at run time.
const toRecord = (row: Row): AgentSessionRecord => {
  const usageFields = [
    row.inputTokens,
    row.outputTokens,
    row.reasoningTokens,
    row.cacheReadTokens,
    row.cacheWriteTokens,
    row.costUsd,
    row.turns,
    row.longestTurnMs,
    row.modelMs,
    row.toolMs,
  ];
  return {
    id: row.id,
    tenantId: row.tenantId,
    runId: row.runId,
    role: row.role as AgentSessionRole,
    attempt: row.attempt,
    runner: row.runner,
    cliSessionId: row.cliSessionId,
    model: row.model,
    effort: row.effort,
    // A row with every usage field null is a session the CLI left no record for.
    usage: usageFields.every((value) => value === null)
      ? null
      : {
          inputTokens: row.inputTokens,
          outputTokens: row.outputTokens,
          reasoningTokens: row.reasoningTokens,
          cacheReadTokens: row.cacheReadTokens,
          cacheWriteTokens: row.cacheWriteTokens,
          costUsd: row.costUsd,
          turns: row.turns,
          longestTurnMs: row.longestTurnMs,
          modelMs: row.modelMs,
          toolMs: row.toolMs,
        },
    durationMs: row.durationMs,
    outcome: row.outcome as AgentSessionOutcome,
    idempotencyKey: row.idempotencyKey,
    processId: row.processId,
    sandboxId: row.sandboxId,
    createdAt: row.createdAt,
  };
};
