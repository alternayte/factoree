import { createHash } from "node:crypto";
import { z } from "zod";
import { signalHeadersSchema } from "./signal-headers.js";

/** docs/specs/retro-agent.md. A product's MCP server for production errors or for analytics. */
export const SIGNAL_SOURCE_KINDS = ["errors", "analytics"] as const;
export type SignalSourceKind = (typeof SIGNAL_SOURCE_KINDS)[number];

export const DEFAULT_QUERY_BYTES = 256 * 1024;
export const MAX_QUERY_BYTES = 1024 * 1024;
export const MAX_QUERIES = 10;

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

export const signalQuerySchema = z
  .object({
    name: z.string().regex(NAME, "use lower case letters, digits and dashes"),
    tool: z.string().min(1),
    arguments: z.record(z.string(), z.unknown()).default({}),
    maxBytes: z.number().int().min(1).max(MAX_QUERY_BYTES).default(DEFAULT_QUERY_BYTES),
  })
  .strict();
export type SignalQuery = z.infer<typeof signalQuerySchema>;

export const signalSourceInputSchema = z
  .object({
    name: z.string().regex(NAME, "use lower case letters, digits and dashes"),
    kind: z.enum(SIGNAL_SOURCE_KINDS),
    endpoint: z.string().url(),
    headers: signalHeadersSchema.default([]),
    enabled: z.boolean().default(true),
    queries: z
      .array(signalQuerySchema)
      .max(MAX_QUERIES)
      .refine((queries) => new Set(queries.map((query) => query.name)).size === queries.length, "each query needs its own name"),
    // docs/specs/retro-web-research.md. The ticked tools: the exact tool names the retro agent may call live.
    tickedTools: z.array(z.string().min(1).max(200)).max(100).default([]),
  })
  .strict();
export type SignalSourceInput = z.infer<typeof signalSourceInputSchema>;

export interface SignalSourceRecord extends SignalSourceInput {
  id: string;
  tenantId: string;
  productId: string;
  createdAt: Date;
  updatedAt: Date;
}

/** What one retro reads: from the end of the last successful retro to its own start. */
export interface SignalWindow {
  since: Date;
  until: Date;
}

const PLACEHOLDER = /\{(since|until)(_epoch_s|_epoch_ms)?\}/g;
const ONLY_EPOCH = /^\{(since|until)(_epoch_s|_epoch_ms)\}$/;

const epochOf = (time: Date, unit: string): number => (unit === "_epoch_s" ? Math.floor(time.getTime() / 1000) : time.getTime());

/**
 * docs/specs/signal-source-headers.md. Replaces the time placeholders in every string of the
 * arguments. `{since}` and `{until}` become ISO 8601 times. A string that holds only an epoch
 * placeholder becomes a number, because a tool with a number argument refuses a string.
 */
export const renderSignalArguments = (value: unknown, window: SignalWindow): unknown => {
  if (typeof value === "string") {
    const only = ONLY_EPOCH.exec(value);
    if (only !== null) return epochOf(window[only[1] as keyof SignalWindow], only[2]!);
    return value.replace(PLACEHOLDER, (_match, name: keyof SignalWindow, unit: string | undefined) =>
      unit === undefined ? window[name].toISOString() : String(epochOf(window[name], unit)),
    );
  }
  if (Array.isArray(value)) return value.map((entry) => renderSignalArguments(entry, window));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, renderSignalArguments(entry, window)]));
  }
  return value;
};

/** The path of one signal result in the retro sandbox, relative to the export directory. */
export const signalResultPath = (sourceName: string, queryName: string): string => `signals/${sourceName}/${queryName}.md`;

export const sha256Of = (text: string): string => createHash("sha256").update(text).digest("hex");
