import type {
  AgentSessionRecord,
  AgentSessionRole,
  AgentSessionStore,
  RecordAgentSessionInput,
  RunningAgentSession,
  StartAgentSessionInput,
} from "~/domain/runs/agent-session.js";
import type { RunCost } from "~/domain/runs/cost-limits.js";

/**
 * An in-memory `AgentSessionStore` for a unit test. It upserts on the idempotency key, and a
 * running row takes the end of its session, the same way `PrismaAgentSessionStore` does.
 */
export class MemoryAgentSessionStore implements AgentSessionStore {
  readonly rows: AgentSessionRecord[] = [];
  /** DI-21.272. The start time of the last process of each row, by row id. */
  private readonly processStarts = new Map<string, Date>();

  private find(tenantId: string, idempotencyKey: string): AgentSessionRecord | undefined {
    return this.rows.find((row) => row.tenantId === tenantId && row.idempotencyKey === idempotencyKey);
  }

  record(input: RecordAgentSessionInput): Promise<AgentSessionRecord> {
    const existing = this.find(input.tenantId, input.idempotencyKey);
    const ended = { ...input, processId: input.processId ?? existing?.processId ?? null, sandboxId: input.sandboxId ?? existing?.sandboxId ?? null };
    if (existing !== undefined) {
      if (existing.outcome === "running") Object.assign(existing, ended);
      return Promise.resolve(existing);
    }
    const row: AgentSessionRecord = { ...ended, id: `session-${this.rows.length + 1}`, createdAt: new Date() };
    this.rows.push(row);
    return Promise.resolve(row);
  }

  start(input: StartAgentSessionInput): Promise<void> {
    const existing = this.find(input.tenantId, input.idempotencyKey);
    if (existing !== undefined) {
      if (existing.outcome === "running") {
        Object.assign(existing, { processId: input.processId, sandboxId: input.sandboxId });
        this.processStarts.set(existing.id, input.processStartedAt);
      }
      return Promise.resolve();
    }
    const id = `session-${this.rows.length + 1}`;
    this.processStarts.set(id, input.processStartedAt);
    this.rows.push({
      id,
      tenantId: input.tenantId,
      runId: input.runId,
      role: input.role,
      attempt: input.attempt,
      runner: input.runner,
      cliSessionId: null,
      model: null,
      effort: null,
      usage: null,
      durationMs: null,
      outcome: "running",
      idempotencyKey: input.idempotencyKey,
      processId: input.processId,
      sandboxId: input.sandboxId,
      createdAt: new Date(),
    });
    return Promise.resolve();
  }

  findRunning(tenantId: string, idempotencyKey: string): Promise<RunningAgentSession | null> {
    const row = this.find(tenantId, idempotencyKey);
    return Promise.resolve(row === undefined || row.outcome !== "running" || row.processId === null ? null : this.runningOf(row));
  }

  newestRunning(tenantId: string, runId: string, role: AgentSessionRole, attempt: number): Promise<RunningAgentSession | null> {
    const row = this.rows
      .filter((each) => each.tenantId === tenantId && each.runId === runId && each.role === role && each.attempt === attempt && each.outcome === "running" && each.processId !== null)
      .at(-1);
    return Promise.resolve(row === undefined ? null : this.runningOf(row));
  }

  closeRunning(tenantId: string, runId: string, processId: string): Promise<void> {
    for (const row of this.rows) {
      if (row.tenantId === tenantId && row.runId === runId && row.processId === processId && row.outcome === "running") {
        row.outcome = "failed";
        row.durationMs = Math.max(0, Date.now() - row.createdAt.getTime());
      }
    }
    return Promise.resolve();
  }

  private runningOf(row: AgentSessionRecord): RunningAgentSession {
    return {
      idempotencyKey: row.idempotencyKey,
      processId: row.processId ?? "",
      sandboxId: row.sandboxId,
      processStartedAt: this.processStarts.get(row.id) ?? null,
      createdAt: row.createdAt,
    };
  }

  /** docs/specs/cost-limits.md. The cost cap a test sets. Null means no cap. */
  capUsd: number | null = null;

  runCost(tenantId: string, runId: string, excludeKeys: readonly string[] = []): Promise<RunCost> {
    const spentUsd = this.rows
      .filter((row) => row.tenantId === tenantId && row.runId === runId && !excludeKeys.includes(row.idempotencyKey))
      .reduce((sum, row) => sum + (row.usage?.costUsd ?? 0), 0);
    return Promise.resolve({ capUsd: this.capUsd, spentUsd });
  }

  listForRun(tenantId: string, runId: string): Promise<AgentSessionRecord[]> {
    return Promise.resolve(this.rows.filter((row) => row.tenantId === tenantId && row.runId === runId));
  }
}
