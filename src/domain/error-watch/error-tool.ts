import { createHash } from "node:crypto";

/** docs/specs/error-watch.md. What Factoree reads from New Relic, Sentry or Datadog. It writes nothing there. */
export interface ToolError {
  /** The error ID of the tool, which identifies the error. */
  id: string;
  errorClass: string;
  message: string | null;
  service: string | null;
  url: string | null;
  /** The users and the events in the range of the read. */
  users: number;
  events: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
}

export interface TimeRange {
  from: Date;
  to: Date;
}

export interface StackFrame {
  file: string;
  line: number | null;
  function: string | null;
  /** False for a frame of a library, when the tool knows it. */
  inApp: boolean;
}

/** One event of an error, as the tool holds it. An outsider can write every text of it. */
export interface ToolErrorDetails {
  occurredAt: Date | null;
  release: string | null;
  /** The commit that ran, or null when the tool names none. */
  commit: string | null;
  /** The repository that the tool links to this event, as a URL or as `owner/name`, or null. */
  repository: string | null;
  stackTrace: string | null;
  /** The frames, the one that failed first. */
  frames: StackFrame[];
  facts: string | null;
  trace: string | null;
  logs: string | null;
}

export interface ToolService {
  name: string;
  /** Each repository that the tool links to the service, as a URL or as `owner/name`. */
  repositories: string[];
}

export interface ToolServices {
  services: ToolService[];
  /** What the key could not read, one sentence each, for the connection test. */
  notes: string[];
}

export interface ErrorTool {
  /** Each error of the environments with an event in the range, with its counts in the range. */
  errorsIn(range: TimeRange): Promise<ToolError[]>;
  /** The events of one error in the range. */
  countOf(error: ToolErrorKey, range: TimeRange): Promise<number>;
  details(error: ToolErrorKey): Promise<ToolErrorDetails>;
  services(): Promise<ToolServices>;
}

/** What names one error to its tool. New Relic groups by service, class and message, so it needs them too. */
export interface ToolErrorKey {
  id: string;
  errorClass: string;
  service: string | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
}

/**
 * A read of the tool failed. `missing` names the permission that the key lacks, when the tool said so.
 * The message never holds a key.
 */
export class ErrorToolError extends Error {
  constructor(
    message: string,
    readonly missing: string | null = null,
  ) {
    super(message);
    this.name = "ErrorToolError";
  }
}

/** The message with each number, hex id, UUID and email address as `#`, so one error with many ids is one group. */
export const messageWithoutNumbers = (message: string): string =>
  message
    .replace(/[^\s@<>"'(),;:=]{1,64}@[^\s@<>"'(),;:=]{1,255}\.[a-z]{2,}/gi, "#")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "#")
    .replace(/\b0x[0-9a-f]+\b/gi, "#")
    .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{12,}\b/gi, "#")
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);

/** The id of an error that the tool does not group: its service, its class and its message without numbers. */
export const groupedErrorId = (service: string, errorClass: string, message: string): string =>
  createHash("sha256").update(JSON.stringify([service, errorClass, messageWithoutNumbers(message)]), "utf8").digest("hex").slice(0, 32);
