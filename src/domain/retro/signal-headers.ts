import { z } from "zod";

/**
 * docs/specs/signal-source-headers.md. The request headers of a signal source. A value is plain text
 * or a template that names product secrets, such as `Sentry-Bearer {secret:SENTRY_TOKEN}`. Only the
 * worker and the API resolve a template, so a secret value never enters the sandbox.
 */
export interface SignalHeader {
  name: string;
  value: string;
}

export const MAX_SIGNAL_HEADERS = 10;

/** The headers that the MCP client sets, and the ones that would break its requests. */
const RESERVED = new Set(["host", "content-type", "accept", "mcp-session-id", "content-length", "transfer-encoding", "connection"]);
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
/** A header value holds visible ASCII and spaces. A control character can split a header. */
const HEADER_VALUE = /^[\x20-\x7e]+$/;
const SECRET = /\{secret:([^{}]+)\}/g;
/** A header with such a name carries a credential, so its value must name a product secret. */
const CREDENTIAL_NAME = /auth|key|token|secret|password|cookie/i;

/** The product secrets that a list of headers names, each once. */
export const signalHeaderSecrets = (headers: readonly SignalHeader[]): string[] => [
  ...new Set(headers.flatMap((header) => [...header.value.matchAll(SECRET)].map((match) => match[1]!))),
];

export const signalHeaderSchema = z
  .object({
    name: z
      .string()
      .max(200)
      .regex(HEADER_NAME, "use a valid HTTP header name")
      .refine((name) => !RESERVED.has(name.toLowerCase()), "Factoree sets this header itself"),
    value: z
      .string()
      .max(2_000)
      .regex(HEADER_VALUE, "use visible ASCII characters only")
      .refine((value) => !value.replace(SECRET, "").includes("{secret:"), "write a secret as {secret:NAME}"),
  })
  .strict()
  .refine((header) => !CREDENTIAL_NAME.test(header.name) || signalHeaderSecrets([header]).length > 0, {
    message: "this header carries a credential, so name a product secret in its value, as {secret:NAME}",
    path: ["value"],
  });

export const signalHeadersSchema = z
  .array(signalHeaderSchema)
  .max(MAX_SIGNAL_HEADERS)
  .refine((headers) => new Set(headers.map((header) => header.name.toLowerCase())).size === headers.length, "each header needs its own name");

const BEARER = /^Bearer \{secret:([^{}]+)\}$/;

/**
 * The headers of a stored row. A row from before 0.45.1 holds only the name of its bearer secret,
 * and the pods of that release still write such a row during an upgrade.
 */
export const signalHeadersOfRow = (row: { headers: unknown; secretName: string | null }): SignalHeader[] => {
  const headers = (Array.isArray(row.headers) ? row.headers : []).flatMap((header) => {
    const parsed = signalHeaderSchema.safeParse(header);
    return parsed.success ? [parsed.data] : [];
  });
  if (headers.length > 0 || row.secretName === null) return headers;
  return [{ name: "Authorization", value: `Bearer {secret:${row.secretName}}` }];
};

/** What a pod of the release before 0.45.1 can use of the headers: one bearer secret, or null. */
export const bearerSecretOf = (headers: readonly SignalHeader[]): string | null => {
  const authorization = headers.find((header) => header.name.toLowerCase() === "authorization");
  return authorization === undefined ? null : (BEARER.exec(authorization.value)?.[1] ?? null);
};

/**
 * Puts the product secrets into the headers. `secrets` holds each value it read, for a redactor. No
 * message of an error holds a value.
 */
export const resolveSignalHeaders = async (
  headers: readonly SignalHeader[],
  read: (secretName: string) => Promise<string | null>,
): Promise<{ headers: Record<string, string>; secrets: string[] }> => {
  const values = new Map<string, string>();
  for (const name of signalHeaderSecrets(headers)) {
    // fetch drops the white space around a header value, so a secret pasted with a line break works.
    const value = (await read(name))?.trim();
    if (value === undefined) throw new Error(`the product secret ${name} is missing`);
    if (!HEADER_VALUE.test(value)) throw new Error(`the product secret ${name} holds a character that no header can carry, such as a line break`);
    values.set(name, value);
  }
  return {
    headers: Object.fromEntries(headers.map((header) => [header.name, header.value.replace(SECRET, (_match, name: string) => values.get(name)!)])),
    secrets: [...values.values()],
  };
};
