import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { listProductionErrorsOptions, listProductsOptions } from "@/api/@tanstack/react-query.gen";
import { Button } from "@/components/button";
import { Select } from "@/components/form";
import { Alert, Badge, Empty, ErrorAlert, PageHeader, SkeletonTable, TableCard } from "@/components/layout";
import { PreviewTitle } from "@/components/preview-badge";
import { WorkspacePicker } from "@/features/products/workspace-picker";
import { formatCost } from "@/features/runs/run-format";
import { useMe } from "@/lib/session";
import { formatDate } from "@/lib/utils";
import { pickWorkspace } from "@/lib/workspace";
import { DEPLOY, errorsSearch, numberOf, shortClass, STATE, STATE_FILTERS, type ErrorsSearch, type ErrorSummary } from "./error-format";

const POLL_MS = 15_000;
const TITLE = <PreviewTitle features={["error-watch"]}>Errors</PreviewTitle>;

/** docs/specs/error-watch.md. Each production error that Factoree chose, with its state, its cost and its issue. */
export function ErrorsPage({ search }: { search: ErrorsSearch }) {
  const me = useMe();
  const navigate = useNavigate();
  const memberships = me.data?.memberships ?? [];
  const workspace = pickWorkspace(memberships, search.ws);
  const linearWorkspaceId = workspace?.linearWorkspaceId ?? "";
  const page = search.page ?? 1;
  const products = useQuery({ ...listProductsOptions({ query: { linearWorkspaceId } }), enabled: Boolean(workspace) });
  const errors = useQuery({
    ...listProductionErrorsOptions({
      query: {
        linearWorkspaceId,
        ...(search.product ? { productId: search.product } : {}),
        ...(search.state ? { state: search.state } : {}),
        offset: (page - 1) * 50,
      },
    }),
    enabled: Boolean(workspace),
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
  const go = (change: Partial<ErrorsSearch>) => void navigate({ to: "/errors", search: errorsSearch({ ...search, ws: linearWorkspaceId, page: undefined, ...change }) });
  const items = errors.data?.errors ?? [];
  const pages = errors.data ? Math.max(1, Math.ceil(errors.data.total / errors.data.pageSize)) : 1;

  return (
    <>
      <PageHeader
        title={TITLE}
        description="Factoree reads the production errors of each product with an error source, finds the root cause and creates the issue. Add an error source on the product page."
      />
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <WorkspacePicker memberships={memberships} current={workspace} to="/errors" />
        <Select aria-label="Product" className="w-auto" value={search.product ?? ""} onChange={(event) => go({ product: event.target.value || undefined })}>
          <option value="">All products</option>
          {(products.data ?? []).map((product) => (
            <option key={product.id} value={product.id}>
              {product.name}
            </option>
          ))}
        </Select>
        <Select aria-label="State" className="w-auto" value={search.state ?? ""} onChange={(event) => go({ state: (event.target.value || undefined) as ErrorsSearch["state"] })}>
          <option value="">Chosen errors</option>
          {STATE_FILTERS.map((state) => (
            <option key={state} value={state}>
              {STATE[state].label}
            </option>
          ))}
          <option value="all">All errors</option>
        </Select>
      </div>
      {errors.isPending ? <SkeletonTable columns={7} label="Loading the errors" /> : null}
      <ErrorAlert error={errors.error} title="The errors did not load" />
      {errors.isSuccess && items.length === 0 ? (
        <div className="card">
          <Empty>{search.state || search.product ? "No errors match." : "No error yet. An error shows here when it has enough events."}</Empty>
        </div>
      ) : null}
      {items.length > 0 ? (
        <TableCard>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Error</th>
                <th scope="col">State</th>
                <th scope="col">Repository</th>
                <th scope="col" className="text-right">
                  Events, 14 days
                </th>
                <th scope="col" className="text-right">
                  Cost
                </th>
                <th scope="col">Issue</th>
                <th scope="col">After the deploy</th>
              </tr>
            </thead>
            <tbody>
              {items.map((error) => (
                <ErrorRow key={error.id} error={error} linearWorkspaceId={linearWorkspaceId} />
              ))}
            </tbody>
          </table>
        </TableCard>
      ) : null}
      {pages > 1 ? (
        <div className="mt-4 flex items-center gap-3">
          <Button variant="secondary" disabled={page <= 1} onClick={() => go({ page: page - 1 })}>
            Previous
          </Button>
          <span className="t-hint">
            Page {page} of {pages}
          </span>
          <Button variant="secondary" disabled={page >= pages} onClick={() => go({ page: page + 1 })}>
            Next
          </Button>
        </div>
      ) : null}
    </>
  );
}

function ErrorRow({ error, linearWorkspaceId }: { error: ErrorSummary; linearWorkspaceId: string }) {
  return (
    <tr>
      <td className="max-w-md">
        <Link to="/errors/$errorId" params={{ errorId: error.id }} search={{ ws: linearWorkspaceId }} className="link break-all" title={error.errorClass}>
          {shortClass(error.errorClass)}
        </Link>
        <span className="t-hint line-clamp-2 break-words">{error.message ?? "The message is gone after its retention."}</span>
        <span className="t-hint block">
          {error.productName}
          {error.service ? ` · ${error.service}` : ""} · last {formatDate(error.lastSeenAt)}
        </span>
      </td>
      <td>
        <Badge tone={STATE[error.state].tone}>{STATE[error.state].label}</Badge>
        {error.state === "waiting" && error.waitReason ? <span className="t-hint mt-1 block max-w-56">{error.waitReason}</span> : null}
      </td>
      <td className="t-value break-all">{error.repositoryFullName ?? "—"}</td>
      <td className="t-value text-right">
        {numberOf(error.events)}
        <span className="t-hint block whitespace-nowrap">
          {numberOf(error.users)} {error.users === 1 ? "user" : "users"}
        </span>
      </td>
      <td className="t-value text-right">{error.costUsd === 0 ? "—" : formatCost(error.costUsd)}</td>
      <td>
        {error.issue ? (
          <a href={error.issue.url} target="_blank" rel="noreferrer" className="link t-value whitespace-nowrap">
            {error.issue.identifier}
          </a>
        ) : (
          "—"
        )}
      </td>
      <td>{error.deployResult ? <Badge tone={DEPLOY[error.deployResult].tone}>{DEPLOY[error.deployResult].label}</Badge> : "—"}</td>
    </tr>
  );
}
