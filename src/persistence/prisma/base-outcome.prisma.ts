import type { Prisma, PrismaClient } from "@prisma/client";
import { isBaseOutcome, type BaseOutcomeRecord, type BaseOutcomeStore } from "~/domain/validation/base-run.js";

/** docs/specs/proof-without-a-page.md. The base outcomes of each run, one row per assertion, attempt and round. */
export class PrismaBaseOutcomeStore implements BaseOutcomeStore {
  constructor(private readonly prisma: PrismaClient) {}

  async save(tenantId: string, runId: string, rows: readonly BaseOutcomeRecord[]): Promise<void> {
    if (rows.length === 0) return;
    // A retry of the activity presents the same rows, and the unique key keeps the first write.
    await this.prisma.validationBaseOutcome.createMany({
      data: rows.map((row) => ({
        tenantId,
        runId,
        validationAssertionId: row.validationAssertionId,
        assertionKey: row.assertionKey,
        attempt: row.attempt,
        round: row.round,
        outcome: row.outcome,
        buildNotChecked: row.buildNotChecked,
        reason: row.reason,
        evidence: row.evidence as Prisma.InputJsonValue,
      })),
      skipDuplicates: true,
    });
  }

  async list(tenantId: string, runId: string): Promise<BaseOutcomeRecord[]> {
    const rows = await this.prisma.validationBaseOutcome.findMany({
      where: { tenantId, runId },
      orderBy: [{ attempt: "asc" }, { round: "asc" }, { createdAt: "asc" }],
    });
    return rows.flatMap((row) =>
      isBaseOutcome(row.outcome)
        ? [
            {
              assertionKey: row.assertionKey,
              validationAssertionId: row.validationAssertionId,
              attempt: row.attempt,
              round: row.round,
              outcome: row.outcome,
              buildNotChecked: row.buildNotChecked,
              reason: row.reason,
              evidence: (row.evidence ?? {}) as Record<string, unknown>,
            },
          ]
        : [],
    );
  }
}
