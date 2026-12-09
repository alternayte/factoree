import { posix } from "node:path";
import type { RepositoryCredential, RepositoryReader } from "~/adapters/github/git-repository-reader.js";
import { FACTOREE_CONFIG_PATH, parseFactoreeConfig } from "~/domain/products/factoree-config.js";
import { readAdrStatus } from "./adr-status.js";
import type { AuthorityClass } from "./authority.js";
import type { GitHubRepositoryEndpoint, GitHubRepositorySourceSettings } from "./context-source-configuration.js";
import { githubRepositoryOfEndpoint } from "./context-source-configuration.js";
import type {
  ContextCandidate,
  ContextDiscoveryRequest,
  ContextDocument,
  ContextReference,
  ContextSource,
  DiscoveryRule,
} from "./context-source.js";
import { DISCOVERY_PRIORITY } from "./context-source.js";
import { classifyPath } from "./repository-source.js";
import { topicsIn } from "./topics.js";

/** A repository the GitHub App of the tenant cannot read for this source. Its message names why. */
export class GitHubRepositoryAccessError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "GitHubRepositoryAccessError";
  }
}

/**
 * docs/specs/github-repository-context-source.md. The read-only credential source of one
 * repository, through an installation of the tenant's GitHub App. It throws
 * `GitHubRepositoryAccessError` when no installation of the tenant reaches the repository.
 */
export interface GitHubRepositoryAccess {
  credentialFor(tenantId: string, repository: GitHubRepositoryEndpoint): Promise<RepositoryCredential>;
}

/** One file of the repository that the source can offer. */
export interface GitHubRepositoryFile {
  path: string;
  objectId: string;
  authority: AuthorityClass;
  reason: string;
  rule: DiscoveryRule;
  sizeBytes: number;
}

/** The files of the repository at one SHA, before the topic match. */
export interface GitHubRepositoryListing {
  sha: string;
  files: GitHubRepositoryFile[];
  /** True when the tree held more files than the reader lists. */
  truncated: boolean;
}

const MARKDOWN = /\.(md|mdx)$/i;

/** docs/specs/refiner-context-search.md. The most files one search returns. */
export const GITHUB_REPOSITORY_SEARCH_HITS = 10;

/** The front-matter `title` of a Markdown file, or an empty string. */
export const frontMatterTitle = (content: string): string => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (match === null) return "";
  const line = (match[1] ?? "").split(/\r?\n/).find((entry) => /^title\s*:/.test(entry));
  if (line === undefined) return "";
  return line.replace(/^title\s*:\s*/, "").trim().replace(/^(["'])(.*)\1$/, "$2");
};

export interface GitHubRepositoryContextSourceOptions {
  sourceId: string;
  tenantId: string;
  /** `https://<host>/<owner>/<name>`. */
  endpoint: string;
  settings: GitHubRepositorySourceSettings;
  reader: RepositoryReader;
  access: GitHubRepositoryAccess;
}

/**
 * docs/specs/github-repository-context-source.md. A second GitHub repository, such as a private
 * docs or framework repository, read through the GitHub App of the tenant with no Product secret.
 * Each file gets its class from `classifyPath` and the ADR status rules, as a reference repository
 * does. Discover keeps the `maxPages` files whose path or front-matter title names the most run
 * topics. DI-5.13: a fault of the repository yields no candidates, and the run continues.
 */
export class GitHubRepositoryContextSource implements ContextSource {
  private readonly repository: GitHubRepositoryEndpoint;

  constructor(private readonly options: GitHubRepositoryContextSourceOptions) {
    this.repository = githubRepositoryOfEndpoint(options.sourceId, options.endpoint);
  }

  id(): string {
    return this.options.sourceId;
  }

  private async withAccess<T>(work: () => Promise<T>): Promise<T> {
    const credential = await this.options.access.credentialFor(this.options.tenantId, this.repository);
    return this.options.reader.withCredential(credential, work);
  }

  /** The union of the row's globs and the `context.authority` of the repository's own config. */
  private async authorityGlobs(sha: string): Promise<string[]> {
    let own: string[] = [];
    try {
      const text = await this.options.reader.readBlob(this.repository.cloneUrl, sha, FACTOREE_CONFIG_PATH);
      own = text === null ? [] : parseFactoreeConfig(text).context.authority;
    } catch {
      own = [];
    }
    return [...new Set([...this.options.settings.authority, ...own])];
  }

  /** Inside `withAccess`: the classified files at one SHA, with the size cap and the ADR status applied. */
  private async list(): Promise<GitHubRepositoryListing> {
    const { reader, settings } = this.options;
    const url = this.repository.cloneUrl;
    const sha = await reader.resolveRef(url, settings.ref ?? "HEAD");
    const tree = await reader.listTree(url, sha);
    const authority = await this.authorityGlobs(sha);

    const kept: Array<Omit<GitHubRepositoryFile, "sizeBytes">> = [];
    for (const entry of tree.entries) {
      if (settings.paths.length > 0 && !settings.paths.some((pattern) => posix.matchesGlob(entry.path, pattern))) continue;
      const markdown = MARKDOWN.test(entry.path);
      // `classifyPath` reads `.md` only. An `.mdx` page of a docs site is Markdown too.
      const asMarkdown = markdown ? entry.path.replace(/\.mdx$/i, ".md") : entry.path;
      let classification = classifyPath(asMarkdown, authority);
      // The source offers documents and contracts. Source code and the repository's own Factoree
      // config do not describe the product the run changes.
      if (classification?.authority === "source_code" || classification?.authority === "repository_configuration") continue;
      if (classification === null) {
        if (!markdown) continue;
        classification = {
          authority: "documentation",
          reason: "a document of the repository that no authority glob names",
          rule: "accepted_adr_reference",
        };
      }
      kept.push({ path: entry.path, objectId: entry.objectId, ...classification });
    }

    const sizes = await reader.blobSizes(url, kept.map((file) => file.objectId));
    const files: GitHubRepositoryFile[] = [];
    for (const file of kept) {
      const size = sizes.get(file.objectId);
      // A file above its cap is skipped. A file the remote did not size is not read either.
      if (size === undefined || size > settings.maxPageBytes) continue;
      let entry: GitHubRepositoryFile = { ...file, sizeBytes: size };
      if (entry.authority === "accepted_adr") {
        const content = await reader.readBlob(url, sha, entry.path).catch(() => null);
        const status = content === null ? "documentation" : readAdrStatus(content);
        if (status === "excluded") continue;
        if (status === "documentation") {
          entry = { ...entry, authority: "documentation", reason: "a decision record that states no accepted status" };
        }
      }
      files.push(entry);
    }
    return { sha, files, truncated: tree.truncated };
  }

  /** A save: the commit SHA the ref names now. It throws when the App cannot read the repository or the ref. */
  async pin(): Promise<string> {
    return this.withAccess(() => this.options.reader.resolveRef(this.repository.cloneUrl, this.options.settings.ref ?? "HEAD"));
  }

  /** The admin connection test. It throws the fault, so the operator reads why. */
  async inspect(): Promise<GitHubRepositoryListing> {
    return this.withAccess(() => this.list());
  }

  async discover(request: ContextDiscoveryRequest): Promise<ContextCandidate[]> {
    try {
      return await this.withAccess(async () => {
        const listing = await this.list();
        const scored: Array<{ file: GitHubRepositoryFile; topics: string[] }> = [];
        for (const file of listing.files) {
          let title = "";
          if (MARKDOWN.test(file.path)) {
            const content = await this.options.reader.readBlob(this.repository.cloneUrl, listing.sha, file.path).catch(() => null);
            title = content === null ? "" : frontMatterTitle(content);
          }
          const topics = topicsIn(`${file.path} ${title}`, request.topics);
          if (topics.length > 0) scored.push({ file, topics });
        }
        // SDD section 18 forbids unbounded retrieval. Path order breaks a tie, and the tree is in path order.
        scored.sort((a, b) => b.topics.length - a.topics.length || (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : 0));
        return scored.slice(0, this.options.settings.maxPages).map(({ file, topics }) => this.candidateOf(listing.sha, file, topics));
      });
    } catch {
      return [];
    }
  }

  /**
   * docs/specs/refiner-context-search.md. Searches the text of the kept files with `git grep` at
   * the pinned SHA: `list` fetched their blobs, so the search fetches nothing more. A file scores
   * one point for each query word in its path or its text. It throws on a fault, so the gateway
   * reports it.
   */
  async search(request: ContextDiscoveryRequest): Promise<ContextCandidate[]> {
    return this.withAccess(async () => {
      const listing = await this.list();
      const words = request.topics;
      const inText = await this.options.reader.grepWords(this.repository.cloneUrl, listing.sha, listing.files.map((file) => file.path), words);
      const scored = listing.files
        .map((file) => {
          const inPath = topicsIn(file.path, words);
          return { file, topics: [...new Set([...inPath, ...(inText.get(file.path) ?? [])])].sort() };
        })
        .filter((entry) => entry.topics.length > 0);
      scored.sort((a, b) => b.topics.length - a.topics.length || (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : 0));
      return scored.slice(0, GITHUB_REPOSITORY_SEARCH_HITS).map(({ file, topics }) => this.candidateOf(listing.sha, file, topics));
    });
  }

  private candidateOf(sha: string, file: GitHubRepositoryFile, topics: string[]): ContextCandidate {
    const slug = this.repository.fullName;
    return {
      reference: { sourceId: this.id(), ref: `${this.id()}:${slug}@${sha}:${file.path}`, repository: slug, sha, path: file.path },
      sourceVersion: sha,
      authority: file.authority,
      reason: `${file.reason} in ${slug}, which names the run topics ${topics.map((topic) => `"${topic}"`).join(", ")}`,
      priority: DISCOVERY_PRIORITY[file.rule],
      topics,
      sizeBytes: file.sizeBytes,
      suggestedClassification: "reference",
      title: file.path,
    };
  }

  /** Works on a new instance: the reference names the repository, the SHA and the path. */
  async fetch(reference: ContextReference): Promise<ContextDocument> {
    if (reference.repository !== this.repository.fullName || reference.sha === null || reference.path === null) {
      throw new Error(`The GitHub repository context source "${this.id()}" never offers "${reference.ref}".`);
    }
    const { sha, path } = reference;
    const content = await this.withAccess(() => this.options.reader.readBlob(this.repository.cloneUrl, sha, path));
    if (content === null) {
      throw new Error(`The file "${path}" of ${this.repository.fullName} at ${sha} is absent or too large to read.`);
    }
    return { reference, sourceVersion: sha, content };
  }
}
