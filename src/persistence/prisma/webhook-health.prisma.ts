import type { FactoreePrismaClient } from "./client.js";
import type {
  WebhookHealthStore,
  WebhookRedeliveryRecord,
  WebhookSourceFacts,
  WebhookSourceName,
} from "~/domain/webhooks/webhook-health.js";

type RedeliveryRow = {
  guid: string;
  event: string;
  action: string | null;
  failedAt: Date;
  attempts: number;
  lastStatus: number;
  lastStatusAt: Date;
  lastAttemptAt: Date | null;
};

const toRecord = (row: RedeliveryRow): WebhookRedeliveryRecord => ({
  guid: row.guid,
  event: row.event,
  action: row.action,
  failedAt: row.failedAt,
  attempts: row.attempts,
  lastStatus: row.lastStatus,
  lastStatusAt: row.lastStatusAt,
  lastAttemptAt: row.lastAttemptAt,
});

/** docs/specs/webhook-recovery.md, DI-21.253 and DI-21.254. */
export class PrismaWebhookHealthStore implements WebhookHealthStore {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  async source(name: WebhookSourceName): Promise<WebhookSourceFacts> {
    const row = await this.prisma.webhookSource.findUnique({ where: { source: name } });
    return {
      lastAcceptedAt: row?.lastAcceptedAt ?? null,
      lastUnauthorizedAt: row?.lastUnauthorizedAt ?? null,
      redeliveryMark: row?.redeliveryMark ?? null,
      lastPassAt: row?.lastPassAt ?? null,
      deliveriesNotReadAt: row?.deliveriesNotReadAt ?? null,
      recordingSince: row?.createdAt ?? null,
    };
  }

  async accepted(name: WebhookSourceName, at: Date): Promise<void> {
    await this.prisma.webhookSource.upsert({ where: { source: name }, create: { source: name, lastAcceptedAt: at }, update: { lastAcceptedAt: at } });
  }

  async unauthorized(name: WebhookSourceName, at: Date): Promise<void> {
    await this.prisma.webhookSource.upsert({ where: { source: name }, create: { source: name, lastUnauthorizedAt: at }, update: { lastUnauthorizedAt: at } });
  }

  async passEnded(input: { at: Date; mark: Date | null; notRead: boolean }): Promise<void> {
    const data = { lastPassAt: input.at, redeliveryMark: input.mark, ...(input.notRead ? { deliveriesNotReadAt: input.at } : {}) };
    await this.prisma.webhookSource.upsert({ where: { source: "github" }, create: { source: "github", ...data }, update: data });
  }

  async redeliveries(guids: readonly string[]): Promise<WebhookRedeliveryRecord[]> {
    if (guids.length === 0) return [];
    return (await this.prisma.webhookRedelivery.findMany({ where: { guid: { in: [...guids] } } })).map(toRecord);
  }

  async saveRedelivery(record: WebhookRedeliveryRecord): Promise<void> {
    const { guid, ...data } = record;
    await this.prisma.webhookRedelivery.upsert({ where: { guid }, create: { guid, ...data }, update: data });
  }

  async failedSince(since: Date, limit: number): Promise<WebhookRedeliveryRecord[]> {
    return (await this.prisma.webhookRedelivery.findMany({ where: { failedAt: { gte: since } }, orderBy: { failedAt: "desc" }, take: limit })).map(toRecord);
  }

  async redeliveredSince(since: Date, limit: number): Promise<WebhookRedeliveryRecord[]> {
    return (
      await this.prisma.webhookRedelivery.findMany({ where: { lastAttemptAt: { gte: since } }, orderBy: { lastAttemptAt: "desc" }, take: limit })
    ).map(toRecord);
  }

  async prune(before: Date): Promise<number> {
    const deleted = await this.prisma.webhookRedelivery.deleteMany({
      where: { lastStatusAt: { lt: before }, OR: [{ lastAttemptAt: null }, { lastAttemptAt: { lt: before } }] },
    });
    return deleted.count;
  }
}
