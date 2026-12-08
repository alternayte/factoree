import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { GitHubRepositoryInstallations } from "~/adapters/github/repository-installation.js";
import type { ContextDiscoveryRequest } from "~/domain/context/context-source.js";
import { githubRepositorySettingsSchema, githubRepositoryOfEndpoint } from "~/domain/context/context-source-configuration.js";
import {
  GitHubRepositoryAccessError,
  GitHubRepositoryContextSource,
  type GitHubRepositoryAccess,
} from "~/domain/context/github-repository-source.js";
import { DEFAULT_REPOSITORY_CONTEXT_CONFIGURATION } from "~/domain/context/repository-context-configuration.js";
import { FakeRepositoryReader } from "../support/fake-repository-reader.js";

const ENDPOINT = "https://github.com/acme/framework";
const CLONE_URL = "https://github.com/acme/framework.git";
const SHA = "c".repeat(40);

const tokens = { tokenForInstallation: () => Promise.resolve("token") };
const access: GitHubRepositoryAccess = {
  credentialFor: (_tenantId, repository) =>
    Promise.resolve({ origin: repository.origin, tokens, githubInstallationId: "7" }),
};

const files = {
  "decisions/0001-queues.md": "# Queues\n\nStatus: Accepted\n",
  "decisions/0002-old-queues.md": "# Old queues\n\nStatus: Superseded by 0001\n",
  "policies/queues.md": "---\ntitle: Queue policy\n---\nUse one queue per service.\n",
  "src/content/docs/guides/retry.mdx": "---\ntitle: Retry guide\n---\nRetry with backoff.\n",
  "src/queue.ts": "export const queue = 1;\n",
  "notes/unrelated.md": "Nothing on topic.\n",
};

const request: ContextDiscoveryRequest = {
  runId: "run-1",
  goal: "Retry queue deliveries.",
  topics: ["queue", "retry"],
  primaryRepository: { slug: "acme/service", url: "https://github.com/acme/service.git", ref: "main" },
  referenceRepositories: [],
  workItemReferences: [],
  decisions: [],
  contextConfiguration: DEFAULT_REPOSITORY_CONTEXT_CONFIGURATION,
};

const sourceOf = (settings: unknown = {}, sourceAccess: GitHubRepositoryAccess = access) =>
  new GitHubRepositoryContextSource({
    sourceId: "framework",
    tenantId: "tenant-1",
    endpoint: ENDPOINT,
    settings: githubRepositorySettingsSchema.parse(settings),
    reader: new FakeRepositoryReader({ [CLONE_URL]: { sha: SHA, files } }),
    access: sourceAccess,
  });

describe("GitHubRepositoryContextSource", () => {
  it("offers documents by class and topic, drops a superseded ADR and source code, and pins the SHA", async () => {
    const candidates = await sourceOf({ authority: ["policies/**"], maxPages: 10 }).discover(request);
    const byPath = new Map(candidates.map((candidate) => [candidate.reference.path, candidate]));

    expect([...byPath.keys()].sort()).toEqual([
      "decisions/0001-queues.md",
      "policies/queues.md",
      "src/content/docs/guides/retry.mdx",
    ]);
    expect(byPath.get("decisions/0001-queues.md")?.authority).toBe("accepted_adr");
    expect(byPath.get("policies/queues.md")?.authority).toBe("architecture_documentation");
    expect(byPath.get("src/content/docs/guides/retry.mdx")?.authority).toBe("documentation");
    for (const candidate of candidates) {
      expect(candidate.reference).toMatchObject({ sourceId: "framework", repository: "acme/framework", sha: SHA });
      expect(candidate.sourceVersion).toBe(SHA);
    }
  });

  it("keeps the files that name the most topics, up to maxPages", async () => {
    const candidates = await sourceOf({ maxPages: 1 }).discover(request);
    expect(candidates.map((candidate) => candidate.reference.path)).toEqual(["decisions/0001-queues.md"]);
  });

  it("keeps only the paths the settings include", async () => {
    const candidates = await sourceOf({ paths: ["src/content/**"] }).discover(request);
    expect(candidates.map((candidate) => candidate.reference.path)).toEqual(["src/content/docs/guides/retry.mdx"]);
  });

  it("yields no candidates when the repository cannot be read", async () => {
    const denied: GitHubRepositoryAccess = {
      credentialFor: () => Promise.reject(new GitHubRepositoryAccessError("not installed")),
    };
    await expect(sourceOf({}, denied).discover(request)).resolves.toEqual([]);
    await expect(sourceOf({}, denied).inspect()).rejects.toThrow("not installed");
  });

  it("fetches a file on a new instance from the reference alone", async () => {
    const [candidate] = await sourceOf({ maxPages: 1 }).discover(request);
    if (candidate === undefined) throw new Error("no candidate");
    const document = await sourceOf().fetch(candidate.reference);
    expect(document.content).toContain("Status: Accepted");
  });
});

describe("githubRepositoryOfEndpoint", () => {
  it("reads the owner and the name of a repository web address", () => {
    expect(githubRepositoryOfEndpoint("framework", ENDPOINT)).toEqual({
      origin: "https://github.com",
      fullName: "acme/framework",
      cloneUrl: CLONE_URL,
    });
  });

  it.each(["https://github.com/acme", "https://github.com/acme/framework.git", "https://github.com/acme/framework/tree/main", "http://github.com/acme/framework"])(
    "refuses %s",
    (endpoint) => {
      expect(() => githubRepositoryOfEndpoint("framework", endpoint)).toThrow("https://<host>/<owner>/<name>");
    },
  );
});

describe("GitHubRepositoryInstallations", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const installationsOf = (status: number, id = 42) =>
    new GitHubRepositoryInstallations({
      credentials: () => Promise.resolve({ appId: "1", privateKey: pem, apiBaseUrl: "https://api.github.com" }),
      tokens,
      webBaseUrl: () => Promise.resolve("https://github.com"),
      tenantInstallations: (tenantId) => Promise.resolve(tenantId === "tenant-1" ? ["42"] : ["99"]),
      fetch: () => Promise.resolve(new Response(JSON.stringify({ id }), { status })),
    });
  const repository = githubRepositoryOfEndpoint("framework", ENDPOINT);

  it("gives the installation of the tenant for the one repository", async () => {
    await expect(installationsOf(200).credentialFor("tenant-1", repository)).resolves.toMatchObject({
      origin: "https://github.com",
      githubInstallationId: "42",
      installations: { "acme/framework": "42" },
    });
  });

  it("refuses an installation of another tenant", async () => {
    await expect(installationsOf(200).credentialFor("tenant-2", repository)).rejects.toThrow("no installation of this workspace");
  });

  it("names the repository when the App is not installed on it", async () => {
    await expect(installationsOf(404).credentialFor("tenant-1", repository)).rejects.toThrow("not installed on acme/framework");
  });

  it("refuses a repository on another host than the App", async () => {
    const other = githubRepositoryOfEndpoint("framework", "https://git.example.com/acme/framework");
    await expect(installationsOf(200).credentialFor("tenant-1", other)).rejects.toThrow("not on https://github.com");
  });
});
