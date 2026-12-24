import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { listProductSecretsOptions, readBenchmarkSetupOptions } from "@/api/@tanstack/react-query.gen";
import { checkPastRuns, startBenchmark } from "@/api/sdk.gen";
import type { ReadBenchmarkSetupResponse } from "@/api/types.gen";
import { Button } from "@/components/button";
import { Field, FieldGrid, Input, Select } from "@/components/form";
import { Alert, Badge, Empty, ErrorAlert, Section, SkeletonCard, TableCard } from "@/components/layout";
import { ConfigurationRow, RUNNER_LABEL } from "@/features/products/model-picker";
import { formatCost, formatUsd } from "@/features/runs/run-format";
import { formatDate } from "@/lib/utils";
import { effortOf, estimateOf, modelOf, type Configuration, type PastRun } from "./benchmark-format";

const CHECK_POLL_MS = 3_000;
const MAX_OTHERS = 3;
const MAX_PAST_RUNS = 20;
const TRIALS = [1, 2, 3, 4, 5];

const keyOf = ({ runner, model, effort }: Configuration): string => `${runner}|${model ?? ""}|${effort ?? ""}`;

/** docs/specs/benchmark.md. The start of a benchmark: the past runs, the configurations, the trials and the cost cap. */
export function NewBenchmark({ productId, linearWorkspaceId, canEdit }: { productId: string; linearWorkspaceId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const options = readBenchmarkSetupOptions({ path: { id: productId }, query: { linearWorkspaceId } });
  const setup = useQuery({ ...options, refetchInterval: (query) => (query.state.data?.check === "running" ? CHECK_POLL_MS : false) });
  const check = useMutation({
    mutationFn: async () => (await checkPastRuns({ path: { id: productId }, body: { linearWorkspaceId }, throwOnError: true })).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: options.queryKey }),
  });
  if (setup.isPending) return <SkeletonCard label="Loading the past runs" fields={3} />;
  if (setup.isError) return <ErrorAlert error={setup.error} title="The past runs did not load" />;
  const data = setup.data;
  const checked = data.pastRuns.filter((run) => run.result !== "pending").length;

  return (
    <Section
      title="New benchmark"
      description="A past run qualifies when Factoree can read the same input again: the same ticket, the same context and the same commit."
      actions={
        canEdit ? (
          <Button size="sm" disabled={check.isPending || data.check === "running"} onClick={() => check.mutate()}>
            {data.check === "none" ? "Check the past runs" : "Check again"}
          </Button>
        ) : undefined
      }
    >
      <ErrorAlert error={check.error} className="mb-3" />
      {data.runningId ? (
        <Alert tone="info" className="mb-3">
          <Link to="/benchmarks/$benchmarkId" params={{ benchmarkId: data.runningId }} search={{ ws: linearWorkspaceId }} className="link">
            A benchmark of this product
          </Link>{" "}
          runs now. One runs at a time.
        </Alert>
      ) : null}
      {data.check === "none" ? <Empty>{canEdit ? "Check the past runs of the last 60 days first." : "A workspace admin starts a benchmark."}</Empty> : null}
      {data.check === "running" ? (
        <p className="t-hint mb-3" role="status">
          Factoree reads the input of each past run again: {checked} of {data.pastRuns.length}.
        </p>
      ) : null}
      {data.check === "done" && data.checkedAt ? <p className="t-hint mb-3">Checked {formatDate(data.checkedAt)}.</p> : null}
      {data.check !== "none" && data.pastRuns.length === 0 ? <Empty>No run of the last 60 days passed its checks.</Empty> : null}
      {data.pastRuns.length > 0 ? (
        data.check === "done" ? (
          <StartForm key={data.checkedAt} setup={data} productId={productId} linearWorkspaceId={linearWorkspaceId} canEdit={canEdit} />
        ) : (
          <PastRuns runs={data.pastRuns} chosen={new Set()} onToggle={null} />
        )
      ) : null}
    </Section>
  );
}

function StartForm({ setup, productId, linearWorkspaceId, canEdit }: { setup: ReadBenchmarkSetupResponse; productId: string; linearWorkspaceId: string; canEdit: boolean }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  // The same query as the product page, so a model without its key shows here too.
  const secrets = useQuery(listProductSecretsOptions({ path: { id: productId }, query: { linearWorkspaceId } }));
  const secretNames = secrets.data ? new Set(secrets.data.map((secret) => secret.name)) : null;
  const [chosen, setChosen] = useState(() => new Set(setup.proposed));
  const [others, setOthers] = useState<Configuration[]>([]);
  const [trials, setTrials] = useState(3);
  const [cap, setCap] = useState("");
  const start = useMutation({
    mutationFn: async () =>
      (
        await startBenchmark({
          path: { id: productId },
          body: { linearWorkspaceId, configurations: others, trialsPerPair: trials, costCapUsd: Number(cap), runIds: runs.map((run) => run.runId) },
          throwOnError: true,
        })
      ).data,
    onSuccess: ({ id }) => {
      void qc.invalidateQueries({ predicate: (query) => ["listBenchmarks", "readBenchmarkSetup"].includes((query.queryKey[0] as { _id?: string } | undefined)?._id ?? "") });
      void navigate({ to: "/benchmarks/$benchmarkId", params: { benchmarkId: id }, search: { ws: linearWorkspaceId } });
    },
  });

  const runs = setup.pastRuns.filter((run) => chosen.has(run.runId) && run.result === "qualifies");
  const configurations = [setup.current, ...others];
  const estimate = estimateOf(
    runs.map((run) => run.costUsd),
    configurations.length,
    trials,
  );
  const total = runs.length * configurations.length * trials;
  const noRoom = setup.noRoomFor.filter((name) => runs.some((run) => run.repositoryFullName === name));
  const duplicate = new Set(configurations.map(keyOf)).size !== configurations.length;
  const capUsd = Number(cap);
  const problem =
    runs.length === 0
      ? "Choose at least one past run."
      : runs.length > MAX_PAST_RUNS
        ? `Choose at most ${MAX_PAST_RUNS} past runs.`
        : others.length === 0
          ? "Add at least one configuration to compare."
          : duplicate
            ? "Two configurations are the same."
            : !(capUsd > 0)
              ? "Set a cost cap."
              : null;
  const toggle = (runId: string) =>
    setChosen((current) => {
      const next = new Set(current);
      if (!next.delete(runId)) next.add(runId);
      return next;
    });

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <PastRuns runs={setup.pastRuns} chosen={chosen} onToggle={canEdit ? toggle : null} />
      {setup.keepTranscripts ? null : <p className="t-hint">“Keep transcripts” is off for this product, so the trials keep no transcript.</p>}
      {canEdit ? (
        <>
          <div>
            <p className="t-label mb-1">Configurations</p>
            <ul className="divide-y divide-hairline">
              <li className="py-2.5">
                <span className="text-sm font-medium text-ink">Current implementer</span>
                <p className="text-sm text-body">
                  {RUNNER_LABEL[setup.current.runner]} · <span className="font-mono text-ink">{modelOf(setup.current)}</span> · effort <span className="font-mono text-ink">{effortOf(setup.current)}</span>
                </p>
              </li>
              {others.map((configuration, index) => (
                <li key={index} className="flex flex-wrap items-center gap-2 py-2.5">
                  <div className="min-w-0 flex-1">
                    <ConfigurationRow
                      title={`Configuration ${index + 2}`}
                      value={configuration}
                      onChange={(next) => setOthers((all) => all.map((entry, at) => (at === index ? next : entry)))}
                      secretNames={secretNames}
                      onAddKey={() => void navigate({ to: "/products/$productId", params: { productId }, search: { ws: linearWorkspaceId } })}
                    />
                  </div>
                  <Button size="sm" aria-label={`Remove configuration ${index + 2}`} onClick={() => setOthers((all) => all.filter((_, at) => at !== index))}>
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
            {others.length < MAX_OTHERS ? (
              <Button size="sm" className="mt-2" onClick={() => setOthers((all) => [...all, { runner: setup.current.runner, model: null, effort: null }])}>
                Add a configuration
              </Button>
            ) : null}
          </div>
          <FieldGrid>
            <Field label="Trials per pair" hint="The same model can pass once and fail the next time.">
              {(props) => (
                <Select {...props} value={trials} onChange={(event) => setTrials(Number(event.target.value))}>
                  {TRIALS.map((count) => (
                    <option key={count} value={count}>
                      {count}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Cost cap in USD" hint="At the cap no trial starts, and the open cells read “not run”.">
              {(props) => <Input {...props} type="number" min={0} step="any" inputMode="decimal" value={cap} onChange={(event) => setCap(event.target.value)} />}
            </Field>
          </FieldGrid>
          <dl className="flex flex-wrap gap-x-8 gap-y-3">
            <div>
              <dt className="t-label text-mute">Trials</dt>
              <dd className="t-value mt-0.5">{total}</dd>
            </div>
            <div>
              <dt className="t-label text-mute">Estimated cost</dt>
              <dd className="t-value mt-0.5">{runs.length === 0 ? "—" : estimate === null ? "Not known" : formatUsd(estimate)}</dd>
            </div>
          </dl>
          <p className="t-hint">
            {estimate === null && runs.length > 0
              ? "None of these runs recorded its cost, so Factoree cannot estimate it."
              : "The estimate is what the implementer and the reviewer of these runs cost. Another model can cost more or less."}{" "}
            The cost counts toward the monthly budget of the product.
          </p>
          {noRoom.length > 0 ? (
            <Alert tone="warning">No sandbox provider has room for a trial of {noRoom.join(", ")} beside a full run, so such a benchmark never starts. A trial and a run hold 3 sandboxes each. Raise the limit of a provider in Install settings.</Alert>
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary" disabled={problem !== null || noRoom.length > 0 || setup.runningId !== null || start.isPending} onClick={() => start.mutate()}>
              {start.isPending ? "Starting…" : "Start benchmark"}
            </Button>
            {problem ? <span className="t-hint">{problem}</span> : null}
          </div>
          <ErrorAlert error={start.error} />
        </>
      ) : (
        <p className="t-hint">A workspace admin starts a benchmark.</p>
      )}
    </div>
  );
}

const RESULT = {
  pending: { label: "Checking", tone: "accent" },
  qualifies: { label: "Qualifies", tone: "success" },
  refused: { label: "Refused", tone: "neutral" },
} as const;

/** The past runs with their check. A run that qualifies takes a tick when `onToggle` is set. */
function PastRuns({ runs, chosen, onToggle }: { runs: PastRun[]; chosen: Set<string>; onToggle: ((runId: string) => void) | null }) {
  return (
    <TableCard className="max-h-[32rem] overflow-y-auto">
      <table className="table">
        <thead>
          <tr>
            <th scope="col">
              <span className="sr-only">Use</span>
            </th>
            <th scope="col">Past run</th>
            <th scope="col">Check</th>
            <th scope="col" className="text-right">
              Repairs
            </th>
            <th scope="col" className="text-right">
              Cost
            </th>
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => {
            const result = RESULT[run.result];
            const title = run.title ?? "Untitled work item";
            return (
              <tr key={run.runId}>
                <td>
                  <input type="checkbox" className="size-4 accent-current" aria-label={`Use ${title}`} checked={run.result === "qualifies" && chosen.has(run.runId)} disabled={run.result !== "qualifies" || onToggle === null} onChange={() => onToggle?.(run.runId)} />
                </td>
                <td className="max-w-md min-w-56">
                  <Link to="/runs/$runId" params={{ runId: run.runId }} className="link break-words">
                    {title}
                  </Link>
                  <span className="t-hint block break-words">
                    {run.repositoryFullName ? `${run.repositoryFullName} · ` : ""}
                    {formatDate(run.createdAt)}
                    {run.messagesRecorded ? "" : " · messages not recorded"}
                  </span>
                </td>
                <td className="max-w-sm">
                  <Badge tone={result.tone}>{result.label}</Badge>
                  {run.reason ? <span className="t-hint mt-1 block break-words">{run.reason}</span> : null}
                </td>
                <td className="t-value text-right">{run.repairs}</td>
                <td className="t-value text-right">{formatCost(run.costUsd)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </TableCard>
  );
}
