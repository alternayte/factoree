import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { listQaSweepsOptions, readQaSettingsOptions, readQaSettingsQueryKey } from "@/api/@tanstack/react-query.gen";
import { startQaSweep, updateQaSettings } from "@/api/sdk.gen";
import type { ReadQaSettingsResponse } from "@/api/types.gen";
import { Button } from "@/components/button";
import { Field, FieldGrid, Input, SavedNote, Select, Switch } from "@/components/form";
import { Alert, ErrorAlert, Section, SkeletonRows } from "@/components/layout";
import { PreviewTitle } from "@/components/preview-badge";
import { browserTimeZone, HOURS, hourLabel, isTimeZone, timeZones, WEEKDAYS } from "@/features/retro/retro-format";
import { cn, formatDate } from "@/lib/utils";

type Settings = ReadQaSettingsResponse;
type Form = Pick<Settings, "schedule" | "weekday" | "hour" | "timeZone" | "excludedRepositories"> & { costCapUsd: string; dailyIssueCap: string };

const POLL_MS = 15_000;
const SCHEDULES = { off: "Off", daily: "Daily", weekly: "Weekly" } as const;

const formOf = (settings: Settings): Form => ({
  schedule: settings.schedule,
  weekday: settings.weekday,
  hour: settings.hour,
  timeZone: settings.timeZone,
  excludedRepositories: settings.excludedRepositories,
  costCapUsd: String(settings.costCapUsd),
  dailyIssueCap: String(settings.dailyIssueCap),
});

/** docs/specs/qa-sweep.md. When agents test the running product, what a sweep may cost, and "Run now". */
export function QaSweepSection({ productId, linearWorkspaceId, canEdit }: { productId: string; linearWorkspaceId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const settings = useQuery(readQaSettingsOptions({ path: { id: productId }, query: { linearWorkspaceId } }));
  const sweeps = useQuery({ ...listQaSweepsOptions({ query: { linearWorkspaceId, productId } }), refetchInterval: POLL_MS });
  const newest = sweeps.data?.sweeps[0];
  const run = useMutation({
    mutationFn: async () => (await startQaSweep({ path: { id: productId }, body: { linearWorkspaceId }, throwOnError: true })).data,
    onSuccess: () => qc.invalidateQueries({ predicate: (query) => (query.queryKey[0] as { _id?: string } | undefined)?._id === "listQaSweeps" }),
  });
  const running = newest?.status === "running";
  return (
    <Section
      title={<PreviewTitle features={["qa-sweep"]}>QA sweeps</PreviewTitle>}
      description="Agents use the running product and look for defects. When the app breaks the same way in 3 new sandboxes, Factoree creates the issue and starts the fix. You decide on every other finding."
      actions={
        canEdit ? (
          <Button size="sm" disabled={running || run.isPending} onClick={() => run.mutate()}>
            {running ? "A sweep runs" : run.isPending ? "Starting…" : "Run now"}
          </Button>
        ) : null
      }
    >
      <ErrorAlert error={run.error} title="The sweep did not start" className="mb-4" />
      <p className="t-hint mb-4">
        {newest ? `The last sweep started ${formatDate(newest.startedAt)}. ` : run.isSuccess ? "The first sweep starts. " : "No sweep ran yet. "}
        <Link to="/qa" search={{ ws: linearWorkspaceId, product: productId }} className="link">
          Open the QA page
        </Link>
      </p>
      {settings.isPending ? <SkeletonRows rows={3} label="Loading the sweep settings" /> : null}
      <ErrorAlert error={settings.error} title="The sweep settings did not load" />
      {settings.data ? <SettingsForm settings={settings.data} productId={productId} linearWorkspaceId={linearWorkspaceId} canEdit={canEdit} /> : null}
    </Section>
  );
}

function SettingsForm({ settings, productId, linearWorkspaceId, canEdit }: { settings: Settings; productId: string; linearWorkspaceId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const [form, setForm] = useState(() => formOf(settings));
  const [baseline, setBaseline] = useState(form);
  const [problem, setProblem] = useState<string | null>(null);
  const [zones] = useState(timeZones);
  const zoneListId = useId();
  const dirty = JSON.stringify(form) !== JSON.stringify(baseline);
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((current) => ({ ...current, [key]: value }));
  const save = useMutation({
    mutationFn: async () =>
      (
        await updateQaSettings({
          path: { id: productId },
          body: { ...form, linearWorkspaceId, timeZone: form.timeZone.trim(), costCapUsd: Number(form.costCapUsd), dailyIssueCap: Number(form.dailyIssueCap) },
          throwOnError: true,
        })
      ).data,
    onSuccess: ({ settings: next }) => {
      qc.setQueryData(readQaSettingsQueryKey({ path: { id: productId }, query: { linearWorkspaceId } }), next);
      setForm(formOf(next));
      setBaseline(formOf(next));
    },
  });
  // A repository that left the product keeps its place in the list until the next save.
  const repositories = [...new Set([...settings.repositories, ...form.excludedRepositories])].sort();

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        const invalid = isTimeZone(form.timeZone.trim()) ? null : `${form.timeZone || "The time zone"} is not an IANA time zone.`;
        setProblem(invalid);
        if (invalid === null) save.mutate();
      }}
    >
      <div className="flex flex-col gap-1.5">
        <span className="t-label">Schedule</span>
        <div role="radiogroup" aria-label="Schedule of the QA sweeps" className="segmented">
          {(["off", "daily", "weekly"] as const).map((value) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={form.schedule === value}
              disabled={!canEdit}
              className={cn("segment", form.schedule === value && "segment-on")}
              onClick={() => setForm((current) => ({ ...current, schedule: value, timeZone: current.schedule === "off" && baseline.schedule === "off" && current.timeZone === "UTC" ? browserTimeZone() : current.timeZone }))}
            >
              {SCHEDULES[value]}
            </button>
          ))}
        </div>
        <p className="t-hint">
          {form.schedule === "off" ? "No sweep runs on its own. Run now still starts one." : settings.nextRunAt && !dirty ? `The next sweep starts ${formatDate(settings.nextRunAt)}.` : "A sweep explores no area twice at the same commit."}
        </p>
      </div>
      {form.schedule !== "off" ? (
        <FieldGrid>
          {form.schedule === "weekly" ? (
            <Field label="Day">
              {(props) => (
                <Select {...props} disabled={!canEdit} value={form.weekday} onChange={(event) => set("weekday", Number(event.target.value))}>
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
              <Select {...props} mono disabled={!canEdit} value={form.hour} onChange={(event) => set("hour", Number(event.target.value))}>
                {HOURS.map((hour) => (
                  <option key={hour} value={hour}>
                    {hourLabel(hour)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Time zone">
            {(props) => (
              <>
                <Input {...props} mono required autoComplete="off" list={zoneListId} disabled={!canEdit} value={form.timeZone} onChange={(event) => set("timeZone", event.target.value)} />
                <datalist id={zoneListId}>
                  {zones.map((zone) => (
                    <option key={zone} value={zone} />
                  ))}
                </datalist>
              </>
            )}
          </Field>
        </FieldGrid>
      ) : null}
      <FieldGrid>
        <Field label="Cost cap per sweep (USD)" hint="At the cap no new agent session starts. All repositories share it, and it counts toward the monthly budget.">
          {(props) => <Input {...props} mono type="number" required min={1} max={1000} step="0.5" disabled={!canEdit} value={form.costCapUsd} onChange={(event) => set("costCapUsd", event.target.value)} />}
        </Field>
        <Field label="Issues per day" hint="Factoree creates at most this many issues itself. The other faults wait for the next day.">
          {(props) => <Input {...props} mono type="number" required min={0} max={100} step="1" disabled={!canEdit} value={form.dailyIssueCap} onChange={(event) => set("dailyIssueCap", event.target.value)} />}
        </Field>
      </FieldGrid>
      <div className="flex flex-col gap-2.5">
        <span className="t-label">Repositories</span>
        {repositories.length === 0 ? <p className="t-hint">The product has no accepted repository.</p> : null}
        {repositories.map((name) => (
          <Switch
            key={name}
            checked={!form.excludedRepositories.includes(name)}
            disabled={!canEdit}
            label={name}
            onCheckedChange={(checked) => set("excludedRepositories", checked ? form.excludedRepositories.filter((entry) => entry !== name) : [...form.excludedRepositories, name])}
          />
        ))}
        <p className="t-hint">A sweep covers each repository that has a preview. The QA page names the reason for each other one.</p>
      </div>
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      {save.data?.scheduleError && !dirty ? <Alert tone="warning">{save.data.scheduleError}</Alert> : null}
      <ErrorAlert error={save.error} />
      {canEdit ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" disabled={!dirty} mutation={save}>
            Save the sweep settings
          </Button>
          <SavedNote show={save.isSuccess && !dirty} />
        </div>
      ) : null}
    </form>
  );
}
