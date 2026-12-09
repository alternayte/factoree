import { Prisma } from "@prisma/client";
import type { FactoreePrismaClient } from "./client.js";
import { isAuthorityClass, type AuthorityClass } from "~/domain/context/authority.js";
import type {
  ContextGatewayCounter,
  ContextGatewayHit,
  ContextGatewayRead,
  ContextGatewaySession,
  ContextGatewayStore,
} from "~/domain/context/context-gateway.js";
import type { ContextReference, RepositoryRef } from "~/domain/context/context-source.js";

const COUNTER_COLUMN: Record<ContextGatewayCounter, string> = { searches: "searches", reads: "reads" };

/** One call of the context gateway log, as the run page shows it. */
export interface ContextGatewayLogEntry {
  kind: "suggestion" | "hit" | "read" | "refused";
  query: string | null;
  sourceId: string | null;
  ref: string | null;
  title: string | null;
  authority: string | null;
  contentSha256: string | null;
  bytes: number | null;
  message: string | null;
  /** For a read: true when the newest context contract of the run delivers it as a file. */
  selected: boolean | null;
  at: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

const referenceOf = (value: unknown): ContextReference | null => {
  if (!isRecord(value)) return null;
  const { sourceId, ref, repository, sha, path } = value;
  if (typeof sourceId !== "string" || typeof ref !== "string") return null;
  return {
    sourceId,
    ref,
    repository: typeof repository === "string" ? repository : null,
    sha: typeof sha === "string" ? sha : null,
    path: typeof path === "string" ? path : null,
  };
};

const authorityOf = (value: string | null): AuthorityClass => (value !== null && isAuthorityClass(value) ? value : "prose_documentation");

/**
 * docs/specs/refiner-context-search.md. Context gateway sessions and their calls. Only the SHA-256 of
 * a token is stored, and a read stores the hash and the size of the content, never the content.
 */
export class PrismaContextGatewayStore implements ContextGatewayStore {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  async open(input: {
    tenantId: string;
    productId: string;
    runId: string;
    tokenSha256: string;
    primaryRepository: RepositoryRef;
    expiresAt: Date;
  }): Promise<ContextGatewaySession> {
    const row = await this.prisma.contextGatewaySession.create({
      data: { ...input, primaryRepository: input.primaryRepository as unknown as Prisma.InputJsonValue },
    });
    return { id: row.id, tenantId: row.tenantId, productId: row.productId, runId: row.runId, primaryRepository: input.primaryRepository, expiresAt: row.expiresAt, endedAt: row.endedAt };
  }

  async end(id: string, at: Date): Promise<void> {
    await this.prisma.contextGatewaySession.updateMany({ where: { id, endedAt: null }, data: { endedAt: at } });
  }

  async byToken(tokenSha256: string): Promise<ContextGatewaySession | null> {
    const row = await this.prisma.contextGatewaySession.findUnique({ where: { tokenSha256 } });
    if (row === null) return null;
    const repository = isRecord(row.primaryRepository) ? row.primaryRepository : {};
    return {
      id: row.id,
      tenantId: row.tenantId,
      productId: row.productId,
      runId: row.runId,
      primaryRepository: {
        slug: typeof repository["slug"] === "string" ? repository["slug"] : "",
        url: typeof repository["url"] === "string" ? repository["url"] : "",
        ref: typeof repository["ref"] === "string" ? repository["ref"] : "",
      },
      expiresAt: row.expiresAt,
      endedAt: row.endedAt,
    };
  }

  async reserve(sessionId: string, counter: ContextGatewayCounter, limit: number, now: Date): Promise<boolean> {
    const column = Prisma.raw(`"${COUNTER_COLUMN[counter]}"`);
    const count = await this.prisma.$executeRaw`
      UPDATE "context_gateway_session"
      SET ${column} = ${column} + 1
      WHERE "id" = ${sessionId} AND "ended_at" IS NULL AND "expires_at" > ${now} AND ${column} < ${limit}`;
    return count > 0;
  }

  async recordHits(session: ContextGatewaySession, kind: "suggestion" | "hit", query: string | null, hits: readonly ContextGatewayHit[]): Promise<void> {
    if (hits.length === 0 && kind === "suggestion") return;
    // A search with no hit still records its query, so the log shows what the refiner looked for.
    const rows =
      hits.length === 0
        ? [{ sessionId: session.id, tenantId: session.tenantId, runId: session.runId, kind, query }]
        : hits.map((hit) => ({
            sessionId: session.id,
            tenantId: session.tenantId,
            runId: session.runId,
            kind,
            query,
            sourceId: hit.reference.sourceId,
            ref: hit.reference.ref,
            reference: hit.reference as unknown as Prisma.InputJsonValue,
            title: hit.title.slice(0, 500),
            authority: hit.authority,
            message: hit.reason.slice(0, 1_000),
          }));
    await this.prisma.contextGatewayCall.createMany({ data: rows });
  }

  async hitOf(runId: string, ref: string): Promise<ContextGatewayHit | null> {
    const row = await this.prisma.contextGatewayCall.findFirst({
      where: { runId, ref, kind: { in: ["suggestion", "hit"] } },
      orderBy: { createdAt: "desc" },
    });
    const reference = row === null ? null : referenceOf(row.reference);
    if (row === null || reference === null) return null;
    return { reference, title: row.title ?? ref, reason: row.message ?? "", authority: authorityOf(row.authority) };
  }

  async recordRead(session: ContextGatewaySession, read: ContextGatewayRead): Promise<void> {
    await this.prisma.contextGatewayCall.create({
      data: {
        sessionId: session.id,
        tenantId: session.tenantId,
        runId: session.runId,
        kind: "read",
        sourceId: read.reference.sourceId,
        ref: read.reference.ref,
        reference: read.reference as unknown as Prisma.InputJsonValue,
        title: read.title.slice(0, 500),
        authority: read.authority,
        sourceVersion: read.sourceVersion,
        contentSha256: read.contentSha256,
        bytes: read.bytes,
      },
    });
  }

  async recordRefused(session: ContextGatewaySession, message: string): Promise<void> {
    await this.prisma.contextGatewayCall.create({ data: { sessionId: session.id, tenantId: session.tenantId, runId: session.runId, kind: "refused", message } });
  }

  /** Every read of the run, newest last. The refiner's selection is checked against these. */
  async reads(runId: string): Promise<ContextGatewayRead[]> {
    const rows = await this.prisma.contextGatewayCall.findMany({ where: { runId, kind: "read" }, orderBy: { createdAt: "asc" } });
    return rows.flatMap((row) => {
      const reference = referenceOf(row.reference);
      if (reference === null || row.contentSha256 === null) return [];
      return [
        {
          reference,
          title: row.title ?? reference.ref,
          authority: authorityOf(row.authority),
          sourceVersion: row.sourceVersion ?? row.contentSha256,
          contentSha256: row.contentSha256,
          bytes: row.bytes ?? 0,
        },
      ];
    });
  }

  /** The log of the run page, in call order. */
  async log(tenantId: string, runId: string): Promise<ContextGatewayLogEntry[]> {
    const rows = await this.prisma.contextGatewayCall.findMany({
      where: { runId, tenantId },
      orderBy: { createdAt: "asc" },
      take: 2_000,
    });
    // A read is selected when the newest contract of the run holds it as a delivered file.
    const contract = await this.prisma.contextContract.findFirst({
      where: { runId, tenantId },
      orderBy: { revision: "desc" },
      select: { items: { select: { ref: true, classification: true } } },
    });
    const delivered = new Set((contract?.items ?? []).filter((item) => item.classification !== "discoverable").map((item) => item.ref));
    return rows.map((row) => ({
      kind: row.kind as ContextGatewayLogEntry["kind"],
      query: row.query,
      sourceId: row.sourceId,
      ref: row.ref,
      title: row.title,
      authority: row.authority,
      contentSha256: row.contentSha256,
      bytes: row.bytes,
      message: row.message,
      selected: row.kind === "read" && row.ref !== null ? delivered.has(row.ref) : null,
      at: row.createdAt.toISOString(),
    }));
  }
}
