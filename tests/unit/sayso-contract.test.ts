import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { connectionSchema, createdSchema, HttpSaysoClient, reviewSchema } from "~/adapters/sayso/sayso-client.js";
import {
  MAX_SAYSO_ANSWER_CHARACTERS,
  MAX_SAYSO_ANSWERS,
  MAX_SAYSO_CITATIONS,
  MAX_SAYSO_DESCRIPTION_CHARACTERS,
  SAYSO_BLOCKS,
  SAYSO_MODES,
  SAYSO_ROUND_STATUSES,
  saysoTakesAnswers,
} from "~/domain/review/sayso.js";

/**
 * docs/specs/sayso-integration.md, DI-21.683. `sayso-service.openapi.json` is the copy of
 * `schemas/service.openapi.json` of the Sayso release that Factoree is built against. This test finds a
 * drift between that schema and the client.
 */
interface Schema {
  $ref?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  enum?: string[];
  maxLength?: number;
  maxItems?: number;
}

const document = JSON.parse(readFileSync(new URL("../fixtures/sayso-service.openapi.json", import.meta.url), "utf8")) as {
  paths: Record<string, Record<string, unknown>>;
  components: { schemas: Record<string, Schema> };
};
const named = (name: string): Schema => document.components.schemas[name] ?? {};
const resolved = (schema: Schema | undefined): Schema => (schema?.$ref === undefined ? (schema ?? {}) : named(schema.$ref.split("/").at(-1) ?? ""));

/** Each field that Factoree reads and Sayso does not answer, or that Factoree needs and Sayso may leave out. */
const drift = (read: z.ZodType, given: Schema, at: string): string[] => {
  let type: unknown = read;
  while (type instanceof z.ZodOptional || type instanceof z.ZodNullable || type instanceof z.ZodDefault) type = type.unwrap();
  if (type instanceof z.ZodArray) return drift(type.element as z.ZodType, resolved(given.items), `${at}[]`);
  if (!(type instanceof z.ZodObject)) return [];
  return Object.entries(type.shape as Record<string, z.ZodType>).flatMap(([key, field]) => {
    const property = given.properties?.[key];
    if (property === undefined) return [`${at}.${key} is not in the schema of Sayso`];
    return [
      ...(field.safeParse(undefined).success || (given.required ?? []).includes(key) ? [] : [`${at}.${key} is not always answered`]),
      ...drift(field, resolved(property), `${at}.${key}`),
    ];
  });
};

/** Each field of a request that Sayso refuses, because it knows no such field, and each one it misses. */
const refused = (body: unknown, taken: Schema, at: string): string[] => {
  if (Array.isArray(body)) return body.flatMap((entry) => refused(entry, resolved(taken.items), `${at}[]`));
  if (typeof body !== "object" || body === null) return [];
  return [
    ...(taken.required ?? []).filter((key) => !(key in body)).map((key) => `${at}.${key} is missing`),
    ...Object.entries(body).flatMap(([key, value]) =>
      taken.properties?.[key] === undefined ? [`${at}.${key} is unknown to Sayso`] : refused(value, resolved(taken.properties[key]), `${at}.${key}`),
    ),
  ];
};

afterEach(() => vi.unstubAllGlobals());

describe("the service API of Sayso (docs/specs/sayso-integration.md)", () => {
  it("answers every field that Factoree reads", () => {
    expect(drift(connectionSchema, named("ConnectionBody"), "connection")).toEqual([]);
    expect(drift(createdSchema, named("EarlyCreated"), "created")).toEqual([]);
    expect(drift(reviewSchema, named("EarlyResult"), "early review")).toEqual([]);
    expect(drift(reviewSchema, named("ServiceResult"), "head")).toEqual([]);
  });

  it("uses only the words that Factoree knows", () => {
    for (const name of ["EarlyResult", "ServiceResult"]) {
      expect(named(name).properties?.status?.enum).toEqual([...SAYSO_ROUND_STATUSES]);
      expect(named(name).properties?.mode?.enum).toEqual([...SAYSO_MODES]);
      expect(named(name).properties?.blocked_by?.enum).toEqual([...SAYSO_BLOCKS]);
    }
    expect(named("ServiceAnswer").properties?.outcome?.enum).toEqual(["withdrawn", "kept"]);
  });

  it("takes every request that the client sends", async () => {
    const sent: Array<{ method: string; path: string; body: unknown }> = [];
    vi.stubGlobal("fetch", (url: string | URL, init?: RequestInit) => {
      sent.push({ method: (init?.method ?? "GET").toLowerCase(), path: new URL(url).pathname, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
      return Promise.reject(new TypeError("offline"));
    });
    const client = new HttpSaysoClient({ url: "https://sayso.test", serviceKey: "key" });
    const ignore = () => undefined;
    await client.connection("acme/app").catch(ignore);
    await client
      .requestEarlyReview({
        idempotencyKey: "run-1/1", repository: "acme/app", baseSha: "a".repeat(40), treeSha: "b".repeat(40), patch: Buffer.from("x"), patchSha256: "c".repeat(64), title: "T",
        runUrl: "https://factoree.test/runs/1", previousId: "early-0", pullRequest: 7, description: "Goal", answers: [{ finding: "S-1", reason: "No", citations: [{ path: "a.ts", line: 1 }] }],
      })
      .catch(ignore);
    await client.earlyReview("early-1").catch(ignore);
    await client.headReview("acme/app", 7, "d".repeat(40)).catch(ignore);
    await client.cancelEarlyReview("early-1").catch(ignore);

    const known = Object.entries(document.paths).flatMap(([path, methods]) => Object.keys(methods).map((method) => ({ method, pattern: new RegExp(`^${path.replace(/\{[^}]+\}/g, "[^/]+")}$`) })));
    expect(sent).toHaveLength(5);
    for (const call of sent) expect(known.some(({ method, pattern }) => method === call.method && pattern.test(call.path)), `${call.method} ${call.path}`).toBe(true);
    expect(refused(sent[1]?.body, named("EarlyRequest"), "request")).toEqual([]);

    const request = named("EarlyRequest").properties ?? {};
    const answer = named("AnswerRequest").properties ?? {};
    expect(request.description?.maxLength).toBe(MAX_SAYSO_DESCRIPTION_CHARACTERS);
    expect(request.answers?.maxItems).toBe(MAX_SAYSO_ANSWERS);
    expect(answer.reason?.maxLength).toBe(MAX_SAYSO_ANSWER_CHARACTERS);
    expect(answer.citations?.maxItems).toBe(MAX_SAYSO_CITATIONS);
  });

  // DI-21.673. An old Sayso refuses the whole request for one field it does not know.
  it("gets the new fields only at version 0.6.0 or later", () => {
    for (const version of ["0.6.0", "v0.6.0", "0.6.0-3-gabc", "0.6.1", "0.10.0", "1.0.0", "0.6.0+build.4"]) expect(saysoTakesAnswers(version), version).toBe(true);
    for (const version of ["0.5.0", "v0.5.9", "0.5.0-12-g1234abc", "0.6.0-rc.1", "dev", "", "6"]) expect(saysoTakesAnswers(version), version).toBe(false);
  });
});
