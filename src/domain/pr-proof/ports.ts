import type { ProofCheckView } from "./proof-comment.js";

/** docs/specs/pr-proof.md. A pull request as GitHub holds it now. */
export interface ProofPullRequest {
  open: boolean;
  draft: boolean;
  /** True when the head branch is in another repository, or in none any more. */
  fork: boolean;
  authorLogin: string;
  title: string;
  description: string;
  branch: string;
  headSha: string;
  baseBranch: string;
  url: string;
}

/** An issue as its tracker holds it now. The text is what the author wrote, with its hidden parts. */
export interface TrackedIssue {
  /** The id of the tracker, for the comments and the images of the issue. Null for GitHub. */
  id: string | null;
  reference: string;
  url: string;
  title: string;
  description: string;
  author: string | null;
  /** The last change of the title or the description, or the creation. ISO 8601. */
  editedAt: string;
}

export type ProofWriteResult = { kind: "written" } | { kind: "refused"; message: string };

/** The GitHub calls of a PR proof, on the control plane only. */
export interface ProofGitHubPort {
  pullRequest(slug: string, number: number, installationId: string): Promise<ProofPullRequest>;
  /** The newest commit that the head and the base branch share. */
  mergeBase(slug: string, baseBranch: string, headSha: string, installationId: string): Promise<string>;
  canWrite(slug: string, login: string, installationId: string): Promise<boolean>;
  /** Null when the number names no issue that the installation can read. */
  issue(slug: string, number: number, installationId: string): Promise<TrackedIssue | null>;
  writeCheck(input: { slug: string; headSha: string; installationId: string; view: ProofCheckView; detailsUrl: string | null }): Promise<ProofWriteResult>;
  /** Writes the one comment again, or a new one when there is none or a person deleted it. Returns its id. */
  writeComment(input: { slug: string; number: number; commentId: string | null; body: string; installationId: string }): Promise<string>;
}

/** An issue of the workspace by its key, or null when the workspace holds none. */
export type ReadWorkspaceIssue = (tenantId: string, reference: string) => Promise<TrackedIssue | null>;
