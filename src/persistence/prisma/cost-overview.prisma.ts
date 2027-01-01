import { Prisma } from "@prisma/client";
import type { BackgroundSessionRole } from "~/domain/runs/agent-session.js";
import type { FactoreePrismaClient } from "./client.js";
import type { CostLimitChange, CostOverviewReader, SessionCostSample } from "~/domain/runs/cost-overview.js";
import { NO_BACKGROUND_RUN } from "./background-run.js";

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

const numberOrNull = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** A session model matches the role's model: the same id, or a Claude Code alias inside the reported id. */
const modelMatches = (reported: string | null, configured: string | null): boolean =>
  configured === null || (reported !== null && (reported === configured || reported.includes(configured)));

/** The newest sessions one check reads. A product page needs the newest match only. */
const SAMPLE = 50;

/** docs/specs/cost-limits.md. What the product page reads about the cost limits besides the spend. */
export class PrismaCostOverview implements CostOverviewReader {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  async newestFinishedSession(tenantId: string, productId: string, role: string, runner: string, model: string | null): Promise<SessionCostSample | null> {
    // The tenant filter sits on the session and on its Run. SDD section 52. The models of a benchmark are not the ones of the product.
    const rows = await this.prisma.agentSession.findMany({
      where: { tenantId, run: { tenantId, productId, ...NO_BACKGROUND_RUN }, runner, outcome: "finished", ...(model === null ? { role } : {}) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: SAMPLE,
      select: { model: true, costUsd: true, createdAt: true },
    });
    const row = rows.find((candidate) => modelMatches(candidate.model, model));
    return row === undefined ? null : { model: row.model, costUsd: row.costUsd, at: row.createdAt };
  }

  async newestBackgroundSession(tenantId: string, productId: string, role: BackgroundSessionRole, runner: string, model: string | null): Promise<SessionCostSample | null> {
    if (role !== "investigator") {
      const session = await this.prisma.qaSession.findFirst({
        where: { tenantId, productId, role, runner, status: "finished", ...(model === null ? {} : { model }) },
        orderBy: { startedAt: "desc" },
        select: { model: true, costUsd: true, startedAt: true },
      });
      return session === null ? null : { model: session.model, costUsd: session.costUsd, at: session.startedAt };
    }
    const row = await this.prisma.errorInvestigation.findFirst({
      where: { tenantId, productId, runner, status: "finished", ...(model === null ? {} : { model }) },
      orderBy: { startedAt: "desc" },
      select: { model: true, costUsd: true, startedAt: true },
    });
    return row === null ? null : { model: row.model, costUsd: row.costUsd, at: row.startedAt };
  }

  async newestFinishedSetupSession(tenantId: string, productId: string, runner: string, model: string | null): Promise<SessionCostSample | null> {
    const rows = await this.prisma.repositorySetup.findMany({
      where: { tenantId, productId, sessionUsage: { not: Prisma.DbNull } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: SAMPLE,
      select: { sessionUsage: true, createdAt: true },
    });
    for (const row of rows) {
      const usage = row.sessionUsage;
      if (!isRecord(usage) || usage["runner"] !== runner || usage["outcome"] !== "finished") continue;
      const reported = typeof usage["model"] === "string" ? usage["model"] : null;
      if (!modelMatches(reported, model)) continue;
      return { model: reported, costUsd: numberOrNull(usage["costUsd"]), at: row.createdAt };
    }
    return null;
  }

  async history(tenantId: string, productId: string, fields: readonly string[]): Promise<CostLimitChange[]> {
    const rows = await this.prisma.productPolicyChange.findMany({
      where: { tenantId, productId, field: { in: [...fields] } },
      orderBy: [{ changedAt: "desc" }, { id: "desc" }],
      take: SAMPLE,
    });
    const userIds = [...new Set(rows.flatMap((row) => (row.changedBy === null || row.changedBy.startsWith("api-key:") ? [] : [row.changedBy])))];
    const users = userIds.length === 0 ? [] : await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true } });
    const names = new Map(users.map((user) => [user.id, user.name.trim() || user.email]));
    return rows.map((row) => ({
      field: row.field,
      oldValue: numberOrNull(row.oldValue),
      newValue: numberOrNull(row.newValue),
      changedBy: row.changedBy === null ? null : row.changedBy.startsWith("api-key:") ? `API key ${row.changedBy.slice("api-key:".length)}` : (names.get(row.changedBy) ?? row.changedBy),
      changedAt: row.changedAt,
    }));
  }
}
