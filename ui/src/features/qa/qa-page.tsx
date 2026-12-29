import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { listProductsOptions, listQaAreasOptions, listQaFindingsOptions, listQaSweepsOptions } from "@/api/@tanstack/react-query.gen";
import { Button } from "@/components/button";
import { Select } from "@/components/form";
import { Alert, Badge, Empty, ErrorAlert, PageHeader, Section, SkeletonRows, SkeletonTable, Stack, TableCard } from "@/components/layout";
import { PreviewTitle } from "@/components/preview-badge";
import { WorkspacePicker } from "@/features/products/workspace-picker";
import { formatCost } from "@/features/runs/run-format";
import { useMe } from "@/lib/session";
import { formatDate } from "@/lib/utils";
import { pickWorkspace } from "@/lib/workspace";
import { KIND, qaSearch, resultOf, STATE, STATE_FILTERS, VERDICT, type Area, type FindingSummary, type QaSearch, type Sweep } from "./qa-format";

const POLL_MS = 15_000;
const SHOWN_SWEEPS = 5;
const TITLE = <PreviewTitle features={["qa-sweep"]}>QA</PreviewTitle>;

/** docs/specs/qa-sweep.md. What the sweeps found, what each sweep did, and the areas of one product. */
export function QaPage({ search }: { search: QaSearch }) {
  const me = useMe();
  const navigate = useNavigate();
  const memberships = me.data?.memberships ?? [];
  const workspace = pickWorkspace(memberships, search.ws);
  const linearWorkspaceId = workspace?.linearWorkspaceId ?? "";
  const page = search.page ?? 1;
  const enabled = Boolean(workspace);
  const scope = { linearWorkspaceId, ...(search.product ? { productId: search.product } : {}) };
  const products = useQuery({ ...listProductsOptions({ query: { linearWorkspaceId } }), enabled });
  const sweeps = useQuery({ ...listQaSweepsOptions({ query: scope }), enabled, refetchInterval: POLL_MS, placeholderData: keepPreviousData });
  const findings = useQuery({
    ...listQaFindingsOptions({ query: { ...scope, ...(search.state ? { state: search.state } : {}), offset: (page - 1) * 50 } }),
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
  const go = (change: Partial<QaSearch>) => void navigate({ to: "/qa", search: qaSearch({ ...search, ws: linearWorkspaceId, page: undefined, ...change }) });
  const items = findings.data?.findings ?? [];
  const pages = findings.data ? Math.max(1, Math.ceil(findings.data.total / findings.data.pageSize)) : 1;
  const counts = sweeps.data?.counts;

  return (
    <>
      <PageHeader
        title={TITLE}
        description="Agents use the running product and look for defects. Factoree repeats each finding 3 times in new sandboxes. Turn sweeps on, or start one, on the product page."
      />
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <WorkspacePicker memberships={memberships} current={workspace} to="/qa" />
        <Select aria-label="Product" className="w-auto" value={search.product ?? ""} onChange={(event) => go({ product: event.target.value || undefined })}>
          <option value="">All products</option>
          {(products.data ?? []).map((product) => (
            <option key={product.id} value={product.id}>
              {product.name}
            </option>
          ))}
        </Select>
        <Select aria-label="State" className="w-auto" value={search.state ?? ""} onChange={(event) => go({ state: (event.target.value || undefined) as QaSearch["state"] })}>
          <option value="">All findings</option>
          {STATE_FILTERS.map((state) => (
            <option key={state} value={state}>
              {STATE[state].label}
            </option>
          ))}
        </Select>
      </div>
      <Stack>
        {counts ? (
          <dl className="card flex flex-wrap gap-x-8 gap-y-3 p-4">
            {(
              [
                ["Open", counts.open],
                ["Issue created", counts.issue],
                ["Fixed", counts.fixed],
                ["Dismissed", counts.dismissed],
                ["Flaky", counts.flaky],
                ["Step failed", counts.stepFailed],
                ["Not reproduced", counts.notReproduced],
              ] as const
            ).map(([label, count]) => (
              <div key={label}>
                <dt className="t-label text-mute">{label}</dt>
                <dd className="t-value mt-0.5">{count}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        <div>
          {findings.isPending ? <SkeletonTable columns={5} label="Loading the findings" /> : null}
          <ErrorAlert error={findings.error} title="The findings did not load" />
          {findings.isSuccess && items.length === 0 ? (
            <div className="card">
              <Empty>{search.state || search.product ? "No findings match." : "No finding yet."}</Empty>
            </div>
          ) : null}
          {items.length > 0 ? (
            <TableCard>
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">Finding</th>
                    <th scope="col">State</th>
                    <th scope="col">Runs</th>
                    <th scope="col">Refuter</th>
                    <th scope="col">Issue</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((finding) => (
                    <FindingRow key={finding.id} finding={finding} linearWorkspaceId={linearWorkspaceId} />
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
        </div>
        <Section title="Sweeps" description="The newest sweeps, with the commits that they covered.">
          {sweeps.isPending ? <SkeletonRows rows={2} label="Loading the sweeps" /> : null}
          <ErrorAlert error={sweeps.error} title="The sweeps did not load" />
          {sweeps.data ? <Sweeps sweeps={sweeps.data.sweeps} showProduct={!search.product} /> : null}
        </Section>
        {search.product ? <Areas productId={search.product} linearWorkspaceId={linearWorkspaceId} /> : <p className="t-hint">Choose a product to see its areas.</p>}
      </Stack>
    </>
  );
}

function FindingRow({ finding, linearWorkspaceId }: { finding: FindingSummary; linearWorkspaceId: string }) {
  const result = resultOf(finding.result);
  return (
    <tr>
      <td className="max-w-md min-w-56">
        <Link to="/qa/$findingId" params={{ findingId: finding.id }} search={{ ws: linearWorkspaceId }} className="link break-words">
          {finding.title}
        </Link>
        <span className="t-hint block break-words">
          {KIND[finding.kind].label} · {finding.repositoryFullName}
          {finding.areaName ? ` · ${finding.areaName}` : ""}
        </span>
        <span className="t-hint block">
          {finding.productName} · last seen {formatDate(finding.lastSeenAt)}
          {finding.seen > 1 ? ` · ${finding.seen} times` : ""}
        </span>
      </td>
      <td>
        <Badge tone={STATE[finding.state].tone}>{STATE[finding.state].label}</Badge>
      </td>
      <td>
        <Badge tone={result.tone}>{result.label}</Badge>
      </td>
      <td>{finding.verdict ? <Badge tone={VERDICT[finding.verdict].tone}>{VERDICT[finding.verdict].label}</Badge> : "—"}</td>
      <td>
        {finding.issue ? (
          <a href={finding.issue.url} target="_blank" rel="noreferrer" className="link t-value whitespace-nowrap">
            {finding.issue.identifier}
          </a>
        ) : (
          "—"
        )}
      </td>
    </tr>
  );
}

const SWEEP_STATUS = {
  running: { label: "Running", tone: "accent" },
  finished: { label: "Finished", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
} as const;

function Sweeps({ sweeps, showProduct }: { sweeps: Sweep[]; showProduct: boolean }) {
  if (sweeps.length === 0) return <Empty>No sweep ran yet.</Empty>;
  const row = (sweep: Sweep) => (
    <li key={sweep.id} className="flex min-w-0 flex-col gap-2 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={SWEEP_STATUS[sweep.status].tone}>{SWEEP_STATUS[sweep.status].label}</Badge>
        <span className="t-hint">
          {showProduct ? `${sweep.productName} · ` : ""}
          {formatDate(sweep.startedAt)} · {sweep.trigger === "schedule" ? "schedule" : "Run now"} · {sweep.costUsd === 0 ? "$0" : formatCost(sweep.costUsd)} of {formatCost(sweep.costCapUsd)}
        </span>
      </div>
      <p className="text-sm text-body">
        {sweep.areas.length === 0 ? "No area explored" : `Explored ${sweep.areas.join(", ")}`}. {sweep.findings} {sweep.findings === 1 ? "finding" : "findings"}.
      </p>
      {sweep.reason ? <p className="text-sm break-words text-body">{sweep.reason}</p> : null}
      <ul className="flex flex-col gap-1">
        {sweep.repositories.map((repository) => (
          <li key={repository.repositoryFullName} className="t-hint break-words">
            <span className="font-mono">
              {repository.repositoryFullName}
              {repository.sha ? `@${repository.sha.slice(0, 7)}` : ""}
            </span>
            {repository.reason ? <span className="text-warning"> · {repository.reason}</span> : null}
          </li>
        ))}
      </ul>
      {sweep.notes.length === 0 ? null : (
        <details>
          <summary className="link cursor-pointer text-sm">Show what Factoree left out ({sweep.notes.length})</summary>
          <ul className="mt-2 flex flex-col gap-2">
            {sweep.notes.map((entry, index) => (
              <li key={index} className="max-w-[75ch] text-sm break-words text-body">
                <span className="text-ink">{entry.area ?? "The list of areas"}</span> <span className="t-hint font-mono">{entry.repositoryFullName}</span>
                <br />
                {entry.note}
              </li>
            ))}
          </ul>
        </details>
      )}
    </li>
  );
  return (
    <>
      <ul className="-my-4 divide-y divide-hairline">{sweeps.slice(0, SHOWN_SWEEPS).map(row)}</ul>
      {sweeps.length > SHOWN_SWEEPS ? (
        <details className="mt-4 border-t border-hairline pt-4">
          <summary className="link cursor-pointer text-sm">Show {sweeps.length - SHOWN_SWEEPS} older sweeps</summary>
          <ul className="divide-y divide-hairline">{sweeps.slice(SHOWN_SWEEPS).map(row)}</ul>
        </details>
      ) : null}
    </>
  );
}

function Areas({ productId, linearWorkspaceId }: { productId: string; linearWorkspaceId: string }) {
  const areas = useQuery({ ...listQaAreasOptions({ query: { linearWorkspaceId, productId } }), refetchInterval: POLL_MS });
  const groups = new Map<string, Area[]>();
  for (const area of areas.data?.areas ?? []) groups.set(area.repositoryFullName, [...(groups.get(area.repositoryFullName) ?? []), area]);
  return (
    <Section title="Areas" description="The mapper reads the code and ranks the areas of each repository by how much a user depends on them.">
      {areas.isPending ? <SkeletonRows rows={3} label="Loading the areas" /> : null}
      <ErrorAlert error={areas.error} title="The areas did not load" />
      {areas.isSuccess && groups.size === 0 ? <Empty>No area yet. The first sweep lists them.</Empty> : null}
      <div className="flex flex-col gap-5">
        {[...groups].map(([repository, list]) => (
          <div key={repository} className="min-w-0">
            <p className="t-value mb-1 break-all">{repository}</p>
            <ol className="divide-y divide-hairline">
              {list.map((area) => (
                <AreaRow key={area.id} area={area} />
              ))}
            </ol>
          </div>
        ))}
      </div>
    </Section>
  );
}

function AreaRow({ area }: { area: Area }) {
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-1 py-2.5">
      <div className="min-w-0 flex-1 basis-64">
        <span className="text-sm font-medium text-ink">
          {area.rank}. {area.name}
        </span>
        <p className="t-hint break-words">{area.purpose}</p>
        {area.routes.length > 0 ? <p className="t-hint font-mono break-words">{area.routes.join("  ")}</p> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {area.changed ? <Badge tone="warning">Changed</Badge> : null}
        <span className="t-hint">
          {area.lastExploredAt === null ? "Never explored" : `Explored ${formatDate(area.lastExploredAt)}${area.lastExploredSha ? ` at ${area.lastExploredSha.slice(0, 7)}` : ""}`}
        </span>
      </div>
    </li>
  );
}
