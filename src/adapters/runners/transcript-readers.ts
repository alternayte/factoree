import type { TranscriptEventReader } from "~/domain/retro/transcript-timeline.js";
import { readClaudeTranscriptEvent } from "./claude-code/transcript-reader.js";
import { readOpenCodeTranscriptEvent } from "./opencode/transcript-reader.js";

/**
 * docs/specs/read-transcripts.md. One reader per runner of `registry.ts`. A transcript names no
 * runner, and the events of the runners differ, so each event goes to the first reader that knows it.
 */
export const TRANSCRIPT_EVENT_READERS: readonly TranscriptEventReader[] = [readClaudeTranscriptEvent, readOpenCodeTranscriptEvent];
