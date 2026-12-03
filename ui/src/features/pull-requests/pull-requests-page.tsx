import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { listProductsOptions } from "@/api/@tanstack/react-query.gen";
import { listPullRequests } from "@/api/sdk.gen";
import { Button } from "@/components/button";
import { Select } from "@/components/form";
import { Alert, Badge, Empty, ErrorAlert, PageHeader, SkeletonTable, TableCard } from "@/components/layout";
import { WorkspacePicker } from "@/features/products/workspace-picker";
import { ResultFilterNote } from "@/features/results/result-filter";
import { formatCost, formatDuration, issueIdentifier, pullRequestLabel, pullRequestTone } from "@/features/runs/run-format";
import { useMe } from "@/lib/session";
import { formatDate } from "@/lib/utils";
import { pickWorkspace } from "@/lib/workspace";
import { PreviewTitle } from "@/components/preview-badge";

const METRICS = ["opened", "opened_settled", "merged", "closed_unmerged", "closed"] as const;
type Metric = (typeof METRICS)[number];

export type PullRequestsSearch = { ws?: string; product?: string; metric?: Metric; from?: string; to?: string };

export function pullRequestsSearch(search: Record<string, unknown>): PullRequestsSearch {
  const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
  const ws = text(search.ws);
  const product = text(search.product);
  const metric = METRICS.find((candidate) => candidate === search.metric);
  const from = text(search.from);
  const to = text(search.to);
  return {
    ...(ws ? { ws } : {}),
    ...(product ? { product } : {}),
    // A metric names its rows only with both edges of its window.
    ...(metric && from && to ? { metric, from, to } : {}),
  };
}

/**
 * docs/specs/results-page.md. The pull requests Factoree published, newest first, or the pull
 * requests behind one Results number, with the time, the cost and the deploy state it counts.
 */
export function PullRequestsPage({ search }: { search: PullRequestsSearch }) {
  const me = useMe();
  const memberships = me.data?.memberships ?? [];
  const workspace = pickWorkspace(memberships, search.ws);
  const navigate = useNavigate();
  const linearWorkspaceId = workspace?.linearWorkspaceId ?? "";
  const products = useQuery({ ...listProductsOptions({ query: { linearWorkspaceId } }), enabled: Boolean(workspace) });
  const pulls = useInfiniteQuery({
    queryKey: ["pull-requests", linearWorkspaceId, search.product ?? null, search.metric ?? null, search.from ?? null, search.to ?? null],
    enabled: Boolean(workspace),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      (
        await listPullRequests({
          query: {
            linearWorkspaceId,
            ...(search.product ? { productId: search.product } : {}),
            ...(search.metric && search.from && search.to ? { metric: search.metric, from: search.from, to: search.to } : {}),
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
        <PageHeader title={<PreviewTitle features={["results-page"]}>Pull requests</PreviewTitle>} />
        <Alert tone="info">You are a member of no workspace where Factoree is installed.</Alert>
      </>
    );
  }

  const items = pulls.data?.pages.flatMap((page) => page.items) ?? [];
  const total = pulls.data?.pages[0]?.total;

  return (
    <>
      <PageHeader
        title={<PreviewTitle features={["results-page"]}>Pull requests</PreviewTitle>}
        crumb={
          <Link to="/results" search={{ ws: linearWorkspaceId }} className="link">
            Results
          </Link>
        }
        description="The pull requests Factoree published, newest first: the time from delegation, the cost of the work item up to the merge, and any failed deploy."
      />
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <WorkspacePicker memberships={memberships} current={workspace} to="/pull-requests" />
        <Select
          aria-label="Product"
          className="w-auto"
          value={search.product ?? ""}
          onChange={(event) =>
            void navigate({
              to: "/pull-requests",
              search: pullRequestsSearch({ ...search, ws: linearWorkspaceId, product: event.target.value || undefined }),
            })
          }
        >
          <option value="">All products</option>
          {(products.data ?? []).map((product) => (
            <option key={product.id} value={product.id}>
              {product.name}
            </option>
          ))}
        </Select>
      </div>
      {search.metric && search.from && search.to ? (
        <ResultFilterNote
          metric={search.metric}
          from={search.from}
          to={search.to}
          total={total}
          clear={
            <Link to="/pull-requests" search={pullRequestsSearch({ ws: linearWorkspaceId, product: search.product })} className="link">
              Show every pull request
            </Link>
          }
        />
      ) : null}
      {pulls.isPending ? <SkeletonTable columns={9} label="Loading the pull requests" /> : null}
      {pulls.isError ? <ErrorAlert error={pulls.error} title="The pull requests did not load" /> : null}
      {pulls.isSuccess && items.length === 0 ? (
        <div className="card">
          <Empty>No pull requests match.</Empty>
        </div>
      ) : null}
      {items.length > 0 ? (
        <TableCard>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Pull request</th>
                <th scope="col">Work item</th>
                <th scope="col">Product</th>
                <th scope="col">State</th>
                <th scope="col" className="text-right">
                  Delegation to PR
                </th>
                <th scope="col" className="text-right">
                  Open to merge
                </th>
                <th scope="col" className="text-right">
                  Cost to merge
                </th>
                <th scope="col">Opened</th>
                <th scope="col">Closed</th>
              </tr>
            </thead>
            <tbody className="stagger">
              {items.map((pull) => (
                <tr key={pull.id}>
                  <td className="min-w-[150px]">
                    <a className="link font-medium" href={pull.url} target="_blank" rel="noreferrer">
                      {pullRequestLabel(pull.url)}
                    </a>
                    <div className="break-all font-mono text-xs text-mute">{pull.repositoryFullName}</div>
                  </td>
                  <td className="min-w-[200px] max-w-[320px]">
                    <Link
                      to="/runs/$runId"
                      params={{ runId: pull.originRunId }}
                      search={{ ws: linearWorkspaceId }}
                      className="link no-underline hover:underline"
                    >
                      {pull.workItemTitle ?? "Untitled run"}
                    </Link>
                    <div className="font-mono text-xs text-mute">{issueIdentifier(pull.workItemUrl) ?? pull.originRunId.slice(0, 8)}</div>
                  </td>
                  <td className="min-w-[110px]">{pull.productName}</td>
                  <td>
                    <Badge tone={pullRequestTone(pull.state)}>{pull.state}</Badge>
                    {pull.failedDeploy ? (
                      <div className="mt-1">
                        <Badge tone="danger">deploy failed</Badge>
                      </div>
                    ) : null}
                  </td>
                  <td className="t-value text-right">
                    {formatDuration(pull.delegation?.totalMs ?? null)}
                    {pull.delegation && !pull.delegation.settled ? (
                      <div className="mt-1 text-xs text-mute">a run is live: split not final</div>
                    ) : null}
                    {pull.delegation?.settled ? (
                      <div className="mt-1 whitespace-nowrap text-xs text-mute">
                        factory {formatDuration(pull.delegation.factoryMs)} · human {formatDuration(pull.delegation.humanMs)}
                        {pull.delegation.slotMs > 0 ? ` · slot ${formatDuration(pull.delegation.slotMs)}` : ""}
                        {pull.delegation.blockerMs > 0 ? ` · blocker ${formatDuration(pull.delegation.blockerMs)}` : ""}
                      </div>
                    ) : null}
                  </td>
                  <td className="t-value text-right">{formatDuration(pull.openToMergeMs)}</td>
                  <td className="t-value text-right">{formatCost(pull.costUsd)}</td>
                  <td className="whitespace-nowrap text-mute">{formatDate(pull.createdAt)}</td>
                  <td className="whitespace-nowrap text-mute">{formatDate(pull.closedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableCard>
      ) : null}
      {pulls.hasNextPage ? (
        <div className="mt-4">
          <Button variant="secondary" onClick={() => void pulls.fetchNextPage()} disabled={pulls.isFetchingNextPage}>
            {pulls.isFetchingNextPage ? "Loading…" : "Load older pull requests"}
          </Button>
        </div>
      ) : null}
    </>
  );
}
