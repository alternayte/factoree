import type { ReviewCategory, ReviewSeverity } from "~/domain/review/review-report.js";

/** docs/specs/sayso-early-review.md, DI-21.543. Who reported a stored finding. */
export const REVIEW_FINDING_SOURCES = ["reviewer", "sayso"] as const;
export type ReviewFindingSource = (typeof REVIEW_FINDING_SOURCES)[number];

export const reviewFindingSourceOf = (value: string): ReviewFindingSource => (value === "sayso" ? "sayso" : "reviewer");

/**
 * DI-21.543. One acting finding of the early Sayso review of an attempt. Its severity, category and text
 * come from Sayso, redacted and clipped, and they are untrusted data. `blocking` is false for a major.
 */
export interface RecordSaysoFindingInput {
  tenantId: string;
  runId: string;
  attempt: number;
  /** `sayso:<ledger id>`, with the repository before the id in a change set. */
  findingKey: string;
  severity: string;
  category: string;
  evidence: string;
  description: string;
  blocking: boolean;
}

/** A finding of the reviewer session. */
export interface RecordReviewFindingInput {
  tenantId: string;
  runId: string;
  /** The review pass this finding belongs to. The first pass is 1. SDD section 42. */
  attempt: number;
  /** The agent claim of SDD section 41. It is recorded and it decides nothing. */
  verdict: "pass" | "fail";
  /** The identifier the Reviewer gave the finding, for example RV-1. */
  findingKey: string;
  severity: ReviewSeverity;
  category: ReviewCategory;
  requirement: string;
  evidence: string;
  description: string;
  /** Factoree's own decision. SDD section 41 and DI-8.2. */
  blocking: boolean;
  decisionReason: string;
}

export interface ReviewFindingRecord extends RecordReviewFindingInput {
  id: string;
  createdAt: Date;
}

/**
 * SDD section 53. A finding row is immutable once written. `record` is idempotent on
 * `(runId, attempt, findingKey)`, so a Temporal activity retry writes nothing new.
 */
export interface ReviewFindingStore {
  record(input: RecordReviewFindingInput): Promise<ReviewFindingRecord>;
  /** DI-21.543. Idempotent on the same key as `record`. */
  recordSayso(input: RecordSaysoFindingInput): Promise<void>;
  /** The findings of the reviewer sessions. The proof pack lists the Sayso findings from the run (DI-21.543). */
  listForRun(tenantId: string, runId: string): Promise<ReviewFindingRecord[]>;
}
