import type { CommitType } from "./commit-types.js";

/** docs/specs/commit-format.md. The frozen change type of each run. */
export interface CommitTypeStore {
  /** Keeps the type the refinement gate froze for the run. A repeated call replaces it. */
  record(tenantId: string, runId: string, type: CommitType): Promise<void>;
  /** The frozen type of the run, or null when it froze none. */
  ofRun(tenantId: string, runId: string): Promise<CommitType | null>;
  /** The frozen type of the run that published the pull request, or null. */
  ofPullRequest(tenantId: string, repositoryFullName: string, number: number): Promise<CommitType | null>;
}
