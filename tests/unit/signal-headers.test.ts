import { describe, expect, it, vi } from "vitest";
import { McpJsonRpcClient } from "~/adapters/mcp/mcp-json-rpc-client.js";
import { bearerSecretOf, resolveSignalHeaders, signalHeadersOfRow, signalHeadersSchema } from "~/domain/retro/signal-headers.js";

// docs/specs/signal-source-headers.md. A credential is always a product secret, and its value leaves
// only in the header of the request to the endpoint.

const accepts = (headers: unknown) => signalHeadersSchema.safeParse(headers).success;

describe("the headers of a signal source", () => {
  it("take the key schemes of New Relic, Sentry and Datadog", () => {
    expect(accepts([{ name: "Api-Key", value: "{secret:NEW_RELIC_KEY}" }, { name: "include-tags", value: "errors" }])).toBe(true);
    expect(accepts([{ name: "Authorization", value: "Sentry-Bearer {secret:SENTRY_TOKEN}" }])).toBe(true);
    expect(accepts([{ name: "dd-api-key", value: "{secret:DD_API}" }, { name: "dd-application-key", value: "{secret:DD_APP}" }])).toBe(true);
  });

  it("refuse a pasted key, a header of the protocol, a repeated name and a broken template", () => {
    expect(accepts([{ name: "Api-Key", value: "NRAK-PASTED" }])).toBe(false);
    expect(accepts([{ name: "authorization", value: "Bearer pasted" }])).toBe(false);
    expect(accepts([{ name: "mcp-session-id", value: "x" }])).toBe(false);
    expect(accepts([{ name: "include-tags", value: "a" }, { name: "Include-Tags", value: "b" }])).toBe(false);
    expect(accepts([{ name: "X-Note", value: "{secret:OPEN" }])).toBe(false);
    expect(accepts([{ name: "X-Note", value: "a\r\nX-Other: b" }])).toBe(false);
  });

  it("read a row of an earlier release as its bearer header", () => {
    const headers = signalHeadersOfRow({ headers: [], secretName: "SENTRY_TOKEN" });
    expect(headers).toEqual([{ name: "Authorization", value: "Bearer {secret:SENTRY_TOKEN}" }]);
    expect(bearerSecretOf(headers)).toBe("SENTRY_TOKEN");
    expect(bearerSecretOf([{ name: "Authorization", value: "Sentry-Bearer {secret:SENTRY_TOKEN}" }])).toBeNull();
  });

  it("name a missing secret, and never show the value of a broken one", async () => {
    const headers = [{ name: "Api-Key", value: "{secret:KEY}" }];
    await expect(resolveSignalHeaders(headers, () => Promise.resolve(null))).rejects.toThrow("the product secret KEY is missing");
    const broken = await resolveSignalHeaders(headers, () => Promise.resolve("top\nsecret")).catch((error: unknown) => String(error));
    expect(broken).toMatch(/the product secret KEY holds a character/);
    expect(broken).not.toMatch(/top|secret$/);
    expect(await resolveSignalHeaders(headers, () => Promise.resolve("a$&b\n"))).toEqual({ headers: { "Api-Key": "a$&b" }, secrets: ["a$&b"] });
  });
});

describe("the MCP client with request headers", () => {
  const redirect = () => new Response(null, { status: 307, headers: { location: "https://other.test/mcp" } });

  it("sends them on each request and follows no redirect with a key", async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(redirect()));
    const client = new McpJsonRpcClient({ endpoint: "https://mcp.test/mcp", token: null, headers: { "Api-Key": "k" }, fetch: fetchMock });
    await expect(client.listTools()).rejects.toThrow(/redirect/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = (fetchMock.mock.calls[0] as [string, RequestInit])[1];
    expect(init.redirect).toBe("manual");
    expect(init.headers).toMatchObject({ "Api-Key": "k", "Content-Type": "application/json" });
  });
});
