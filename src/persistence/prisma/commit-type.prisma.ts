import { COMMIT_TYPES, type CommitType } from "~/domain/publishing/commit-types.js";
import type { CommitTypeStore } from "~/domain/publishing/commit-type-store.js";
import type { FactoreePrismaClient } from "./client.js";

const typeOf = (value: string | null | undefined): CommitType | null =>
  value !== null && value !== undefined && (COMMIT_TYPES as readonly string[]).includes(value) ? (value as CommitType) : null;

/** docs/specs/commit-format.md. The frozen change type, kept on the run row. */
export class PrismaCommitTypeStore implements CommitTypeStore {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  async record(tenantId: string, runId: string, type: CommitType): Promise<void> {
    await this.prisma.run.updateMany({ where: { id: runId, tenantId }, data: { commitType: type } });
  }

  async ofRun(tenantId: string, runId: string): Promise<CommitType | null> {
    const run = await this.prisma.run.findFirst({ where: { id: runId, tenantId }, select: { commitType: true } });
    return typeOf(run?.commitType);
  }

  async ofPullRequest(tenantId: string, repositoryFullName: string, number: number): Promise<CommitType | null> {
    const pullRequest = await this.prisma.pullRequest.findFirst({
      where: { tenantId, number, repository: { fullName: { equals: repositoryFullName, mode: "insensitive" } } },
      select: { originRun: { select: { commitType: true } } },
    });
    return typeOf(pullRequest?.originRun.commitType);
  }
}
