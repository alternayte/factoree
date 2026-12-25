import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { TRANSCRIPT_EVENT_READERS } from "~/adapters/runners/transcript-readers.js";
import type { ProductRegistry } from "~/domain/products/product-registry.js";
import type { TenantRegistry } from "~/domain/products/tenant-registry.js";
import { MAX_READ_TRANSCRIPT_BYTES, type TranscriptSummary } from "~/domain/retro/transcript.js";
import { TRANSCRIPT_ENTRY_KINDS, transcriptPage, transcriptTimeline } from "~/domain/retro/transcript-timeline.js";
import type { RunViewReader } from "~/domain/runs/run-view.js";
import type { PrismaTranscriptStore } from "~/persistence/prisma/retro.prisma.js";
import type { Logger } from "~/telemetry/logger.js";
import type { Redactor } from "~/telemetry/redaction.js";
import { errorSchema, schemaOf, SESSION_SECURITY, useSchemasAsDocumentation } from "../openapi.js";

const TAGS = ["runs"];

/** The most entries one page of a timeline returns. */
const MAX_ENTRIES_PER_PAGE = 500;

const listQuerySchema = z.object({ linearWorkspaceId: z.string().min(1) }).strict();

const readQuerySchema = z
  .object({
    linearWorkspaceId: z.string().min(1),
    /** `timeline` gives one page of entries as JSON. `text` gives the redacted text as a file. */
    format: z.enum(["timeline", "text"]).default("timeline"),
    /** The `nextCursor` of the page before. */
    cursor: z.coerce.number().int().min(0).default(0),
    limit: z.coerce.number().int().min(1).max(MAX_ENTRIES_PER_PAGE).default(200),
  })
  .strict();

const summarySchema = z.object({
  role: z.string(),
  /** With the role, the address of the transcript. It counts the kept transcripts of the role in the run. */
  attempt: z.number(),
  /** The stored size, gzipped. */
  bytes: z.number(),
  /** When Factoree stored the transcript, right after the session process ended. */
  createdAt: z.string(),
});

const listSchema = z.object({
  items: z.array(summarySchema),
  /** The product's "Keep transcripts" setting now. */
  keepTranscripts: z.boolean(),
  /** The product's "Retro data retention", in days. */
  retentionDays: z.number(),
  /** True when the run ended before the retention, so a transcript that it kept is deleted by now. */
  pastRetention: z.boolean(),
});

const timelineSchema = summarySchema.extend({
  /** True when the transcript is larger than Factoree unpacks, so the end is missing. */
  cut: z.boolean(),
  entryCount: z.number(),
  toolCalls: z.number(),
  /** The tool calls whose time the runner recorded. */
  timedToolCalls: z.number(),
  items: z.array(
    z.object({
      index: z.number(),
      kind: z.enum(TRANSCRIPT_ENTRY_KINDS),
      /** The time the runner recorded, or null when the transcript holds none. */
      at: z.string().nullable(),
      tool: z.string().nullable(),
      callId: z.string().nullable(),
      parentCallId: z.string().nullable(),
      failed: z.boolean(),
      durationMs: z.number().nullable(),
      /** Untrusted agent output, redacted. Show it as text only. */
      text: z.string(),
      cutFromChars: z.number().nullable(),
    }),
  ),
  nextCursor: z.number().nullable(),
});

const toSummaryJson = (transcript: TranscriptSummary): z.infer<typeof summarySchema> => ({
  role: transcript.role,
  attempt: transcript.attempt,
  bytes: transcript.bytes,
  createdAt: transcript.createdAt.toISOString(),
});

/**
 * docs/specs/read-transcripts.md. The kept transcripts of a run. Both routes find the tenant and the
 * run as `GET /admin/runs/:id` does, so a run of another tenant answers as an unknown run.
 */
export const registerRunTranscriptRoutes = (
  app: FastifyInstance,
  dependencies: {
    tenants: TenantRegistry;
    runViews: Pick<RunViewReader, "detail">;
    products: Pick<ProductRegistry, "findById">;
    transcripts: Pick<PrismaTranscriptStore, "list" | "read">;
    /** DI-21.594. A redactor with the secrets the product holds now. */
    redactorFor: (tenantId: string, productId: string) => Promise<Redactor>;
    logger: Logger;
  },
): void => {
  useSchemasAsDocumentation(app);

  app.get<{ Params: { id: string } }>(
    "/admin/runs/:id/transcripts",
    {
      schema: {
        tags: TAGS,
        operationId: "listRunTranscripts",
        summary: "List the transcripts of a run",
        description: "Lists the kept transcripts. A product keeps none unless **Keep transcripts** is on.",
        security: SESSION_SECURITY,
        params: schemaOf(z.object({ id: z.string() })),
        querystring: schemaOf(listQuerySchema),
        response: { 200: schemaOf(listSchema), 400: errorSchema, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const query = listQuerySchema.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      const tenant = await dependencies.tenants.findByWorkspace(query.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const run = await dependencies.runViews.detail(tenant.id, request.params.id);
      if (!run) return reply.code(404).send({ error: "run not found" });
      const product = await dependencies.products.findById(tenant.id, run.productId);
      if (!product) return reply.code(404).send({ error: "run not found" });
      const items = await dependencies.transcripts.list(tenant.id, run.id);
      const retentionMs = product.retroRetentionDays * 24 * 60 * 60_000;
      return {
        items: items.map(toSummaryJson),
        keepTranscripts: product.keepTranscripts,
        retentionDays: product.retroRetentionDays,
        pastRetention: run.completedAt !== null && new Date(run.completedAt).getTime() < Date.now() - retentionMs,
      };
    },
  );

  app.get<{ Params: { id: string; role: string; attempt: string } }>(
    "/admin/runs/:id/transcripts/:role/:attempt",
    {
      schema: {
        tags: TAGS,
        operationId: "getRunTranscript",
        summary: "Read a transcript",
        description: "Answers a timeline, or plain text with `format=text`.",
        security: SESSION_SECURITY,
        params: schemaOf(z.object({ id: z.string(), role: z.string(), attempt: z.string() })),
        querystring: schemaOf(readQuerySchema),
        response: { 200: schemaOf(timelineSchema), 400: errorSchema, 404: errorSchema, 410: errorSchema, 503: errorSchema },
      },
    },
    async (request, reply) => {
      const query = readQuerySchema.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      const tenant = await dependencies.tenants.findByWorkspace(query.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const run = await dependencies.runViews.detail(tenant.id, request.params.id);
      if (!run) return reply.code(404).send({ error: "run not found" });
      const { role } = request.params;
      const attempt = /^[1-9]\d{0,8}$/.test(request.params.attempt) ? Number(request.params.attempt) : null;
      const read = attempt === null ? ({ status: "unknown" } as const) : await dependencies.transcripts.read(tenant.id, run.id, role, attempt);
      switch (read.status) {
        case "unknown":
          return reply.code(404).send({ error: "transcript not found" });
        case "gone":
          return reply.code(410).send({ error: "The transcript is listed, but its stored object is gone. Factoree cannot show it." });
        case "unavailable":
          dependencies.logger.warn("a kept transcript did not read", { run_id: run.id, role, attempt, error: read.reason });
          return reply.code(503).send({ error: "Factoree could not read the transcript from its store. Check the object store in Install settings, then try again." });
        case "read":
          break;
      }
      const redactor = await dependencies.redactorFor(tenant.id, read.transcript.productId);
      reply.header("cache-control", "no-store").header("x-content-type-options", "nosniff");
      if (query.data.format === "text") {
        const name = `transcript-${run.id}-${role}-${String(read.transcript.attempt)}.txt`.replace(/[^A-Za-z0-9._-]/g, "_");
        const end = read.cut ? `\n[Factoree cut this transcript after ${String(MAX_READ_TRANSCRIPT_BYTES / 1024 / 1024)} MiB.]\n` : "";
        return reply
          .type("text/plain; charset=utf-8")
          .header("content-disposition", `attachment; filename="${name}"`)
          .send((await redactor.redactLargeText(read.text)) + end);
      }
      const entries = await transcriptTimeline(read.text, TRANSCRIPT_EVENT_READERS);
      const calls = entries.filter((entry) => entry.kind === "tool_call");
      return {
        ...toSummaryJson(read.transcript),
        cut: read.cut,
        entryCount: entries.length,
        toolCalls: calls.length,
        timedToolCalls: calls.filter((entry) => entry.at !== null).length,
        ...(await transcriptPage(entries, { cursor: query.data.cursor, limit: query.data.limit, redact: (text) => redactor.redactLargeText(text) })),
      };
    },
  );
};
