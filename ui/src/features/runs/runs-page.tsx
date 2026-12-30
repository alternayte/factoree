import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { listProductsOptions } from "@/api/@tanstack/react-query.gen";
import { listRuns } from "@/api/sdk.gen";
import { Button } from "@/components/button";
import { Select } from "@/components/form";
import { Alert, Badge, Empty, ErrorAlert, PageHeader, SkeletonTable, TableCard } from "@/components/layout";
import { useMe } from "@/lib/session";
import { formatDate } from "@/lib/utils";
import { LinearTokenAlert } from "@/features/workspaces/linear-token-alert";
import { pickWorkspace } from "@/lib/workspace";
import { WorkspacePicker } from "@/features/products/workspace-picker";
import { BudgetWarnings } from "@/features/products/cost-limits";
import { ResultFilterNote } from "@/features/results/result-filter";
import {
  formatCost,
  formatDuration,
  isOpenBlocker,
  issueIdentifier,
  pullRequestLabel,
  pullRequestTone,
  STATUS_FILTERS,
  statusTone,
} from "./run-format";
import { PreviewTitle } from "@/components/preview-badge";

const METRICS = ["delegated", "counted", "failed", "pr_follow_up", "recovery", "recovery_succeeded", "unmerged_work", "touched"] as const;
type Metric = (typeof METRICS)[number];

/**
 * docs/specs/results-page.md. metric, from and to name the runs behind one Results number, and
 * category the failure category of a number of failed runs by category.
 */
export type RunsSearch = {
  ws?: string;
  product?: string;
  status?: string;
  metric?: Metric;
  from?: string;
  to?: string;
  category?: string;
};

export function runsSearch(search: Record<string, unknown>): RunsSearch {
  const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
  const ws = text(search.ws);
  const product = text(search.product);
  const status = text(search.status);
  const metric = METRICS.find((candidate) => candidate === search.metric);
  const from = text(search.from);
  const to = text(search.to);
  const category = text(search.category);
  return {
    ...(ws ? { ws } : {}),
    ...(product ? { product } : {}),
    ...(status ? { status } : {}),
    // A metric names its rows only with both edges of its window.
    ...(metric && from && to ? { metric, from, to } : {}),
    ...(category ? { category } : {}),
  };
}

/** docs/specs/run-visibility.md. Every run of a workspace, newest first. Read-only. */
export function RunsPage({ search }: { search: RunsSearch }) {
  const me = useMe();
  const memberships = me.data?.memberships ?? [];
  const workspace = pickWorkspace(memberships, search.ws);
  const navigate = useNavigate();
  const linearWorkspaceId = workspace?.linearWorkspaceId ?? "";
  const products = useQuery({
    ...listProductsOptions({ query: { linearWorkspaceId } }),
    enabled: Boolean(workspace),
  });
  const runs = useInfiniteQuery({
    queryKey: [
      "runs",
      linearWorkspaceId,
      search.product ?? null,
      search.status ?? null,
      search.metric ?? null,
      search.from ?? null,
      search.to ?? null,
      search.category ?? null,
    ],
    enabled: Boolean(workspace),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      (
        await listRuns({
          query: {
            linearWorkspaceId,
            ...(search.product ? { productId: search.product } : {}),
            ...(search.status ? { status: search.status } : {}),
            ...(search.metric && search.from && search.to ? { metric: search.metric, from: search.from, to: search.to } : {}),
            ...(search.category ? { failureCategory: search.category } : {}),
            ...(pageParam ? { cursor: pageParam } : {}),
          },
          throwOnError: true,
        })
      ).data,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  if (!workspace) {
    return (
      <>
        <PageHeader title={<PreviewTitle features={["run-visibility", "blocked-by-wait"]}>Runs</PreviewTitle>} />
        <Alert tone="info">You are a member of no workspace where Factoree is installed.</Alert>
      </>
    );
  }

  const filter = (next: Partial<RunsSearch>) =>
    void navigate({ to: "/runs", search: runsSearch({ ...search, ws: linearWorkspaceId, ...next }) });
  const items = runs.data?.pages.flatMap((page) => page.items) ?? [];
  const touched = search.metric === "touched";

  return (
    <>
      <PageHeader
        title={<PreviewTitle features={["run-visibility", "blocked-by-wait"]}>Runs</PreviewTitle>}
        description="Every run of the workspace, newest first: what it worked on, how it ended, how long it took and what it cost."
      />
      <LinearTokenAlert workspace={workspace} />
      <BudgetWarnings linearWorkspaceId={linearWorkspaceId} />
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <WorkspacePicker memberships={memberships} current={workspace} />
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
        <Select
          aria-label="Status"
          className="w-auto"
          value={search.status ?? ""}
          onChange={(event) => filter({ status: event.target.value || undefined })}
        >
          <option value="">All statuses</option>
          {STATUS_FILTERS.map((status) => (
            <option key={status} value={status}>
              {status}
            </option>
          ))}
        </Select>
      </div>
      {search.metric && search.from && search.to ? (
        <ResultFilterNote
          metric={search.metric}
          from={search.from}
          to={search.to}
          total={runs.data?.pages[0]?.total}
          extra={[search.status, search.category].filter(Boolean).join(" · ") || undefined}
          clear={
            <Link to="/runs" search={runsSearch({ ws: linearWorkspaceId, product: search.product })} className="link">
              Show every run
            </Link>
          }
        />
      ) : null}
      {runs.isPending ? <SkeletonTable columns={7} label="Loading the runs" /> : null}
      {runs.isError ? <ErrorAlert error={runs.error} title="The runs did not load" /> : null}
      {runs.isSuccess && items.length === 0 ? (
        <div className="card">
          <Empty>No runs match.</Empty>
        </div>
      ) : null}
      {items.length > 0 ? (
        <TableCard>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Work item</th>
                <th scope="col">Product</th>
                <th scope="col">Status</th>
                <th scope="col" className="text-right">
                  Duration
                </th>
                <th scope="col" className="text-right">
                  Cost
                </th>
                <th scope="col" className="text-right">
                  Repairs
                </th>
                {touched ? (
                  <th scope="col" className="text-right">
                    Human touches
                  </th>
                ) : null}
                <th scope="col">Started</th>
                <th scope="col">Targets</th>
              </tr>
            </thead>
            <tbody className="stagger">
              {items.map((run) => (
                <tr key={run.id}>
                  <td className="min-w-[220px] max-w-[340px]">
                    <Link
                      to="/runs/$runId"
                      params={{ runId: run.id }}
                      search={{ ws: linearWorkspaceId }}
                      className="link font-medium no-underline hover:underline"
                    >
                      {run.workItemTitle ?? "Untitled run"}
                    </Link>
                    <div className="font-mono text-xs text-mute">
                      {issueIdentifier(run.workItemUrl) ?? run.id.slice(0, 8)}
                    </div>
                  </td>
                  <td className="min-w-[120px]">{run.productName}</td>
                  <td>
                    <Badge tone={statusTone(run.status)}>{run.status}</Badge>
                    {run.failureReason ? (
                      <div className="mt-1 font-mono text-xs text-mute">{run.failureReason}</div>
                    ) : null}
                    {run.status === "WAITING_FOR_BLOCKERS" ? (
                      <div className="mt-1 text-xs text-mute">
                        {run.blockers === null
                          ? "blockers not read yet"
                          : `waits for ${run.blockers
                              .filter(isOpenBlocker)
                              .map((blocker) => blocker.identifier)
                              .join(", ")}`}
                      </div>
                    ) : null}
                  </td>
                  <td className="t-value text-right">
                    {formatDuration(run.durationMs)}
                    {run.waitedMs > 0 ? (
                      <div className="mt-1 text-xs text-mute">waited {formatDuration(run.waitedMs)}</div>
                    ) : null}
                  </td>
                  <td className="t-value text-right">{formatCost(run.costUsd)}</td>
                  <td className="t-value text-right">
                    {run.repairCount}
                    {run.repairLimit === null ? "" : ` of ${run.repairLimit}`}
                  </td>
                  {touched ? <td className="t-value text-right">{run.humanTouches ?? 0}</td> : null}
                  <td className="whitespace-nowrap text-mute">{formatDate(run.createdAt)}</td>
                  <td className="min-w-[170px]">
                    {/* docs/specs/change-sets.md. Each target with its base, its pull request and its status. */}
                    {run.targets.length === 0 ? (
                      <span className="text-mute">—</span>
                    ) : (
                      <ul className="space-y-1">
                        {run.targets.map((target) => (
                          <li key={target.repositoryFullName}>
                            <div className="flex flex-wrap items-center gap-2">
                              {target.pullRequestUrl ? (
                                <a className="link" href={target.pullRequestUrl} target="_blank" rel="noreferrer">
                                  {pullRequestLabel(target.pullRequestUrl)}
                                </a>
                              ) : (
                                <span className="text-mute">—</span>
                              )}
                              {target.pullRequestState ? (
                                <Badge tone={pullRequestTone(target.pullRequestState)}>{target.pullRequestState}</Badge>
                              ) : null}
                            </div>
                            <div className="mt-1 font-mono text-xs text-mute">
                              <div className="break-all">{target.repositoryFullName}</div>
                              {target.baseSha ? <div>base {target.baseSha.slice(0, 7)}</div> : null}
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableCard>
      ) : null}
      {runs.hasNextPage ? (
        <div className="mt-4">
          <Button variant="secondary" onClick={() => void runs.fetchNextPage()} disabled={runs.isFetchingNextPage}>
            {runs.isFetchingNextPage ? "Loading…" : "Load older runs"}
          </Button>
        </div>
      ) : null}
    </>
  );
}
