import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import { S3EvidenceStorage } from "~/adapters/evidence/s3-evidence-storage.js";
import { hashArtifactBytes } from "~/domain/evidence/evidence-storage.js";
import { artifactLinkOf, isOpenLinkToken, openLinkToken, parseOpenLink } from "~/domain/evidence/artifact-links.js";
import { effectiveBucket, objectStoreFingerprint, objectStoreTested } from "~/domain/retro/transcript.js";
import { registerArtifactRoutes } from "~/http/artifacts.routes.js";
import type { StoredArtifactRecord } from "~/persistence/prisma/stored-artifact.prisma.js";

// docs/specs/s3-object-store.md. Only a screenshot or a video opens without a sign-in, a member of
// another tenant sees nothing, and every link Factoree writes is stable.

const KEY = "0".repeat(64);
const PUBLIC = "https://factoree.example";

const record = (overrides: Partial<StoredArtifactRecord> = {}): StoredArtifactRecord => ({
  id: "11111111-1111-4111-8111-111111111111",
  tenantId: "tenant-a",
  runId: "run-1",
  kind: "screenshot",
  name: "VAL-1.png",
  contentType: "image/png",
  objectKey: "evidence/tenant-a/run-1/x-VAL-1.png",
  bytes: 3,
  sha256: "s",
  openToken: null,
  deletedAt: null,
  createdAt: new Date(),
  ...overrides,
});

describe("artifact links", () => {
  it("gives a screenshot or a video an open link, and any other kind the sign-in link", () => {
    expect(artifactLinkOf(PUBLIC, { id: "a1", kind: "video", openToken: "tok" })).toBe(`${PUBLIC}/artifacts/a1/tok`);
    expect(artifactLinkOf(PUBLIC, { id: "a1", kind: "trace", openToken: "tok" })).toBe(`${PUBLIC}/artifacts/a1`);
  });

  // docs/specs/operations-and-key-rotation.md. A row with an open token compares with it alone. A
  // row with none takes the HMAC under each letter case of each configured key (DI-21.329).
  it("opens a row by its open token, and a row with none by the HMAC under a configured key in any case", () => {
    const OLD = "ab".repeat(32);
    expect(isOpenLinkToken(KEY, { id: "a1", openToken: "tok" }, "tok")).toBe(true);
    expect(isOpenLinkToken(KEY, { id: "a1", openToken: "tok" }, openLinkToken(KEY, "a1"))).toBe(false);
    expect(isOpenLinkToken(KEY, { id: "a1", openToken: null }, openLinkToken(KEY, "a1"))).toBe(true);
    expect(isOpenLinkToken(KEY, { id: "a2", openToken: null }, openLinkToken(KEY, "a1"))).toBe(false);
    expect(isOpenLinkToken(KEY, { id: "a1", openToken: null }, openLinkToken(OLD, "a1"))).toBe(false);
    expect(isOpenLinkToken([KEY, OLD], { id: "a1", openToken: null }, openLinkToken(OLD, "a1"))).toBe(true);
    expect(isOpenLinkToken([KEY, OLD.toUpperCase()], { id: "a1", openToken: null }, openLinkToken(OLD, "a1"))).toBe(true);
  });

  it("reads the artifact id and the token of an issued open link, and nothing else", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(parseOpenLink(`${PUBLIC}/artifacts/${id}/abc_-9`)).toEqual({ artifactId: id, token: "abc_-9" });
    expect(parseOpenLink(`${PUBLIC}/artifacts/${id}`)).toBeNull();
    expect(parseOpenLink("file:///tmp/x.png")).toBeNull();
  });
});

/** An artifact store in memory, with the evidence links already issued per artifact id. */
const memoryArtifacts = (rows: StoredArtifactRecord[], issued: Record<string, string> = {}) => ({
  findSame: (runId: string, name: string, sha256: string) =>
    Promise.resolve(rows.find((row) => row.runId === runId && row.name === name && row.sha256 === sha256) ?? null),
  create: (row: Omit<StoredArtifactRecord, "deletedAt" | "createdAt">) => {
    const created = { ...row, deletedAt: null, createdAt: new Date() };
    rows.push(created);
    return Promise.resolve(created);
  },
  issuedOpenToken: (id: string) => Promise.resolve(issued[id] ?? null),
  claimOpenToken: (id: string, token: string) => {
    const row = rows.find((candidate) => candidate.id === id)!;
    row.openToken ??= token;
    return Promise.resolve(row.openToken);
  },
});

describe("the S3 evidence store", () => {
  it("stores the object under the tenant and run, and a retry reuses it", async () => {
    const puts: string[] = [];
    const rows: StoredArtifactRecord[] = [];
    const storage = new S3EvidenceStorage({
      objectStore: () => Promise.resolve({ put: (key) => (puts.push(key), Promise.resolve()), get: () => Promise.resolve(null), delete: () => Promise.resolve() }),
      artifacts: memoryArtifacts(rows),
      publicUrl: PUBLIC,
    });
    const input = { tenantId: "tenant-a", runId: "run-1", name: "trace.zip", contentType: "application/zip", bytes: new Uint8Array([1, 2]), kind: "trace" };
    const first = await storage.put(input);
    const again = await storage.put(input);
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatch(/^evidence\/tenant-a\/run-1\/[0-9a-f-]{36}-trace\.zip$/);
    expect(first.storageRef).toBe(`${PUBLIC}/artifacts/${rows[0]!.id}`);
    expect(again.storageRef).toBe(first.storageRef);
  });

  it("gives a new screenshot a random open token that its link carries", async () => {
    const rows: StoredArtifactRecord[] = [];
    const storage = new S3EvidenceStorage({
      objectStore: () => Promise.resolve({ put: () => Promise.resolve(), get: () => Promise.resolve(null), delete: () => Promise.resolve() }),
      artifacts: memoryArtifacts(rows),
      publicUrl: PUBLIC,
    });
    const stored = await storage.put({ tenantId: "tenant-a", runId: "run-1", name: "VAL-1.png", contentType: "image/png", bytes: new Uint8Array([1]), kind: "screenshot" });
    expect(rows[0]!.openToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(stored.storageRef).toBe(`${PUBLIC}/artifacts/${rows[0]!.id}/${rows[0]!.openToken}`);
  });

  // DI-21.328. A reused row from before 0.29.0 has no token. Its link must not depend on the key
  // of the worker, which is the new key during a rotation.
  it("gives a reused row with no token the token of its posted link, or a random one", async () => {
    const posted = record({ id: "11111111-1111-4111-8111-111111111111", name: "VAL-1.png" });
    const unposted = record({ id: "22222222-2222-4222-8222-222222222222", name: "VAL-2.png" });
    const rows = [posted, unposted];
    const storage = new S3EvidenceStorage({
      objectStore: () => Promise.reject(new Error("a reused row uploads nothing")),
      artifacts: memoryArtifacts(rows, { [posted.id]: "token-posted-before-0-29" }),
      publicUrl: PUBLIC,
    });
    const input = { tenantId: "tenant-a", runId: "run-1", contentType: "image/png", bytes: new Uint8Array([1]), kind: "screenshot" };
    const sha256 = hashArtifactBytes(input.bytes);
    posted.sha256 = sha256;
    unposted.sha256 = sha256;
    expect((await storage.put({ ...input, name: "VAL-1.png" })).storageRef).toBe(`${PUBLIC}/artifacts/${posted.id}/token-posted-before-0-29`);
    expect(posted.openToken).toBe("token-posted-before-0-29");
    const second = await storage.put({ ...input, name: "VAL-2.png" });
    expect(unposted.openToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second.storageRef).toBe(`${PUBLIC}/artifacts/${unposted.id}/${unposted.openToken}`);
  });
});

describe("the artifact routes", () => {
  const build = (principal: { memberships: Array<{ tenantId: string }> } | null, artifact: StoredArtifactRecord) => {
    const app = Fastify();
    registerArtifactRoutes(app, {
      artifacts: { byId: (id) => Promise.resolve(id === artifact.id ? artifact : null) },
      objectStore: () => Promise.resolve({ presignGet: (key) => `https://bucket.example/${key}?X-Amz-Signature=x` }),
      principal: () => Promise.resolve(principal as never),
      masterKeys: KEY,
    });
    return app;
  };

  it("sends a signed-out reader to the sign-in, and a member of another tenant gets 404", async () => {
    const artifact = record({ kind: "check_log", contentType: "text/plain" });
    const signedOut = await build(null, artifact).inject({ url: `/artifacts/${artifact.id}` });
    expect(signedOut.statusCode).toBe(302);
    expect(signedOut.headers.location).toBe(`/sign-in?next=${encodeURIComponent(`/artifacts/${artifact.id}`)}`);
    expect((await build({ memberships: [{ tenantId: "tenant-b" }] }, artifact).inject({ url: `/artifacts/${artifact.id}` })).statusCode).toBe(404);
    const member = await build({ memberships: [{ tenantId: "tenant-a" }] }, artifact).inject({ url: `/artifacts/${artifact.id}` });
    expect(member.statusCode).toBe(302);
    expect(member.headers.location).toContain("bucket.example/evidence/tenant-a/run-1/");
  });

  it("opens a screenshot through its open link, and never a trace or a wrong token", async () => {
    const screenshot = record();
    expect((await build(null, screenshot).inject({ url: `/artifacts/${screenshot.id}/${openLinkToken(KEY, screenshot.id)}` })).statusCode).toBe(302);
    expect((await build(null, screenshot).inject({ url: `/artifacts/${screenshot.id}/${openLinkToken(KEY, "other")}` })).statusCode).toBe(404);
    const trace = record({ kind: "trace", contentType: "application/zip" });
    expect((await build(null, trace).inject({ url: `/artifacts/${trace.id}/${openLinkToken(KEY, trace.id)}` })).statusCode).toBe(404);
    const deleted = record({ deletedAt: new Date() });
    expect((await build(null, deleted).inject({ url: `/artifacts/${deleted.id}/${openLinkToken(KEY, deleted.id)}` })).statusCode).toBe(404);
    const tokened = record({ openToken: "random-token" });
    expect((await build(null, tokened).inject({ url: `/artifacts/${tokened.id}/random-token` })).statusCode).toBe(302);
    expect((await build(null, tokened).inject({ url: `/artifacts/${tokened.id}/${openLinkToken(KEY, tokened.id)}` })).statusCode).toBe(404);
  });
});

describe("the object store settings", () => {
  const stored = { endpoint: "https://s3.example", bucket: "stored", region: null, accessKey: "AK", secretKey: "SK" };

  it("takes FACTOREE_S3_* over the 0.23 alias, and the alias over the stored field", () => {
    expect(effectiveBucket(stored, { FACTOREE_TRANSCRIPT_S3_BUCKET: "alias" }).bucket).toBe("alias");
    expect(effectiveBucket(stored, { FACTOREE_TRANSCRIPT_S3_BUCKET: "alias", FACTOREE_S3_BUCKET: "new" }).bucket).toBe("new");
  });

  it("counts as tested only while the settings match the ones that passed", () => {
    const sha = objectStoreFingerprint(stored);
    expect(objectStoreTested(stored, sha, {})).toBe(true);
    expect(objectStoreTested({ ...stored, secretKey: "other" }, sha, {})).toBe(false);
    expect(objectStoreTested(stored, sha, { FACTOREE_S3_BUCKET: "other" })).toBe(false);
  });
});
