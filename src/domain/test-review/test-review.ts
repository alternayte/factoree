import type { TestReportFormat } from "~/domain/validation/test-report.js";
import type { FaultKind } from "./faults.js";
import type { TestCounts, TestTimes } from "./measurement.js";

/** docs/specs/test-review.md. A test review of one repository: its limits, its records and its store. */

/** The most sandboxes one review holds at a time. */
export const TEST_REVIEW_MAX_SANDBOXES = 3;
/** A review ends this long after it starts, the waits for a sandbox included. */
export const TEST_REVIEW_DURATION_MS = 4 * 60 * 60_000;
/** A retro starts a review when the median time of the verify command `test` is over this. */
export const SLOW_TEST_COMMAND_MS = 5 * 60_000;
export const SLOW_TEST_MIN_RUNS = 5;
/** The runs whose times count, and the least time between two reviews of one repository that a retro starts. */
export const TEST_REVIEW_INTERVAL_MS = 30 * 24 * 60 * 60_000;
/** The caught faults that a removal needs. */
export const FAULTS_NEEDED = 20;
/** The name of the verify command whose time decides, and of the one that tells a fault that breaks the build. */
export const TEST_COMMAND = "test";
export const BUILD_COMMAND = "build";

const SANDBOX_RUN_ID = "test-review:";

/** Where a run sandbox carries its run id, a review sandbox carries its review and its part of the work. */
export const testReviewSandboxRunId = (reviewId: string, part: string): string => `${SANDBOX_RUN_ID}${reviewId}:${part}`;

/** Every sandbox of one review carries an id that starts with this. */
export const testReviewSandboxPrefix = (reviewId: string): string => `${SANDBOX_RUN_ID}${reviewId}:`;

/** True for a sandbox of a review, which gives way to every other sandbox. */
export const isTestReviewSandboxRunId = (runId: string): boolean => runId.startsWith(SANDBOX_RUN_ID);

export const parseTestReviewSandboxRunId = (runId: string): { reviewId: string } | null => {
  const match = /^test-review:([^:]+):/.exec(runId);
  return match === null ? null : { reviewId: match[1]! };
};

export const testReviewWorkflowId = (reviewId: string): string => `test-review-${reviewId}`;

export type TestReviewStatus = "running" | "succeeded" | "failed";
export type TestReviewTrigger = "retro" | "manual";

/** The command that runs the tests and writes the test report. */
export interface ReportCommand {
  run: string;
  /** The repository path of the report. */
  report: string;
  /** Who named it: `.factoree/config.yaml` or the agent of this review. */
  source: "config" | "agent";
}

/** What Factoree measured before any change. */
export interface TestReviewMeasurement {
  command: ReportCommand;
  /** The wall time of each run. */
  beforeMs: number[];
  /** The tests each run ran, by id. */
  counts: TestCounts[];
  format: TestReportFormat | null;
  /** The times of the tests in the newest run. */
  times: TestTimes | null;
  /** The warm snapshot that the runs started from, or null for a cold start. A time from another state does not compare. */
  startedFrom: string | null;
}

export const PROPOSAL_KINDS = ["speed_up", "removal"] as const;
export type TestProposalKind = (typeof PROPOSAL_KINDS)[number];

/** `stands` and `dropped` are results. `not_checked` means the review ended first. */
export const PROPOSAL_STATUSES = ["pending", "stands", "dropped", "not_checked"] as const;
export type TestProposalStatus = (typeof PROPOSAL_STATUSES)[number];

/** What the agent names for a removal. Each command is untrusted text that runs only in the sandbox. */
export interface RemovalCommands {
  /** Runs only the candidate tests. It writes the test report, and a coverage report when it can. */
  candidates: { run: string; coverageReport: string | null } | null;
  /** Runs fewer tests than the whole suite, the candidates included. */
  narrow: string | null;
  /** The product files the candidates exercise, for a repository with no coverage report. */
  sourceFiles: string[];
}

export interface FaultResult {
  file: string;
  line: number;
  kind: FaultKind;
  before: string;
  after: string;
}

/** Why a tried fault does not count. */
export interface FaultMisses {
  /** The verify command `build` failed with it. */
  brokeBuild: number;
  /** No test catches it, with the candidates or without. */
  uncaught: number;
  /** The run timed out, or failed with no failed test in its report. */
  unclear: number;
  /** With no coverage report: the candidates do not catch it either, so they may not cover it. */
  notCovered: number;
}

export interface FaultCheckState {
  caught: FaultResult[];
  misses: FaultMisses;
  /** The keys of the faults tried, so a check that starts again goes on. */
  tried: string[];
}

export const emptyFaultCheck = (): FaultCheckState => ({ caught: [], misses: { brokeBuild: 0, uncaught: 0, unclear: 0, notCovered: 0 }, tried: [] });

/** What Factoree learned about the candidate tests of a removal before the fault check. */
export interface RemovalInspection {
  /** The covered lines of each product file, or null when no coverage report names them. */
  covered: Record<string, number[]> | null;
  /** The product files that each need a caught fault. */
  files: string[];
  noProductCode: boolean;
  /** Why coverage was not compared, or null when it was and no line is lost. */
  coverageNotCompared: string | null;
  /** The command of the fault check: the narrower one of the agent, or the whole suite. */
  command: string;
  narrowed: boolean;
}

export interface ProposalEvidence {
  afterMs?: number[];
  /** The tests of the last run with the patch. */
  testsAfter?: number;
  /** The tests that the patch removes, by id, once per run of the id. */
  removedTests?: string[];
  /** The files that the patch changes, as git names them. */
  changedFiles?: string[];
  inspection?: RemovalInspection;
  faults?: FaultCheckState;
}

/** The retro finding of a proposal that stands, and what a person decided on it. */
export interface TestFinding {
  id: string;
  status: "proposed" | "created" | "dismissed" | "already_proposed";
  linearIssueIdentifier: string | null;
  linearIssueUrl: string | null;
  decidedBy: string | null;
  decidedAt: Date | null;
}

export interface TestReviewProposal {
  id: string;
  reviewId: string;
  ordinal: number;
  kind: TestProposalKind;
  title: string;
  reason: string;
  patch: string;
  commands: RemovalCommands | null;
  status: TestProposalStatus;
  dropReason: string | null;
  evidence: ProposalEvidence;
  finding: TestFinding | null;
}

export interface TestReviewRecord {
  id: string;
  tenantId: string;
  productId: string;
  productName: string;
  repositoryFullName: string;
  /** The retro that started the review, or null. */
  retroId: string | null;
  trigger: TestReviewTrigger;
  startedBy: string | null;
  status: TestReviewStatus;
  /** Why the review ended with no result, or what it could not check. */
  reason: string | null;
  baseSha: string | null;
  sandboxProviderId: string | null;
  promptVersion: string | null;
  runner: string | null;
  model: string | null;
  effort: string | null;
  costUsd: number | null;
  measurement: TestReviewMeasurement | null;
  startedAt: Date;
  /** Null until the workflow starts. The 4 hours count from there. */
  deadlineAt: Date | null;
  endedAt: Date | null;
}

export interface NewTestProposal {
  kind: TestProposalKind;
  title: string;
  reason: string;
  patch: string;
  commands: RemovalCommands | null;
  /** A proposal that Factoree refuses before it runs anything. */
  dropReason: string | null;
}

/** The time of the verify command `test` of one repository, over its newest runs. */
export interface TestCommandTimes {
  repositoryFullName: string;
  /** One time per run: its last pass. */
  durationsMs: number[];
}
