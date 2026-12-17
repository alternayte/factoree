import { resolveGitHubApiBaseUrl, type GitHubApiBaseUrl } from "./api-base-url.js";
import { GitHubApiError } from "./github-pull-requests.js";
import { assertRepositorySlug } from "~/domain/products/repository-url.js";
import type { GitHubTokenProvider } from "~/domain/products/github-token-provider.js";
import type { SkillProposalFile } from "~/domain/runs/skill-registry.js";
import { withTrailers } from "~/domain/publishing/commit-trailers.js";
import { choreSubjectOf, commitFormatOfText } from "~/domain/publishing/commit-format.js";

const GITHUB_API_TIMEOUT_MS = 30_000;

export interface SkillProposalPullRequestInput {
  /** The organization skills repository, as `owner/repository`. */
  slug: string;
  githubInstallationId: string;
  /** The branch the pull request comes from. A retry reuses it. */
  headBranch: string;
  title: string;
  body: string;
  /** The files, with paths relative to the repository root. */
  files: SkillProposalFile[];
  /** docs/specs/pr-live-state.md, DI-21.403. The run page the `Factoree-Run` trailer of the commit names, or null. */
  runUrl?: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const stringAt = (value: unknown, ...path: string[]): string => {
  let current: unknown = value;
  for (const key of path) current = isRecord(current) ? current[key] : undefined;
  if (typeof current !== "string") throw new Error(`GitHub returned no ${path.join(".")}`);
  return current;
};

/**
 * docs/specs/skill-registry.md. Sends a skill proposal to the organization skills repository as a
 * pull request. It runs on the worker, never in a sandbox, and a person reviews the pull request.
 */
export class GitHubSkillProposals {
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly options: { apiBaseUrl: GitHubApiBaseUrl; tokens: GitHubTokenProvider; fetch?: typeof fetch },
  ) {
    this.fetchImpl = options.fetch ?? fetch;
  }

  /** Opens the pull request, or returns the one an earlier attempt opened. */
  async open(input: SkillProposalPullRequestInput): Promise<{ number: number; url: string }> {
    assertRepositorySlug(input.slug);
    const api = `${await resolveGitHubApiBaseUrl(this.options.apiBaseUrl)}/repos/${input.slug}`;
    const call = (path: string, init: RequestInit) => this.call(`${api}${path}`, init, input);

    const owner = input.slug.split("/")[0] ?? "";
    const existing = await call(
      `/pulls?${new URLSearchParams({ head: `${owner}:${input.headBranch}`, state: "all", per_page: "1" }).toString()}`,
      { method: "GET" },
    );
    if (Array.isArray(existing) && existing.length > 0) return this.toPullRequest(existing[0]);

    const repository = await call("", { method: "GET" });
    const baseBranch = stringAt(repository, "default_branch");
    const head = await call(`/git/ref/heads/${encodeURIComponent(baseBranch)}`, { method: "GET" });
    const baseSha = stringAt(head, "object", "sha");
    const baseCommit = await call(`/git/commits/${baseSha}`, { method: "GET" });
    // docs/specs/commit-format.md. A skills repository whose commit subject names a type gets `chore`.
    const title = choreSubjectOf(await this.commitFormatAt(call, baseSha), input.title);
    const tree = await call("/git/trees", {
      method: "POST",
      body: JSON.stringify({
        base_tree: stringAt(baseCommit, "tree", "sha"),
        tree: input.files.map((file) => ({ path: file.path, mode: "100644", type: "blob", content: file.content })),
      }),
    });
    const commit = await call("/git/commits", {
      method: "POST",
      body: JSON.stringify({ message: withTrailers(title, { causes: [], runUrl: input.runUrl ?? null }), tree: stringAt(tree, "sha"), parents: [baseSha] }),
    });
    const commitSha = stringAt(commit, "sha");
    try {
      await call("/git/refs", { method: "POST", body: JSON.stringify({ ref: `refs/heads/${input.headBranch}`, sha: commitSha }) });
    } catch (error) {
      // An earlier attempt created the branch and failed before the pull request.
      if (!(error instanceof GitHubApiError) || error.status !== 422) throw error;
      await call(`/git/refs/heads/${input.headBranch}`, { method: "PATCH", body: JSON.stringify({ sha: commitSha, force: true }) });
    }
    const pull = await call("/pulls", {
      method: "POST",
      body: JSON.stringify({ title, body: input.body, head: input.headBranch, base: baseBranch }),
    });
    return this.toPullRequest(pull);
  }

  /** The `commits` key of the repository config at the base, or null when the repository has none. */
  private async commitFormatAt(call: (path: string, init: RequestInit) => Promise<unknown>, baseSha: string) {
    let file: unknown;
    try {
      file = await call(`/contents/.factoree/config.yaml?${new URLSearchParams({ ref: baseSha }).toString()}`, { method: "GET" });
    } catch (error) {
      if (error instanceof GitHubApiError && error.status === 404) return null;
      throw error;
    }
    const content = isRecord(file) && typeof file["content"] === "string" ? file["content"] : null;
    return content === null ? null : commitFormatOfText(Buffer.from(content, "base64").toString("utf8"));
  }

  private toPullRequest(body: unknown): { number: number; url: string } {
    const number = isRecord(body) ? body["number"] : undefined;
    if (typeof number !== "number") throw new Error("GitHub returned a pull request without a number");
    return { number, url: stringAt(body, "html_url") };
  }

  private async call(url: string, init: RequestInit, input: SkillProposalPullRequestInput): Promise<unknown> {
    // The token writes the contents and the pull requests of the one skills repository.
    const token = await this.options.tokens.tokenForInstallation(
      input.githubInstallationId,
      { contents: "write", pull_requests: "write" },
      [input.slug],
    );
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GITHUB_API_TIMEOUT_MS);
    timer.unref();
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        ...init,
        signal: controller.signal,
        headers: {
          accept: "application/vnd.github+json",
          "content-type": "application/json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "factoree",
          authorization: `Bearer ${token}`,
        },
      });
    } finally {
      clearTimeout(timer);
    }
    const text = await response.text();
    if (!response.ok) {
      let message = "";
      try {
        const parsed: unknown = JSON.parse(text);
        message = isRecord(parsed) && typeof parsed["message"] === "string" ? parsed["message"] : "";
      } catch {
        message = "";
      }
      throw new GitHubApiError(
        `the GitHub API answered ${response.status} for ${url}${message === "" ? "" : `: ${message}`}`,
        response.status,
      );
    }
    return text === "" ? null : (JSON.parse(text) as unknown);
  }
}
