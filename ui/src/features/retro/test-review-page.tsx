import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import { getTestReviewOptions, getTestReviewQueryKey } from "@/api/@tanstack/react-query.gen";
import { createRetroFindingIssue, dismissRetroFinding } from "@/api/sdk.gen";
import { Button } from "@/components/button";
import { Alert, Badge, Empty, ErrorAlert, KeyValue, Loading, PageHeader, Section, Skeleton, SkeletonCard, Stack } from "@/components/layout";
import { Markdown } from "@/components/markdown";
import { PreviewTitle } from "@/components/preview-badge";
import { formatCost } from "@/features/runs/run-format";
import { useMe } from "@/lib/session";
import { formatDate } from "@/lib/utils";
import { pickWorkspace } from "@/lib/workspace";
import { CHECK_KIND_LABEL, CHECK_STATUS, formatTestTime, retroTone, type TestCheck, type TestReviewDetail } from "./retro-format";

const RUNNING_POLL_MS = 10_000;

const signed = (percent: number): string => `${percent > 0 ? "+" : ""}${percent}%`;
const count = (value: number, one: string): string => `${value} ${value === 1 ? one : `${one}s`}`;

/** docs/specs/test-review.md. One test review: the measured tests, and each proposal with its numbers or its reason. */
export function TestReviewPage({ reviewId, ws }: { reviewId: string; ws?: string }) {
  const me = useMe();
  const workspace = pickWorkspace(me.data?.memberships ?? [], ws);
  const linearWorkspaceId = workspace?.linearWorkspaceId ?? "";
  const review = useQuery({
    ...getTestReviewOptions({ path: { id: reviewId }, query: { linearWorkspaceId } }),
    enabled: Boolean(workspace),
    refetchInterval: (q) => (q.state.data?.status === "running" ? RUNNING_POLL_MS : false),
  });
  const crumb = (
    <Link to="/retro" search={ws ? { ws } : {}} className="hover:text-body">
      retro
    </Link>
  );
  const title = <PreviewTitle features={["test-review"]}>Test review</PreviewTitle>;

  if (!workspace) {
    return (
      <>
        <PageHeader crumb={crumb} title={title} />
        <Alert tone="info">You are a member of no workspace where Factoree is installed.</Alert>
      </>
    );
  }
  if (review.isPending) {
    return (
      <>
        <Loading label="Loading the test review" className="mb-6">
          <Skeleton className="h-2.5 w-28" />
          <Skeleton className="mt-3 h-5 w-48" />
        </Loading>
        <Stack>
          <SkeletonCard fields={4} />
          <SkeletonCard fields={2} />
        </Stack>
      </>
    );
  }
  if (review.isError) {
    return (
      <>
        <PageHeader crumb={crumb} title={title} />
        <ErrorAlert error={review.error} title="The test review did not load" />
      </>
    );
  }
  const data = review.data;
  return (
    <>
      <PageHeader
        crumb={
          <>
            {crumb} / test review {data.id.slice(0, 8)}
          </>
        }
        title={<PreviewTitle features={["test-review"]}>{data.repositoryFullName}</PreviewTitle>}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={retroTone(data.status)}>{data.status}</Badge>
            <span>
              {data.productName} · {formatCost(data.costUsd)}
            </span>
          </span>
        }
      />
      {data.reason ? (
        <Alert tone={data.status === "failed" ? "danger" : "warning"} title={data.status === "failed" ? "The review failed" : undefined} className="mb-4">
          <span className="whitespace-pre-wrap">{data.reason}</span>
        </Alert>
      ) : null}
      <Stack>
        <Section title="Summary">
          <KeyValue
            items={[
              { label: "Started by", prose: true, value: data.trigger === "retro" ? "a retro" : (data.startedBy ?? "an admin") },
              { label: "Commit", value: data.baseSha?.slice(0, 7) ?? "—" },
              { label: "Started", prose: true, value: formatDate(data.startedAt) },
              {
                label: "Ended",
                prose: true,
                value: data.endedAt ? formatDate(data.endedAt) : data.deadlineAt ? `running, until ${formatDate(data.deadlineAt)} at the latest` : "running",
              },
              { label: "Agent", value: [data.runner, data.model, data.effort].filter(Boolean).join(" · ") || "—" },
              { label: "Cost", value: formatCost(data.costUsd) },
            ]}
          />
        </Section>
        <MeasurementSection review={data} />
        <ProposalsSection review={data} linearWorkspaceId={linearWorkspaceId} canEdit={workspace.admin} />
      </Stack>
    </>
  );
}

function MeasurementSection({ review }: { review: TestReviewDetail }) {
  const measured = review.measurement;
  const longest = measured?.slowest[0]?.durationMs ?? 0;
  return (
    <Section title="Measurement" description="Factoree runs the tests 3 times with no change. Each run starts from the same state, with no test result cache.">
      {measured === null || measured.beforeMs.length === 0 ? (
        <Empty>{review.status === "running" ? "No measured run yet." : "Factoree measured no run."}</Empty>
      ) : (
        <div className="flex min-w-0 flex-col gap-5">
          <KeyValue
            items={[
              { label: "Command", value: measured.command },
              { label: "Report", value: `${measured.report}${measured.commandFromAgent ? " (named by the agent)" : ""}` },
              { label: "Wall time", value: `${measured.beforeMs.map(formatTestTime).join(", ")} (median ${formatTestTime(measured.medianMs)})` },
              { label: "Tests", value: String(measured.tests) },
              {
                label: "Time no test explains",
                prose: true,
                value: (
                  <>
                    <span className="font-mono">{formatTestTime(measured.unexplainedMs)}</span>
                    <span className="t-hint block">
                      The wall time of the last run, less the {formatTestTime(measured.testsMs)} of its tests. Builds, shared setup and containers are here.
                    </span>
                  </>
                ),
              },
              ...(measured.untimed > 0 ? [{ label: "Tests with no time", value: String(measured.untimed) }] : []),
            ]}
          />
          <div className="flex min-w-0 flex-col gap-2">
            <p className="t-label text-mute">Slowest tests</p>
            <ul className="flex min-w-0 flex-col gap-1.5">
              {measured.slowest.map((test) => (
                <li key={test.id} className="grid min-w-0 grid-cols-[4.5rem_1fr] items-baseline gap-3">
                  <span className="text-right font-mono text-xs text-ink tabular-nums">{formatTestTime(test.durationMs)}</span>
                  <span className="flex min-w-0 flex-col gap-1">
                    <span className="min-w-0 font-mono text-xs break-all text-body">{test.id}</span>
                    <span
                      aria-hidden
                      className="h-0.5 rounded-full bg-accent"
                      style={{ width: `${longest > 0 ? Math.max(1, (test.durationMs / longest) * 100) : 0}%` }}
                    />
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </Section>
  );
}

function ProposalsSection({ review, linearWorkspaceId, canEdit }: { review: TestReviewDetail; linearWorkspaceId: string; canEdit: boolean }) {
  return (
    <Section title="Proposals" description="The agent proposes. Factoree runs each proposal and decides from the results.">
      {review.checks.length === 0 ? <Empty>{review.status === "running" ? "No proposal yet." : "This review holds no proposal."}</Empty> : null}
      <ul className="-my-2 divide-y divide-hairline">
        {review.checks.map((check) => (
          <ProposalItem key={check.id} check={check} review={review} linearWorkspaceId={linearWorkspaceId} canEdit={canEdit} />
        ))}
      </ul>
    </Section>
  );
}

function ProposalItem({ check, review, linearWorkspaceId, canEdit }: { check: TestCheck; review: TestReviewDetail; linearWorkspaceId: string; canEdit: boolean }) {
  const status = CHECK_STATUS[check.status];
  const removal = check.kind === "removal";
  const before = review.measurement?.beforeMs ?? [];
  return (
    <li className="flex min-w-0 flex-col gap-3 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={removal ? "warning" : "accent"}>{CHECK_KIND_LABEL[check.kind]}</Badge>
        <Badge tone={status.tone}>{status.label}</Badge>
        {check.changePercent !== null ? <span className="font-mono text-sm text-ink tabular-nums">{signed(check.changePercent)}</span> : null}
      </div>
      <p className="text-[15px] font-semibold break-words text-ink">{check.title}</p>
      {check.dropReason ? (
        <div className="flex min-w-0 flex-col gap-1">
          <p className="t-label text-mute">Why Factoree {check.status === "dropped" ? "dropped it" : "did not finish"}</p>
          <Markdown source={check.dropReason} />
        </div>
      ) : null}
      {check.reason ? (
        <div className="flex min-w-0 flex-col gap-1">
          <p className="t-label text-mute">Reason of the agent</p>
          <Markdown source={check.reason} />
        </div>
      ) : null}
      <dl className="grid grid-cols-1 gap-x-3 gap-y-1 text-xs sm:grid-cols-[auto_1fr]">
        {check.afterMs.length > 0 ? (
          <>
            <dt className="t-label text-mute">Before</dt>
            <dd className="font-mono text-body tabular-nums">{before.map(formatTestTime).join(", ")}</dd>
            <dt className="t-label text-mute">After</dt>
            <dd className="font-mono text-body tabular-nums">{check.afterMs.map(formatTestTime).join(", ")}</dd>
            <dt className="t-label text-mute">Tests</dt>
            <dd className="font-mono text-body tabular-nums">
              {review.measurement?.tests ?? "—"} before, {check.testsAfter ?? "—"} after
            </dd>
          </>
        ) : null}
        {check.faults ? (
          <>
            <dt className="t-label text-mute">Fault check</dt>
            <dd className="min-w-0 break-words text-body">{check.faults.line}</dd>
          </>
        ) : null}
        {check.noProductCode ? (
          <>
            <dt className="t-label text-mute">Fault check</dt>
            <dd className="text-body">Not needed: these tests run no line of the product code.</dd>
          </>
        ) : null}
        {check.status === "stands" && removal && !check.noProductCode && !check.coverageNotCompared ? (
          <>
            <dt className="t-label text-mute">Line coverage</dt>
            <dd className="text-body">Unchanged</dd>
          </>
        ) : null}
        {check.coverageNotCompared ? (
          <>
            <dt className="t-label text-mute">Line coverage</dt>
            <dd className="min-w-0 break-words text-body">{check.coverageNotCompared}</dd>
          </>
        ) : null}
      </dl>
      {check.removedTests.length > 0 ? (
        <details className="min-w-0">
          <summary className="cursor-pointer text-xs text-body">{count(check.removedTests.length, "removed test")}</summary>
          <ul className="mt-2 flex min-w-0 flex-col gap-1 font-mono text-xs break-all text-body">
            {check.removedTests.map((id, index) => (
              <li key={`${id}:${index}`}>{id}</li>
            ))}
          </ul>
        </details>
      ) : null}
      {check.faults && check.faults.caught.length > 0 ? (
        <details className="min-w-0">
          <summary className="cursor-pointer text-xs text-body">{count(check.faults.caught.length, "caught fault")}</summary>
          <ul className="mt-2 flex min-w-0 flex-col gap-2 text-xs">
            {check.faults.caught.map((fault, index) => (
              <li key={index} className="flex min-w-0 flex-col gap-0.5">
                <span className="font-mono break-all text-mute">
                  {fault.file}:{fault.line} · {fault.kind}
                </span>
                <code className="break-all whitespace-pre-wrap text-body">
                  {fault.before} → {fault.after === "" ? "(removed)" : fault.after}
                </code>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {check.patch ? (
        <details className="min-w-0">
          <summary className="cursor-pointer text-xs text-body">Patch</summary>
          <pre className="mt-2 max-h-96 overflow-auto rounded-control border border-hairline p-3 font-mono text-xs text-body">{check.patch}</pre>
        </details>
      ) : null}
      {check.status === "stands" && removal && !check.noProductCode ? (
        <p className="t-hint">A fault check lowers the risk of a removal. It does not end it.</p>
      ) : null}
      {check.finding ? <Decision finding={check.finding} reviewId={review.id} linearWorkspaceId={linearWorkspaceId} canEdit={canEdit} /> : null}
    </li>
  );
}

function Decision({
  finding,
  reviewId,
  linearWorkspaceId,
  canEdit,
}: {
  finding: NonNullable<TestCheck["finding"]>;
  reviewId: string;
  linearWorkspaceId: string;
  canEdit: boolean;
}) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: getTestReviewQueryKey({ path: { id: reviewId }, query: { linearWorkspaceId } }) });
  const create = useMutation({
    mutationFn: async () => (await createRetroFindingIssue({ path: { id: finding.id }, body: { linearWorkspaceId }, throwOnError: true })).data,
    onSettled: refresh,
  });
  const dismiss = useMutation({
    mutationFn: async () => (await dismissRetroFinding({ path: { id: finding.id }, body: { linearWorkspaceId }, throwOnError: true })).data,
    onSettled: refresh,
  });
  if (finding.status === "created") {
    return (
      <p className="flex flex-wrap items-center gap-2 text-sm text-body">
        Linear issue
        {finding.linearIssueUrl ? (
          <a className="link inline-flex items-center gap-1 font-mono" href={finding.linearIssueUrl} target="_blank" rel="noreferrer">
            {finding.linearIssueIdentifier ?? "open"} <ExternalLink className="h-3.5 w-3.5" aria-hidden />
          </a>
        ) : (
          <span className="font-mono text-ink">{finding.linearIssueIdentifier ?? "—"}</span>
        )}
      </p>
    );
  }
  if (finding.status === "dismissed") {
    return (
      <p className="t-hint">
        Dismissed{finding.decidedBy ? ` by ${finding.decidedBy}` : ""}
        {finding.decidedAt ? `, ${formatDate(finding.decidedAt)}` : ""}.
      </p>
    );
  }
  if (!canEdit) return null;
  return (
    <div className="flex flex-col gap-2">
      <p className="t-hint">Factoree creates the issue with the patch as reference and delegates it to Factoree, so a run makes the change.</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" mutation={create} disabled={dismiss.isPending} onClick={() => create.mutate()}>
          Create issue
        </Button>
        <Button size="sm" variant="ghost" mutation={dismiss} disabled={create.isPending} onClick={() => dismiss.mutate()}>
          Dismiss
        </Button>
      </div>
      <ErrorAlert error={create.error} title="The issue was not created" />
      <ErrorAlert error={dismiss.error} />
    </div>
  );
}
