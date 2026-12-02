import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { pullRequestsSearch } from "@/features/pull-requests/pull-requests-page";
import { runsSearch } from "@/features/runs/runs-page";
import { listSearchOf, type ResultListFilter } from "./result-format";

/**
 * docs/specs/results-page.md. A link from a number to the Runs list or the Pull requests list
 * with the filter of that number, so the list shows exactly the rows it counts.
 */
export function ListLink({
  filter,
  ws,
  children,
  ...props
}: {
  filter: ResultListFilter;
  ws: string;
  children: ReactNode;
  className?: string;
  title?: string;
  role?: string;
  "aria-label"?: string;
}) {
  const search = listSearchOf(filter, ws);
  return filter.list === "runs" ? (
    <Link to="/runs" search={runsSearch(search)} {...props}>
      {children}
    </Link>
  ) : (
    <Link to="/pull-requests" search={pullRequestsSearch(search)} {...props}>
      {children}
    </Link>
  );
}
