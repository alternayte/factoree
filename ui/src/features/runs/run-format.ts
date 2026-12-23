/** docs/specs/run-visibility.md. The shared formatting of the Runs pages. */

/** The issue identifier, such as FAC-73, from a Linear issue URL. */
export function issueIdentifier(url: string | null): string | null {
  const match = url === null ? null : /\/issue\/([A-Z][A-Z0-9]*-\d+)/.exec(url);
  return match?.[1] ?? null;
}

/** A duration as a person reads it: 1h 4m, 4m 12s or 12s. */
export function formatDuration(ms: number | null): string {
  if (ms === null) return "—";
  const seconds = Math.round(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
  return `${seconds}s`;
}

/** The time a tool call ran: 340ms, 2.1s, or the form of formatDuration from a minute on. */
export const formatCallTime = (ms: number): string =>
  ms < 1_000 ? `${Math.round(ms)}ms` : ms < 60_000 ? `${(ms / 1_000).toFixed(1)}s` : formatDuration(ms);

/** The clock time of an ISO timestamp with its seconds, in the browser locale. */
export const formatClock = (iso: string): string => new Date(iso).toLocaleTimeString(undefined, { timeStyle: "medium" });

/** A cost in US dollars. A small cost keeps four decimals, so it never reads as zero. */
export function formatCost(usd: number | null): string {
  if (usd === null) return "—";
  return usd < 0.1 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}

export function formatTokens(value: number | null): string {
  return value === null ? "—" : value.toLocaleString("en-US");
}

export type StatusTone = "success" | "warning" | "neutral" | "accent";

/**
 * The badge tone of a run status: success, a failure, or still at work. DRAFT_PUBLISHED is a
 * failure with a draft pull request, not a success (docs/specs/draft-of-failed-run.md).
 */
export function statusTone(status: string): StatusTone {
  if (status === "READY_FOR_HUMAN" || status === "REPORTED" || status === "ANSWERED") return "success";
  if (
    status.startsWith("FAILED") ||
    status === "STALE_BASE" ||
    status.startsWith("BLOCKED") ||
    status === "DRAFT_PUBLISHED"
  )
    return "warning";
  if (status === "CANCELLED") return "neutral";
  return "accent";
}

/** The run statuses a person filters by. */
export const STATUS_FILTERS = [
  "READY_FOR_HUMAN",
  "FAILED",
  "FAILED_REVIEW",
  "FAILED_CONFIGURATION",
  "STALE_BASE",
  "DRAFT_PUBLISHED",
  "CANCELLED",
  "WAITING_FOR_BLOCKERS",
  "WAITING_FOR_UPDATE",
  "WAITING_FOR_BUDGET",
  "WAITING_FOR_RECOVERY",
  "QUEUED",
  "IMPLEMENTING",
  "REPAIRING",
] as const;

/**
 * A run with a row and no workflow yet: it waits for blockers, for the update of drain mode, or for
 * the monthly budget of its product (docs/specs/cost-limits.md), or it is a recovery run before its start
 * (docs/specs/unattended-runs.md).
 */
export function waitsWithoutWorkflow(status: string): boolean {
  return (
    status === "WAITING_FOR_BLOCKERS" ||
    status === "WAITING_FOR_UPDATE" ||
    status === "WAITING_FOR_BUDGET" ||
    status === "WAITING_FOR_RECOVERY"
  );
}

/** docs/specs/cost-limits.md. An amount in USD as the cost limits show it. */
export function formatUsd(usd: number): string {
  return `${usd.toFixed(2)} USD`;
}

/** docs/specs/blocked-by-wait.md. A blocker holds the run while its state is not completed or canceled. */
export function isOpenBlocker(blocker: { state: string }): boolean {
  return blocker.state !== "completed" && blocker.state !== "canceled";
}

/** The Temporal UI page of one workflow, through the proxy at /temporal. */
export function temporalWorkflowUrl(namespace: string, workflowId: string): string {
  return `/temporal/namespaces/${encodeURIComponent(namespace)}/workflows/${encodeURIComponent(workflowId)}`;
}

/** docs/specs/change-sets.md. The number of a pull request, such as #24, from its URL. */
export function pullRequestLabel(url: string): string {
  return `#${url.split("/").at(-1) ?? ""}`;
}

/** The badge tone of a pull request state: merged, closed, or still open. */
export function pullRequestTone(state: string): StatusTone {
  if (state === "merged") return "success";
  if (state === "closed") return "neutral";
  return "accent";
}
