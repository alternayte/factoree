import { describe, expect, it } from "vitest";
import { DatadogTool } from "~/adapters/error-tools/datadog-tool.js";
import { openErrorTool } from "~/adapters/error-tools/index.js";
import { NewRelicTool } from "~/adapters/error-tools/newrelic-tool.js";
import { SentryTool } from "~/adapters/error-tools/sentry-tool.js";
import { framesOfText } from "~/adapters/error-tools/stack-frames.js";
import { sentryNextRequestAt, ToolHttp } from "~/adapters/error-tools/tool-http.js";

/** Answers in the shape that each tool documents. Only `just live` proves the shape itself. */
const RANGE = { from: new Date("2026-12-23T11:00:00Z"), to: new Date("2026-12-23T12:00:00Z") };
const json = (body: unknown, init: ResponseInit = {}): Response => new Response(JSON.stringify(body), init);
const answering = (answer: (url: URL, body: Record<string, unknown>) => Response) => {
  const calls: URL[] = [];
  const call = ((input: URL, init?: RequestInit) => {
    calls.push(input);
    return Promise.resolve(answer(input, typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {}));
  }) as typeof fetch;
  return { call, calls };
};

describe("the requests to an error tool", () => {
  const http = (responses: Response[], waits: number[]) => {
    let now = 1_000_000;
    return new ToolHttp({
      tool: "Sentry",
      baseUrl: "https://sentry.example.com",
      headers: { Authorization: "Bearer secret-key" },
      nextRequestAt: sentryNextRequestAt,
      permissions: "event:read",
      call: (() => Promise.resolve(responses.shift()!)),
      now: () => now,
      sleep: (ms) => {
        waits.push(ms);
        now += ms;
        return Promise.resolve();
      },
    });
  };

  it("waits as the headers say, and ends a read whose wait is too long", async () => {
    const waits: number[] = [];
    expect((await http([json({}, { status: 429, headers: { "retry-after": "20" } }), json({ ok: true })], waits).get("x")).body).toEqual({ ok: true });
    expect(waits).toEqual([20_000]);
    const far = json({}, { status: 429, headers: { "x-sentry-rate-limit-reset": "5000" } });
    await expect(http([far], []).get("x")).rejects.toThrow("accepts no request for 4000 seconds");
  });

  it("follows no redirect, names the missing permission, and never names the key", async () => {
    await expect(http([new Response(null, { status: 302, headers: { location: "https://evil.example" } })], []).get("x")).rejects.toThrow("follows no redirect");
    const refused = await http([json({}, { status: 403 })], []).get("x").catch((error: unknown) => error);
    expect(refused).toMatchObject({ missing: "event:read" });
    expect(String(refused)).not.toContain("secret-key");
  });
});

describe("the sign-in of an error source", () => {
  it("names a missing secret, and refuses one that no header can carry without its value", async () => {
    const source = { name: "n", tool: "sentry" as const, settings: { url: "https://us.sentry.io", organization: "acme" }, secrets: { token: "SENTRY_TOKEN" }, environments: ["production"], serviceRules: [], enabled: true };
    await expect(openErrorTool(source, () => Promise.resolve(null))).rejects.toMatchObject({ missing: "the product secret SENTRY_TOKEN" });
    const refused = await openErrorTool(source, () => Promise.resolve("se\ncret")).catch((error: unknown) => String(error));
    expect(refused).toContain("SENTRY_TOKEN");
    expect(refused).not.toContain("se\ncret");
    await expect(openErrorTool(source, () => Promise.resolve("token\n"))).resolves.toBeInstanceOf(SentryTool);
  });
});

describe("SentryTool", () => {
  const settings = { url: "https://us.sentry.io", organization: "acme" };

  it("reads every page of the environments and keeps the first event of the issue, not of the range", async () => {
    const issue = (id: string) => ({ id, metadata: { type: "TypeError", value: "x" }, count: "12", userCount: 3, firstSeen: "2026-12-23T11:01:00Z", lastSeen: "2026-12-23T11:30:00Z", lifetime: { firstSeen: "2026-01-01T00:00:00Z" }, project: { slug: "web" } });
    const { call, calls } = answering((url) =>
      url.searchParams.has("cursor")
        ? json([issue("2")], { headers: { link: '<https://x>; rel="next"; results="false"; cursor="0:200:0"' } })
        : json([issue("1")], { headers: { link: '<https://x>; rel="previous"; results="false"; cursor="0:0:1", <https://x>; rel="next"; results="true"; cursor="0:100:0"' } }),
    );
    const errors = await new SentryTool(settings, {}, ["production", "prod-eu"], call).errorsIn(RANGE);
    expect(errors.map((error) => error.id)).toEqual(["1", "2"]);
    expect(errors[0]).toMatchObject({ events: 12, users: 3, service: "web", firstSeenAt: new Date("2026-01-01T00:00:00Z") });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.searchParams.getAll("environment")).toEqual(["production", "prod-eu"]);
  });

  it("puts the frame that failed first, and leaves personal data in Sentry", async () => {
    const event = {
      dateCreated: "2026-12-23T11:30:00Z",
      release: { version: "web@2", lastCommit: { id: "a".repeat(40), repository: { name: "acme/shop" } } },
      tags: [{ key: "browser", value: "Safari" }, { key: "user", value: "email:jo@example.com" }],
      user: { email: "jo@example.com" },
      entries: [
        { type: "exception", data: { values: [{ type: "TypeError", value: "x", stacktrace: { frames: [{ filename: "src/a.ts", lineNo: 1, inApp: true }, { filename: "src/b.ts", lineNo: 2, inApp: true, vars: { card: "4111" } }] } }] } },
        { type: "request", data: { method: "GET", url: "https://shop.example/cart?token=abc", cookies: [["sid", "1"]] } },
      ],
    };
    const { call } = answering(() => json(event));
    const details = await new SentryTool(settings, {}, ["production"], call).details({ id: "1", errorClass: "TypeError", service: "web", firstSeenAt: RANGE.from, lastSeenAt: RANGE.to });
    expect(details.frames.map((frame) => frame.file)).toEqual(["src/b.ts", "src/a.ts"]);
    expect(details).toMatchObject({ commit: "a".repeat(40), repository: "acme/shop" });
    expect(JSON.stringify(details)).not.toMatch(/jo@example|4111|token=abc|sid/);
  });
});

describe("NewRelicTool", () => {
  it("counts an error after a deploy in the same group that the read gave it", async () => {
    const entities = { data: { actor: { entitySearch: { results: { nextCursor: null, entities: [{ guid: "G1", name: "api", permalink: "https://one.newrelic.com/x" }] } } } } };
    const rows = (results: unknown[]) => json({ data: { actor: { account: { nrql: { results } } } } });
    const queries: string[] = [];
    const { call } = answering((_url, body) => {
      const { query, accountId } = body["variables"] as { query: string; accountId?: number };
      if (accountId === undefined) return json(entities);
      queries.push(query);
      if (!query.includes("FROM TransactionError")) return rows([]);
      return rows(
        query.includes("uniqueCount")
          ? [
              { facet: ["G1", "api", "TimeoutError", "order 1 timed out"], events: 4, users: 2, first: 1, last: 2 },
              { facet: ["G1", "api", "TimeoutError", "order 22 timed out"], events: 5, users: 1, first: 1, last: 9 },
              { facet: ["G1", "api", "TimeoutError", "cart is gone"], events: 7, users: 1, first: 1, last: 2 },
            ]
          : [{ facet: ["G1", "order 3 timed out"], events: 6 }, { facet: ["G1", "cart is gone"], events: 50 }],
      );
    });
    const tool = new NewRelicTool({ region: "eu", accountId: 1, environmentAttribute: "tags.environment" }, {}, ["it's prod"], call);
    const errors = await tool.errorsIn(RANGE);
    expect(errors.map((error) => [error.message, error.events, error.users])).toEqual([["order 1 timed out", 9, 2], ["cart is gone", 7, 1]]);
    expect(await tool.countOf(errors[0]!, RANGE)).toBe(6);
    // A quote in a setting or in an error text cannot leave its string.
    expect(queries.every((query) => query.includes("IN ('it\\'s prod')"))).toBe(true);
  });

  it("names the region when New Relic refuses a key of the other region", async () => {
    const { call } = answering(() => json({ errors: [{ message: "not authorized for account region" }] }, { status: 403 }));
    await expect(new NewRelicTool({ region: "eu", accountId: 1, environmentAttribute: "tags.environment" }, {}, ["production"], call).services()).rejects.toMatchObject({ missing: expect.stringContaining("region") as string });
  });
});

describe("DatadogTool", () => {
  it("joins each count with its issue, and does not read an issue that a full answer cut off as zero events", async () => {
    const answer = (ids: string[]) => json({
      data: ids.map((id) => ({ id, attributes: { total_count: 11, impacted_users: 2 } })),
      included: ids.map((id) => ({ id, type: "issue", attributes: { error_type: "KeyError", error_message: "'a'", service: "api", first_seen: 1, last_seen: Date.parse("2026-12-23T11:59:00Z") } })),
    });
    const key = { id: "z", errorClass: "KeyError", service: "api", firstSeenAt: RANGE.from, lastSeenAt: RANGE.to };
    const tool = (ids: string[]) => new DatadogTool({ site: "datadoghq.eu" }, {}, ["production"], answering(() => answer(ids)).call);
    expect((await tool(["1"]).errorsIn(RANGE))[0]).toMatchObject({ id: "1", errorClass: "KeyError", events: 11, users: 2, url: "https://app.datadoghq.eu/error-tracking/issue/1" });
    expect(await tool(["1"]).countOf(key, RANGE)).toBe(0);
    await expect(tool(Array.from({ length: 100 }, (_, index) => String(index))).countOf(key, RANGE)).rejects.toThrow("100 most frequent");
  });
});

describe("the frames of a stack trace as text", () => {
  it.each([
    ["JavaScript", "TypeError: x\n    at total (/app/src/cart.js:4:9)\n    at next (/app/node_modules/express/index.js:1:1)", "/app/src/cart.js", 4],
    ["Python", 'Traceback:\n  File "/usr/lib/python3/runpy.py", line 1, in run\n  File "/app/shop/cart.py", line 9, in total', "/app/shop/cart.py", 9],
    [".NET", "   at Shop.Cart.Total(Order o) in /src/Shop/Cart.cs:line 12", "/src/Shop/Cart.cs", 12],
    ["Java", "\tat com.acme.shop.Cart.total(Cart.java:33)", "com/acme/shop/Cart.java", 33],
    ["Go", "main.total(...)\n\t/app/shop/cart.go:21 +0x1d", "/app/shop/cart.go", 21],
    ["Ruby", "/app/lib/shop/cart.rb:7:in `total'", "/app/lib/shop/cart.rb", 7],
  ])("reads %s with the frame that failed first", (_language, stack, file, line) => {
    expect(framesOfText(stack)[0]).toMatchObject({ file, line, inApp: true });
  });
});
