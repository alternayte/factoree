import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { getSelfRetroOptions, getSelfRetroQueryKey, getSelfRetroSettingsOptions } from "@/api/@tanstack/react-query.gen";
import { createSelfFindingIssue, dismissSelfFinding } from "@/api/sdk.gen";
import type { GetSelfRetroResponse } from "@/api/types.gen";
import { Button } from "@/components/button";
import { Field, Textarea } from "@/components/form";
import { Alert, Badge, Empty, ErrorAlert, KeyValue, Loading, PageHeader, Section, Skeleton, SkeletonCard, Stack } from "@/components/layout";
import { Markdown } from "@/components/markdown";
import { PreviewTitle } from "@/components/preview-badge";
import { decimal, percent, retroTone } from "@/features/retro/retro-format";
import { formatCost, formatDuration } from "@/features/runs/run-format";
import { formatDate } from "@/lib/utils";
import { ReportDialog } from "./report-dialog";

type Detail = GetSelfRetroResponse;
type Finding = Detail["findings"][number];
type Metrics = NonNullable<Detail["metrics"]>["overall"];

const RUNNING_POLL_MS = 5_000;
const FEATURES = ["self-retro"];

const STATUS_LABEL: Record<Finding["status"], string> = {
  proposed: "proposed",
  already_proposed: "already proposed",
  creating: "creating issue",
  created: "issue created",
  reported: "report opened",
  dismissed: "dismissed",
};

const KIND_TONE = { defect: "danger", behaviour: "accent", diet: "warning" } as const;

const PREDICTION_LABEL = { held: "held", not_held: "not held", too_few_runs: "too few runs" } as const;

const predictionText = (prediction: Finding["prediction"]): string => {
  const unit = prediction.metric.endsWith("_rate") ? " percentage points" : prediction.metric === "cost_per_run" ? " USD" : "";
  return `${prediction.metric.replace(/_/g, " ")} ${prediction.direction === "up" ? "rises" : "falls"} by ${prediction.amount}${unit}`;
};

/** docs/specs/self-retro.md. One self retro: its numbers per release and prompt version, its events and its findings. */
export function SelfRetroDetailPage({ selfRetroId }: { selfRetroId: string }) {
  const retro = useQuery({
    ...getSelfRetroOptions({ path: { id: selfRetroId } }),
    refetchInterval: (q) => (q.state.data?.status === "running" ? RUNNING_POLL_MS : false),
  });
  const view = useQuery(getSelfRetroSettingsOptions());
  const crumb = (
    <Link to="/settings/self-retro" className="hover:text-body">
      self retro
    </Link>
  );
  if (retro.isPending) {
    return (
      <>
        <Loading label="Loading the self retro" className="mb-6">
          <Skeleton className="h-2.5 w-28" />
          <Skeleton className="mt-3 h-5 w-48" />
        </Loading>
        <Stack>
          <SkeletonCard fields={4} />
        </Stack>
      </>
    );
  }
  if (retro.isError) {
    return (
      <>
        <PageHeader crumb={crumb} title={<PreviewTitle features={FEATURES}>Self retro</PreviewTitle>} />
        <ErrorAlert error={retro.error} title="The self retro did not load" />
      </>
    );
  }
  const data = retro.data;
  const factoreeProduct = view.data?.factoreeProduct ?? null;
  const reportsAllowed = view.data?.settings.upstreamReports ?? false;
  return (
    <>
      <PageHeader
        crumb={
          <>
            {crumb} / {data.id.slice(0, 8)}
          </>
        }
        title={`Self retro of ${formatDate(data.startedAt)}`}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={retroTone(data.status)}>{data.status}</Badge>
            <span>
              {data.runCount} runs read · {data.findingCount} {data.findingCount === 1 ? "finding" : "findings"} · {formatCost(data.costUsd)}
            </span>
          </span>
        }
      />
      {data.failureMessage ? (
        <Alert tone="danger" title="The self retro failed" className="mb-4">
          {data.failureMessage}
        </Alert>
      ) : null}
      <Stack>
        <Section title="Summary">
          <KeyValue
            items={[
              { label: "Trigger", value: data.trigger },
              { label: "Runs ended", prose: true, value: `${data.windowStart ? formatDate(data.windowStart) : "7 days before the end"} to ${formatDate(data.windowEnd)}` },
              { label: "Workspaces", value: String(data.tenantCount) },
              { label: "Build", prose: true, value: `${data.factoreeVersion} (${data.factoreeCommit.slice(0, 12)})${data.modifiedBuild ? ", modified build" : ""}` },
              { label: "Agent", prose: true, value: data.runner ? `${data.runner}${data.model ? ` · ${data.model}` : ""}` : "—" },
              { label: "Duration", value: data.durationMs === null ? "—" : formatDuration(data.durationMs) },
              { label: "Cost", value: formatCost(data.costUsd) },
              { label: "Prompt version", value: data.promptVersion },
            ]}
          />
        </Section>
        {data.metrics ? <MetricsSection metrics={data.metrics} /> : null}
        <Section title="Findings" description="Each finding cites runs and lines that Factoree checked, and predicts a number it moves.">
          {data.findings.length === 0 ? <Empty>No finding.</Empty> : null}
          <ul className="-my-4 divide-y divide-hairline">
            {data.findings.map((finding) => (
              <FindingItem key={finding.id} finding={finding} selfRetroId={data.id} factoreeProduct={factoreeProduct} reportsAllowed={reportsAllowed} />
            ))}
          </ul>
        </Section>
        {data.events.length > 0 ? (
          <Section title="Events">
            <ul className="flex flex-col gap-2 text-sm">
              {data.events.map((event, index) => (
                <li key={index} className="flex flex-col gap-0.5">
                  <span className="t-hint">
                    {event.kind.replace(/_/g, " ")}
                    {event.at ? ` · ${formatDate(event.at)}` : ""}
                  </span>
                  <span className="break-words text-body">{event.message}</span>
                </li>
              ))}
            </ul>
          </Section>
        ) : null}
      </Stack>
    </>
  );
}

function MetricsRow({ label, metrics }: { label: string; metrics: Metrics }) {
  return (
    <tr className="border-t border-hairline">
      <td className="py-1.5 pr-3 font-mono break-all text-ink">{label}</td>
      <td className="px-2 text-right tabular-nums">{metrics.runs}</td>
      <td className="px-2 text-right tabular-nums">{decimal(metrics.humanTouchesPerRun)}</td>
      <td className="px-2 text-right tabular-nums">{percent(metrics.firstPassRate)}</td>
      <td className="px-2 text-right tabular-nums">{decimal(metrics.repairsPerRun)}</td>
      <td className="px-2 text-right tabular-nums">{decimal(metrics.hungSessionsPerRun)}</td>
      <td className="pl-2 text-right tabular-nums">{formatCost(metrics.costPerRun)}</td>
    </tr>
  );
}

/** Human touches per run is the headline: fewer human corrections is the goal. */
function MetricsSection({ metrics }: { metrics: NonNullable<Detail["metrics"]> }) {
  const head = (
    <tr className="text-left">
      <th className="t-label py-1.5 pr-3 font-normal text-mute" />
      <th className="t-label px-2 text-right font-normal text-mute">Runs</th>
      <th className="t-label px-2 text-right font-normal text-mute">Human touches / run</th>
      <th className="t-label px-2 text-right font-normal text-mute">First pass</th>
      <th className="t-label px-2 text-right font-normal text-mute">Repairs / run</th>
      <th className="t-label px-2 text-right font-normal text-mute">Hung / run</th>
      <th className="t-label pl-2 text-right font-normal text-mute">Cost / run</th>
    </tr>
  );
  return (
    <Section title="Numbers" description="Over the runs this self retro read: overall, per release and per prompt version.">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[36rem] text-xs text-body">
          <thead>{head}</thead>
          <tbody>
            <MetricsRow label="all runs" metrics={metrics.overall} />
            {metrics.byRelease.map((entry) => (
              <MetricsRow key={entry.release ?? "unknown"} label={entry.release ?? "unknown release"} metrics={entry} />
            ))}
            {metrics.byPromptVersion.map((entry) => (
              <MetricsRow key={entry.promptVersion} label={entry.promptVersion} metrics={entry} />
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

function FindingItem({
  finding,
  selfRetroId,
  factoreeProduct,
  reportsAllowed,
}: {
  finding: Finding;
  selfRetroId: string;
  factoreeProduct: { id: string; name: string } | null;
  reportsAllowed: boolean;
}) {
  const qc = useQueryClient();
  const key = getSelfRetroQueryKey({ path: { id: selfRetroId } });
  const replace = (next: Finding) =>
    qc.setQueryData<Detail>(key, (old) => (old ? { ...old, findings: old.findings.map((entry) => (entry.id === next.id ? next : entry)) } : old));
  const create = useMutation({
    mutationFn: async () => (await createSelfFindingIssue({ path: { id: finding.id }, throwOnError: true })).data,
    onSuccess: replace,
    onError: () => void qc.invalidateQueries({ queryKey: key }),
  });
  const [dismissing, setDismissing] = useState(false);
  const [reason, setReason] = useState("");
  const dismiss = useMutation({
    mutationFn: async () => (await dismissSelfFinding({ path: { id: finding.id }, body: { reason: reason.trim() }, throwOnError: true })).data,
    onSuccess: (next) => {
      replace(next);
      setDismissing(false);
    },
  });
  const [reporting, setReporting] = useState(false);
  const open = finding.status === "proposed" || finding.status === "reported";

  return (
    <li className="flex min-w-0 flex-col gap-3 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={KIND_TONE[finding.kind]}>{finding.kind}</Badge>
        <Badge tone={finding.status === "created" ? "success" : "neutral"}>{STATUS_LABEL[finding.status]}</Badge>
        {finding.protectedCore ? <Badge tone="warning">protected core</Badge> : null}
        {finding.revertOfId ? <Badge tone="danger">revert</Badge> : null}
        {finding.notSeenSince ? <Badge tone="success">Not seen since {finding.notSeenSince}</Badge> : null}
        <span className="t-hint font-mono">{finding.failureClass}</span>
      </div>
      <p className="text-[15px] font-semibold break-words text-ink">{finding.title}</p>
      <div className="flex flex-col gap-1">
        <span className="t-label text-mute">Cause</span>
        <Markdown source={finding.cause} />
      </div>
      <div className="flex flex-col gap-1">
        <span className="t-label text-mute">Change</span>
        <Markdown source={finding.change} />
      </div>
      <dl className="grid grid-cols-1 gap-x-3 gap-y-1 text-xs sm:grid-cols-[auto_1fr]">
        <dt className="t-label text-mute">Prediction</dt>
        <dd className="min-w-0 break-words text-body">
          {predictionText(finding.prediction)}
          {finding.prediction.regressions ? `. It may cause: ${finding.prediction.regressions}` : ""}
          {finding.predictionState ? (
            <span className="ml-2">
              <Badge tone={finding.predictionState === "held" ? "success" : finding.predictionState === "not_held" ? "danger" : "neutral"}>
                {PREDICTION_LABEL[finding.predictionState]} on {finding.predictionRelease}
              </Badge>
            </span>
          ) : finding.predictionRelease ? (
            <span className="t-hint ml-2">checked after {finding.predictionRelease} served 20 runs or 14 days</span>
          ) : null}
        </dd>
        <dt className="t-label text-mute">Cited lines</dt>
        <dd className="flex min-w-0 flex-col gap-0.5">
          {finding.citedLines.map((line) => (
            <span key={`${line.path}:${line.line}`} className="font-mono break-all text-body">
              {line.path}:{line.line} <span className="text-mute">{line.text.trim().slice(0, 160)}</span>
            </span>
          ))}
        </dd>
        <dt className="t-label text-mute">Counts</dt>
        <dd className="font-mono text-body">
          {finding.counts.runs} runs · {finding.counts.workItems} work items · {finding.counts.repairs} repairs · {finding.counts.humanTouches} human touches
        </dd>
        <dt className="t-label text-mute">Runs</dt>
        <dd className="flex min-w-0 flex-wrap gap-x-2 gap-y-1 font-mono text-body">
          {finding.runIds.map((runId) => (
            <span key={runId}>{runId.slice(0, 8)}</span>
          ))}
        </dd>
        <dt className="t-label text-mute">Fingerprint</dt>
        <dd className="font-mono text-body">{finding.fingerprint}</dd>
      </dl>

      {finding.status === "created" ? (
        <p className="flex flex-wrap items-center gap-2 text-sm text-body">
          Linear issue
          {finding.linearIssueUrl ? (
            <a className="link inline-flex items-center gap-1 font-mono" href={finding.linearIssueUrl} target="_blank" rel="noreferrer">
              {finding.linearIssueIdentifier ?? "open"} <ExternalLink className="h-3.5 w-3.5" aria-hidden />
            </a>
          ) : null}
          {finding.delegated ? null : <span className="t-hint">Not delegated: a human changes the protected core.</span>}
        </p>
      ) : null}
      {finding.status === "reported" ? (
        <p className="t-hint">
          Report opened{finding.reportedBy ? ` by ${finding.reportedBy}` : ""}
          {finding.reportedAt ? `, ${formatDate(finding.reportedAt)}` : ""}. Factoree cannot know whether the form was submitted.
        </p>
      ) : null}
      {finding.status === "dismissed" ? (
        <p className="t-hint">
          Dismissed{finding.decidedBy ? ` by ${finding.decidedBy}` : ""}
          {finding.dismissReason ? `: ${finding.dismissReason}` : ""}
        </p>
      ) : null}
      {finding.status === "already_proposed" ? <p className="t-hint">An open self finding has the same fingerprint. Decide that one.</p> : null}

      {open ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {factoreeProduct ? (
              <Button size="sm" mutation={create} disabled={dismiss.isPending} onClick={() => create.mutate()}>
                {finding.protectedCore ? "Create issue, not delegated" : "Create issue"}
              </Button>
            ) : null}
            {reportsAllowed ? (
              <Button size="sm" variant={factoreeProduct ? "secondary" : "primary"} onClick={() => setReporting(true)}>
                Report to Factoree
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" disabled={create.isPending} onClick={() => setDismissing((value) => !value)}>
              Dismiss
            </Button>
          </div>
          {factoreeProduct ? (
            <p className="t-hint">
              "Create issue" creates a Linear issue in the team of {factoreeProduct.name}, labelled self-improvement. A run opens a draft pull request, and a human merges it.
            </p>
          ) : null}
          {dismissing ? (
            <form
              className="flex flex-col gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (reason.trim() !== "") dismiss.mutate();
              }}
            >
              <Field label="Why dismiss it?" hint="The next self retro reads the reason, and does not propose it again.">
                {(props) => <Textarea {...props} rows={2} required value={reason} onChange={(e) => setReason(e.target.value)} />}
              </Field>
              <div>
                <Button size="sm" type="submit" variant="danger" mutation={dismiss} disabled={reason.trim() === ""}>
                  Dismiss with this reason
                </Button>
              </div>
            </form>
          ) : null}
          <ErrorAlert error={create.error} title="The issue was not created" />
          <ErrorAlert error={dismiss.error} />
        </div>
      ) : null}
      {reporting ? <ReportDialog finding={finding} onClose={() => setReporting(false)} onReported={replace} /> : null}
    </li>
  );
}
