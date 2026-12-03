import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { getSelfRetroSettingsOptions, getSelfRetroSettingsQueryKey } from "@/api/@tanstack/react-query.gen";
import { listSelfRetros, putSelfRetroSettings, retrySelfRetroSchedule, runSelfRetroNow } from "@/api/sdk.gen";
import type { GetSelfRetroSettingsResponse } from "@/api/types.gen";
import { Button } from "@/components/button";
import { Field, Input, SavedNote, Select, Switch } from "@/components/form";
import { Alert, Badge, Empty, ErrorAlert, KeyValue, PageHeader, Section, SkeletonCard, SkeletonRows, Stack } from "@/components/layout";
import { PreviewTitle } from "@/components/preview-badge";
import { RetroAgentRow, type RetroAgent } from "@/features/products/model-picker";
import { browserTimeZone, HOURS, hourLabel, isTimeZone, retroTone, timeZones, WEEKDAYS } from "@/features/retro/retro-format";
import { formatCost } from "@/features/runs/run-format";
import { ApiError } from "@/lib/api";
import { useMe } from "@/lib/session";
import { cn, formatDate } from "@/lib/utils";

type View = GetSelfRetroSettingsResponse;
type Schedule = View["settings"]["schedule"];

const RUNNING_POLL_MS = 5_000;
const FEATURES = ["self-retro"];

type SettingsForm = {
  schedule: Schedule;
  weekday: number;
  hour: number;
  timeZone: string;
  agent: RetroAgent;
  costCapUsd: string;
  credentialName: string;
  /** Empty keeps the stored credential. */
  credential: string;
  modelHost: string;
  upstreamReports: boolean;
};

function formOf(view: View): SettingsForm {
  const s = view.settings;
  return {
    schedule: s.schedule,
    weekday: s.weekday,
    hour: s.hour,
    timeZone: view.saved ? s.timeZone : browserTimeZone(),
    agent: { runner: s.runner, model: s.model, effort: s.effort },
    costCapUsd: String(s.costCapUsd),
    credentialName: s.credentialName ?? "ANTHROPIC_API_KEY",
    credential: "",
    modelHost: s.modelHost ?? "",
    upstreamReports: s.upstreamReports,
  };
}

/** docs/specs/self-retro.md. The self retro of the install: its settings, its status and numbers, and its retros. */
export function SelfRetroPage() {
  const me = useMe();
  const admin = me.data?.operatorAdmin ?? false;
  const settings = useQuery({
    ...getSelfRetroSettingsOptions(),
    enabled: admin,
    refetchInterval: (q) => (q.state.data?.running ? RUNNING_POLL_MS : false),
  });
  const running = settings.data?.running ?? null;
  const retros = useInfiniteQuery({
    queryKey: ["self-retros"],
    enabled: admin,
    refetchInterval: running ? RUNNING_POLL_MS : false,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => (await listSelfRetros({ query: pageParam ? { cursor: pageParam } : {}, throwOnError: true })).data,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = retros.data?.pages.flatMap((page) => page.selfRetros) ?? [];
  const crumb = (
    <Link to="/settings/install" className="hover:text-body">
      install settings
    </Link>
  );

  if (me.data && !admin) {
    return (
      <>
        <PageHeader crumb={crumb} title={<PreviewTitle features={FEATURES}>Self retro</PreviewTitle>} />
        <Alert tone="info">Only a Linear admin of the setup workspace reads and changes the self retro.</Alert>
      </>
    );
  }

  return (
    <>
      <PageHeader
        crumb={crumb}
        title={<PreviewTitle features={FEATURES}>Self retro</PreviewTitle>}
        description="The self retro reads the ended runs of each workspace that shares its runs, and the Factoree source of this build. It proposes changes to Factoree itself. A human decides what happens to each one."
      />
      {settings.isPending ? (
        <Stack className="lg:grid lg:grid-cols-2 lg:items-start">
          <SkeletonCard label="Loading the self retro settings" fields={6} />
          <SkeletonCard fields={3} />
        </Stack>
      ) : null}
      <ErrorAlert error={settings.error} title="The self retro settings did not load" />
      {settings.data ? (
        <Stack className="lg:grid lg:grid-cols-2 lg:items-start">
          <SettingsSection view={settings.data} />
          <StatusSection view={settings.data} />
        </Stack>
      ) : null}
      <Section title="Self retros" className="mt-4" description="Newest first. Each shows the runs it read, its cost and its findings.">
        {retros.isPending ? <SkeletonRows label="Loading the self retros" /> : null}
        <ErrorAlert error={retros.error} title="The self retros did not load" />
        {retros.data && items.length === 0 ? <Empty>No self retro ran yet.</Empty> : null}
        {items.length > 0 ? (
          <ul className="-my-2 divide-y divide-hairline">
            {items.map((retro) => (
              <li key={retro.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
                <Link to="/settings/self-retro/$selfRetroId" params={{ selfRetroId: retro.id }} className="link min-w-0 font-medium no-underline hover:underline">
                  {formatDate(retro.startedAt)}
                </Link>
                <Badge tone={retroTone(retro.status)}>{retro.status}</Badge>
                <span className="t-hint">
                  {retro.trigger} · {retro.factoreeVersion}
                  {retro.modifiedBuild ? " (modified build)" : ""}
                </span>
                <span className="ml-auto flex flex-wrap gap-x-3 font-mono text-xs text-body tabular-nums">
                  <span>
                    {retro.runCount} {retro.runCount === 1 ? "run" : "runs"}
                  </span>
                  <span>{formatCost(retro.costUsd)}</span>
                  <span>
                    {retro.findingCount} {retro.findingCount === 1 ? "finding" : "findings"}
                  </span>
                </span>
                {retro.failureMessage ? <p className="w-full text-xs text-danger">{retro.failureMessage}</p> : null}
              </li>
            ))}
          </ul>
        ) : null}
        {retros.hasNextPage ? (
          <div className="mt-4">
            <Button variant="secondary" onClick={() => void retros.fetchNextPage()} disabled={retros.isFetchingNextPage}>
              {retros.isFetchingNextPage ? "Loading…" : "Load older self retros"}
            </Button>
          </div>
        ) : null}
      </Section>
    </>
  );
}

function SettingsSection({ view }: { view: View }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<SettingsForm>(() => formOf(view));
  const [baseline, setBaseline] = useState<SettingsForm>(() => formOf(view));
  const [problem, setProblem] = useState<string | null>(null);
  const zoneListId = useId();
  const [zones] = useState(timeZones);
  const dirty = JSON.stringify(form) !== JSON.stringify(baseline);
  const set = <K extends keyof SettingsForm>(key: K, value: SettingsForm[K]) => setForm((f) => ({ ...f, [key]: value }));
  const locked = view.settings.credentialLocked;
  const runner = form.agent.runner ?? "claude";

  const save = useMutation({
    mutationFn: async () =>
      (
        await putSelfRetroSettings({
          body: {
            schedule: form.schedule,
            weekday: form.weekday,
            hour: form.hour,
            timeZone: form.timeZone.trim(),
            runner: form.agent.runner,
            model: form.agent.model,
            effort: form.agent.effort,
            costCapUsd: Number(form.costCapUsd.trim()),
            credentialName: form.credentialName.trim() === "" ? null : form.credentialName.trim(),
            ...(form.credential.trim() === "" ? {} : { credential: form.credential.trim() }),
            modelHost: form.modelHost.trim() === "" ? null : form.modelHost.trim(),
            upstreamReports: form.upstreamReports,
          },
          throwOnError: true,
        })
      ).data,
    onSuccess: (next) => {
      qc.setQueryData(getSelfRetroSettingsQueryKey(), next);
      const saved = formOf(next);
      setForm(saved);
      setBaseline(saved);
    },
  });
  const fieldErrors = save.error instanceof ApiError ? save.error.fieldErrors : {};
  const check = (): string | null => {
    const cost = Number(form.costCapUsd.trim());
    if (!form.costCapUsd.trim() || !Number.isFinite(cost) || cost <= 0 || cost > 1000) return "The cost cap must be more than 0 and at most 1000 US dollars.";
    if (!isTimeZone(form.timeZone.trim())) return `${form.timeZone || "The time zone"} is not an IANA time zone.`;
    return null;
  };

  return (
    <Section title="Settings" description="Each save updates the self retro schedule in Temporal.">
      <form
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          const found = check();
          setProblem(found);
          if (found === null) save.mutate();
        }}
      >
        <div className="flex flex-col gap-1.5">
          <span className="t-label">Schedule</span>
          <div role="radiogroup" aria-label="Schedule" className="segmented">
            {(["off", "daily", "weekly"] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={form.schedule === value}
                className={cn("segment", form.schedule === value && "segment-on")}
                onClick={() => set("schedule", value)}
              >
                {value === "off" ? "Off" : value === "daily" ? "Daily" : "Weekly"}
              </button>
            ))}
          </div>
          <p className="t-hint">{form.schedule === "off" ? "No self retro runs on its own. Run now still starts one." : "A self retro costs one agent session."}</p>
        </div>
        {form.schedule !== "off" ? (
          <div className="grid grid-cols-1 gap-x-4 gap-y-3.5 sm:grid-cols-3">
            {form.schedule === "weekly" ? (
              <Field label="Day">
                {(props) => (
                  <Select {...props} value={form.weekday} onChange={(e) => set("weekday", Number(e.target.value))}>
                    {WEEKDAYS.map((day, index) => (
                      <option key={day} value={index + 1}>
                        {day}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            ) : null}
            <Field label="Time">
              {(props) => (
                <Select {...props} mono value={form.hour} onChange={(e) => set("hour", Number(e.target.value))}>
                  {HOURS.map((hour) => (
                    <option key={hour} value={hour}>
                      {hourLabel(hour)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Time zone" className={form.schedule === "weekly" ? undefined : "sm:col-span-2"}>
              {(props) => (
                <>
                  <Input {...props} mono required autoComplete="off" list={zoneListId} value={form.timeZone} onChange={(e) => set("timeZone", e.target.value)} />
                  <datalist id={zoneListId}>
                    {zones.map((zone) => (
                      <option key={zone} value={zone} />
                    ))}
                  </datalist>
                </>
              )}
            </Field>
          </div>
        ) : null}

        <div className="flex flex-col gap-1.5">
          <RetroAgentRow
            value={form.agent}
            onChange={(agent) => set("agent", agent)}
            disabled={false}
            title="Self retro agent"
            inheritText="Claude Code with its default model"
            inheritLabel="Use Claude Code with its default model"
          />
          {fieldErrors.model || fieldErrors.effort ? <p className="text-xs text-danger">{[...(fieldErrors.model ?? []), ...(fieldErrors.effort ?? [])].join(" ")}</p> : null}
        </div>

        <div className="grid grid-cols-1 gap-x-4 gap-y-3.5 sm:grid-cols-2">
          <Field label="Credential name" hint={locked ? "FACTOREE_SELF_RETRO_CREDENTIAL_NAME sets it." : "The environment name the runner reads."} errors={fieldErrors.credentialName}>
            {(props) => <Input {...props} mono disabled={locked} value={form.credentialName} onChange={(e) => set("credentialName", e.target.value)} />}
          </Field>
          <Field
            label="Runner credential"
            hint={locked ? "FACTOREE_SELF_RETRO_CREDENTIAL sets it, and locks this field." : view.settings.credentialSet ? "Stored. Type a new one to replace it." : "None stored. The self retro cannot run without one."}
          >
            {(props) => (
              <Input {...props} mono type="password" autoComplete="off" disabled={locked} placeholder={view.settings.credentialSet ? "••••••••" : ""} value={form.credential} onChange={(e) => set("credential", e.target.value)} />
            )}
          </Field>
          {runner === "opencode" ? (
            <Field label="Model host" hint="The only host the session reaches." errors={fieldErrors.modelHost} className="sm:col-span-2">
              {(props) => <Input {...props} mono placeholder="openrouter.ai" value={form.modelHost} onChange={(e) => set("modelHost", e.target.value)} />}
            </Field>
          ) : null}
        </div>

        <Field label="Cost cap (USD)" hint="The most one self retro session may cost." className="max-w-56" errors={fieldErrors.costCapUsd}>
          {(props) => <Input {...props} mono type="number" required min={0.01} max={1000} step={0.01} value={form.costCapUsd} onChange={(e) => set("costCapUsd", e.target.value)} />}
        </Field>

        <div className="flex flex-col gap-1.5">
          <Switch checked={form.upstreamReports} onCheckedChange={(value) => set("upstreamReports", value)} label="Allow reports to the Factoree upstream" />
          <p className="t-hint">
            On, a finding offers "Report to Factoree": a GitHub issue form on {view.build.upstreamRepository} that the admin reviews and opens. Factoree sends nothing itself. Off, the button is gone, and the self retro still runs.
          </p>
        </div>

        {problem ? <Alert tone="danger">{problem}</Alert> : null}
        <ErrorAlert error={save.error} />
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" disabled={!dirty} mutation={save}>
            Save self retro settings
          </Button>
          <Button variant="ghost" disabled={!dirty || save.isPending} onClick={() => setForm(baseline)}>
            Discard changes
          </Button>
          <SavedNote show={save.isSuccess && !dirty} />
        </div>
      </form>
    </Section>
  );
}

function StatusSection({ view }: { view: View }) {
  const qc = useQueryClient();
  const key = getSelfRetroSettingsQueryKey();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: key });
    void qc.invalidateQueries({ queryKey: ["self-retros"] });
  };
  const run = useMutation({ mutationFn: async () => (await runSelfRetroNow({ throwOnError: true })).data, onSettled: refresh });
  const retry = useMutation({ mutationFn: async () => (await retrySelfRetroSchedule({ throwOnError: true })).data, onSuccess: (next) => qc.setQueryData(key, next) });
  const { settings, running, last, build } = view;
  const schedule =
    settings.schedule === "off"
      ? "Off"
      : `${settings.schedule === "weekly" ? `Every ${WEEKDAYS[settings.weekday - 1] ?? "week"}` : "Every day"} at ${hourLabel(settings.hour)}, ${settings.timeZone}`;
  return (
    <Section title="Status">
      <div className="flex flex-col gap-4">
        {view.scheduleError ? (
          <Alert tone="danger" title={view.scheduleError}>
            <p>The settings are saved. The worker saves the schedule from them when it starts.</p>
            <Button size="sm" className="mt-2" mutation={retry} onClick={() => retry.mutate()}>
              Retry
            </Button>
          </Alert>
        ) : null}
        <ErrorAlert error={retry.error} />
        {view.sharingTenants.length === 0 ? (
          <Alert tone="warning" title="No tenant shares its runs">
            A workspace admin turns on "Share runs with the self retro" on the <Link to="/retro" className="link">Retro page</Link> of the workspace.
          </Alert>
        ) : null}
        <KeyValue
          items={[
            { label: "Build", prose: true, value: `${build.version} (${build.commit.slice(0, 12)})${build.modifiedBuild ? ", modified build" : ", upstream release"}` },
            { label: "Upstream", value: build.upstreamRepository },
            {
              label: "Factoree product",
              prose: true,
              value: view.factoreeProduct ? (
                <Link to="/products/$productId" params={{ productId: view.factoreeProduct.id }} className="link">
                  {view.factoreeProduct.name}
                </Link>
              ) : (
                <span className="text-mute">None: no product owns {build.upstreamRepository}, so findings offer no "Create issue"</span>
              ),
            },
            {
              label: "Sharing",
              prose: true,
              value: view.sharingTenants.length === 0 ? <span className="text-mute">No tenant</span> : view.sharingTenants.map((tenant) => tenant.name).join(", "),
            },
            { label: "Predictions held", value: `${view.predictions.held} of ${view.predictions.checked}` },
            { label: "Schedule", value: schedule, prose: true },
            { label: "Next self retro", prose: true, value: settings.schedule === "off" ? <span className="text-mute">No schedule</span> : formatDate(view.nextRunAt) },
            {
              label: "Last self retro",
              prose: true,
              value: last ? (
                <span className="flex flex-wrap items-center gap-2">
                  <Link to="/settings/self-retro/$selfRetroId" params={{ selfRetroId: last.id }} className="link">
                    {formatDate(last.startedAt)}
                  </Link>
                  <Badge tone={retroTone(last.status)}>{last.status}</Badge>
                </span>
              ) : (
                <span className="text-mute">None yet</span>
              ),
            },
          ]}
        />
        <div className="flex flex-wrap items-center gap-3 border-t border-hairline pt-4">
          <Button disabled={running !== null} mutation={run} onClick={() => run.mutate()}>
            {running !== null ? "A self retro is running" : "Run now"}
          </Button>
          {running !== null ? (
            <Link to="/settings/self-retro/$selfRetroId" params={{ selfRetroId: running.id }} className="link text-sm">
              Open the running self retro
            </Link>
          ) : null}
        </div>
        <ErrorAlert error={run.error} title="The self retro did not start" />
      </div>
    </Section>
  );
}
