/** docs/specs/results-page.md. The shared formatting and links of the Results page and its lists. */
import type { GetResultsResponse } from "@/api/types.gen";
import { formatCost, formatDuration } from "@/features/runs/run-format";

export type ResultsView = GetResultsResponse;
export type ResultNumber = ResultsView["throughput"]["mergeRate"];
export type ResultListFilter = ResultNumber["list"];

export const PERIODS = [7, 30, 90] as const;
export type Period = (typeof PERIODS)[number];

export type NumberKind = "count" | "rate" | "decimal" | "duration" | "usd";

/** A number as the page shows it. A null value is a dash: no rate under 5 items, or no item. */
export function formatNumber(value: number | null, kind: NumberKind): string {
  if (value === null) return "—";
  switch (kind) {
    case "count":
      return value.toLocaleString("en-US");
    case "rate":
      return `${Math.round(value * 100)}%`;
    case "decimal":
      return value.toFixed(2);
    case "duration":
      return formatDuration(value);
    case "usd":
      return formatCost(value);
  }
}

/** The search of the Runs list or the Pull requests list that shows the rows behind a number. */
export function listSearchOf(filter: ResultListFilter, ws: string): Record<string, string> {
  return {
    ws,
    metric: filter.metric,
    from: filter.from,
    to: filter.to,
    ...(filter.productId ? { product: filter.productId } : {}),
    ...(filter.status ? { status: filter.status } : {}),
    ...(filter.failureCategory ? { category: filter.failureCategory } : {}),
  };
}

/** What the rows of a list are, for the line under a number. */
const ROWS: Record<string, [string, string]> = {
  delegated: ["work item", "work items"],
  counted: ["run", "runs"],
  failed: ["failed run", "failed runs"],
  pr_follow_up: ["PR follow-up run", "PR follow-up runs"],
  recovery: ["recovery run", "recovery runs"],
  recovery_succeeded: ["recovery run", "recovery runs"],
  unmerged_work: ["run", "runs"],
  touched: ["run", "runs"],
  opened: ["pull request", "pull requests"],
  opened_settled: ["pull request", "pull requests"],
  merged: ["merged pull request", "merged pull requests"],
  closed_unmerged: ["pull request", "pull requests"],
  closed: ["closed pull request", "closed pull requests"],
};

export function rowsLabel(metric: string, count: number): string {
  const [one, many] = ROWS[metric] ?? ["row", "rows"];
  return `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
}

/** The label of the metric a list shows, for the list header. */
export const METRIC_TITLES: Record<string, string> = {
  delegated: "First run of each work item delegated",
  counted: "Runs that ended",
  failed: "Failed runs",
  pr_follow_up: "PR follow-up runs",
  recovery: "Recovery runs",
  recovery_succeeded: "Recovery runs that succeeded",
  unmerged_work: "Runs of work that did not merge",
  touched: "Runs with a human touch",
  opened: "Pull requests opened",
  opened_settled: "Pull requests opened, with every earlier run ended",
  merged: "Pull requests merged",
  closed_unmerged: "Pull requests closed unmerged",
  closed: "Pull requests closed, merged or not",
};

/** A window as a person reads it, in UTC, such as 3 Nov – 9 Nov. The end is exclusive. */
export function formatWindow(from: string, to: string): string {
  const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });
  return `${day(Date.parse(from))} – ${day(Date.parse(to) - 1)}`;
}
