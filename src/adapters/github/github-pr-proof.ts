import { GitHubGraphqlError, graphqlUrlOf } from "./github-auto-merge.js";
import type { GitHubApiBaseUrl } from "./api-base-url.js";
import { GitHubRest } from "./github-rest.js";
import { GitHubApiError } from "./github-pull-requests.js";
import { GitHubPullRequestReviews } from "./github-pull-request-reviews.js";
import { GitHubStateCheck } from "./github-state-check.js";
import type { GitHubTokenProvider, GitHubTokenScope } from "~/domain/products/github-token-provider.js";
import { PR_PROOF_CHECK_NAME } from "~/domain/pr-proof/proof-comment.js";
import type { ProofGitHubPort, ProofPullRequest, ProofWriteResult, TrackedIssue } from "~/domain/pr-proof/ports.js";

const PULLS_SCOPE: GitHubTokenScope = { pull_requests: "read" };
const COMMENT_SCOPE: GitHubTokenScope = { pull_requests: "write" };
const CONTENTS_SCOPE: GitHubTokenScope = { contents: "read" };
const ISSUES_SCOPE: GitHubTokenScope = { issues: "read" };

const ISSUE_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      title body url createdAt lastEditedAt
      author { login }
      timelineItems(last: 1, itemTypes: [RENAMED_TITLE_EVENT]) { nodes { ... on RenamedTitleEvent { createdAt } } }
    }
  }
}`;

interface IssueNode {
  title: string;
  body: string;
  url: string;
  createdAt: string;
  lastEditedAt: string | null;
  author: { login: string } | null;
  timelineItems: { nodes: Array<{ createdAt?: string } | null> };
}

interface PullRequestBody {
  state: string;
  draft?: boolean;
  title: string;
  body: string | null;
  html_url: string;
  user: { login: string } | null;
  head: { sha: string; ref: string; repo: { full_name: string } | null };
  base: { ref: string };
}

export interface GitHubPrProofOptions {
  apiBaseUrl: GitHubApiBaseUrl;
  tokens: GitHubTokenProvider;
  appSlug: () => Promise<string | null>;
  fetch?: typeof fetch;
}

/** docs/specs/pr-proof.md. The GitHub calls of a PR proof. Each one mints a token for the one repository. */
export class GitHubPrProof implements ProofGitHubPort {
  private readonly http: GitHubRest;
  private readonly reviews: GitHubPullRequestReviews;
  private readonly check: GitHubStateCheck;

  constructor(options: GitHubPrProofOptions) {
    this.http = new GitHubRest(options);
    this.reviews = new GitHubPullRequestReviews(options);
    this.check = new GitHubStateCheck({ ...options, name: PR_PROOF_CHECK_NAME });
  }

  async pullRequest(slug: string, number: number, installationId: string): Promise<ProofPullRequest> {
    const body = (await this.http.repository(slug, `/pulls/${String(number)}`, { method: "GET" }, installationId, PULLS_SCOPE)) as PullRequestBody;
    return {
      open: body.state === "open",
      draft: body.draft === true,
      fork: body.head.repo === null || body.head.repo.full_name.toLowerCase() !== slug.toLowerCase(),
      authorLogin: body.user?.login ?? "ghost",
      title: body.title,
      description: body.body ?? "",
      branch: body.head.ref,
      headSha: body.head.sha,
      baseBranch: body.base.ref,
      url: body.html_url,
    };
  }

  async mergeBase(slug: string, baseBranch: string, headSha: string, installationId: string): Promise<string> {
    const body = (await this.http.repository(
      slug,
      `/compare/${encodeURIComponent(baseBranch)}...${headSha}?per_page=1`,
      { method: "GET" },
      installationId,
      CONTENTS_SCOPE,
    )) as { merge_base_commit: { sha: string } };
    return body.merge_base_commit.sha;
  }

  canWrite(slug: string, login: string, installationId: string): Promise<boolean> {
    return this.reviews.canWrite(slug, login, installationId);
  }

  async issue(slug: string, number: number, installationId: string): Promise<TrackedIssue | null> {
    const [owner, name] = slug.split("/");
    const url = graphqlUrlOf(await this.http.baseUrl());
    const response = await this.http.send(url, { method: "POST", body: JSON.stringify({ query: ISSUE_QUERY, variables: { owner, name, number } }) }, installationId, ISSUES_SCOPE, slug);
    const text = await response.text();
    if (!response.ok) throw new GitHubApiError(`the GitHub GraphQL API answered ${String(response.status)}`, response.status);
    const answer = JSON.parse(text) as { data?: { repository: { issue: IssueNode | null } | null } | null; errors?: Array<{ type?: string; message?: string }> };
    // The number of a pull request names no issue.
    if (answer.errors !== undefined && answer.errors.some((error) => error.type !== "NOT_FOUND")) {
      throw new GitHubGraphqlError(answer.errors.map((error) => error.message ?? "unknown error").join("; "));
    }
    const issue = answer.data?.repository?.issue ?? null;
    if (issue === null) return null;
    const renamed = issue.timelineItems.nodes[0]?.createdAt;
    return {
      id: null,
      reference: `${slug}#${String(number)}`,
      url: issue.url,
      title: issue.title,
      description: issue.body,
      author: issue.author?.login ?? null,
      editedAt: [issue.createdAt, issue.lastEditedAt, renamed].filter((time): time is string => typeof time === "string").sort().at(-1)!,
    };
  }

  async writeCheck(input: Parameters<ProofGitHubPort["writeCheck"]>[0]): Promise<ProofWriteResult> {
    const result = await this.check.write({ ...input, when: "always" });
    return result.kind === "refused" || result.kind === "unconfigured" ? { kind: "refused", message: result.message } : { kind: "written" };
  }

  async writeComment({ slug, number, commentId, body, installationId }: Parameters<ProofGitHubPort["writeComment"]>[0]): Promise<string> {
    if (commentId !== null) {
      try {
        await this.http.repository(slug, `/issues/comments/${commentId}`, { method: "PATCH", body: JSON.stringify({ body }) }, installationId, COMMENT_SCOPE);
        return commentId;
      } catch (error) {
        if (!(error instanceof GitHubApiError) || error.status !== 404) throw error;
      }
    }
    const created = (await this.http.repository(slug, `/issues/${String(number)}/comments`, { method: "POST", body: JSON.stringify({ body }) }, installationId, COMMENT_SCOPE)) as { id: number };
    return String(created.id);
  }
}
