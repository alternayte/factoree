import {
  isRecord,
  recordedTime,
  toolInputText,
  transcriptEntry,
  type TranscriptEntry,
  type TranscriptEventReader,
} from "~/domain/retro/transcript-timeline.js";

const textOf = (value: unknown): string => (typeof value === "string" ? value : "");
const nameOf = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);

/** The text of a tool result: a string, or blocks of text, images and other kinds. */
const resultText = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content === undefined || content === null ? "" : JSON.stringify(content);
  return (content as unknown[])
    .map((block) => {
      if (!isRecord(block)) return JSON.stringify(block);
      if (block["type"] === "text") return textOf(block["text"]);
      return block["type"] === "image" ? "[image]" : JSON.stringify(block);
    })
    .join("\n");
};

const blockEntry = (block: unknown, author: "assistant" | "user", shared: Partial<TranscriptEntry>): TranscriptEntry => {
  const entry = (own: Pick<TranscriptEntry, "kind" | "text"> & Partial<TranscriptEntry>): TranscriptEntry => transcriptEntry({ ...shared, ...own });
  if (isRecord(block)) {
    switch (block["type"]) {
      case "text":
        return entry({ kind: author === "assistant" ? "message" : "input", text: textOf(block["text"]) });
      case "thinking":
      case "redacted_thinking":
        return entry({ kind: "thinking", text: textOf(block["thinking"]) });
      case "tool_use":
        return entry({ kind: "tool_call", tool: nameOf(block["name"]), callId: nameOf(block["id"]), text: toolInputText(block["input"]) });
      case "tool_result":
        return entry({ kind: "tool_result", callId: nameOf(block["tool_use_id"]), failed: block["is_error"] === true, text: resultText(block["content"]) });
      case "image":
        return entry({ kind: author === "assistant" ? "message" : "input", text: "[image]" });
    }
  }
  return entry({ kind: "output", text: JSON.stringify(block) });
};

const resultLine = (event: Record<string, unknown>): string => {
  const facts = [
    typeof event["num_turns"] === "number" ? `${String(event["num_turns"])} turns` : null,
    typeof event["duration_ms"] === "number" ? `${(event["duration_ms"] / 1000).toFixed(1)} s` : null,
    typeof event["total_cost_usd"] === "number" ? `${event["total_cost_usd"].toFixed(4)} USD` : null,
  ].filter((fact) => fact !== null);
  return `The session reported a result: ${nameOf(event["subtype"]) ?? "result"}${facts.length === 0 ? "" : ` (${facts.join(", ")})`}.`;
};

/**
 * docs/specs/read-transcripts.md. Reads one event of `claude -p --output-format stream-json`. Claude
 * Code 2.1.319 writes a `timestamp` on each assistant and user event. The init, retry and result
 * events hold none. A session that background work wakes again writes more than one result. An
 * event of a kind that is not listed here is not known.
 */
export const readClaudeTranscriptEvent: TranscriptEventReader = (event) => {
  // opencode names its session `sessionID`.
  if ("sessionID" in event) return null;
  const at = recordedTime(event["timestamp"]);
  const type = event["type"];
  if ((type === "assistant" || type === "user") && isRecord(event["message"])) {
    const shared = { at, parentCallId: nameOf(event["parent_tool_use_id"]) };
    const content = event["message"]["content"];
    if (typeof content === "string") return [blockEntry({ type: "text", text: content }, type, shared)];
    return Array.isArray(content) ? (content as unknown[]).map((block) => blockEntry(block, type, shared)) : null;
  }
  if (type === "system" && event["subtype"] === "init") {
    const model = nameOf(event["model"]);
    return [transcriptEntry({ kind: "session", at, text: `The session started${model === null ? "" : ` with the model ${model}`}.` })];
  }
  if (type === "system" && event["subtype"] === "api_retry") {
    const status = event["error_status"];
    const error = nameOf(event["error"]);
    const facts = [typeof status === "number" || typeof status === "string" ? `status ${String(status)}` : null, error].filter((fact) => fact !== null);
    return [transcriptEntry({ kind: "session", at, failed: true, text: `Claude Code called the model API again${facts.length === 0 ? "" : ` (${facts.join(", ")})`}.` })];
  }
  if (type === "result") {
    const failed = event["is_error"] === true || textOf(event["subtype"]).startsWith("error");
    const errors = Array.isArray(event["errors"]) ? (event["errors"] as unknown[]).filter((error) => typeof error === "string") : [];
    // A finished session repeats its last message here, so only a failure adds its text.
    const said = failed ? [textOf(event["result"]), ...errors].filter((text) => text.length > 0) : [];
    return [transcriptEntry({ kind: "session", at, failed, text: [resultLine(event), ...said].join("\n") })];
  }
  return null;
};
