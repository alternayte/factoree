import { isRecord, recordedTime, toolInputText, transcriptEntry, type TranscriptEventReader } from "~/domain/retro/transcript-timeline.js";
import { errorMessageOf } from "./output-parser.js";

const nameOf = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);

/**
 * docs/specs/read-transcripts.md. Reads one event of `opencode run --format json`. opencode 1.19.5
 * writes a `timestamp` on each event, and the start and the end of each part. It writes a tool call
 * once, when the call ended, so one event gives the call and its result.
 */
export const readOpenCodeTranscriptEvent: TranscriptEventReader = (event) => {
  const written = recordedTime(event["timestamp"]);
  const part = isRecord(event["part"]) ? event["part"] : {};
  const time = isRecord(part["time"]) ? part["time"] : {};
  switch (event["type"]) {
    case "text":
    case "reasoning":
      if (typeof part["text"] !== "string") return null;
      return [transcriptEntry({ kind: event["type"] === "text" ? "message" : "thinking", at: recordedTime(time["start"]) ?? written, text: part["text"] })];
    case "tool_use": {
      if (!isRecord(part["state"])) return null;
      const state = part["state"];
      const ran = isRecord(state["time"]) ? state["time"] : {};
      const shared = { tool: nameOf(part["tool"]), callId: nameOf(part["callID"]) };
      const failed = state["status"] === "error";
      const result = failed ? state["error"] : state["output"];
      return [
        // The event time is the end of the call, so it never stands in for a missing start.
        transcriptEntry({ ...shared, kind: "tool_call", at: recordedTime(ran["start"]), text: toolInputText(state["input"] ?? {}) }),
        transcriptEntry({
          ...shared,
          kind: "tool_result",
          at: recordedTime(ran["end"]) ?? written,
          failed,
          text: typeof result === "string" ? result : (JSON.stringify(result) ?? ""),
        }),
      ];
    }
    case "error": {
      const message = errorMessageOf(event["error"]);
      return message === null ? null : [transcriptEntry({ kind: "session", at: written, failed: true, text: message })];
    }
    // The older stream.
    case "message":
      return typeof event["text"] === "string" ? [transcriptEntry({ kind: "message", at: written, text: event["text"] })] : null;
    // A step holds only the token counts that the session usage already shows.
    case "step_start":
    case "step_finish":
      return "sessionID" in event ? [] : null;
    default:
      return null;
  }
};
