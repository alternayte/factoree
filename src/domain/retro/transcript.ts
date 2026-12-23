import { createHash } from "node:crypto";
import type { ObjectStoreSettings } from "~/domain/settings/install-settings.js";

/**
 * docs/specs/retro-agent.md, SDD section 61. A kept transcript: the runner's whole process output
 * plus every tool input, redacted before it leaves the runner. Only a product that turned "Keep
 * transcripts" on stores one.
 */
export interface KeptTranscript {
  tenantId: string;
  productId: string;
  runId: string;
  role: string;
  /** The redacted text. */
  text: string;
  /** One key per invocation. Keeping the same invocation again replaces its transcript and keeps its number. */
  idempotencyKey: string;
}

export interface TranscriptStore {
  /** Stores one transcript under the next free number of its role in the run (DI-21.591). */
  keep(transcript: KeptTranscript): Promise<void>;
  /** The text of each kept transcript of one run, oldest first. */
  forRun(tenantId: string, runId: string): Promise<Array<{ role: string; attempt: number; text: string }>>;
}

/** docs/specs/read-transcripts.md. One kept transcript in a list, without its text. */
export interface TranscriptSummary {
  role: string;
  /** With the role, the address of the transcript in its run. */
  attempt: number;
  /** The stored size, gzipped. */
  bytes: number;
  /** When Factoree stored it, right after the session process ended. */
  createdAt: Date;
}

/** docs/specs/read-transcripts.md. The answer to a read of one transcript. */
export type TranscriptRead =
  | { status: "read"; transcript: TranscriptSummary & { productId: string }; text: string; cut: boolean }
  | { status: "unknown" }
  /** The row exists and its object does not. */
  | { status: "gone" }
  /** The object store is not set, or it did not answer. */
  | { status: "unavailable"; reason: string };

/** The most text Factoree unpacks of one transcript for a reader. The rest is left out, and the reader says so. */
export const MAX_READ_TRANSCRIPT_BYTES = 64 * 1024 * 1024;

/**
 * DI-21.591. Gives each transcript of a run a number that no other transcript of its role has. The
 * rows come oldest first. An older release stored a count, so two rows can hold the same pair: the
 * oldest row keeps the stored number, and each other row takes the next number after the
 * highest one of the role.
 */
export const numberTranscripts = <Row extends { role: string; attempt: number }>(rows: readonly Row[]): Row[] => {
  const highest = new Map<string, number>();
  for (const row of rows) highest.set(row.role, Math.max(highest.get(row.role) ?? 0, row.attempt));
  const taken = new Set<string>();
  return rows.map((row) => {
    const pair = `${String(row.attempt)}:${row.role}`;
    if (!taken.has(pair)) {
      taken.add(pair);
      return row;
    }
    const attempt = highest.get(row.role)! + 1;
    highest.set(row.role, attempt);
    return { ...row, attempt };
  });
};

/** DI-21.591. The number of the next transcript of a role, given the kept ones, oldest first. */
export const nextTranscriptAttempt = (rows: ReadonlyArray<{ role: string; attempt: number }>, role: string): number =>
  Math.max(0, ...numberTranscripts(rows).filter((row) => row.role === role).map((row) => row.attempt)) + 1;

const TOOL_INPUTS_HEADING = "## Tool inputs";

/** Joins the process output and the tool inputs into one transcript text. */
export const transcriptTextOf = (output: string, toolInputs: readonly string[]): string =>
  [output.trim(), "", TOOL_INPUTS_HEADING, "", ...toolInputs.map((input) => input.trim())].join("\n");

/**
 * The two parts that `transcriptTextOf` joined. Each tool input is one line of JSON, so the last
 * heading is always the one Factoree wrote. A cut transcript can hold no heading.
 */
export const splitTranscriptText = (text: string): { output: string; toolInputs: string[] } => {
  const at = `\n${text}\n`.lastIndexOf(`\n${TOOL_INPUTS_HEADING}\n`);
  if (at < 0) return { output: text, toolInputs: [] };
  return {
    output: text.slice(0, at),
    toolInputs: text
      .slice(at + TOOL_INPUTS_HEADING.length)
      .split("\n")
      .filter((line) => line.trim().length > 0),
  };
};

/**
 * docs/specs/s3-object-store.md. The object store env vars. `FACTOREE_S3_*` wins, and the
 * `FACTOREE_TRANSCRIPT_S3_*` names of 0.23 still work as aliases.
 */
type BucketEnv = {
  FACTOREE_S3_ENDPOINT?: string | undefined;
  FACTOREE_S3_BUCKET?: string | undefined;
  FACTOREE_S3_REGION?: string | undefined;
  FACTOREE_S3_ACCESS_KEY?: string | undefined;
  FACTOREE_S3_SECRET_KEY?: string | undefined;
  FACTOREE_TRANSCRIPT_S3_ENDPOINT?: string | undefined;
  FACTOREE_TRANSCRIPT_S3_BUCKET?: string | undefined;
  FACTOREE_TRANSCRIPT_S3_REGION?: string | undefined;
  FACTOREE_TRANSCRIPT_S3_ACCESS_KEY?: string | undefined;
  FACTOREE_TRANSCRIPT_S3_SECRET_KEY?: string | undefined;
};

/** The value each env var sets, the new name over its alias. */
const envFields = (env: BucketEnv): { [Field in keyof ObjectStoreSettings]: string | undefined } => ({
  endpoint: env.FACTOREE_S3_ENDPOINT ?? env.FACTOREE_TRANSCRIPT_S3_ENDPOINT,
  bucket: env.FACTOREE_S3_BUCKET ?? env.FACTOREE_TRANSCRIPT_S3_BUCKET,
  region: env.FACTOREE_S3_REGION ?? env.FACTOREE_TRANSCRIPT_S3_REGION,
  accessKey: env.FACTOREE_S3_ACCESS_KEY ?? env.FACTOREE_TRANSCRIPT_S3_ACCESS_KEY,
  secretKey: env.FACTOREE_S3_SECRET_KEY ?? env.FACTOREE_TRANSCRIPT_S3_SECRET_KEY,
});

/** The object store fields that an env var sets, and so locks in the Settings page. */
export const lockedBucketFields = (env: BucketEnv): Array<keyof ObjectStoreSettings> => {
  const fields = envFields(env);
  return (Object.keys(fields) as Array<keyof ObjectStoreSettings>).filter((field) => fields[field] !== undefined);
};

/** The effective object store: each env var wins over its stored field. */
export const effectiveBucket = (stored: ObjectStoreSettings, env: BucketEnv): ObjectStoreSettings => {
  const fields = envFields(env);
  return {
    endpoint: fields.endpoint ?? stored.endpoint,
    bucket: fields.bucket ?? stored.bucket,
    region: fields.region ?? stored.region,
    accessKey: fields.accessKey ?? stored.accessKey,
    secretKey: fields.secretKey ?? stored.secretKey,
  };
};

/** A bucket is set when its name, endpoint and both keys are set. The region defaults to us-east-1. */
export const completeBucket = (
  bucket: ObjectStoreSettings,
): { endpoint: string; bucket: string; region: string; accessKey: string; secretKey: string } | null =>
  bucket.endpoint !== null && bucket.bucket !== null && bucket.accessKey !== null && bucket.secretKey !== null
    ? { endpoint: bucket.endpoint, bucket: bucket.bucket, region: bucket.region ?? "us-east-1", accessKey: bucket.accessKey, secretKey: bucket.secretKey }
    : null;

/** The object key of one transcript in the bucket. */
export const transcriptObjectKey = (tenantId: string, runId: string, id: string): string => `transcripts/${tenantId}/${runId}/${id}.txt.gz`;

/**
 * docs/specs/s3-object-store.md. The fingerprint of the effective object store settings, secret
 * key included. Only its SHA-256 is stored: S3 is a valid evidence store while the settings match
 * the ones that passed the last test.
 */
export const objectStoreFingerprint = (bucket: ObjectStoreSettings): string =>
  createHash("sha256").update(JSON.stringify([bucket.endpoint, bucket.bucket, bucket.region ?? "us-east-1", bucket.accessKey, bucket.secretKey])).digest("hex");

/** True when the effective object store is complete and passed its test as it is now. */
export const objectStoreTested = (stored: ObjectStoreSettings, testedSha256: string | null, env: BucketEnv): boolean => {
  const bucket = effectiveBucket(stored, env);
  return completeBucket(bucket) !== null && testedSha256 === objectStoreFingerprint(bucket);
};
