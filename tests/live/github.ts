/**
 * docs/specs/live-matrix.md. The GitHub calls a live scenario makes as a human: the driver resets
 * and cleans the fixtures, and the second and third accounts review and comment. Plain REST with
 * the account's token, because a scenario acts as a person and not as the Factoree GitHub App.
 */
export class GitHubError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface PullRequest {
  number: number;
  html_url: string;
  state: "open" | "closed";
  draft: boolean;
  merged: boolean;
  merge_commit_sha: string | null;
  mergeable: boolean | null;
  mergeable_state: string;
  auto_merge: unknown;
  body: string | null;
  head: { ref: string; sha: string; repo: { full_name: string } | null };
  base: { ref: string };
}

export interface IssueComment {
  id: number;
  body: string;
  created_at: string;
  user: { login: string; type: string } | null;
}

export interface Reaction {
  content: string;
  user: { login: string; type: string } | null;
}

export const pullRequestOf = (url: string): { repository: string; number: number } | null => {
  const match = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url);
  return match === null ? null : { repository: match[1] ?? "", number: Number.parseInt(match[2] ?? "", 10) };
};

export class GitHub {
  private readonly token: string;

  constructor(token: string) {
    this.token = token;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`https://api.github.com${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${this.token}`,
        "x-github-api-version": "2022-11-28",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok) throw new GitHubError(response.status, `GitHub ${method} ${path} answered ${response.status}: ${text.slice(0, 300)}`);
    return (text === "" ? null : JSON.parse(text)) as T;
  }

  /** The value of a read, or null for a 404. */
  private async find<T>(path: string): Promise<T | null> {
    try {
      return await this.call<T>("GET", path);
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return null;
      throw error;
    }
  }

  user = (): Promise<{ login: string }> => this.call("GET", "/user");

  repository = (repository: string): Promise<{ full_name: string; allow_auto_merge?: boolean; permissions?: { pull: boolean; push: boolean; admin: boolean } } | null> =>
    this.find(`/repos/${repository}`);

  /** The commit a tag names, through an annotated tag object when there is one. */
  async tagCommit(repository: string, tag: string): Promise<string | null> {
    const ref = await this.find<{ object: { type: string; sha: string } }>(`/repos/${repository}/git/ref/tags/${tag}`);
    if (ref === null) return null;
    if (ref.object.type !== "tag") return ref.object.sha;
    const annotated = await this.call<{ object: { sha: string } }>("GET", `/repos/${repository}/git/tags/${ref.object.sha}`);
    return annotated.object.sha;
  }

  /** Moves a branch to a commit, with force. A ruleset must let the token's account bypass it. */
  resetBranch = (repository: string, branch: string, sha: string): Promise<unknown> =>
    this.call("PATCH", `/repos/${repository}/git/refs/heads/${branch}`, { sha, force: true });

  branchHead = async (repository: string, branch: string): Promise<string> =>
    (await this.call<{ object: { sha: string } }>("GET", `/repos/${repository}/git/ref/heads/${branch}`)).object.sha;

  deleteBranch = async (repository: string, branch: string): Promise<void> => {
    try {
      await this.call("DELETE", `/repos/${repository}/git/refs/heads/${branch}`);
    } catch (error) {
      if (!(error instanceof GitHubError && (error.status === 404 || error.status === 422))) throw error;
    }
  };

  fileAt = (repository: string, path: string, ref: string): Promise<{ sha: string } | null> =>
    this.find(`/repos/${repository}/contents/${path}?ref=${encodeURIComponent(ref)}`);

  /** Creates or replaces one file on a branch, as one commit. Returns the commit. */
  putFile = async (repository: string, path: string, branch: string, content: string, message: string): Promise<string> => {
    const existing = await this.fileAt(repository, path, branch);
    const result = await this.call<{ commit: { sha: string } }>("PUT", `/repos/${repository}/contents/${path}`, {
      message,
      branch,
      content: Buffer.from(content).toString("base64"),
      ...(existing === null ? {} : { sha: existing.sha }),
    });
    return result.commit.sha;
  };

  branchRules = (repository: string, branch: string): Promise<{ type: string }[]> =>
    this.call("GET", `/repos/${repository}/rules/branches/${branch}`);

  pullRequest = (repository: string, number: number): Promise<PullRequest> => this.call("GET", `/repos/${repository}/pulls/${number}`);

  openPullRequests = (repository: string): Promise<PullRequest[]> => this.call("GET", `/repos/${repository}/pulls?state=open&per_page=100`);

  pullRequestFiles = async (repository: string, number: number): Promise<string[]> =>
    (await this.call<{ filename: string }[]>("GET", `/repos/${repository}/pulls/${number}/files?per_page=100`)).map((file) => file.filename);

  closePullRequest = (repository: string, number: number): Promise<unknown> =>
    this.call("PATCH", `/repos/${repository}/pulls/${number}`, { state: "closed" });

  mergePullRequest = (repository: string, number: number): Promise<{ sha: string }> =>
    this.call("PUT", `/repos/${repository}/pulls/${number}/merge`, { merge_method: "merge" });

  requestChanges = (repository: string, number: number, body: string): Promise<{ id: number }> =>
    this.call("POST", `/repos/${repository}/pulls/${number}/reviews`, { event: "REQUEST_CHANGES", body });

  comment = (repository: string, number: number, body: string): Promise<IssueComment> =>
    this.call("POST", `/repos/${repository}/issues/${number}/comments`, { body });

  comments = (repository: string, number: number): Promise<IssueComment[]> =>
    this.call("GET", `/repos/${repository}/issues/${number}/comments?per_page=100`);

  reactions = (repository: string, commentId: number): Promise<Reaction[]> =>
    this.call("GET", `/repos/${repository}/issues/comments/${commentId}/reactions`);

  /** The commit statuses of one context on a ref, newest first. */
  statuses = async (repository: string, ref: string, context: string): Promise<string[]> =>
    (await this.call<{ context: string; state: string }[]>("GET", `/repos/${repository}/commits/${ref}/statuses?per_page=100`))
      .filter((status) => status.context === context)
      .map((status) => status.state);

  /** True when `head` holds `commit`: GitHub compares `commit...head` as ahead or identical. */
  contains = async (repository: string, commit: string, head: string): Promise<boolean> => {
    const comparison = await this.call<{ status: string }>("GET", `/repos/${repository}/compare/${commit}...${head}`);
    return comparison.status === "ahead" || comparison.status === "identical";
  };

  commitParents = async (repository: string, sha: string): Promise<string[]> =>
    (await this.call<{ parents: { sha: string }[] }>("GET", `/repos/${repository}/commits/${sha}`)).parents.map((parent) => parent.sha);
}
