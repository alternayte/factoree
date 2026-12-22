import type { FactoreePrismaClient } from "./client.js";
import type { HeldFailurePost, RecoveryPlan, RecoveryRunStore, RecoveryState } from "~/domain/runs/recovery-run.js";
import type { WaitingRun } from "~/domain/runs/blocker-wait.js";
import type { RunStatus } from "~/domain/runs/run-status.js";
import type { AgentRunWorkflowInput } from "~/workflows/agent-run.workflow.js";
import type { Prisma } from "@prisma/client";
import { buildInfo } from "~/config/build-info.js";
import { toWaiting, waitingSelect } from "./waiting-run.prisma.js";

const RECOVERY = "WAITING_FOR_RECOVERY";
/** A recovery run with no workflow yet: before its start time, or held for the update or the budget. */
const PENDING = [RECOVERY, "WAITING_FOR_UPDATE", "WAITING_FOR_BUDGET"];
const PLANNED: RecoveryState = "planned";

/** The failed runs whose failure post a recovery run held back and that run cannot start now. */
const HELD = {
  recoveryState: PLANNED,
  recoveryRun: { is: { OR: [{ status: "WAITING_FOR_BUDGET" }, { status: "CANCELLED", startedAt: null }] } },
} satisfies Prisma.RunWhereInput;
/** The longest time of one post to Linear with its retries. After it the lock ends, and a later sweep posts. */
const POST_TIMEOUT_MS = 120_000;

const none = (reason: string): RecoveryPlan => ({ kind: "none", reason });

/**
 * docs/specs/unattended-runs.md, DI-21.510. The recovery run is a Run row. Each decision locks the
 * failed run first, so the plan of a recovery run and a human reply exclude each other.
 */
export class PrismaRecoveryRunStore implements RecoveryRunStore {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  async plan(input: { tenantId: string; failedRunId: string; startInput: AgentRunWorkflowInput; workflowId: string; dueAt: Date }): Promise<RecoveryPlan> {
    return await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Run" WHERE "id" = ${input.failedRunId} FOR UPDATE`;
      const failed = await tx.run.findFirst({
        where: { id: input.failedRunId, tenantId: input.tenantId },
        select: {
          productId: true,
          status: true,
          linearIssueId: true,
          linearAgentSessionId: true,
          autonomyLevel: true,
          workItemTitle: true,
          workItemUrl: true,
          recoveryOfRunId: true,
          recoveryState: true,
          recoveryRun: { select: { id: true, temporalWorkflowId: true } },
          product: { select: { maxRunCostUsd: true } },
          targets: { select: { pullRequestUrl: true } },
        },
      });
      if (failed === null) return none("the run does not exist");
      if (failed.recoveryRun !== null) return { kind: "planned", runId: failed.recoveryRun.id, workflowId: failed.recoveryRun.temporalWorkflowId };
      if (failed.recoveryOfRunId !== null) return none("the run is a recovery run");
      if (failed.recoveryState !== null) return none("a human reply took over");
      if (failed.status !== "FAILED") return none(`the run is ${failed.status}`);
      if (failed.targets.length > 1) return none("the run is a change set");
      if (failed.targets.some((target) => target.pullRequestUrl !== null)) return none("the run has a pull request");
      const capUsd = failed.product.maxRunCostUsd;
      if (capUsd !== null) {
        const spent = await tx.agentSession.aggregate({ where: { tenantId: input.tenantId, runId: input.failedRunId }, _sum: { costUsd: true } });
        if ((spent._sum.costUsd ?? 0) >= capUsd) return none("the run left nothing of its cost cap");
      }
      const recovery = await tx.run.create({
        data: {
          tenantId: input.tenantId,
          productId: failed.productId,
          linearIssueId: failed.linearIssueId,
          linearAgentSessionId: failed.linearAgentSessionId,
          temporalWorkflowId: input.workflowId,
          autonomyLevel: input.startInput.autonomyLevel,
          workItemTitle: failed.workItemTitle,
          workItemUrl: failed.workItemUrl,
          status: RECOVERY,
          recoveryOfRunId: input.failedRunId,
          recoveryDueAt: input.dueAt,
          waitingStartInput: input.startInput as unknown as Prisma.InputJsonValue,
          factoreeVersion: buildInfo.version,
          factoreeCommit: buildInfo.commit,
        },
        select: { id: true },
      });
      await tx.run.update({ where: { id: input.failedRunId }, data: { recoveryState: PLANNED } });
      return { kind: "planned", runId: recovery.id, workflowId: input.workflowId };
    });
  }

  async listDue(now: Date, runId?: string): Promise<WaitingRun[]> {
    const rows = await this.prisma.run.findMany({
      where: { status: RECOVERY, recoveryDueAt: { lte: now }, ...(runId === undefined ? {} : { id: runId }) },
      orderBy: [{ recoveryDueAt: "asc" }, { id: "asc" }],
      select: waitingSelect,
    });
    return rows.flatMap((row) => toWaiting(row) ?? []);
  }

  async listHeldFailurePosts(): Promise<HeldFailurePost[]> {
    const rows = await this.prisma.run.findMany({
      where: HELD,
      orderBy: [{ completedAt: "asc" }, { id: "asc" }],
      select: { id: true, tenantId: true, linearAgentSessionId: true, failureMessage: true },
    });
    return rows.map((row) => ({
      tenantId: row.tenantId,
      runId: row.id,
      linearAgentSessionId: row.linearAgentSessionId,
      failureMessage: row.failureMessage ?? "The run failed.",
    }));
  }

  async sendHeldFailurePost(runId: string, post: () => Promise<void>): Promise<boolean> {
    return await this.prisma.$transaction(
      async (tx) => {
        // An advisory lock and not a row lock: a human reply never waits for Linear.
        const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtext(${`recovery-post:${runId}`})) AS "locked"`;
        if (lock?.locked !== true || (await tx.run.count({ where: { ...HELD, id: runId } })) === 0) return false;
        await post();
        await tx.run.updateMany({ where: { id: runId, recoveryState: PLANNED }, data: { recoveryState: "posted" satisfies RecoveryState } });
        return true;
      },
      { maxWait: 10_000, timeout: POST_TIMEOUT_MS },
    );
  }

  async takeReply(tenantId: string, latestRunId: string, at: Date): Promise<{ id: string; status: RunStatus; temporalWorkflowId: string } | null> {
    return await this.prisma.$transaction(async (tx) => {
      const select = { id: true, status: true, temporalWorkflowId: true } as const;
      const latest = await tx.run.findFirst({ where: { id: latestRunId, tenantId }, select: { recoveryOfRunId: true } });
      if (latest === null) return null;
      const failedRunId = latest.recoveryOfRunId ?? latestRunId;
      await tx.$queryRaw`SELECT "id" FROM "Run" WHERE "id" = ${failedRunId} FOR UPDATE`;
      const failed = await tx.run.findUniqueOrThrow({ where: { id: failedRunId }, select });
      const answer = (row: { id: string; status: string; temporalWorkflowId: string }) => ({ ...row, status: row.status as RunStatus });
      // The status condition makes this cancel and the adoption by the workflow exclude each other.
      await tx.run.updateMany({
        where: { recoveryOfRunId: failedRunId, status: { in: PENDING } },
        data: { status: "CANCELLED", completedAt: at, failureMessage: "A human reply started a follow-up run, so this recovery run did not start." },
      });
      const recovery = await tx.run.findUnique({ where: { recoveryOfRunId: failedRunId }, select: { ...select, startedAt: true } });
      if (recovery !== null && !(recovery.status === "CANCELLED" && recovery.startedAt === null)) {
        return answer({ id: recovery.id, status: recovery.status, temporalWorkflowId: recovery.temporalWorkflowId });
      }
      if (failed.status === "FAILED") await tx.run.update({ where: { id: failedRunId }, data: { recoveryState: "closed" satisfies RecoveryState } });
      return answer(failed);
    });
  }
}
