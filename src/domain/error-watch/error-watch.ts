/** docs/specs/error-watch.md. Error watch: its limits, its records and its ids. */

export const ERROR_TOOLS = ["newrelic", "sentry", "datadog"] as const;
export type ErrorToolName = (typeof ERROR_TOOLS)[number];

export const HOUR_MS = 60 * 60_000;
export const DAY_MS = 24 * HOUR_MS;
/** The window in which a new or an old error needs its events. */
export const ERROR_WINDOW_MS = 14 * DAY_MS;
export const ERROR_CHECK_INTERVAL = "15 minutes";
/** The alert URL of a source starts at most one early check in this time. */
export const ALERT_INTERVAL_MS = 5 * 60_000;
/** An investigation ends this long after it starts, the waits for a sandbox included. */
export const INVESTIGATION_DURATION_MS = 4 * HOUR_MS;
/** Each count of an hour stays this long. It covers the error window and the week before a spike. */
export const COUNT_RETENTION_MS = 35 * DAY_MS;

/** The label of each issue that error watch creates, and the highest level a run of it has by default. */
export const PRODUCTION_ERROR_LABEL = "production-error";
export const PRODUCTION_ERROR_RISK_CAP = "L3";

/**
 * seen: Factoree counts it, and it has too few events. waiting: chosen, and its investigation did not
 * start. issue: it has a Linear issue. dismissed: a person ended it, or canceled its issue.
 */
export const ERROR_STATES = ["seen", "waiting", "choose_repository", "investigating", "inconclusive", "issue", "fixed_on_default_branch", "dismissed"] as const;
export type ErrorState = (typeof ERROR_STATES)[number];

export const CHOSEN_AS = ["new", "returning", "spiking", "old"] as const;
export type ChosenAs = (typeof CHOSEN_AS)[number];

export const REPOSITORY_MATCHES = ["link", "rule", "stack", "person"] as const;
export type RepositoryMatch = (typeof REPOSITORY_MATCHES)[number];

export const INVESTIGATION_OUTCOMES = ["cause", "inconclusive", "fixed_on_default_branch"] as const;
export type InvestigationOutcome = (typeof INVESTIGATION_OUTCOMES)[number];

export const DEPLOY_RESULTS = ["stopped", "continues", "not_enough_data", "not_checked"] as const;
export type DeployResult = (typeof DEPLOY_RESULTS)[number];

export interface ServiceRule {
  service: string;
  repository: string;
}

export interface ErrorSourceRecord {
  id: string;
  tenantId: string;
  productId: string;
  name: string;
  tool: ErrorToolName;
  settings: unknown;
  /** The product secret that holds each key, by key name. */
  secrets: Record<string, string>;
  environments: string[];
  serviceRules: ServiceRule[];
  enabled: boolean;
  connectedAt: Date;
  readPosition: Date | null;
  lastCheckAt: Date | null;
  lastError: string | null;
  hasAlertUrl: boolean;
}

export interface ProductionErrorRecord {
  id: string;
  tenantId: string;
  productId: string;
  sourceId: string | null;
  tool: ErrorToolName;
  toolErrorId: string;
  service: string | null;
  errorClass: string;
  message: string | null;
  url: string | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
  users: number;
  events: number;
  existedBefore: boolean;
  state: ErrorState;
  stateAt: Date;
  chosenAs: ChosenAs | null;
  waitReason: string | null;
  repositoryFullName: string | null;
  repositoryMatch: RepositoryMatch | null;
  details: StoredErrorDetails | null;
  deployedCommit: string | null;
}

/** The redacted text of one event of an error. Every field is data that an outsider can write. */
export interface StoredErrorDetails {
  occurredAt: string | null;
  release: string | null;
  stackTrace: string | null;
  /** Tags, the request and the other facts of the event, one per line. */
  facts: string | null;
  trace: string | null;
  logs: string | null;
}

export interface Citation {
  file: string;
  line: number;
  text: string;
}

/** One comparison of the events before and after a deploy of the fix. */
export interface DeployMeasurement {
  pullRequestIds: string[];
  deployedAt: string | null;
  before: number | null;
  after: number | null;
  result: DeployResult;
  at: string;
}

export interface ErrorInvestigationRecord {
  id: string;
  tenantId: string;
  productId: string;
  errorId: string;
  status: "running" | "finished" | "failed";
  outcome: InvestigationOutcome | null;
  reason: string | null;
  repositoryFullName: string;
  baseSha: string | null;
  headSha: string | null;
  promptVersion: string | null;
  runner: string | null;
  model: string | null;
  effort: string | null;
  costUsd: number | null;
  cause: string | null;
  citations: Citation[];
  reproduction: unknown;
  reproduced: boolean;
  linearIssueId: string | null;
  linearIssueIdentifier: string | null;
  linearIssueUrl: string | null;
  issueCreatedAt: Date | null;
  issueCreatedBy: string | null;
  delegated: boolean;
  issueClosedAt: Date | null;
  measurements: DeployMeasurement[];
  deployResult: DeployResult | null;
  followUpWorkflowId: string | null;
  startedAt: Date;
  endedAt: Date | null;
}

const SANDBOX_RUN_ID = "error-watch:";

/** Where a run sandbox carries its run id, an investigation sandbox carries its investigation and its part of the work. */
export const errorSandboxRunId = (investigationId: string, part: string): string => `${SANDBOX_RUN_ID}${investigationId}:${part}`;
export const errorSandboxPrefix = (investigationId: string): string => `${SANDBOX_RUN_ID}${investigationId}:`;
export const isErrorSandboxRunId = (runId: string): boolean => runId.startsWith(SANDBOX_RUN_ID);

export const parseErrorSandboxRunId = (runId: string): { investigationId: string } | null => {
  const match = /^error-watch:([^:]+):/.exec(runId);
  return match === null ? null : { investigationId: match[1]! };
};

/** The one Temporal Schedule of a product's checks, and the workflow id prefix of each check. */
export const errorWatchScheduleId = (productId: string): string => `error-watch-${productId}`;
/** One investigation at a time per product, so the daily caps are exact. */
export const errorInvestigationWorkflowId = (productId: string): string => `error-investigate-${productId}`;

/** The first moment of the UTC day of `at`. The daily caps count from it. */
export const dayStart = (at: Date): Date => new Date(`${at.toISOString().slice(0, 10)}T00:00:00.000Z`);
export const hourStart = (at: Date): Date => new Date(Math.floor(at.getTime() / HOUR_MS) * HOUR_MS);

/** The name of an error class without its namespace, such as `NullReferenceException`. */
export const shortErrorClass = (errorClass: string): string => errorClass.split(/::|[./\\]/).filter((part) => part !== "").at(-1) ?? errorClass;

/**
 * An error class as Factoree writes it outside a code block, for example in an issue title. An
 * outsider can name a class, so only the characters of an identifier stay.
 */
export const safeErrorClass = (errorClass: string): string => {
  const safe = errorClass.replace(/[^A-Za-z0-9_$.:\\/-]/g, "").slice(0, 100);
  return safe === "" ? "Error" : safe;
};
