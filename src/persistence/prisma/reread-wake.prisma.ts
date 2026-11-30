import type { FactoreePrismaClient } from "./client.js";
import type { RereadWakeStore } from "~/domain/pull-requests/reread-wake.js";

/** docs/specs/webhook-recovery.md, DI-21.267. The open pull requests whose PR workflow got no wake-up yet. */
export class PrismaRereadWakeStore implements RereadWakeStore {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  async listUnwoken(limit: number): Promise<Array<{ id: string; workflowId: string }>> {
    return await this.prisma.pullRequest.findMany({
      where: { state: "open", rereadWokenAt: null },
      orderBy: { createdAt: "asc" },
      take: limit,
      select: { id: true, workflowId: true },
    });
  }

  async markWoken(id: string, at: Date): Promise<void> {
    await this.prisma.pullRequest.updateMany({ where: { id }, data: { rereadWokenAt: at } });
  }
}
