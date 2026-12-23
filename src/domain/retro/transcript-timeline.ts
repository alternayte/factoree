import { EventLoopPause } from "~/telemetry/event-loop.js";
import { splitTranscriptText } from "./transcript.js";

/**
 * docs/specs/read-transcripts.md. A kept transcript as a timeline. Each runner reads the lines of
 * its own event stream, and a line that no runner knows stays as plain text. The text is untrusted
 * agent output: a reader shows it as text and never as markup.
 */
export const TRANSCRIPT_ENTRY_KINDS = [
  /** Text the agent wrote. */
  "message",
  /** Reasoning of the model. The text is empty when the provider hides it. */
  "thinking",
  /** Text that the session got after its start, such as the prompt of a subagent. */
  "input",
  "tool_call",
  "tool_result",
  /** A fact of the session itself: its start, a retry of the provider or its end. */
  "session",
  /** Lines that no runner knows, as they are. */
  "output",
] as const;
export type TranscriptEntryKind = (typeof TRANSCRIPT_ENTRY_KINDS)[number];

export interface TranscriptEntry {
  kind: TranscriptEntryKind;
  /** The time the runner recorded, in ISO 8601, or null when the transcript holds none. */
  at: string | null;
  /** The tool of a call or a result, or null. */
  tool: string | null;
  /** Links a tool result to its call, or null. */
  callId: string | null;
  /** The tool call that started the subagent of this entry, or null for the session itself. */
  parentCallId: string | null;
  /** True for a failed tool result, a session error and a failed end. */
  failed: boolean;
  /** For a tool call: the time from the call to its result, or null when one of the two times is unknown. */
  durationMs: number | null;
  text: string;
}

/** Reads one JSON event of a runner. Null means the runner does not know the event. */
export type TranscriptEventReader = (event: Record<string, unknown>) => TranscriptEntry[] | null;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** An entry with the defaults of every field that its event does not hold. */
export const transcriptEntry = (entry: Pick<TranscriptEntry, "kind" | "text"> & Partial<TranscriptEntry>): TranscriptEntry => ({
  at: null,
  tool: null,
  callId: null,
  parentCallId: null,
  failed: false,
  durationMs: null,
  ...entry,
});

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** The recorded time of an event, from ISO text with a zone or epoch milliseconds, or null. Never a guess. */
export const recordedTime = (value: unknown): string | null => {
  if (typeof value !== "number" && !(typeof value === "string" && ISO_TIME.test(value))) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

/** The input of a tool call, one field after the other. A text with line breaks starts on its own line. */
export const toolInputText = (input: unknown): string => {
  if (typeof input === "string") return input;
  if (!isRecord(input)) return JSON.stringify(input) ?? "";
  return Object.entries(input)
    .map(([name, value]) => {
      const text = typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? "");
      return `${name}:${text.includes("\n") ? "\n" : " "}${text}`;
    })
    .join("\n");
};

/** The most characters of plain lines that one entry joins. */
const MAX_JOINED_CHARS = 16 * 1024;

const jsonOf = (line: string): unknown => {
  if (!line.startsWith("{")) return null;
  try {
    return JSON.parse(line) as unknown;
  } catch {
    return null;
  }
};

/** The lines of a text, one at a time, so a text of line breaks makes no large array. */
function* linesOf(text: string): Generator<string> {
  let from = 0;
  for (const end of text.matchAll(/\r\n|\r|\n/g)) {
    yield text.slice(from, end.index);
    from = end.index + end[0].length;
  }
  yield text.slice(from);
}

/** The time from each call to its result, and the tool of each result, which Claude Code does not repeat. */
const linkCalls = (entries: TranscriptEntry[]): void => {
  const calls = new Map<string, TranscriptEntry>();
  for (const entry of entries) {
    if (entry.callId === null) continue;
    if (entry.kind === "tool_call") {
      calls.set(entry.callId, entry);
      continue;
    }
    const call = calls.get(entry.callId);
    if (entry.kind !== "tool_result" || call === undefined) continue;
    entry.tool ??= call.tool;
    if (call.at === null || entry.at === null) continue;
    const ms = Date.parse(entry.at) - Date.parse(call.at);
    if (ms >= 0) call.durationMs = ms;
  }
};

/**
 * docs/specs/read-transcripts.md. The entries of a transcript, in the order the session wrote them.
 * A tool input that the event stream does not show, such as a call that opencode never finished,
 * comes last and has no time. The event loop runs between the lines (DI-21.592).
 */
export const transcriptTimeline = async (text: string, readers: readonly TranscriptEventReader[]): Promise<TranscriptEntry[]> => {
  const pause = new EventLoopPause();
  const { output, toolInputs } = splitTranscriptText(text);
  const entries: TranscriptEntry[] = [];
  let plain: string[] = [];
  let plainChars = 0;
  const flush = (): void => {
    const joined = plain.join("\n").replace(/^\n+/, "").trimEnd();
    if (joined.length > 0) entries.push(transcriptEntry({ kind: "output", text: joined }));
    plain = [];
    plainChars = 0;
  };
  // The calls the stream shows, as the runner writes them in the tool input list.
  const shown = new Map<string, number>();
  for (const line of linesOf(output)) {
    if (pause.due()) await pause.rest();
    const event = jsonOf(line.trim());
    let read: TranscriptEntry[] | null = null;
    if (isRecord(event)) {
      for (const reader of readers) {
        read = reader(event);
        if (read !== null) break;
      }
    }
    if (read === null) {
      if (plainChars + line.length > MAX_JOINED_CHARS) flush();
      plain.push(line);
      plainChars += line.length + 1;
      continue;
    }
    flush();
    for (const entry of read) {
      entries.push(entry);
      if (entry.kind !== "tool_call") continue;
      const key = `${entry.tool ?? ""}\n${entry.text}`;
      shown.set(key, (shown.get(key) ?? 0) + 1);
    }
  }
  flush();
  linkCalls(entries);
  for (const line of linesOf(toolInputs)) {
    if (pause.due()) await pause.rest();
    if (line.trim().length === 0) continue;
    const call = jsonOf(line);
    const tool = isRecord(call) && typeof call["name"] === "string" ? call["name"] : null;
    const input = isRecord(call) ? toolInputText(call["input"]) : line;
    const key = `${tool ?? ""}\n${input}`;
    const left = shown.get(key) ?? 0;
    if (left > 0) shown.set(key, left - 1);
    else entries.push(transcriptEntry({ kind: "tool_call", tool, text: input }));
  }
  return entries;
};

/** The most characters of one entry that a page holds. */
export const MAX_ENTRY_CHARS = 32 * 1024;
/** The most characters of text in one page. A page always holds at least one entry. */
export const MAX_PAGE_CHARS = 1024 * 1024;

export interface TranscriptPageEntry extends TranscriptEntry {
  /** The position in the whole timeline, from 0. */
  index: number;
  /** The characters of the whole text, when `text` holds only its start, or null. */
  cutFromChars: number | null;
}

/** One page of a timeline, bounded in entries and in text. `redact` sees each whole text before the cut. */
export const transcriptPage = async (
  entries: readonly TranscriptEntry[],
  options: { cursor: number; limit: number; redact: (text: string) => Promise<string> },
): Promise<{ items: TranscriptPageEntry[]; nextCursor: number | null }> => {
  const items: TranscriptPageEntry[] = [];
  let chars = 0;
  let index = options.cursor;
  for (; index < entries.length && items.length < options.limit; index += 1) {
    const entry = entries[index]!;
    const whole = await options.redact(entry.text);
    const text = whole.slice(0, MAX_ENTRY_CHARS);
    if (items.length > 0 && chars + text.length > MAX_PAGE_CHARS) break;
    chars += text.length;
    items.push({ ...entry, index, text, cutFromChars: whole.length > text.length ? whole.length : null });
  }
  return { items, nextCursor: index < entries.length ? index : null };
};
