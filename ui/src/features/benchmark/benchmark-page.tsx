import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { readBenchmarkOptions, readBenchmarkTrialOptions } from "@/api/@tanstack/react-query.gen";
import { stopBenchmark } from "@/api/sdk.gen";
import { Button } from "@/components/button";
import { Confirm } from "@/components/confirm";
import { Alert, Badge, ErrorAlert, KeyValue, PageHeader, Section, SkeletonCard, SkeletonRows, Stack, TableCard } from "@/components/layout";
import { PreviewTitle } from "@/components/preview-badge";
import { RUNNER_LABEL } from "@/features/products/model-picker";
import { formatCost, formatDuration, formatUsd } from "@/features/runs/run-format";
import { RunTranscripts } from "@/features/runs/run-page";
import { useMe } from "@/lib/session";
import { cn, formatDate } from "@/lib/utils";
import { pickWorkspace } from "@/lib/workspace";
import { BENCHMARK_STATUS, effortOf, meanOf, modelOf, TRIAL_STATUS, type BenchmarkDetail, type Trial } from "./benchmark-format";

const POLL_MS = 10_000;
/** A stop ends the benchmark in seconds. */
const STOP_POLL_MS = 2_000;
type Cell = { pastRunId: string; configuration: number };

/** docs/specs/benchmark.md. One benchmark: the matrix of past runs and configurations, and the trials of one cell. */
export function BenchmarkPage({ benchmarkId, ws }: { benchmarkId: string; ws?: string }) {
  const me = useMe();
  const qc = useQueryClient();
  const workspace = pickWorkspace(me.data?.memberships ?? [], ws);
  const linearWorkspaceId = workspace?.linearWorkspaceId ?? "";
  const [cell, setCell] = useState<Cell | null>(null);
  const [stopping, setStopping] = useState(false);
  const options = readBenchmarkOptions({ path: { id: benchmarkId }, query: { linearWorkspaceId } });
  const benchmark = useQuery({ ...options, enabled: Boolean(workspace), refetchInterval: ({ state: { data } }) => (data?.status !== "running" ? false : data.stoppedBy !== null ? STOP_POLL_MS : POLL_MS) });
  const stop = useMutation({
    mutationFn: async () => (await stopBenchmark({ path: { id: benchmarkId }, body: { linearWorkspaceId }, throwOnError: true })).data,
    onSuccess: () => {
      setStopping(false);
      void qc.invalidateQueries({ queryKey: options.queryKey });
    },
  });
  const crumb = (
    <Link to="/benchmarks" search={ws ? { ws } : {}} className="hover:text-body">
      benchmarks
    </Link>
  );
  if (!workspace) {
    return (
      <>
        <PageHeader crumb={crumb} title="Benchmark" />
        <Alert tone="info">You are a member of no workspace where Factoree is installed.</Alert>
      </>
    );
  }
  if (benchmark.isPending) {
    return (
      <Stack>
        <SkeletonCard label="Loading the benchmark" fields={4} />
        <SkeletonCard fields={6} />
      </Stack>
    );
  }
  if (benchmark.isError) {
    return (
      <>
        <PageHeader crumb={crumb} title="Benchmark" />
        <ErrorAlert error={benchmark.error} title="The benchmark did not load" />
      </>
    );
  }
  const data = benchmark.data;
  const status = BENCHMARK_STATUS[data.status];
  const { total, open, running, passed, failed, notRun } = data.trials;
  return (
    <>
      <PageHeader
        crumb={
          <>
            {crumb} / {data.id.slice(0, 8)}
          </>
        }
        title={<PreviewTitle features={["benchmark"]}>Benchmark of {data.productName}</PreviewTitle>}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={status.tone}>{status.label}</Badge>
            <span>
              Started {formatDate(data.startedAt)} by {data.startedBy}
              {data.endedAt ? `, ended ${formatDate(data.endedAt)}` : ""}
            </span>
          </span>
        }
        actions={
          data.status === "running" && workspace.admin ? (
            <Button variant="secondary" disabled={data.stoppedBy !== null} onClick={() => setStopping(true)}>
              {data.stoppedBy !== null ? "Stopping…" : "Stop"}
            </Button>
          ) : undefined
        }
      />
      <Confirm open={stopping} title="Stop this benchmark?" confirmLabel="Stop benchmark" mutation={stop} onCancel={() => setStopping(false)} onConfirm={() => stop.mutate()}>
        <p>The running trials end with no result. The finished ones keep their numbers.</p>
      </Confirm>
      <Stack>
        {data.reason ? <Alert tone={data.status === "failed" ? "danger" : "info"}>{data.reason}</Alert> : null}
        <Section title="Summary">
          <KeyValue
            items={[
              { label: "Trials", prose: true, value: `${total}: ${passed} passed, ${failed} failed, ${notRun} not run${running + open > 0 ? `, ${running} running, ${open} waiting` : ""}` },
              { label: "Cost", prose: true, value: `${formatUsd(data.spentUsd)} of the cap of ${formatUsd(data.costCapUsd)}${data.estimatedCostUsd === null ? "" : `, estimated ${formatUsd(data.estimatedCostUsd)}`}` },
              { label: "Judged by", prose: true, value: "The checks that each past run passed, and a fresh reviewer" },
            ]}
          />
        </Section>
        <Section title="Results" description="How many trials passed. The repairs, the cost and the time are the mean of the trials that passed or failed. Open a cell to see its trials.">
          <Matrix benchmark={data} cell={cell} onOpen={setCell} />
        </Section>
        {cell === null ? null : <Trials key={`${cell.pastRunId}:${cell.configuration}`} benchmark={data} cell={cell} linearWorkspaceId={linearWorkspaceId} admin={workspace.admin} />}
      </Stack>
    </>
  );
}

const trialsOf = (benchmark: BenchmarkDetail, cell: Cell): Trial[] => benchmark.results.filter((trial) => trial.pastRunId === cell.pastRunId && trial.configuration === cell.configuration);

function Matrix({ benchmark, cell, onOpen }: { benchmark: BenchmarkDetail; cell: Cell | null; onOpen: (cell: Cell) => void }) {
  return (
    <TableCard>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Past run</th>
            {benchmark.configurations.map((configuration, index) => (
              <th key={index} scope="col" className="min-w-40">
                <span className="block font-mono break-words normal-case">{modelOf(configuration)}</span>
                <span className="block font-normal normal-case">
                  {RUNNER_LABEL[configuration.runner]} · effort {effortOf(configuration)}
                </span>
                {index === 0 ? <span className="block font-normal normal-case">current at the start</span> : null}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {benchmark.rows.map((row) => (
            <tr key={row.id}>
              <td className="max-w-xs min-w-48">
                <Link to="/runs/$runId" params={{ runId: row.runId }} className="link break-words">
                  {row.title ?? "Untitled work item"}
                </Link>
                <span className="t-hint block">
                  {row.repairs} {row.repairs === 1 ? "repair" : "repairs"} in the past run
                  {row.messagesRecorded ? "" : " · messages not recorded"}
                </span>
              </td>
              {benchmark.configurations.map((configuration, index) => {
                const own = { pastRunId: row.id, configuration: index };
                const selected = cell?.pastRunId === row.id && cell.configuration === index;
                return (
                  <td key={index} className="p-1">
                    <button type="button" aria-pressed={selected} onClick={() => onOpen(own)} className={cn("w-full rounded-control border px-2 py-2 text-left hover:border-ink", selected ? "border-ink" : "border-transparent")}>
                      <CellText trials={trialsOf(benchmark, own)} label={`${row.title ?? "Untitled work item"}, ${modelOf(configuration)}`} />
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </TableCard>
  );
}

function CellText({ trials, label }: { trials: Trial[]; label: string }) {
  const judged = trials.filter((trial) => trial.status === "passed" || trial.status === "failed");
  const passed = trials.filter((trial) => trial.status === "passed").length;
  const notRun = trials.filter((trial) => trial.status === "not_run").length;
  const left = trials.length - judged.length - notRun;
  const repairs = meanOf(judged.map((trial) => trial.repairs));
  const head = judged.length > 0 ? `${passed} of ${judged.length}` : left > 0 ? "Waiting" : "Not run";
  return (
    <>
      <span className="sr-only">{label}: </span>
      <span className="t-value block text-base">{head}</span>
      {judged.length > 0 ? (
        <span className="t-hint block">
          {repairs === null ? "—" : Number(repairs.toFixed(1))} {repairs === 1 ? "repair" : "repairs"} · {formatCost(meanOf(judged.map((trial) => trial.costUsd)))} · {formatDuration(meanOf(judged.map((trial) => trial.durationMs)))}
        </span>
      ) : null}
      {judged.length > 0 && notRun > 0 ? <span className="t-hint block">{notRun} not run</span> : null}
      {left > 0 ? <span className="t-hint block">{left} to go</span> : null}
    </>
  );
}

function Trials({ benchmark, cell, linearWorkspaceId, admin }: { benchmark: BenchmarkDetail; cell: Cell; linearWorkspaceId: string; admin: boolean }) {
  const row = benchmark.rows.find((entry) => entry.id === cell.pastRunId);
  const configuration = benchmark.configurations[cell.configuration];
  if (!row || !configuration) return null;
  return (
    <Section title={`Trials of ${modelOf(configuration)}`} description={row.title ?? "Untitled work item"}>
      <ul className="-my-2 divide-y divide-hairline">
        {trialsOf(benchmark, cell).map((trial) => (
          <TrialRow key={trial.id} trial={trial} productId={benchmark.productId} linearWorkspaceId={linearWorkspaceId} admin={admin} />
        ))}
      </ul>
    </Section>
  );
}

function TrialRow({ trial, productId, linearWorkspaceId, admin }: { trial: Trial; productId: string; linearWorkspaceId: string; admin: boolean }) {
  const [open, setOpen] = useState(false);
  const status = TRIAL_STATUS[trial.status];
  return (
    <li className="min-w-0 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-sm font-medium text-ink">Trial {trial.number}</span>
        <Badge tone={status.tone}>{status.label}</Badge>
        {trial.runId ? (
          <span className="t-hint">
            {trial.repairs ?? 0} {trial.repairs === 1 ? "repair" : "repairs"} · {formatCost(trial.costUsd)} · {formatDuration(trial.durationMs)}
            {trial.starts > 1 ? ` · started ${trial.starts} times` : ""}
          </span>
        ) : null}
        {trial.runId ? (
          <Button size="sm" className="ml-auto" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide" : "Show"}
          </Button>
        ) : null}
      </div>
      {trial.reason ? <p className="mt-1 max-w-[75ch] text-sm break-words whitespace-pre-wrap text-body">{trial.reason}</p> : null}
      {open && trial.runId ? <TrialDetail trial={trial} runId={trial.runId} productId={productId} linearWorkspaceId={linearWorkspaceId} admin={admin} /> : null}
    </li>
  );
}

function TrialDetail({ trial, runId, productId, linearWorkspaceId, admin }: { trial: Trial; runId: string; productId: string; linearWorkspaceId: string; admin: boolean }) {
  const live = trial.status === "running";
  const detail = useQuery({ ...readBenchmarkTrialOptions({ path: { id: trial.id }, query: { linearWorkspaceId } }), refetchInterval: live ? POLL_MS : false });
  if (detail.isPending) return <SkeletonRows rows={3} label="Loading the trial" />;
  if (detail.isError) return <ErrorAlert error={detail.error} title="The trial did not load" className="mt-3" />;
  const { patch, failedChecks } = detail.data;
  return (
    <div className="mt-3 flex min-w-0 flex-col gap-4">
      <div>
        <p className="t-label mb-1.5">Failed checks</p>
        {failedChecks.length === 0 ? <p className="t-hint">{live ? "No check failed yet." : "No check failed in the last attempt."}</p> : null}
        <ul className="flex flex-col gap-1.5">
          {failedChecks.map((check, index) => (
            <li key={index} className="text-sm text-body">
              <span className="font-mono text-ink">{check.name}</span>
              <span className="t-hint line-clamp-4 break-words">{check.detail}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="min-w-0">
        <p className="t-label mb-1.5">Patch</p>
        {patch ? (
          <pre className="max-h-96 overflow-auto rounded-control border border-hairline bg-canvas p-3 font-mono text-xs text-body">{patch}</pre>
        ) : (
          <p className="t-hint">{live ? "No patch yet." : "No patch. The trial wrote none, or the retro data retention deleted it."}</p>
        )}
      </div>
      <div className="min-w-0">
        <p className="t-label mb-1.5">Transcripts</p>
        <RunTranscripts runId={runId} productId={productId} workspaceId={linearWorkspaceId} admin={admin} terminal={!live} />
      </div>
    </div>
  );
}
