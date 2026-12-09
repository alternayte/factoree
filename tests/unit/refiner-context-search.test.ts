import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ContextGateway,
  ContextGatewayUnauthorizedError,
  contextGatewayTokenSha256,
  gateContextSelection,
  type ContextGatewayCounter,
  type ContextGatewayHit,
  type ContextGatewayRead,
  type ContextGatewaySession,
  type ContextGatewayStore,
} from "~/domain/context/context-gateway.js";
import { ContextResolver } from "~/domain/context/context-resolver.js";
import { ContextSourceRegistry } from "~/domain/context/context-source-registry.js";
import type { ContextCandidate, ContextReference, ContextSource } from "~/domain/context/context-source.js";
import { DISCOVERY_PRIORITY } from "~/domain/context/context-source.js";
import { DEFAULT_REPOSITORY_CONTEXT_CONFIGURATION } from "~/domain/context/repository-context-configuration.js";
import { RepositoryContextSource } from "~/domain/context/repository-source.js";
import { githubRepositorySettingsSchema } from "~/domain/context/context-source-configuration.js";
import { GitHubRepositoryContextSource } from "~/domain/context/github-repository-source.js";
import { FakeRepositoryReader } from "../support/fake-repository-reader.js";

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

const GUIDELINE = "# Idempotency\n\nEvery retried delivery carries an idempotency key.\n";
const guidelineRef: ContextReference = { sourceId: "standards", ref: "standards:idempotency", repository: null, sha: null, path: null };

/** A configured source with one guideline, which its search finds by the word "retry". */
const standards = (content = GUIDELINE): ContextSource => ({
  id: () => "standards",
  // The keyword pass offers the same guideline, so the selection must win over the suggestion.
  discover: async (request) =>
    ((await standards(content).search?.({ ...request, topics: ["retry"] })) ?? []).map((candidate) => ({ ...candidate, sourceVersion: sha256(content) })),
  search: (request): Promise<ContextCandidate[]> =>
    Promise.resolve(
      request.topics.includes("retry")
        ? [
            {
              reference: guidelineRef,
              sourceVersion: "",
              authority: "architecture_documentation",
              reason: "names retry",
              priority: DISCOVERY_PRIORITY.scoped_semantic_search,
              topics: ["retry"],
              sizeBytes: null,
              suggestedClassification: "reference",
              title: "Idempotency guideline",
            },
          ]
        : [],
    ),
  fetch: (reference) => Promise.resolve({ reference, sourceVersion: sha256(content), content }),
});

class MemoryStore implements ContextGatewayStore {
  readonly hits: Array<{ runId: string; hit: ContextGatewayHit }> = [];
  readonly reads: ContextGatewayRead[] = [];
  readonly refused: string[] = [];
  counters = { searches: 0, reads: 0 };
  constructor(private readonly session: ContextGatewaySession, private readonly tokenSha256: string) {}
  byToken(tokenSha256: string) {
    return Promise.resolve(tokenSha256 === this.tokenSha256 ? this.session : null);
  }
  reserve(_id: string, counter: ContextGatewayCounter, limit: number) {
    if (this.counters[counter] >= limit) return Promise.resolve(false);
    this.counters[counter] += 1;
    return Promise.resolve(true);
  }
  recordHits(session: ContextGatewaySession, _kind: "suggestion" | "hit", _query: string | null, hits: readonly ContextGatewayHit[]) {
    for (const hit of hits) this.hits.push({ runId: session.runId, hit });
    return Promise.resolve();
  }
  hitOf(runId: string, ref: string) {
    return Promise.resolve(this.hits.find((entry) => entry.runId === runId && entry.hit.reference.ref === ref)?.hit ?? null);
  }
  recordRead(_session: ContextGatewaySession, read: ContextGatewayRead) {
    this.reads.push(read);
    return Promise.resolve();
  }
  recordRefused(_session: ContextGatewaySession, message: string) {
    this.refused.push(message);
    return Promise.resolve();
  }
}

const session = (endedAt: Date | null = null): ContextGatewaySession => ({
  id: "session-1",
  tenantId: "tenant-1",
  productId: "product-1",
  runId: "run-1",
  primaryRepository: { slug: "acme/app", url: "https://git.test/acme/app.git", ref: "a".repeat(40) },
  expiresAt: new Date(Date.now() + 60_000),
  endedAt,
});

const gatewayOf = (store: MemoryStore) =>
  new ContextGateway({
    store,
    sourcesFor: () => Promise.resolve({ sources: new ContextSourceRegistry([standards()]), kinds: new Map() }),
    redact: (_tenant, _product, text) => Promise.resolve(text),
    logger: { warn: () => undefined },
  });

const call = (gateway: ContextGateway, name: string, args: Record<string, unknown>) =>
  gateway.handle(session(), { id: 1, method: "tools/call", params: { name, arguments: args } });

const textOf = (answer: unknown): string => (answer as { result: { content: Array<{ text: string }> } }).result.content[0]?.text ?? "";

describe("ContextGateway", () => {
  it("reads only a ref a search returned, and records the hash of what it read", async () => {
    const store = new MemoryStore(session(), contextGatewayTokenSha256("token"));
    const gateway = gatewayOf(store);

    expect(textOf(await call(gateway, "read_context", { ref: guidelineRef.ref }))).toContain("no search or suggestion of this run returned it");
    expect(store.reads).toHaveLength(0);

    expect(textOf(await call(gateway, "search_context", { query: "retry deliveries" }))).toContain("Idempotency guideline");
    expect(textOf(await call(gateway, "read_context", { ref: guidelineRef.ref }))).toContain("idempotency key");
    expect(store.reads).toEqual([
      expect.objectContaining({ reference: guidelineRef, authority: "architecture_documentation", contentSha256: sha256(GUIDELINE) }),
    ]);
  });

  it("refuses a search over the session cap", async () => {
    const store = new MemoryStore(session(), contextGatewayTokenSha256("token"));
    store.counters.searches = 20;
    expect(textOf(await call(gatewayOf(store), "search_context", { query: "retry deliveries" }))).toContain("used its 20 searches");
  });

  it("refuses the token of an ended session", async () => {
    const store = new MemoryStore(session(new Date()), contextGatewayTokenSha256("token"));
    await expect(gatewayOf(store).authorize("token")).rejects.toBeInstanceOf(ContextGatewayUnauthorizedError);
  });
});

describe("gateContextSelection", () => {
  it("keeps a selected ref the gateway read, and drops one it never read", () => {
    const read: ContextGatewayRead = { reference: guidelineRef, title: "Idempotency", authority: "architecture_documentation", sourceVersion: "v", contentSha256: "h", bytes: 10 };
    const gate = gateContextSelection(
      [
        { ref: guidelineRef.ref, reason: "the change retries deliveries" },
        { ref: "standards:never-read", reason: "made up" },
      ],
      [read],
    );
    expect(gate.selected).toEqual([{ ...read, reason: "the change retries deliveries" }]);
    expect(gate.dropped.map((entry) => entry.ref)).toEqual(["standards:never-read"]);
  });
});

describe("ContextResolver with the refiner's selection", () => {
  const reader = new FakeRepositoryReader({ "https://git.test/acme/app.git": { sha: "a".repeat(40), files: { "README.md": "the app" } } });
  const resolve = (source: ContextSource, contentSha256: string) =>
    new ContextResolver().resolve({
      runId: "run-1",
      goal: "Retry failed deliveries.",
      acceptanceCriteria: [],
      primaryRepository: { slug: "acme/app", url: "https://git.test/acme/app.git", ref: "main" },
      referenceRepositories: [],
      workItemReferences: [],
      decisions: [],
      contextConfiguration: DEFAULT_REPOSITORY_CONTEXT_CONFIGURATION,
      sources: new ContextSourceRegistry([new RepositoryContextSource({ reader }), source]),
      selectedContext: [
        { reference: guidelineRef, title: "Idempotency", authority: "architecture_documentation", sourceVersion: sha256(GUIDELINE), contentSha256, bytes: 50, reason: "the change retries deliveries" },
      ],
    });

  it("freezes a selected document as a required file with the source's authority and the read hash", async () => {
    const resolved = await resolve(standards(), sha256(GUIDELINE));
    expect(resolved.contract.items.find((item) => item.reference.ref === guidelineRef.ref)).toMatchObject({
      classification: "required",
      authority: "architecture_documentation",
      contentSha256: sha256(GUIDELINE),
    });
    expect(resolved.searchable).toBe(true);
  });

  it("freezes the suggestions as keyword hits when the refiner could not reach the gateway", async () => {
    // docs/specs/sandbox-url.md. A wrong sandbox URL must not drop the company standards from the run.
    const resolved = await new ContextResolver().resolve({
      runId: "run-1",
      goal: "Retry failed deliveries.",
      acceptanceCriteria: [],
      primaryRepository: { slug: "acme/app", url: "https://git.test/acme/app.git", ref: "main" },
      referenceRepositories: [],
      workItemReferences: [],
      decisions: [],
      contextConfiguration: DEFAULT_REPOSITORY_CONTEXT_CONFIGURATION,
      sources: new ContextSourceRegistry([new RepositoryContextSource({ reader }), standards()]),
      freezeSuggestions: true,
    });
    expect(resolved.contract.items.some((item) => item.reference.ref === guidelineRef.ref)).toBe(true);
    expect(resolved.suggestions).toEqual([]);
  });

  it("delivers no file of a document whose content changed after the read", async () => {
    const resolved = await resolve(standards("# Idempotency\n\nChanged.\n"), sha256(GUIDELINE));
    expect(resolved.contract.items.find((item) => item.reference.ref === guidelineRef.ref)?.classification).toBe("discoverable");
  });
});

describe("GitHubRepositoryContextSource.search", () => {
  it("finds a guideline by a word in its text that its path does not name", async () => {
    const source = new GitHubRepositoryContextSource({
      sourceId: "framework",
      tenantId: "tenant-1",
      endpoint: "https://github.com/acme/framework",
      settings: githubRepositorySettingsSchema.parse({}),
      reader: new FakeRepositoryReader({
        "https://github.com/acme/framework.git": {
          sha: "c".repeat(40),
          files: { "guidelines/GDL-001.md": "# GDL-001\n\nEvery retried delivery carries an idempotency key.\n", "guidelines/GDL-002.md": "# Logging\n" },
        },
      }),
      access: { credentialFor: (_tenant, repository) => Promise.resolve({ origin: repository.origin, tokens: { tokenForInstallation: () => Promise.resolve("t") }, githubInstallationId: "7" }) },
    });
    const hits = await source.search({
      runId: "run-1",
      goal: "idempotency",
      topics: ["idempotency"],
      primaryRepository: { slug: "acme/app", url: "https://github.com/acme/app.git", ref: "main" },
      referenceRepositories: [],
      workItemReferences: [],
      decisions: [],
      contextConfiguration: DEFAULT_REPOSITORY_CONTEXT_CONFIGURATION,
    });
    expect(hits.map((hit) => hit.reference.path)).toEqual(["guidelines/GDL-001.md"]);
  });
});
