import type { ReactNode } from "react";
import { Alert } from "@/components/layout";
import { formatWindow, METRIC_TITLES, rowsLabel } from "./result-format";

/**
 * docs/specs/results-page.md. The line above a list that shows the rows behind one Results
 * number: what they are, the window, how many, and the way back to the whole list.
 */
export function ResultFilterNote({
  metric,
  from,
  to,
  total,
  extra,
  clear,
}: {
  metric: string;
  from: string;
  to: string;
  /** The rows of the list on every page, or undefined while it loads. */
  total: number | null | undefined;
  extra?: string;
  /** The link to the whole list. */
  clear: ReactNode;
}) {
  return (
    <Alert tone="info" className="mb-4">
      <span className="font-medium text-ink">{METRIC_TITLES[metric] ?? metric}</span>
      {extra ? ` · ${extra}` : ""} · {formatWindow(from, to)} UTC
      {typeof total === "number" ? ` · ${rowsLabel(metric, total)}` : ""}.{" "}
      {clear}
    </Alert>
  );
}
