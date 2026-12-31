import type { ReplayRun } from "./replay.js";

/** docs/specs/qa-sweep.md. The QA sweep: its limits, its records and its ids. */

const HOUR_MS = 60 * 60_000;
/** A sweep ends this long after it starts, the waits for a sandbox included. */
export const SWEEP_DURATION_MS = 12 * HOUR_MS;
/** At most this many explorers run at once. */
export const SWEEP_LANES = 3;
/** One explorer in this many takes the area that waited longest. */
export const LONGEST_WAIT_TURN = 3;
/** Factoree runs each reproduction this many times. */
export const REPLAYS = 3;

/** The spend limit of one session of each role, inside the cost cap of the sweep. */
export const SESSION_BUDGET_USD = { mapper: 2, explorer: 2, refuter: 1 } as const;
export type QaRole = keyof typeof SESSION_BUDGET_USD;
/** No session starts below this budget. */
export const MIN_QA_SESSION_USD = 0.25;
/** What an explorer leaves in the cost cap, so a refuter can check its finding. */
export const REFUTER_RESERVE_USD = 0.5;

/** The label of each issue of a sweep, and the highest level a run of it has by default. */
export const QA_SWEEP_LABEL = "qa-sweep";
export const QA_SWEEP_RISK_CAP = "L3";

/** One repository of a sweep. With a reason, Factoree did not sweep it. */
export interface SweptRepository {
  repositoryFullName: string;
  sha: string | null;
  reason: string | null;
}

export type SweepStatus = "running" | "finished" | "failed";
export type SweepTrigger = "schedule" | "manual";

export interface QaSweepRecord {
  id: string;
  tenantId: string;
  productId: string;
  status: SweepStatus;
  trigger: SweepTrigger;
  reason: string | null;
  costCapUsd: number;
  repositories: SweptRepository[];
  startedAt: Date;
  endedAt: Date | null;
}

export interface QaAreaRecord {
  id: string;
  repositoryFullName: string;
  name: string;
  purpose: string;
  rank: number;
  routes: string[];
  sourcePaths: string[];
  active: boolean;
  changed: boolean;
  lastExploredSha: string | null;
  lastExploredAt: Date | null;
  createdAt: Date;
}

/** `taken`: a run took the sandbox of the session. */
export type QaSessionStatus = "running" | "finished" | "failed" | "taken";

export interface QaSessionRecord {
  id: string;
  tenantId: string;
  productId: string;
  sweepId: string;
  role: QaRole;
  repositoryFullName: string;
  sha: string;
  areaId: string | null;
  findingId: string | null;
  status: QaSessionStatus;
  budgetUsd: number;
  costUsd: number | null;
  startedAt: Date;
}

export const FINDING_KINDS = ["fault", "expectation", "look"] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

/** `shown`: a look with its screenshot. `not_checked`: the reproduction could not run. */
export const FINDING_RESULTS = ["proven", "flaky", "step_failed", "not_reproduced", "not_checked", "shown"] as const;
export type FindingResult = (typeof FINDING_RESULTS)[number];

/** `counted`: the finding counts on another one. */
export const FINDING_STATES = ["open", "issue", "fixed", "dismissed", "counted"] as const;
export type FindingState = (typeof FINDING_STATES)[number];

export const VERDICTS = ["real", "not_a_bug", "unsure"] as const;
export type Verdict = (typeof VERDICTS)[number];

export const DISMISS_REASONS = ["not_a_bug", "will_not_fix", "duplicate"] as const;
export type DismissReason = (typeof DISMISS_REASONS)[number];

/** What an expectation cites, after Factoree read it. */
export interface ExpectationSource {
  kind: "goal" | "doc" | "issue";
  /** The path of the doc or the identifier of the issue. */
  name: string;
  quote: string;
}

export interface CitedLine {
  file: string;
  line: number;
  text: string;
}

export interface QaFindingRecord {
  id: string;
  tenantId: string;
  productId: string;
  sweepId: string;
  sessionId: string;
  areaId: string | null;
  repositoryFullName: string;
  sha: string;
  kind: FindingKind;
  title: string;
  description: string;
  source: ExpectationSource | null;
  entry: { kind: string; [field: string]: unknown } | null;
  replays: ReplayRun[];
  result: FindingResult | null;
  signature: string | null;
  verdict: Verdict | null;
  verdictReason: string | null;
  citations: CitedLine[];
  state: FindingState;
  stateAt: Date;
  countedOnId: string | null;
  seen: number;
  lastSeenAt: Date;
  dismissReason: DismissReason | null;
  dismissedBy: string | null;
  linearIssueId: string | null;
  linearIssueIdentifier: string | null;
  linearIssueUrl: string | null;
  issueCreatedAt: Date | null;
  issueCreatedBy: string | null;
  /** DI-21.709. Why Factoree could not create the issue at its last try. */
  issueProblem: string | null;
  delegated: boolean;
  createdAt: Date;
  /** The commit that the refuter read, when it is not `sha`. */
  verdictSha: string | null;
  /** Set while a re-check runs, with the workflow that runs it. */
  recheckStartedAt: Date | null;
  recheckOwner: string | null;
  recheckBy: string | null;
  recheckSha: string | null;
  recheckReplays: ReplayRun[];
  recheckNote: string | null;
}

/** docs/specs/qa-finding-recheck.md. A re-check ends this long after it starts, the waits for a sandbox included. */
export const RECHECK_DURATION_MS = 12 * HOUR_MS;
/** A re-check that started before this moment lost its workflow. */
export const staleRecheckBefore = (now: Date): Date => new Date(now.getTime() - RECHECK_DURATION_MS - HOUR_MS);

export const isRechecking = (finding: Pick<QaFindingRecord, "recheckStartedAt">, now: Date): boolean =>
  finding.recheckStartedAt !== null && finding.recheckStartedAt >= staleRecheckBefore(now);

/** True when Factoree creates the issue of a finding without a person. */
export const isAutomaticIssue = (finding: Pick<QaFindingRecord, "kind" | "result" | "verdict" | "state">): boolean =>
  finding.state === "open" && finding.kind === "fault" && finding.result === "proven" && finding.verdict === "real";

/** A run needs a check that fails first, so only a proven finding goes to one. */
export const isDelegable = (finding: Pick<QaFindingRecord, "kind" | "result" | "entry">): boolean =>
  finding.kind !== "look" && finding.result === "proven" && finding.entry !== null;

const SANDBOX_RUN_ID = "qa-sweep:";

/**
 * Where a run sandbox carries its run id, a sandbox of a sweep carries the sweep and its session or
 * replay. A sandbox of a re-check carries the finding in place of the sweep.
 */
export const qaSandboxRunId = (sweepId: string, part: string): string => `${SANDBOX_RUN_ID}${sweepId}:${part}`;
export const qaSandboxPrefix = (sweepId: string): string => `${SANDBOX_RUN_ID}${sweepId}:`;
export const isQaSandboxRunId = (runId: string): boolean => runId.startsWith(SANDBOX_RUN_ID);

export const parseQaSandboxRunId = (runId: string): { sweepId: string; part: string } | null => {
  const match = /^qa-sweep:([^:]+):([^:]+)$/.exec(runId);
  return match === null ? null : { sweepId: match[1]!, part: match[2]! };
};

/** The one Temporal Schedule of the sweeps of a product. */
export const qaSweepScheduleId = (productId: string): string => `qa-sweep-${productId}`;
export const scheduledQaSweepWorkflowId = (productId: string): string => `qa-sweep-${productId}-scheduled`;
export const manualQaSweepWorkflowId = (productId: string, at: Date): string => `qa-sweep-${productId}-${at.toISOString()}`;
/** The one workflow that creates the issues over the daily cap on the next day. */
export const qaIssuesWorkflowId = (productId: string): string => `qa-issues-${productId}`;

/** The one workflow that repeats a finding and creates its issue for a person. */
export const qaRecheckWorkflowId = (findingId: string): string => `qa-recheck-${findingId}`;

/** The first moment of the UTC day of `at`. The daily issue cap counts from it. */
export const utcDayStart = (at: Date): Date => new Date(`${at.toISOString().slice(0, 10)}T00:00:00.000Z`);
