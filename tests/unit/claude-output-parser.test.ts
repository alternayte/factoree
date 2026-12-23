import { describe, expect, it } from "vitest";
import { parseClaudeOutput } from "~/adapters/runners/claude-code/output-parser.js";

describe("parseClaudeOutput", () => {
  it("reads the session identifier of the first event that carries one", () => {
    const text = [
      '{"type":"system","subtype":"init","session_id":"ses-abc"}',
      '{"type":"result","subtype":"success","session_id":"ses-def","result":"done"}',
    ].join("\n");
    expect(parseClaudeOutput(text).sessionId).toBe("ses-abc");
  });

  it("reads the summary from the result event", () => {
    const text = '{"type":"result","subtype":"success","session_id":"s","result":"The change is applied."}';
    expect(parseClaudeOutput(text).summary).toBe("The change is applied.");
  });

  it("reads the last assistant text when no result event arrived", () => {
    const text = [
      '{"type":"assistant","session_id":"s","message":{"content":[{"type":"text","text":"first"}]}}',
      '{"type":"assistant","session_id":"s","message":{"content":[{"type":"text","text":"second"}]}}',
    ].join("\n");
    expect(parseClaudeOutput(text).summary).toBe("second");
  });

  it("joins every text block of one assistant message", () => {
    const text =
      '{"type":"assistant","message":{"content":[{"type":"text","text":"a"},{"type":"tool_use"},{"type":"text","text":"b"}]}}';
    expect(parseClaudeOutput(text).summary).toBe("a\nb");
  });

  it("prefers the result event over an earlier assistant message", () => {
    const text = [
      '{"type":"assistant","message":{"content":[{"type":"text","text":"thinking"}]}}',
      '{"type":"result","subtype":"success","result":"final"}',
    ].join("\n");
    expect(parseClaudeOutput(text).summary).toBe("final");
  });

  it("reads the result of an error event, because the text is still evidence", () => {
    const text = '{"type":"result","subtype":"error_during_execution","is_error":true,"result":"it broke"}';
    expect(parseClaudeOutput(text).summary).toBe("it broke");
  });

  it("skips a line that is not JSON and keeps it as the last resort summary", () => {
    expect(parseClaudeOutput("a plain progress line\n").summary).toBe("a plain progress line");
  });

  it("skips a JSON value that is not an object", () => {
    expect(parseClaudeOutput("null\n42\n[1,2]\n\"text\"\n").sessionId).toBeNull();
  });

  it("reports nothing for empty output", () => {
    expect(parseClaudeOutput("")).toEqual({ sessionId: null, summary: "", usage: null, model: null, toolInputs: [] });
  });

  // docs/specs/agent-session-usage-and-hangs.md. The result event carries the usage and the cost.
  it("reads the usage and the cost of the result event and the model of the init event", () => {
    const text = [
      '{"type":"system","subtype":"init","session_id":"s","model":"claude-sonnet-4-5"}',
      '{"type":"result","subtype":"success","result":"done","num_turns":7,"total_cost_usd":0.4213,' +
        '"usage":{"input_tokens":120,"output_tokens":3400,"cache_read_input_tokens":90000,"cache_creation_input_tokens":5000}}',
    ].join("\n");
    const parsed = parseClaudeOutput(text);
    expect(parsed.model).toBe("claude-sonnet-4-5");
    expect(parsed.usage).toEqual({
      inputTokens: 120,
      outputTokens: 3400,
      reasoningTokens: null,
      cacheReadTokens: 90000,
      cacheWriteTokens: 5000,
      costUsd: 0.4213,
      turns: 7,
      longestTurnMs: null,
    });
  });

  // Issue 240, DI-21.570. Background work that ends after the final turn adds a second result event.
  describe("with a second result event of one small turn", () => {
    const result = (turns: number, output: number, cost: number, modelUsage?: object): string =>
      JSON.stringify({
        type: "result",
        subtype: "success",
        result: "done",
        num_turns: turns,
        total_cost_usd: cost,
        usage: { input_tokens: 10, output_tokens: output, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 },
        ...(modelUsage === undefined ? {} : { modelUsage }),
      });
    const model = (output: number) => ({ inputTokens: 5, outputTokens: output, cacheReadInputTokens: 700, cacheCreationInputTokens: 30, costUSD: 1 });

    it("takes the tokens from the last modelUsage, and sums the turns", () => {
      const text = [
        result(80, 4000, 16.5, { "claude-opus-5": model(4000), "claude-haiku-4-5": model(100) }),
        result(1, 158, 16.99, { "claude-opus-5": model(4158), "claude-haiku-4-5": model(100) }),
      ].join("\n");
      expect(parseClaudeOutput(text).usage).toMatchObject({
        inputTokens: 10,
        outputTokens: 4258,
        cacheReadTokens: 1400,
        cacheWriteTokens: 60,
        costUsd: 16.99,
        turns: 81,
      });
    });

    it("sums the usage of each event when none has a modelUsage, and keeps the last cost over 0", () => {
      const text = [result(80, 4000, 16.5), result(1, 158, 0)].join("\n");
      expect(parseClaudeOutput(text).usage).toMatchObject({ inputTokens: 20, outputTokens: 4158, cacheReadTokens: 200, cacheWriteTokens: 40, costUsd: 16.5, turns: 81 });
    });
  });

  it("reports no usage for a session that wrote no result event", () => {
    const text = '{"type":"assistant","message":{"content":[{"type":"text","text":"thinking"}]}}';
    expect(parseClaudeOutput(text).usage).toBeNull();
  });

  it("never throws on malformed input", () => {
    expect(() => parseClaudeOutput('{"type":"result","result":{"nested":true}}')).not.toThrow();
  });
});
