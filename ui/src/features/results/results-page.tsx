import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { getResultsOptions, listProductsOptions } from "@/api/@tanstack/react-query.gen";
import { Select } from "@/components/form";
import { Alert, Badge, ErrorAlert, PageHeader, Section, SkeletonCard, Stack } from "@/components/layout";
import { WorkspacePicker } from "@/features/products/workspace-picker";
import { statusTone } from "@/features/runs/run-format";
import { useMe } from "@/lib/session";
import { cn } from "@/lib/utils";
import { pickWorkspace } from "@/lib/workspace";
import {
  formatNumber,
  formatWindow,
  PERIODS,
  rowsLabel,
  type NumberKind,
  type Period,
  type ResultNumber,
  type ResultsView,
} from "./result-format";
import { ListLink } from "./list-link";
import { PreviewTitle } from "@/components/preview-badge";

export type ResultsSearch = { ws?: string; product?: string; days?: Period };

export function resultsSearch(search: Record<string, unknown>): ResultsSearch {
  const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
  const ws = text(search.ws);
  const product = text(search.product);
  const days = PERIODS.find((period) => String(period) === String(search.days));
  return { ...(ws ? { ws } : {}), ...(product ? { product } : {}), ...(days ? { days } : {}) };
}

/**
 * docs/specs/results-page.md. What the factory delivered over the last 7, 30 or 90 days. Each
 * number links to the list of runs or pull requests behind it.
 */
export function ResultsPage({ search }: { search: ResultsSearch }) {
  const me = useMe();
  const memberships = me.data?.memberships ?? [];
  const workspace = pickWorkspace(memberships, search.ws);
  const navigate = useNavigate();
  const linearWorkspaceId = workspace?.linearWorkspaceId ?? "";
  const days = search.days ?? 30;
  const products = useQuery({ ...listProductsOptions({ query: { linearWorkspaceId } }), enabled: Boolean(workspace) });
  const results = useQuery({
    ...getResultsOptions({
      query: { linearWorkspaceId, days, ...(search.product ? { productId: search.product } : {}) },
    }),
    enabled: Boolean(workspace),
  });

  if (!workspace) {
    return (
      <>
        <PageHeader title={<PreviewTitle features={["results-page"]}>Results</PreviewTitle>} />
        <Alert tone="info">You are a member of no workspace where Factoree is installed.</Alert>
      </>
    );
  }

  const filter = (next: Partial<ResultsSearch>) =>
    void navigate({ to: "/results", search: resultsSearch({ ...search, ws: linearWorkspaceId, ...next }) });

  return (
    <>
      <PageHeader
        title={<PreviewTitle features={["results-page"]}>Results</PreviewTitle>}
        description="What the factory delivered: throughput, merge rate, time to a pull request, quality, cost and human touches. Each number opens the runs or pull requests behind it."
      />
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <WorkspacePicker memberships={memberships} current={workspace} to="/results" />
        <Select
          aria-label="Product"
          className="w-auto"
          value={search.product ?? ""}
          onChange={(event) => filter({ product: event.target.value || undefined })}
        >
          <option value="">All products</option>
          {(products.data ?? []).map((product) => (
            <option key={product.id} value={product.id}>
              {product.name}
            </option>
          ))}
        </Select>
        <div role="radiogroup" aria-label="Period" className="segmented">
          {PERIODS.map((period) => (
            <button
              key={period}
              type="button"
              role="radio"
              aria-checked={days === period}
              onClick={() => filter({ days: period })}
              className={cn("segment", days === period && "segment-on")}
            >
              {period} days
            </button>
          ))}
        </div>
      </div>
      {results.isPending ? (
        <Stack>
          <SkeletonCard fields={4} label="Loading the results" />
          <SkeletonCard fields={4} />
        </Stack>
      ) : null}
      {results.isError ? <ErrorAlert error={results.error} title="The results did not load" /> : null}
      {results.data ? <ResultsBody view={results.data} ws={linearWorkspaceId} /> : null}
    </>
  );
}

function ResultsBody({ view, ws }: { view: ResultsView; ws: string }) {
  const { throughput, time, quality, cost, humanTouches } = view;
  return (
    <Stack>
      <p className="text-sm text-mute">
        {formatWindow(view.from, view.to)} in UTC, by week from Monday. A rate over fewer than {view.minRateItems} items
        shows its count and no rate.
      </p>
      <Section title="Throughput">
        <Grid>
          <Stat ws={ws} label="Work items delegated" number={throughput.workItemsDelegated} kind="count" />
          <Stat ws={ws} label="Runs ended" number={throughput.runsEnded} kind="count" />
          <Stat ws={ws} label="Pull requests opened" number={throughput.pullRequestsOpened} kind="count" />
          <Stat ws={ws} label="Merged" number={throughput.pullRequestsMerged} kind="count" />
          <Stat ws={ws} label="Closed unmerged" number={throughput.pullRequestsClosedUnmerged} kind="count" />
          <Stat
            ws={ws}
            label="Merge rate"
            number={throughput.mergeRate}
            kind="rate"
            hint="Merged over merged and closed unmerged: whether humans accept the work."
          />
        </Grid>
        <Breakdown ws={ws} title="Runs by end state" parts={throughput.runsByEndState} tone={statusTone} />
      </Section>
      <Section
        title="Time"
        description="From the first run of a work item to each pull request: the time the requester waits. Factory time and the three waits are means per pull request whose earlier runs all ended."
      >
        <Grid>
          <Stat ws={ws} label="Delegation to PR, median" number={time.delegationToPullRequestMedianMs} kind="duration" />
          <Stat ws={ws} label="Delegation to PR, p90" number={time.delegationToPullRequestP90Ms} kind="duration" />
          <Stat ws={ws} label="Factory time" number={time.factoryMs} kind="duration" />
          <Stat
            ws={ws}
            label="Human time"
            number={time.humanMs}
            kind="duration"
            hint="Waiting for an answer, and between the end of one run and the start of the next."
          />
          <Stat ws={ws} label="Slot time" number={time.slotMs} kind="duration" hint="Waiting for a run slot or a sandbox slot." />
          <Stat
            ws={ws}
            label="Blocker or release time"
            number={time.blockerMs}
            kind="duration"
            hint="Waiting for a blocker, a release or the monthly budget."
          />
          <Stat ws={ws} label="PR open to merge, median" number={time.openToMergeMedianMs} kind="duration" />
        </Grid>
      </Section>
      <Section title={<PreviewTitle features={["unattended-runs"]}>Quality</PreviewTitle>}>
        <Grid>
          <Stat ws={ws} label="First-pass rate" number={quality.firstPassRate} kind="rate" hint="Runs that ended done with no repair." />
          <Stat ws={ws} label="Repairs per run" number={quality.repairsPerRun} kind="decimal" />
          <Stat ws={ws} label="Failed runs" number={quality.failedRuns} kind="count" />
          <Stat ws={ws} label="PR follow-up runs" number={quality.prFollowUpRuns} kind="count" />
          <Stat ws={ws} label="PR follow-up runs per PR" number={quality.prFollowUpRunsPerPullRequest} kind="decimal" />
          <Stat
            ws={ws}
            label="Recovery runs"
            number={quality.recoveryRuns}
            kind="count"
            hint="Factoree started each one by itself after a fault outside the ticket, the configuration and the change."
          />
          <Stat
            ws={ws}
            label="Recovery runs that succeeded"
            number={quality.recoveryRunsSucceeded}
            kind="count"
            hint="Recovery runs that ended with a pull request or a report."
          />
          <Stat
            ws={ws}
            label="Failed-deploy share"
            number={quality.failedDeployShare}
            kind="rate"
            hint="Merged pull requests with a failed deploy. It stands in for a revert rate."
          />
        </Grid>
        <Breakdown ws={ws} title="Failed runs by category" parts={quality.failedRunsByCategory} tone={() => "warning"} />
      </Section>
      <Section title="Cost" description="Agent sessions of runs only. Setup runs and retros serve the product, not one work item.">
        <Grid>
          <Stat ws={ws} label="Cost per run" number={cost.costPerRunUsd} kind="usd" />
          <Stat
            ws={ws}
            label="Cost per merged PR"
            number={cost.costPerMergedPullRequestUsd}
            kind="usd"
            hint="Every session of the work item up to the merge, failed and follow-up runs included."
          />
          <Stat
            ws={ws}
            label="Spent on work that did not merge"
            number={cost.spentOnUnmergedWorkUsd}
            kind="usd"
            hint="Work items that ended with no merged pull request."
          />
        </Grid>
        {cost.sessionsWithoutCost > 0 ? (
          <p className="mt-3 text-sm text-warning">
            {cost.sessionsWithoutCost} {cost.sessionsWithoutCost === 1 ? "session" : "sessions"} reported no cost. A
            missing cost is not zero.
          </p>
        ) : null}
      </Section>
      <Section title="Human touches" description="Answers, follow-up replies, stops, draft requests, Linear replies on a pull request, change requests and mentions.">
        <Grid>
          <Stat ws={ws} label="Human touches" number={humanTouches.touches} kind="count" />
          <Stat ws={ws} label="Touches per run" number={humanTouches.touchesPerRun} kind="decimal" />
        </Grid>
      </Section>
    </Stack>
  );
}

function Grid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">{children}</div>;
}

/**
 * One number: its value links to its list, the line under it names the rows, and each week is a
 * bar that links to the list of that week.
 */
function Stat({
  ws,
  label,
  number,
  kind,
  hint,
}: {
  ws: string;
  label: string;
  number: ResultNumber;
  kind: NumberKind;
  hint?: string;
}) {
  const rows = rowsLabel(number.list.metric, number.count);
  const noRate = number.value === null && number.count > 0 && kind === "rate";
  const values = number.weeks.map((week) => week.value ?? 0);
  const top = Math.max(...values, 0);
  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-control border border-hairline px-3 py-2.5">
      <span className="t-label text-mute">{label}</span>
      <ListLink
        filter={number.list}
        ws={ws}
        className="link w-fit font-mono text-xl text-ink tabular-nums no-underline hover:underline"
        aria-label={`${label}: ${formatNumber(number.value, kind)}, over ${rows}`}
      >
        {formatNumber(number.value, kind)}
      </ListLink>
      {kind === "count" ? null : (
        <span className="text-xs text-mute">{noRate ? `${rows}, too few for a rate` : `over ${rows}`}</span>
      )}
      {hint ? <span className="t-hint">{hint}</span> : null}
      <div className="mt-auto flex h-8 items-end gap-1 pt-1" aria-label={`${label} by week`} role="list">
        {number.weeks.map((week) => {
          const value = week.value ?? 0;
          return (
            <ListLink
              role="listitem"
              key={week.from}
              filter={week.list}
              ws={ws}
              title={`${formatWindow(week.from, week.to)}: ${formatNumber(week.value, kind)} over ${rowsLabel(week.list.metric, week.count)}`}
              aria-label={`Week ${formatWindow(week.from, week.to)}: ${formatNumber(week.value, kind)}`}
              className="group flex h-full flex-1 items-end"
            >
              <span
                className={cn(
                  "block w-full rounded-[1px] transition-colors",
                  week.value === null ? "bg-hairline" : "bg-hairline-strong group-hover:bg-accent-text",
                )}
                style={{ height: `${Math.max(8, top === 0 ? 8 : (value / top) * 100)}%` }}
              />
            </ListLink>
          );
        })}
      </div>
    </div>
  );
}

function Breakdown({
  ws,
  title,
  parts,
  tone,
}: {
  ws: string;
  title: string;
  parts: Array<{ key: string; number: ResultNumber }>;
  tone: (key: string) => "success" | "warning" | "neutral" | "accent";
}) {
  if (parts.length === 0) return null;
  return (
    <div className="mt-4">
      <p className="t-label mb-2 text-mute">{title}</p>
      <ul className="flex flex-wrap gap-2">
        {parts.map((part) => {
          return (
            <li key={part.key}>
              <ListLink filter={part.number.list} ws={ws} className="inline-flex items-center gap-2 no-underline hover:underline">
                <Badge tone={tone(part.key)}>{part.key}</Badge>
                <span className="font-mono text-sm text-ink tabular-nums">{part.number.count}</span>
              </ListLink>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
