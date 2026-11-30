import type {
  AgentSessionRecord,
  AgentSessionRole,
  AgentSessionStore,
  RecordAgentSessionInput,
  RunningAgentSession,
  StartAgentSessionInput,
} from "~/domain/runs/agent-session.js";

/**
 * An in-memory `AgentSessionStore` for a unit test. It upserts on the idempotency key, and a
 * running row takes the end of its session, the same way `PrismaAgentSessionStore` does.
 */
export class MemoryAgentSessionStore implements AgentSessionStore {
  readonly rows: AgentSessionRecord[] = [];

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
      if (existing.outcome === "running") Object.assign(existing, { processId: input.processId, sandboxId: input.sandboxId });
      return Promise.resolve();
    }
    this.rows.push({
      id: `session-${this.rows.length + 1}`,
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
    return Promise.resolve(row === undefined || row.outcome !== "running" || row.processId === null ? null : runningOf(row));
  }

  newestRunning(tenantId: string, runId: string, role: AgentSessionRole, attempt: number): Promise<RunningAgentSession | null> {
    const row = this.rows
      .filter((each) => each.tenantId === tenantId && each.runId === runId && each.role === role && each.attempt === attempt && each.outcome === "running" && each.processId !== null)
      .at(-1);
    return Promise.resolve(row === undefined ? null : runningOf(row));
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

  listForRun(tenantId: string, runId: string): Promise<AgentSessionRecord[]> {
    return Promise.resolve(this.rows.filter((row) => row.tenantId === tenantId && row.runId === runId));
  }
}

const runningOf = (row: AgentSessionRecord): RunningAgentSession => ({
  idempotencyKey: row.idempotencyKey,
  processId: row.processId ?? "",
  sandboxId: row.sandboxId,
  createdAt: row.createdAt,
});
