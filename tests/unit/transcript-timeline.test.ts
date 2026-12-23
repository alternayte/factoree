import { describe, expect, it } from "vitest";
import { TRANSCRIPT_EVENT_READERS } from "~/adapters/runners/transcript-readers.js";
import { assignTranscriptNumbers, transcriptTextOf } from "~/domain/retro/transcript.js";
import { MAX_ENTRY_CHARS, transcriptEntry, transcriptPage, transcriptTimeline } from "~/domain/retro/transcript-timeline.js";

const timeline = (lines: string[], toolInputs: string[] = []) => transcriptTimeline(transcriptTextOf(lines.join("\n"), toolInputs), TRANSCRIPT_EVENT_READERS);

// The events that Claude Code 2.1.319 and opencode 1.19.5, the CLIs of the sandbox image, wrote for one shell command.
const CLAUDE = [
  '{"type":"system","subtype":"init","cwd":"/w","session_id":"s","model":"claude-opus-5-5"}',
  '{"type":"assistant","message":{"id":"msg_1","role":"assistant","content":[{"type":"text","text":"I run a command."}]},"parent_tool_use_id":null,"session_id":"s","timestamp":"2026-12-23T16:19:00.713Z"}',
  '{"type":"assistant","message":{"id":"msg_1","role":"assistant","content":[{"type":"tool_use","id":"toolu_1","name":"Bash","input":{"command":"sleep 2; echo hello","description":"Say hello"}}]},"parent_tool_use_id":null,"session_id":"s","timestamp":"2026-12-23T16:19:00.715Z"}',
  '{"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_1","type":"tool_result","content":"hello","is_error":false}]},"parent_tool_use_id":null,"session_id":"s","timestamp":"2026-12-23T16:19:02.797Z"}',
  '{"duration_api_ms":38,"session_id":"s","total_cost_usd":0.00028,"is_error":false,"num_turns":2,"subtype":"success","result":"Done.","type":"result","duration_ms":2158}',
];
const CLAUDE_INPUT = '{"name":"Bash","input":{"command":"sleep 2; echo hello","description":"Say hello"}}';
const OPENCODE = [
  '{"type":"step_start","timestamp":1798042752784,"sessionID":"ses_1","part":{"type":"step-start"}}',
  '{"type":"text","timestamp":1798042752785,"sessionID":"ses_1","part":{"type":"text","text":"I run a command.","time":{"start":1798042752773,"end":1798042752781}}}',
  '{"type":"tool_use","timestamp":1798042755236,"sessionID":"ses_1","part":{"type":"tool","tool":"bash","callID":"call_1","state":{"status":"completed","input":{"command":"sleep 2; echo hello"},"output":"hello\\n","time":{"start":1798042752778,"end":1798042755225}}}}',
];

describe("docs/specs/read-transcripts.md, the timeline of a kept transcript", () => {
  it("reads the Claude Code stream with the recorded time of each tool call", async () => {
    expect(await timeline(CLAUDE, [CLAUDE_INPUT])).toEqual([
      transcriptEntry({ kind: "session", text: "The session started with the model claude-opus-5-5." }),
      transcriptEntry({ kind: "message", at: "2026-12-23T16:19:00.713Z", text: "I run a command." }),
      transcriptEntry({
        kind: "tool_call",
        at: "2026-12-23T16:19:00.715Z",
        tool: "Bash",
        callId: "toolu_1",
        durationMs: 2082,
        text: "command: sleep 2; echo hello\ndescription: Say hello",
      }),
      transcriptEntry({ kind: "tool_result", at: "2026-12-23T16:19:02.797Z", tool: "Bash", callId: "toolu_1", text: "hello" }),
      transcriptEntry({ kind: "session", text: "The session reported a result: success (2 turns, 2.2 s, 0.0003 USD)." }),
    ]);
  });

  it("reads the opencode stream, and lists a call that never ended without a time", async () => {
    const entries = await timeline(OPENCODE, ['{"name":"bash","input":{"command":"sleep 2; echo hello"}}', '{"name":"bash","input":{"command":"npm test"}}']);
    expect(entries).toEqual([
      transcriptEntry({ kind: "message", at: "2026-12-23T16:19:12.773Z", text: "I run a command." }),
      transcriptEntry({ kind: "tool_call", at: "2026-12-23T16:19:12.778Z", tool: "bash", callId: "call_1", durationMs: 2447, text: "command: sleep 2; echo hello" }),
      transcriptEntry({ kind: "tool_result", at: "2026-12-23T16:19:15.225Z", tool: "bash", callId: "call_1", text: "hello\n" }),
      transcriptEntry({ kind: "tool_call", tool: "bash", text: "command: npm test" }),
    ]);
  });

  it("invents no time, and keeps each line that no runner knows", async () => {
    const untimed = CLAUDE.map((line) => line.replace(/,"timestamp":"[^"]+"/, ""));
    expect((await timeline(untimed)).every((entry) => entry.at === null && entry.durationMs === null)).toBe(true);
    const unknown = ['{"type":"rate_limit_event","session_id":"s"}', "half a line\"}", "## Tool inputs", "<script>alert(1)</script>"];
    expect(await timeline(unknown)).toEqual([transcriptEntry({ kind: "output", text: unknown.join("\n") })]);
  });

  it("redacts the whole text before the cut, and bounds a page", async () => {
    const secret = "s3cr3t-value";
    const long = `${"a".repeat(MAX_ENTRY_CHARS - 5)}${secret}`;
    const entries = [long, "two", "three"].map((text) => transcriptEntry({ kind: "message", text }));
    const page = await transcriptPage(entries, { cursor: 0, limit: 2, redact: (text) => Promise.resolve(text.replaceAll(secret, "[REDACTED]")) });
    expect(page.items[0]!.text.endsWith("a[REDA")).toBe(true);
    expect(page.items[0]!.cutFromChars).toBe(MAX_ENTRY_CHARS + 5);
    expect(page.nextCursor).toBe(2);
    expect(await transcriptPage(entries, { cursor: 2, limit: 2, redact: (text) => Promise.resolve(text) })).toMatchObject({ items: [{ index: 2, text: "three" }], nextCursor: null });
  });

  // The trim was quadratic on white space inside a text: 50,000 spaces took seconds.
  it("trims plain lines in linear time", async () => {
    const inner = `  x${" ".repeat(400_000)}y`;
    const start = performance.now();
    // An event comes first, so the store does not trim the line breaks before the text.
    const entries = await timeline([CLAUDE[0]!, "", "", inner, "  ", CLAUDE[1]!]);
    expect(performance.now() - start).toBeLessThan(1_000);
    expect(entries.map((entry) => entry.kind)).toEqual(["session", "output", "message"]);
    // A diff of two texts of this size takes minutes, so the test compares them itself.
    expect(entries[1]!.text === inner).toBe(true);
  });

  it("gives each row a number that no row of its role has or had (DI-21.591)", () => {
    const rows = [
      { role: "reviewer", attempt: 2, id: "a" },
      { role: "reviewer", attempt: 2, id: "b" },
      { role: "implementer", attempt: 2, id: "c" },
      { role: "reviewer", attempt: 3, id: "d" },
      { role: "implementer", attempt: 0, id: "e" },
    ];
    const first = assignTranscriptNumbers(rows, { implementer: 6 });
    expect(first.rows.map((row) => [row.id, row.attempt])).toEqual([["a", 2], ["b", 4], ["c", 2], ["d", 3], ["e", 7]]);
    expect(first).toMatchObject({ highest: { reviewer: 4, implementer: 7 }, settled: false });
    expect(assignTranscriptNumbers(first.rows, first.highest)).toEqual({ rows: first.rows, highest: first.highest, settled: true });
  });
});
