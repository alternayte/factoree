import { Prisma } from "@prisma/client";
import {
  prProofModeOf,
  prProofRunWorkflowId,
  type FrozenRemarks,
  type PrProofConclusion,
  type PrProofMode,
  type PrProofStatus,
  type PrProofTrigger,
  type ProofIssue,
} from "~/domain/pr-proof/pr-proof.js";
import type { PrProofReport } from "~/domain/pr-proof/proof-result.js";
import type { FactoreeBuild } from "~/domain/runs/run-repository.js";
import type { RunStatus } from "~/domain/runs/run-status.js";
import type { FactoreePrismaClient } from "./client.js";

export interface PrProofRepository {
  id: string;
  tenantId: string;
  productId: string;
  fullName: string;
  githubInstallationId: string;
  mode: PrProofMode;
  failsCheck: boolean;
  /** False when the setup is not merged, or the repository is no member of its product. */
  ready: boolean;
  /** The Linear team key of the product. Only its issues can hold the requirements. */
  teamKey: string;
}

export interface PrProofRecord {
  id: string;
  tenantId: string;
  productId: string;
  repositoryId: string;
  number: number;
  title: string;
  url: string;
  headSha: string;
  mergeBaseSha: string | null;
  trigger: PrProofTrigger;
  askedBy: string | null;
  issue: ProofIssue | null;
  issueEdited: boolean;
  status: PrProofStatus;
  conclusion: PrProofConclusion | null;
  result: string | null;
  report: PrProofReport | null;
  remarks: FrozenRemarks | null;
  contractRunId: string | null;
  commentId: string | null;
  createdAt: Date;
  endedAt: Date | null;
}

/** One line of the page of a repository. */
export type PrProofView = Pick<PrProofRecord, "id" | "number" | "title" | "url" | "headSha" | "trigger" | "askedBy" | "status" | "conclusion" | "result" | "createdAt" | "endedAt"> & {
  issue: { reference: string; url: string } | null;
  /** The sum of the sessions of its starts, or null when a session recorded no cost. */
  costUsd: number | null;
};

const LIVE: PrProofStatus[] = ["waiting", "running"];
const PAGE = 50;

const toRecord = (row: Prisma.PrProofGetPayload<object>): PrProofRecord => ({
  id: row.id,
  tenantId: row.tenantId,
  productId: row.productId,
  repositoryId: row.repositoryId,
  number: row.number,
  title: row.title,
  url: row.url,
  headSha: row.headSha,
  mergeBaseSha: row.mergeBaseSha,
  trigger: row.trigger as PrProofTrigger,
  askedBy: row.askedBy,
  issue: row.issue as unknown as ProofIssue | null,
  issueEdited: row.issueEdited,
  status: row.status as PrProofStatus,
  conclusion: row.conclusion as PrProofConclusion | null,
  result: row.result,
  report: row.report as unknown as PrProofReport | null,
  remarks: row.remarks as unknown as FrozenRemarks | null,
  contractRunId: row.contractRunId,
  commentId: row.commentId,
  createdAt: row.createdAt,
  endedAt: row.endedAt,
});

const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

/** docs/specs/pr-proof.md. The PR proofs, one row per proof of one head. */
export class PrismaPrProofStore {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  async repository(repositoryId: string): Promise<PrProofRepository | null> {
    const row = await this.prisma.repository.findUnique({ where: { id: repositoryId }, include: { product: { select: { linearTeamKey: true } } } });
    return row === null
      ? null
      : {
          id: row.id,
          tenantId: row.tenantId,
          productId: row.productId,
          fullName: row.fullName,
          githubInstallationId: row.githubInstallationId,
          mode: prProofModeOf(row.prProofMode),
          failsCheck: row.prProofFailsCheck,
          ready: row.absentSince === null && row.membership === "accepted",
          teamKey: row.product.linearTeamKey,
        };
  }

  /** The repository of a webhook event and its setting, or null when no product holds it. */
  async modeOf(tenantId: string, fullName: string): Promise<{ repositoryId: string; mode: PrProofMode } | null> {
    const row = await this.prisma.repository.findUnique({ where: { tenantId_fullName: { tenantId, fullName } }, select: { id: true, prProofMode: true } });
    return row === null ? null : { repositoryId: row.id, mode: prProofModeOf(row.prProofMode) };
  }

  /** Writes the two settings of a repository. False when the product holds no such repository. */
  async updateSettings(input: { tenantId: string; productId: string; repositoryId: string; mode: PrProofMode; failsCheck: boolean }): Promise<boolean> {
    const { count } = await this.prisma.repository.updateMany({
      where: { id: input.repositoryId, tenantId: input.tenantId, productId: input.productId },
      data: { prProofMode: input.mode, prProofFailsCheck: input.failsCheck },
    });
    return count > 0;
  }

  async proof(id: string): Promise<PrProofRecord | null> {
    const row = await this.prisma.prProof.findUnique({ where: { id } });
    return row === null ? null : toRecord(row);
  }

  async proofOfRun(runId: string): Promise<PrProofRecord | null> {
    const run = await this.prisma.run.findUnique({ where: { id: runId }, select: { prProof: true } });
    return run?.prProof ? toRecord(run.prProof) : null;
  }

  /** Every proof of one pull request without its report, newest first. */
  async ofPullRequest(repositoryId: string, number: number): Promise<Array<Omit<PrProofRecord, "report">>> {
    return (await this.prisma.prProof.findMany({ where: { repositoryId, number }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], omit: { report: true } })).map((row) => toRecord({ ...row, report: null }));
  }

  async newest(repositoryId: string, number: number): Promise<PrProofRecord | null> {
    const row = await this.prisma.prProof.findFirst({ where: { repositoryId, number }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
    return row === null ? null : toRecord(row);
  }

  /** Writes a new proof and ends each other live one of the pull request. */
  async create(
    input: Omit<PrProofRecord, "conclusion" | "result" | "report" | "remarks" | "contractRunId" | "createdAt" | "endedAt" | "status"> & { ended?: { conclusion: PrProofConclusion; result: string } },
  ): Promise<void> {
    const { ended, issue, ...fields } = input;
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.prProof.updateMany({
        where: { repositoryId: input.repositoryId, number: input.number, status: { in: LIVE } },
        data: { status: "cancelled", result: "A newer proof of this pull request started.", endedAt: now },
      }),
      this.prisma.prProof.create({
        data: {
          ...fields,
          issue: issue === null ? Prisma.DbNull : json(issue),
          ...(ended === undefined ? { status: "waiting" } : { status: "finished", conclusion: ended.conclusion, result: ended.result, endedAt: now }),
        },
      }),
    ]);
  }

  async setComment(id: string, commentId: string): Promise<void> {
    await this.prisma.prProof.update({ where: { id }, data: { commentId } });
  }

  /** The newest live proof of a pull request ends as cancelled. Null when none is live. */
  async cancelLive(repositoryId: string, number: number, reason: string): Promise<PrProofRecord | null> {
    const live = await this.prisma.prProof.findFirst({ where: { repositoryId, number, status: { in: LIVE } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
    if (live === null) return null;
    const { count } = await this.prisma.prProof.updateMany({ where: { id: live.id, status: { in: LIVE } }, data: { status: "cancelled", result: reason, endedAt: new Date() } });
    return count === 0 ? null : toRecord(live);
  }

  async isStarted(runId: string): Promise<boolean> {
    return (await this.prisma.run.count({ where: { id: runId } })) > 0;
  }

  /** Creates the run of one start. False when the proof ended in between. */
  async startRun(input: { proofId: string; runId: string; sandboxProviderId: string | null; build: FactoreeBuild }): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.prProof.updateMany({ where: { id: input.proofId, status: { in: LIVE } }, data: { status: "running" } });
      if (count === 0) return false;
      const proof = await tx.prProof.findUniqueOrThrow({ where: { id: input.proofId } });
      const issue = proof.issue as unknown as ProofIssue | null;
      await tx.run.create({
        data: {
          id: input.runId,
          tenantId: proof.tenantId,
          productId: proof.productId,
          prProofId: proof.id,
          linearIssueId: null,
          linearAgentSessionId: input.runId,
          temporalWorkflowId: prProofRunWorkflowId(input.runId),
          status: "RECEIVED",
          autonomyLevel: "L3",
          workItemTitle: issue?.title ?? proof.title,
          sandboxProviderId: input.sandboxProviderId,
          factoreeVersion: input.build.version,
          factoreeCommit: input.build.commit,
          targets: { create: { tenantId: proof.tenantId, repositoryId: proof.repositoryId, selectionReason: `Pull request #${String(proof.number)} changes it.`, baseSha: proof.mergeBaseSha } },
        },
      });
      return true;
    });
  }

  async markTaken(runId: string): Promise<void> {
    await this.prisma.prProof.updateMany({ where: { runs: { some: { id: runId } } }, data: { takenRunId: runId } });
  }

  /** True when a run of the product took the sandbox of this start. */
  async isTaken(runId: string): Promise<boolean> {
    return (await this.prisma.prProof.count({ where: { takenRunId: runId } })) > 0;
  }

  /** The criteria of the issue froze. A start that opens again keeps the first ones. */
  async freeze(proofId: string, remarks: FrozenRemarks, contractRunId: string | null): Promise<void> {
    await this.prisma.prProof.update({ where: { id: proofId }, data: { remarks: json(remarks), contractRunId } });
  }

  /** How one start ended. `starts` counts it. */
  async endOf(runId: string): Promise<{ proof: PrProofRecord; taken: boolean; starts: number; status: RunStatus; failureMessage: string | null; sandbox: { id: string; adapter: string } | null }> {
    const run = await this.prisma.run.findUniqueOrThrow({ where: { id: runId }, include: { prProof: { include: { _count: { select: { runs: true } } } } } });
    if (run.prProof === null) throw new Error(`the run ${runId} is no PR proof`);
    return {
      proof: toRecord(run.prProof),
      taken: run.prProof.takenRunId === runId,
      starts: run.prProof._count.runs,
      status: run.status as RunStatus,
      failureMessage: run.failureMessage,
      sandbox: run.spriteId === null || run.spriteAdapter === null ? null : { id: run.spriteId, adapter: run.spriteAdapter },
    };
  }

  /** The proof waits for a sandbox again, after a run took its own. */
  async waitAgain(proofId: string): Promise<void> {
    await this.prisma.prProof.updateMany({ where: { id: proofId, status: "running" }, data: { status: "waiting" } });
  }

  /** Writes the result. False when the proof ended already, such as by a new push. */
  async finish(proofId: string, end: { conclusion: PrProofConclusion; result: string; report: PrProofReport | null }): Promise<boolean> {
    const { count } = await this.prisma.prProof.updateMany({
      where: { id: proofId, status: { in: LIVE } },
      data: { status: "finished", conclusion: end.conclusion, result: end.result, report: end.report === null ? Prisma.DbNull : json(end.report), endedAt: new Date() },
    });
    return count > 0;
  }

  /** The patch of a pull request has no use after its proof. */
  async dropPatch(runId: string): Promise<void> {
    await this.prisma.runTarget.updateMany({ where: { runId }, data: { lastPatchBase64: null } });
  }

  /** One page of the proofs of a repository, newest first. `cursor` is the id of the last one that the page showed. */
  async list(input: { tenantId: string; productId: string; repositoryId: string; cursor: string | null }): Promise<{ proofs: PrProofView[]; nextCursor: string | null }> {
    const where = { tenantId: input.tenantId, productId: input.productId, repositoryId: input.repositoryId };
    // Prisma reads the row of a cursor by its id alone.
    if (input.cursor !== null && (await this.prisma.prProof.count({ where: { ...where, id: input.cursor } })) === 0) return { proofs: [], nextCursor: null };
    const rows = await this.prisma.prProof.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: PAGE + 1,
      ...(input.cursor === null ? {} : { cursor: { id: input.cursor }, skip: 1 }),
      include: { runs: { select: { agentSessions: { select: { costUsd: true } } } } },
    });
    const proofs = rows.slice(0, PAGE).map((row): PrProofView => {
      const proof = toRecord(row);
      const costs = row.runs.flatMap((run) => run.agentSessions.map((session) => session.costUsd));
      return {
        id: proof.id,
        number: proof.number,
        title: proof.title,
        url: proof.url,
        headSha: proof.headSha,
        trigger: proof.trigger,
        askedBy: proof.askedBy,
        status: proof.status,
        conclusion: proof.conclusion,
        result: proof.result,
        createdAt: proof.createdAt,
        endedAt: proof.endedAt,
        issue: proof.issue === null ? null : { reference: proof.issue.reference, url: proof.issue.url },
        costUsd: costs.some((cost) => cost === null) ? null : costs.reduce<number>((sum, cost) => sum + Number(cost), 0),
      };
    });
    return { proofs, nextCursor: rows.length > PAGE ? (proofs.at(-1)?.id ?? null) : null };
  }
}
