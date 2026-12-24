import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { listBenchmarksOptions, listProductsOptions } from "@/api/@tanstack/react-query.gen";
import { Select } from "@/components/form";
import { Alert, Badge, Empty, ErrorAlert, PageHeader, SkeletonTable, Stack, TableCard } from "@/components/layout";
import { PreviewTitle } from "@/components/preview-badge";
import { WorkspacePicker } from "@/features/products/workspace-picker";
import { formatCost } from "@/features/runs/run-format";
import { useMe } from "@/lib/session";
import { formatDate } from "@/lib/utils";
import { pickWorkspace } from "@/lib/workspace";
import { BENCHMARK_STATUS, benchmarkSearch, modelOf, type BenchmarkSearch, type BenchmarkSummary } from "./benchmark-format";
import { NewBenchmark } from "./new-benchmark";

const POLL_MS = 15_000;
const TITLE = <PreviewTitle features={["benchmark"]}>Benchmarks</PreviewTitle>;

/** docs/specs/benchmark.md. The benchmarks of a workspace, and the start of a new one for one product. */
export function BenchmarksPage({ search }: { search: BenchmarkSearch }) {
  const me = useMe();
  const navigate = useNavigate();
  const memberships = me.data?.memberships ?? [];
  const workspace = pickWorkspace(memberships, search.ws);
  const linearWorkspaceId = workspace?.linearWorkspaceId ?? "";
  const enabled = Boolean(workspace);
  const products = useQuery({ ...listProductsOptions({ query: { linearWorkspaceId } }), enabled });
  const benchmarks = useQuery({
    ...listBenchmarksOptions({ query: { linearWorkspaceId, ...(search.product ? { productId: search.product } : {}) } }),
    enabled,
    refetchInterval: POLL_MS,
    placeholderData: keepPreviousData,
  });

  if (!workspace) {
    return (
      <>
        <PageHeader title={TITLE} />
        <Alert tone="info">You are a member of no workspace where Factoree is installed.</Alert>
      </>
    );
  }
  const go = (product: string | undefined) => void navigate({ to: "/benchmarks", search: benchmarkSearch({ ws: linearWorkspaceId, product }) });
  const items = benchmarks.data?.benchmarks ?? [];

  return (
    <>
      <PageHeader
        title={TITLE}
        description="Compare implementer models on past runs of a product. Each model writes the change of a past run again, and the checks that the run passed judge it. Nothing reaches Linear or GitHub."
      />
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <WorkspacePicker memberships={memberships} current={workspace} to="/benchmarks" />
        <Select aria-label="Product" className="w-auto" value={search.product ?? ""} onChange={(event) => go(event.target.value || undefined)}>
          <option value="">All products</option>
          {(products.data ?? []).map((product) => (
            <option key={product.id} value={product.id}>
              {product.name}
            </option>
          ))}
        </Select>
      </div>
      <Stack>
        {search.product ? (
          <NewBenchmark key={search.product} productId={search.product} linearWorkspaceId={linearWorkspaceId} canEdit={workspace.admin} />
        ) : (
          <p className="t-hint">Choose a product to start a benchmark.</p>
        )}
        <div>
          {benchmarks.isPending ? <SkeletonTable columns={5} label="Loading the benchmarks" /> : null}
          <ErrorAlert error={benchmarks.error} title="The benchmarks did not load" />
          {benchmarks.isSuccess && items.length === 0 ? (
            <div className="card">
              <Empty>No benchmark yet.</Empty>
            </div>
          ) : null}
          {items.length > 0 ? (
            <TableCard>
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">Benchmark</th>
                    <th scope="col">State</th>
                    <th scope="col">Models</th>
                    <th scope="col" className="text-right">
                      Trials
                    </th>
                    <th scope="col" className="text-right">
                      Cost
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((benchmark) => (
                    <BenchmarkRow key={benchmark.id} benchmark={benchmark} linearWorkspaceId={linearWorkspaceId} />
                  ))}
                </tbody>
              </table>
            </TableCard>
          ) : null}
        </div>
      </Stack>
    </>
  );
}

function BenchmarkRow({ benchmark, linearWorkspaceId }: { benchmark: BenchmarkSummary; linearWorkspaceId: string }) {
  const status = BENCHMARK_STATUS[benchmark.status];
  const { total, open, running } = benchmark.trials;
  return (
    <tr>
      <td className="min-w-48">
        <Link to="/benchmarks/$benchmarkId" params={{ benchmarkId: benchmark.id }} search={{ ws: linearWorkspaceId }} className="link">
          {formatDate(benchmark.startedAt)}
        </Link>
        <span className="t-hint block">
          {benchmark.productName} · {benchmark.pastRuns} past {benchmark.pastRuns === 1 ? "run" : "runs"} · by {benchmark.startedBy}
        </span>
      </td>
      <td>
        <Badge tone={status.tone}>{status.label}</Badge>
      </td>
      <td className="max-w-xs">
        {benchmark.configurations.map((configuration, index) => (
          <span key={index} className="t-value block break-words">
            {modelOf(configuration)}
          </span>
        ))}
      </td>
      <td className="t-value text-right whitespace-nowrap">
        {total - open - running} of {total}
      </td>
      <td className="t-value text-right">{formatCost(benchmark.spentUsd)}</td>
    </tr>
  );
}
