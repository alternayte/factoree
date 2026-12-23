import { safeUrlForMessage } from "~/domain/runs/checkout.js";
import { readTextWithCap } from "~/adapters/http/capped-response-body.js";
import { readEventStreamAnswer } from "./event-stream.js";

/**
 * SDD section 17 and SDD section 10. One MCP server, reached over JSON-RPC 2.0 on HTTP.
 * DI-5.9: this is a small hand-written JSON-RPC client over `fetch`, not an npm
 * dependency. SDD section 60 forbids the token in any error message or log line, so no message
 * built here interpolates it.
 */
export interface McpToolPort {
  /** Calls one tool and returns the concatenated text content of the answer. */
  callTool(name: string, args: Record<string, unknown>): Promise<string>;
  /** docs/specs/retro-web-research.md. The tools the server lists, for the signal source connection test. */
  listTools?(): Promise<McpToolDescription[]>;
}

/** One tool a server lists. readOnly is the server's readOnlyHint: a hint, never a guarantee. */
export interface McpToolDescription {
  name: string;
  description: string | null;
  readOnly: boolean;
  inputSchema: Record<string, unknown> | null;
}

export class McpError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "McpError";
  }
}

/**
 * The longest one MCP request may take. A slow MCP server must not hold a Run. The signal also
 * covers the read of the body, so it bounds a whole event stream too
 * (docs/specs/external-context-delivery.md).
 */
export const MCP_TIMEOUT_MS = 15_000;

/**
 * SDD section 18. The longest body one MCP answer may carry. An MCP tool answer is text a prompt
 * later reads, and the Context Contract caps preloaded content far below this, so four mebibytes
 * is generous for a real answer and small enough that a hostile server cannot exhaust the worker.
 */
export const MCP_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

const MCP_PROTOCOL_VERSION = "2025-06-18";

interface JsonRpcSuccess {
  jsonrpc: "2.0";
  id: number;
  result: unknown;
}

interface JsonRpcFailure {
  jsonrpc: "2.0";
  id: number;
  error: { code: number; message: string };
}

type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isJsonRpcFailure = (value: JsonRpcResponse): value is JsonRpcFailure =>
  "error" in value && value.error !== undefined;

const asRecord = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});

export interface McpJsonRpcClientOptions {
  endpoint: string;
  /** The bearer token, or null when the MCP server needs none. */
  token: string | null;
  /** docs/specs/signal-source-headers.md. More request headers. The headers of the protocol win. */
  headers?: Readonly<Record<string, string>>;
  fetch: typeof fetch;
}

/**
 * A small hand-written JSON-RPC 2.0 client for one MCP server, reached over HTTP. It performs
 * the `initialize` handshake once, lazily, before the first tool call, then reuses the session
 * header the server returned on every later request. SDD section 58 gates every tool call
 * through the Action Policy before it reaches this client; this client itself trusts its caller.
 */
export class McpJsonRpcClient implements McpToolPort {
  private readonly endpoint: string;
  /** The endpoint as a message may name it. SDD section 60 keeps a credential out of a message. */
  private readonly safeEndpoint: string;
  private readonly token: string | null;
  private readonly headers: Readonly<Record<string, string>>;
  private readonly redirect: "follow" | "manual";
  private readonly fetchImpl: typeof fetch;
  private nextId = 1;
  private sessionId: string | null = null;
  private initializePromise: Promise<void> | null = null;

  constructor(options: McpJsonRpcClientOptions) {
    this.endpoint = options.endpoint;
    this.safeEndpoint = safeUrlForMessage(options.endpoint);
    this.token = options.token;
    this.headers = options.headers ?? {};
    // fetch drops only Authorization on a redirect to another host, so a key in any other header
    // would reach that host.
    this.redirect = Object.keys(this.headers).every((name) => name.toLowerCase() === "authorization") ? "follow" : "manual";
    this.fetchImpl = options.fetch;
  }

  /**
   * Calls the server on every invocation. An MCP server is a live source, so two identical calls
   * at different moments can legitimately answer differently, and a Run that retries a failed
   * call needs a real retry, not a replayed failure. See SDD section 17 and SDD section 58.
   */
  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    await this.ensureInitialized();
    const result = asRecord(await this.request("tools/call", { name, arguments: args }));
    const content = Array.isArray(result["content"]) ? (result["content"] as unknown[]) : [];
    const text = content
      .map((entry) => asRecord(entry))
      .filter((entry) => entry["type"] === "text" && typeof entry["text"] === "string")
      .map((entry) => entry["text"] as string)
      .join("");

    if (result["isError"] === true) {
      throw new McpError(`The MCP tool "${name}" answered with an error: ${text || "no message"}.`);
    }

    return text;
  }

  async listTools(): Promise<McpToolDescription[]> {
    await this.ensureInitialized();
    const tools: McpToolDescription[] = [];
    let cursor: string | null = null;
    // A server pages its tool list. Ten pages bound a hostile server.
    for (let page = 0; page < 10; page += 1) {
      const result = asRecord(await this.request("tools/list", cursor === null ? {} : { cursor }));
      for (const entry of Array.isArray(result["tools"]) ? (result["tools"] as unknown[]) : []) {
        const tool = asRecord(entry);
        if (typeof tool["name"] !== "string" || tool["name"] === "") continue;
        const annotations = asRecord(tool["annotations"]);
        tools.push({
          name: tool["name"],
          description: typeof tool["description"] === "string" ? tool["description"] : null,
          readOnly: annotations["readOnlyHint"] === true,
          inputSchema: isRecord(tool["inputSchema"]) ? tool["inputSchema"] : null,
        });
      }
      cursor = typeof result["nextCursor"] === "string" && result["nextCursor"] !== "" ? result["nextCursor"] : null;
      if (cursor === null) break;
    }
    return tools;
  }

  private ensureInitialized(): Promise<void> {
    this.initializePromise ??= this.initialize().catch((error: unknown) => {
      // A failed handshake must not poison the client for its whole life. Clear the cached
      // promise so the next call retries the handshake, the same way a repeat tool call
      // reaches the server again instead of replaying a stale failure.
      this.initializePromise = null;
      throw error;
    });
    return this.initializePromise;
  }

  private async initialize(): Promise<void> {
    const { headers } = await this.send("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "factoree", version: "1" },
    });

    const sessionId = headers.get("mcp-session-id");
    if (sessionId !== null && sessionId.length > 0) this.sessionId = sessionId;

    await this.notify("notifications/initialized", {});
  }

  private async request(method: string, params: Record<string, unknown>): Promise<unknown> {
    const { body } = await this.send(method, params);
    if (!isRecord(body)) {
      throw new McpError(
        `The MCP server at ${this.safeEndpoint} answered "${method}" with a body that was not a JSON-RPC object.`,
      );
    }
    const rpcBody = body as unknown as JsonRpcResponse;
    if (isJsonRpcFailure(rpcBody)) {
      throw new McpError(`The MCP server refused "${method}": ${rpcBody.error.message}.`);
    }
    if (!("result" in rpcBody)) {
      throw new McpError(
        `The MCP server at ${this.safeEndpoint} answered "${method}" with neither a result nor an error.`,
      );
    }
    return rpcBody.result;
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      ...this.headers,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    if (this.token !== null) headers["Authorization"] = `Bearer ${this.token}`;
    if (this.sessionId !== null) headers["Mcp-Session-Id"] = this.sessionId;
    return headers;
  }

  private async send(method: string, params: Record<string, unknown>): Promise<{ body: unknown; headers: Headers }> {
    const id = this.nextId;
    this.nextId += 1;

    let response: Response;
    try {
      response = await this.fetchImpl(this.endpoint, {
        method: "POST",
        headers: this.buildHeaders(),
        redirect: this.redirect,
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
        signal: AbortSignal.timeout(MCP_TIMEOUT_MS),
      });
    } catch (cause) {
      throw new McpError(`The MCP request "${method}" failed before it received a response.`, { cause });
    }

    if (this.redirect === "manual" && response.status >= 300 && response.status < 400) {
      throw new McpError(`The MCP server answered "${method}" with a redirect. Set the endpoint to the final URL, because Factoree sends no key to another address.`);
    }
    if (!response.ok) {
      throw new McpError(`The MCP request "${method}" received an unexpected status ${response.status}.`);
    }

    // docs/specs/external-context-delivery.md and DI-21.34. The Streamable HTTP transport answers a POST with
    // either one JSON body or a server-sent event stream that carries the JSON-RPC answer. The
    // stream is read until the answer with this request id arrives; a notification or a server
    // request in it is ignored.
    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    if (contentType.startsWith("text/event-stream")) {
      let outcome;
      try {
        outcome = await readEventStreamAnswer(response, id, MCP_MAX_RESPONSE_BYTES);
      } catch (cause) {
        throw new McpError(`The MCP request "${method}" returned a stream that could not be read.`, { cause });
      }
      if (outcome.kind === "too_large") {
        throw new McpError(
          `The MCP server at ${this.safeEndpoint} answered "${method}" with a stream larger than ` +
            `${MCP_MAX_RESPONSE_BYTES} bytes.`,
        );
      }
      if (outcome.kind === "ended") {
        throw new McpError(
          `The MCP server at ${this.safeEndpoint} ended the stream of "${method}" without the answer.`,
        );
      }
      return { body: outcome.message, headers: response.headers };
    }

    let text: string | null;
    try {
      text = await readTextWithCap(response, MCP_MAX_RESPONSE_BYTES);
    } catch (cause) {
      throw new McpError(`The MCP request "${method}" returned a body that could not be read.`, { cause });
    }
    if (text === null) {
      throw new McpError(
        `The MCP server at ${this.safeEndpoint} answered "${method}" with a body larger than ` +
          `${MCP_MAX_RESPONSE_BYTES} bytes.`,
      );
    }

    let body: unknown;
    try {
      body = JSON.parse(text) as unknown;
    } catch (cause) {
      throw new McpError(`The MCP request "${method}" returned a body that was not JSON.`, { cause });
    }

    return { body, headers: response.headers };
  }

  /** A notification carries no id and expects no body. */
  private async notify(method: string, params: Record<string, unknown>): Promise<void> {
    try {
      const response = await this.fetchImpl(this.endpoint, {
        method: "POST",
        headers: this.buildHeaders(),
        redirect: this.redirect,
        body: JSON.stringify({ jsonrpc: "2.0", method, params }),
        signal: AbortSignal.timeout(MCP_TIMEOUT_MS),
      });
      // The notification body is never read, so cancel it to release the connection instead of
      // holding it until the garbage collector runs. `catch` guards a body that is absent or
      // already cancelled, which must not throw here.
      await response.body?.cancel().catch(() => undefined);
    } catch (cause) {
      throw new McpError(`The MCP notification "${method}" failed before it received a response.`, { cause });
    }
  }
}
