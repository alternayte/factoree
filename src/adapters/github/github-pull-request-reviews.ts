import { GitHubRest, type GitHubRestOptions } from "./github-rest.js";
import { GitHubApiError } from "./github-pull-requests.js";
import { GitHubGraphqlError, graphqlUrlOf } from "./github-auto-merge.js";
import type { GitHubTokenScope } from "~/domain/products/github-token-provider.js";
import { assertRepositorySlug } from "~/domain/products/repository-url.js";
import type {
  CheckAnnotation,
  CheckOnCommit,
  PullRequestReviewOnGitHub,
  ReviewThreadComment,
  ReviewThreadOnGitHub,
} from "~/domain/pull-requests/review-apps.js";
import {
  MAX_FINDING_BODY_CHARACTERS,
  type ConversationCommentOnGitHub,
  type DecisionReaction,
  type LineCommentOnGitHub,
  type PrReviewFinding,
  type PullRequestFileOnGitHub,
  type PullRequestReviewPort,
  type ReviewOfPullRequest,
} from "~/domain/pull-requests/pr-follow-up.js";

/** The reads of the PR follow-up runs. The permission read needs Metadata read. */
const READ_SCOPE: GitHubTokenScope = { metadata: "read", pull_requests: "read" };

/** A reply and a comment write the pull request conversation. */
const WRITE_SCOPE: GitHubTokenScope = { pull_requests: "write" };

/** docs/specs/pr-feedback-loop.md. The check runs, commit statuses and annotations of a commit. */
const CHECKS_SCOPE: GitHubTokenScope = { metadata: "read", checks: "read", statuses: "read" };

/** DI-21.208. A job log needs Actions read. */
const ACTIONS_SCOPE: GitHubTokenScope = { metadata: "read", actions: "read" };

/** The most annotations Factoree reads of one check run. */
const MAX_ANNOTATIONS = 50;

/** The most characters of a job log Factoree keeps before it takes the tail. */
const MAX_LOG_CHARACTERS = 200_000;

/** DI-21.207. The review threads of a pull request, 100 a page, with the first 100 comments of each. */
const REVIEW_THREADS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          isResolved
          path
          line
          originalLine
          comments(first: 100) { nodes { databaseId body url author { __typename login } } }
        }
      }
    }
  }
}`;

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

/** GraphQL names a bot by its app slug, and REST as `<slug>[bot]`. Factoree compares the REST form. */
const restLogin = (author: unknown): string => {
  if (!isRecord(author) || typeof author.login !== "string") return "ghost";
  return author.__typename === "Bot" && !author.login.endsWith("[bot]") ? `${author.login}[bot]` : author.login;
};

/** The most pages Factoree reads of one list, at 100 entries a page. */
const MAX_PAGES = 10;
/** GitHub lists at most 3,000 files of a pull request. */
const MAX_FILE_PAGES = 30;

const WRITE_PERMISSIONS = new Set(["admin", "maintain", "write"]);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const clip = (text: string): string =>
  text.length <= MAX_FINDING_BODY_CHARACTERS ? text : `${text.slice(0, MAX_FINDING_BODY_CHARACTERS)}…`;

const loginOf = (user: unknown): string => (isRecord(user) && typeof user.login === "string" ? user.login : "ghost");

const numberOr = (value: unknown): number | null => (typeof value === "number" ? value : null);

/** docs/specs/pr-comments.md, DI-21.459. One line comment of the REST API, or null for an entry with no id. */
const lineCommentOf = (comment: Record<string, unknown>): LineCommentOnGitHub | null =>
  typeof comment.id !== "number"
    ? null
    : {
        commentId: comment.id,
        reviewId: numberOr(comment.pull_request_review_id),
        inReplyToId: numberOr(comment.in_reply_to_id),
        authorLogin: loginOf(comment.user),
        body: clip(text(comment.body) ?? ""),
        path: text(comment.path) ?? "",
        line: numberOr(comment.line),
        originalLine: numberOr(comment.original_line),
        originalCommitSha: text(comment.original_commit_id) ?? text(comment.commit_id),
        diffHunk: text(comment.diff_hunk),
        url: text(comment.html_url),
      };

/** DI-21.457. The reactions path of a conversation comment or a line comment. */
const reactionsPath = (target: { kind: "comment" | "review_comment"; commentId: number }): string =>
  target.kind === "comment" ? `/issues/comments/${String(target.commentId)}/reactions` : `/pulls/comments/${String(target.commentId)}/reactions`;

/**
 * docs/specs/pr-review-merge-and-deploy.md. The review reads and the replies of the PR follow-up
 * runs, through the GitHub REST API.
 */
export class GitHubPullRequestReviews implements PullRequestReviewPort {
  private readonly http: GitHubRest;

  constructor(options: GitHubRestOptions) {
    this.http = new GitHubRest(options);
  }

  async review(slug: string, number: number, reviewId: number, installationId: string): Promise<ReviewOfPullRequest> {
    const review = await this.http.repository(slug, `/pulls/${String(number)}/reviews/${String(reviewId)}`, { method: "GET" }, installationId, READ_SCOPE);
    if (!isRecord(review) || !isRecord(review.user) || typeof review.user.login !== "string") {
      throw new Error(`GitHub answered no review ${String(reviewId)} of ${slug}#${String(number)}`);
    }
    const comments = await this.list(slug, `/pulls/${String(number)}/reviews/${String(reviewId)}/comments`, installationId);
    return {
      reviewerLogin: review.user.login,
      findings: this.findingsOf(review, comments),
      state: typeof review.state === "string" ? review.state.toUpperCase() : "COMMENTED",
      body: text(review.body) ?? "",
      comments: comments.flatMap((comment) => lineCommentOf(comment) ?? []),
    };
  }

  async canWrite(slug: string, login: string, installationId: string): Promise<boolean> {
    const body = await this.http.repository(
      slug,
      `/collaborators/${encodeURIComponent(login)}/permission`,
      { method: "GET" },
      installationId,
      READ_SCOPE,
    );
    return isRecord(body) && typeof body.permission === "string" && WRITE_PERMISSIONS.has(body.permission);
  }

  async reply(slug: string, number: number, finding: PrReviewFinding, body: string, installationId: string): Promise<void> {
    if (finding.commentId === null) {
      await this.comment(slug, number, body, installationId);
      return;
    }
    await this.http.repository(
      slug,
      `/pulls/${String(number)}/comments/${String(finding.commentId)}/replies`,
      { method: "POST", body: JSON.stringify({ body }) },
      installationId,
      WRITE_SCOPE,
    );
  }

  async comment(slug: string, number: number, body: string, installationId: string): Promise<void> {
    await this.http.repository(slug, `/issues/${String(number)}/comments`, { method: "POST", body: JSON.stringify({ body }) }, installationId, WRITE_SCOPE);
  }

  async reviews(slug: string, number: number, installationId: string): Promise<PullRequestReviewOnGitHub[]> {
    return (await this.list(slug, `/pulls/${String(number)}/reviews`, installationId)).flatMap((review) =>
      typeof review.id === "number" && isRecord(review.user) && typeof review.user.login === "string"
        ? [
            {
              reviewId: review.id,
              authorLogin: review.user.login,
              authorType: typeof review.user.type === "string" ? review.user.type : "User",
              state: typeof review.state === "string" ? review.state.toUpperCase() : "COMMENTED",
              commitSha: text(review.commit_id),
              body: text(review.body) ?? "",
            },
          ]
        : [],
    );
  }

  async checksOnCommit(slug: string, sha: string, installationId: string): Promise<CheckOnCommit[]> {
    const checks: CheckOnCommit[] = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const body = await this.http.repository(
        slug,
        `/commits/${sha}/check-runs?filter=latest&per_page=100&page=${String(page)}`,
        { method: "GET" },
        installationId,
        CHECKS_SCOPE,
      );
      const runs = isRecord(body) && Array.isArray(body.check_runs) ? body.check_runs : [];
      for (const run of runs) {
        if (!isRecord(run) || typeof run.id !== "number" || typeof run.name !== "string") continue;
        const output = isRecord(run.output) ? run.output : {};
        checks.push({
          kind: "check_run",
          id: run.id,
          name: run.name,
          appSlug: isRecord(run.app) && typeof run.app.slug === "string" ? run.app.slug.toLowerCase() : null,
          creatorLogin: null,
          completed: run.status === "completed",
          conclusion: text(run.conclusion),
          title: text(output.title),
          summary: text(output.summary),
          text: text(output.text),
          detailsUrl: text(run.details_url) ?? text(run.html_url),
          externalId: text(run.external_id),
        });
      }
      if (runs.length < 100) break;
    }
    // GitHub lists the statuses of a commit newest first, so the first of each context is its state.
    const seen = new Set<string>();
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const body = await this.http.repository(slug, `/commits/${sha}/statuses?per_page=100&page=${String(page)}`, { method: "GET" }, installationId, CHECKS_SCOPE);
      const statuses = Array.isArray(body) ? body : [];
      for (const status of statuses) {
        if (!isRecord(status) || typeof status.context !== "string" || typeof status.state !== "string" || seen.has(status.context)) continue;
        seen.add(status.context);
        checks.push({
          kind: "status",
          id: null,
          name: status.context,
          appSlug: null,
          creatorLogin: isRecord(status.creator) && typeof status.creator.login === "string" ? status.creator.login.toLowerCase() : null,
          completed: status.state !== "pending",
          conclusion: status.state === "pending" ? null : status.state,
          title: null,
          summary: text(status.description),
          text: null,
          detailsUrl: text(status.target_url),
        });
      }
      if (statuses.length < 100) break;
    }
    return checks;
  }

  async annotations(slug: string, checkRunId: number, installationId: string): Promise<CheckAnnotation[]> {
    const body = await this.http.repository(
      slug,
      `/check-runs/${String(checkRunId)}/annotations?per_page=${String(MAX_ANNOTATIONS)}`,
      { method: "GET" },
      installationId,
      CHECKS_SCOPE,
    );
    return (Array.isArray(body) ? body : []).flatMap((entry) =>
      isRecord(entry) && typeof entry.message === "string"
        ? [
            {
              path: text(entry.path),
              startLine: typeof entry.start_line === "number" ? entry.start_line : null,
              level: text(entry.annotation_level),
              title: text(entry.title),
              message: clip(entry.message),
            },
          ]
        : [],
    );
  }

  async reviewThreads(slug: string, number: number, installationId: string): Promise<ReviewThreadOnGitHub[]> {
    assertRepositorySlug(slug);
    const [owner, name] = slug.split("/") as [string, string];
    const threads: ReviewThreadOnGitHub[] = [];
    let after: string | null = null;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const data = await this.graphql(slug, REVIEW_THREADS_QUERY, { owner, name, number, after }, installationId);
      const connection =
        isRecord(data) && isRecord(data.repository) && isRecord(data.repository.pullRequest) && isRecord(data.repository.pullRequest.reviewThreads)
          ? data.repository.pullRequest.reviewThreads
          : null;
      if (connection === null) break;
      for (const node of Array.isArray(connection.nodes) ? connection.nodes : []) {
        if (!isRecord(node)) continue;
        const comments: ReviewThreadComment[] = [];
        const commentNodes = isRecord(node.comments) && Array.isArray(node.comments.nodes) ? node.comments.nodes : [];
        for (const comment of commentNodes) {
          if (!isRecord(comment) || typeof comment.databaseId !== "number") continue;
          comments.push({ commentId: comment.databaseId, authorLogin: restLogin(comment.author), body: clip(text(comment.body) ?? ""), url: text(comment.url) });
        }
        threads.push({
          isResolved: node.isResolved === true,
          path: text(node.path),
          line: typeof node.line === "number" ? node.line : typeof node.originalLine === "number" ? node.originalLine : null,
          comments,
        });
      }
      const info = isRecord(connection.pageInfo) ? connection.pageInfo : {};
      if (info.hasNextPage !== true || typeof info.endCursor !== "string") break;
      after = info.endCursor;
    }
    return threads;
  }

  async jobLog(slug: string, jobId: number, installationId: string): Promise<string | null> {
    assertRepositorySlug(slug);
    const url = `${await this.http.baseUrl()}/repos/${slug}/actions/jobs/${String(jobId)}/logs`;
    // GitHub answers with a redirect to a short-lived download URL. Fetch drops the token on the
    // redirect to another origin.
    const response = await this.http.send(url, { method: "GET" }, installationId, ACTIONS_SCOPE, slug);
    if (response.status === 404 || response.status === 410) return null;
    if (!response.ok) throw new GitHubApiError(`the GitHub API answered ${String(response.status)} for ${url}`, response.status);
    const log = await response.text();
    return log.length <= MAX_LOG_CHARACTERS ? log : log.slice(-MAX_LOG_CHARACTERS);
  }

  async react(slug: string, target: { kind: "comment" | "review_comment"; commentId: number }, installationId: string, content: DecisionReaction = "eyes"): Promise<void> {
    await this.http.repository(slug, reactionsPath(target), { method: "POST", body: JSON.stringify({ content }) }, installationId, WRITE_SCOPE);
  }

  /**
   * docs/specs/pr-comments.md, DI-21.457. GitHub answers a POST of a reaction that the app set already
   * with 200 and that reaction, so its id names Factoree's own reaction with no list and no login. A
   * POST that adds it answers 201, and the DELETE then takes it away again.
   */
  async unreact(slug: string, target: { kind: "comment" | "review_comment"; commentId: number }, content: DecisionReaction, installationId: string): Promise<void> {
    const path = reactionsPath(target);
    const reaction = await this.http.repository(slug, path, { method: "POST", body: JSON.stringify({ content }) }, installationId, WRITE_SCOPE);
    if (!isRecord(reaction) || typeof reaction.id !== "number") return;
    await this.http.repository(slug, `${path}/${String(reaction.id)}`, { method: "DELETE" }, installationId, WRITE_SCOPE);
  }

  async conversationComment(slug: string, commentId: number, installationId: string): Promise<ConversationCommentOnGitHub | null> {
    const comment = await this.orGone(() => this.http.repository(slug, `/issues/comments/${String(commentId)}`, { method: "GET" }, installationId, READ_SCOPE));
    if (!isRecord(comment) || typeof comment.id !== "number") return null;
    return { commentId: comment.id, authorLogin: loginOf(comment.user), body: clip(text(comment.body) ?? ""), url: text(comment.html_url) };
  }

  async lineComment(slug: string, commentId: number, installationId: string): Promise<LineCommentOnGitHub | null> {
    const comment = await this.orGone(() => this.http.repository(slug, `/pulls/comments/${String(commentId)}`, { method: "GET" }, installationId, READ_SCOPE));
    return isRecord(comment) ? lineCommentOf(comment) : null;
  }

  async lineComments(slug: string, number: number, installationId: string): Promise<LineCommentOnGitHub[]> {
    return (await this.list(slug, `/pulls/${String(number)}/comments`, installationId)).flatMap((comment) => lineCommentOf(comment) ?? []);
  }

  async commentBodies(slug: string, number: number, installationId: string): Promise<Array<{ authorLogin: string; body: string }>> {
    const entries = [
      ...(await this.list(slug, `/issues/${String(number)}/comments`, installationId)),
      ...(await this.list(slug, `/pulls/${String(number)}/comments`, installationId)),
    ];
    return entries.map((entry) => ({ authorLogin: loginOf(entry.user), body: text(entry.body) ?? "" }));
  }

  /** DI-21.459. A deleted comment answers 404: it is gone, not a fault. */
  private async orGone(read: () => Promise<unknown>): Promise<unknown> {
    try {
      return await read();
    } catch (error) {
      if (error instanceof GitHubApiError && error.status === 404) return null;
      throw error;
    }
  }

  private async graphql(slug: string, query: string, variables: Record<string, unknown>, installationId: string): Promise<unknown> {
    const url = graphqlUrlOf(await this.http.baseUrl());
    const response = await this.http.send(url, { method: "POST", body: JSON.stringify({ query, variables }) }, installationId, READ_SCOPE, slug);
    const body = await response.text();
    if (!response.ok) throw new GitHubApiError(`the GitHub GraphQL API answered ${String(response.status)}`, response.status);
    const parsed = JSON.parse(body) as { data?: unknown; errors?: unknown };
    if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
      throw new GitHubGraphqlError(parsed.errors.map((entry) => (isRecord(entry) && typeof entry.message === "string" ? entry.message : "unknown error")).join("; "));
    }
    return parsed.data ?? null;
  }

  /** The body of one review, when it holds text, and then each of its comments. */
  private findingsOf(review: Record<string, unknown>, comments: ReadonlyArray<Record<string, unknown>>): PrReviewFinding[] {
    const reviewId = review.id as number;
    const author = isRecord(review.user) && typeof review.user.login === "string" ? review.user.login : "unknown";
    const findings: PrReviewFinding[] = [];
    if (typeof review.body === "string" && review.body.trim() !== "") {
      findings.push({ key: `review-${String(reviewId)}`, reviewId, commentId: null, author, path: null, line: null, body: clip(review.body.trim()) });
    }
    for (const comment of comments) {
      if (typeof comment.id !== "number" || typeof comment.body !== "string" || comment.body.trim() === "") continue;
      findings.push({
        key: `comment-${String(comment.id)}`,
        reviewId,
        commentId: comment.id,
        author,
        path: typeof comment.path === "string" ? comment.path : null,
        line: typeof comment.line === "number" ? comment.line : typeof comment.original_line === "number" ? comment.original_line : null,
        body: clip(comment.body.trim()),
      });
    }
    return findings;
  }

  async changedFiles(slug: string, number: number, installationId: string): Promise<{ files: PullRequestFileOnGitHub[]; cut: boolean }> {
    const entries = await this.list(slug, `/pulls/${String(number)}/files`, installationId, MAX_FILE_PAGES);
    return {
      files: entries.flatMap((file) =>
        typeof file.filename === "string" ? [{ path: file.filename, status: text(file.status) ?? "modified", previousPath: text(file.previous_filename) }] : [],
      ),
      // GitHub gives no sign of a cut list, so a full one counts as cut.
      cut: entries.length >= MAX_FILE_PAGES * 100,
    };
  }

  private async list(slug: string, path: string, installationId: string, pages = MAX_PAGES): Promise<Array<Record<string, unknown>>> {
    const entries: Array<Record<string, unknown>> = [];
    for (let page = 1; page <= pages; page += 1) {
      const body = await this.http.repository(slug, `${path}?per_page=100&page=${String(page)}`, { method: "GET" }, installationId, READ_SCOPE);
      const items = Array.isArray(body) ? body : [];
      for (const item of items) if (isRecord(item)) entries.push(item);
      if (items.length < 100) break;
    }
    return entries;
  }
}
