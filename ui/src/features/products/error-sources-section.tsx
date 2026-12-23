import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { listProductSecretsOptions, listRepositorySetupsOptions, readErrorWatchOptions, readErrorWatchQueryKey } from "@/api/@tanstack/react-query.gen";
import { createErrorAlertUrl, createErrorSource, deleteErrorAlertUrl, deleteErrorSource, testErrorSource, updateErrorSource, updateErrorWatch } from "@/api/sdk.gen";
import type { CreateErrorSourceData, ReadErrorWatchResponse } from "@/api/types.gen";
import { Button } from "@/components/button";
import { Confirm } from "@/components/confirm";
import { CopyValue } from "@/components/copy";
import { Field, FieldGrid, Input, SavedNote, Select, Switch } from "@/components/form";
import { Alert, Badge, Empty, ErrorAlert, Section, SkeletonRows } from "@/components/layout";
import { PreviewTitle } from "@/components/preview-badge";
import { TOOL } from "@/features/errors/error-format";
import { formatDate } from "@/lib/utils";

type Source = ReadErrorWatchResponse["sources"][number];
type Body = CreateErrorSourceData["body"]["source"];
type Tool = Source["tool"];

const DATADOG_SITES = ["datadoghq.com", "us3.datadoghq.com", "us5.datadoghq.com", "datadoghq.eu", "ap1.datadoghq.com", "ap2.datadoghq.com", "ddog-gov.com"] as const;

/** The keys of each tool, with the permission that each needs. */
const KEYS: Record<Tool, Array<{ key: string; label: string; hint: string; placeholder: string }>> = {
  sentry: [
    {
      key: "token",
      label: "Token secret",
      hint: "The token of an internal integration with the read permissions of organization, project, and issue and event. An organization token does not work.",
      placeholder: "SENTRY_TOKEN",
    },
  ],
  newrelic: [{ key: "apiKey", label: "User key secret", hint: "A user key of a read-only user of the account.", placeholder: "NEW_RELIC_USER_KEY" }],
  datadog: [
    { key: "apiKey", label: "API key secret", hint: "An API key of the organization.", placeholder: "DATADOG_API_KEY" },
    {
      key: "applicationKey",
      label: "Application key secret",
      hint: "An application key with the scope error_tracking_read, and apm_service_catalog_read for the repository links.",
      placeholder: "DATADOG_APP_KEY",
    },
  ],
};

type SourceForm = {
  name: string;
  tool: Tool;
  settings: { url: string; organization: string; region: string; accountId: string; environmentAttribute: string; site: string };
  secrets: Record<string, string>;
  environments: string;
  serviceRules: Array<{ service: string; repository: string }>;
  enabled: boolean;
};

const formOf = (source: Source | null): SourceForm => {
  const setting = (key: string, fallback: string) => String(source?.settings[key] ?? fallback);
  return {
    name: source?.name ?? "",
    tool: source?.tool ?? "sentry",
    settings: {
      url: setting("url", "https://us.sentry.io"),
      organization: setting("organization", ""),
      region: setting("region", "us"),
      accountId: setting("accountId", ""),
      environmentAttribute: setting("environmentAttribute", "tags.environment"),
      site: setting("site", "datadoghq.com"),
    },
    secrets: source?.secrets ?? {},
    environments: (source?.environments ?? ["production"]).join(", "),
    serviceRules: source?.serviceRules ?? [],
    enabled: source?.enabled ?? true,
  };
};

const bodyOf = (form: SourceForm): Body => {
  const common = {
    name: form.name.trim(),
    environments: form.environments.split(",").map((name) => name.trim()).filter(Boolean),
    serviceRules: form.serviceRules.map((rule) => ({ service: rule.service.trim(), repository: rule.repository })),
    enabled: form.enabled,
  };
  const secret = (key: string) => form.secrets[key] ?? "";
  const { settings } = form;
  switch (form.tool) {
    case "sentry":
      return { ...common, tool: "sentry", settings: { url: settings.url.trim(), organization: settings.organization.trim() }, secrets: { token: secret("token") } };
    case "newrelic":
      return {
        ...common,
        tool: "newrelic",
        settings: { region: settings.region as "us" | "eu", accountId: Number(settings.accountId), environmentAttribute: settings.environmentAttribute.trim() },
        secrets: { apiKey: secret("apiKey") },
      };
    case "datadog":
      return {
        ...common,
        tool: "datadog",
        settings: { site: settings.site as (typeof DATADOG_SITES)[number] },
        secrets: { apiKey: secret("apiKey"), applicationKey: secret("applicationKey") },
      };
  }
};

/** docs/specs/error-watch.md. The tools whose production errors Factoree reads, with the limits of the product. */
export function ErrorSourcesSection({ productId, linearWorkspaceId, canEdit }: { productId: string; linearWorkspaceId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const options = { path: { id: productId }, query: { linearWorkspaceId } };
  const watch = useQuery(readErrorWatchOptions(options));
  const [editing, setEditing] = useState<Source | "new" | null>(null);
  const [deleting, setDeleting] = useState<Source | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: readErrorWatchQueryKey(options) });
  const remove = useMutation({
    mutationFn: async (sourceId: string) => deleteErrorSource({ path: { id: productId, sourceId }, query: { linearWorkspaceId }, throwOnError: true }),
    onSuccess: () => {
      setDeleting(null);
      void refresh();
    },
  });
  const list = watch.data?.sources ?? [];

  return (
    <Section
      title={<PreviewTitle features={["error-watch"]}>Error sources</PreviewTitle>}
      description="Factoree reads the production errors of each source every 15 minutes, finds the root cause and creates the issue. It delegates the issue only when it reproduced the error. You set up no alert in the tool."
      actions={
        canEdit && editing === null ? (
          <Button size="sm" onClick={() => setEditing("new")}>
            Add error source
          </Button>
        ) : null
      }
    >
      {editing !== null ? (
        <ErrorSourceForm
          key={editing === "new" ? "new" : editing.id}
          source={editing === "new" ? null : editing}
          productId={productId}
          linearWorkspaceId={linearWorkspaceId}
          onDone={(scheduleError) => {
            setEditing(null);
            setNotice(scheduleError);
            void refresh();
          }}
          onCancel={() => setEditing(null)}
        />
      ) : null}
      {notice ? (
        <Alert tone="warning" className="mb-4">
          {notice}
        </Alert>
      ) : null}
      {watch.isPending ? <SkeletonRows label="Loading the error sources" /> : null}
      <ErrorAlert error={watch.error} title="The error sources did not load" />
      {watch.data && list.length === 0 && editing === null ? <Empty>No error source. Factoree reads no production errors of this product.</Empty> : null}
      {list.length > 0 ? (
        <ul className="stagger divide-y divide-hairline">
          {list.map((source) => (
            <SourceRow
              key={source.id}
              source={source}
              linearWorkspaceId={linearWorkspaceId}
              canEdit={canEdit}
              busy={editing !== null}
              onEdit={() => setEditing(source)}
              onDelete={() => setDeleting(source)}
              onChange={() => void refresh()}
            />
          ))}
        </ul>
      ) : null}
      {watch.data && list.length > 0 ? (
        <>
          <LimitsForm key={JSON.stringify(watch.data.settings)} settings={watch.data.settings} productId={productId} linearWorkspaceId={linearWorkspaceId} canEdit={canEdit} onSaved={() => void refresh()} />
          <p className="mt-4 text-sm">
            <Link to="/errors" search={{ ws: linearWorkspaceId, product: productId }} className="link">
              Show the errors of this product
            </Link>
          </p>
        </>
      ) : null}
      <Confirm
        open={deleting !== null}
        title={`Delete the error source ${deleting?.name ?? ""}?`}
        confirmLabel="Delete source"
        mutation={remove}
        onCancel={() => setDeleting(null)}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
      >
        Factoree reads no more errors from it. The errors and their issues stay. The product keeps the secrets. Delete them under Secrets.
      </Confirm>
    </Section>
  );
}

function SourceRow({ source, linearWorkspaceId, canEdit, busy, onEdit, onDelete, onChange }: { source: Source; linearWorkspaceId: string; canEdit: boolean; busy: boolean; onEdit: () => void; onDelete: () => void; onChange: () => void }) {
  const path = { id: source.productId, sourceId: source.id };
  const make = useMutation({ mutationFn: async () => (await createErrorAlertUrl({ path, body: { linearWorkspaceId }, throwOnError: true })).data, onSuccess: onChange });
  const drop = useMutation({
    mutationFn: async () => deleteErrorAlertUrl({ path, query: { linearWorkspaceId }, throwOnError: true }),
    onSuccess: () => {
      make.reset();
      onChange();
    },
  });
  return (
    <li className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="t-value min-w-0 break-all text-ink">{source.name}</span>
        <Badge>{TOOL[source.tool]}</Badge>
        {source.enabled ? null : <Badge tone="warning">disabled</Badge>}
        {canEdit ? (
          <span className="ml-auto flex gap-2">
            <Button size="sm" disabled={busy} onClick={onEdit}>
              Edit
            </Button>
            <Button size="sm" variant="danger" onClick={onDelete}>
              Delete
            </Button>
          </span>
        ) : null}
      </div>
      <p className="t-hint">
        {source.environments.join(", ")} · {source.lastCheckAt ? `last check ${formatDate(source.lastCheckAt)}` : "no check yet"}
        {source.serviceRules.length > 0 ? ` · ${source.serviceRules.length} service ${source.serviceRules.length === 1 ? "rule" : "rules"}` : ""}
      </p>
      {source.lastError ? (
        <Alert tone="danger" title="The last check failed">
          {source.lastError}
        </Alert>
      ) : null}
      {canEdit ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" disabled={make.isPending} onClick={() => make.mutate()}>
            {source.hasAlertUrl ? "Make a new alert URL" : "Make an alert URL"}
          </Button>
          {source.hasAlertUrl ? (
            <Button size="sm" variant="ghost" disabled={drop.isPending} onClick={() => drop.mutate()}>
              Remove the alert URL
            </Button>
          ) : null}
          <span className="t-hint">Optional. An alert that calls it starts a check early, at most once in 5 minutes.</span>
        </div>
      ) : null}
      {make.data ? (
        <Alert tone="success" title="Copy the alert URL now. Factoree does not show it again.">
          <CopyValue value={make.data.url} label="Copy the alert URL" />
        </Alert>
      ) : null}
      <ErrorAlert error={make.error ?? drop.error} />
    </li>
  );
}

function LimitsForm({ settings, productId, linearWorkspaceId, canEdit, onSaved }: { settings: ReadErrorWatchResponse["settings"]; productId: string; linearWorkspaceId: string; canEdit: boolean; onSaved: () => void }) {
  const [form, setForm] = useState({ minEvents: String(settings.minEvents), dailyIssueCap: String(settings.dailyIssueCap), dailyCostCapUsd: String(settings.dailyCostCapUsd) });
  const save = useMutation({
    mutationFn: async () =>
      updateErrorWatch({
        path: { id: productId },
        body: { linearWorkspaceId, minEvents: Number(form.minEvents), dailyIssueCap: Number(form.dailyIssueCap), dailyCostCapUsd: Number(form.dailyCostCapUsd) },
        throwOnError: true,
      }),
    onSuccess: onSaved,
  });
  const field = (key: keyof typeof form, label: string, hint: string, step: string, min: number) => (
    <Field label={label} hint={hint}>
      {(props) => (
        <Input {...props} mono required type="number" min={min} step={step} disabled={!canEdit} value={form[key]} onChange={(event) => setForm((current) => ({ ...current, [key]: event.target.value }))} />
      )}
    </Field>
  );
  return (
    <form
      className="mt-4 flex flex-col gap-3 border-t border-hairline pt-4"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <div className="grid grid-cols-1 gap-x-4 gap-y-3.5 sm:grid-cols-3">
        {field("minEvents", "Minimum events", "In 14 days, for a new or an old error.", "1", 1)}
        {field("dailyIssueCap", "Issues per day", "Over it, an error waits for the next day.", "1", 0)}
        {field("dailyCostCapUsd", "Cost per day, USD", "It counts toward the monthly budget.", "0.01", 0)}
      </div>
      {canEdit ? (
        <div className="flex items-center gap-3">
          <Button type="submit" size="sm" variant="secondary" disabled={save.isPending}>
            {save.isPending ? "Saving…" : "Save limits"}
          </Button>
          <SavedNote show={save.isSuccess} />
        </div>
      ) : null}
      <ErrorAlert error={save.error} title="The limits were not saved" />
    </form>
  );
}

function ErrorSourceForm({ source, productId, linearWorkspaceId, onDone, onCancel }: { source: Source | null; productId: string; linearWorkspaceId: string; onDone: (scheduleError: string | null) => void; onCancel: () => void }) {
  const secrets = useQuery(listProductSecretsOptions({ path: { id: productId }, query: { linearWorkspaceId } }));
  const setups = useQuery(listRepositorySetupsOptions({ path: { id: productId }, query: { linearWorkspaceId } }));
  const repositories = (setups.data ?? []).filter((repository) => repository.membership?.state === "accepted").map((repository) => repository.fullName);
  const [form, setForm] = useState<SourceForm>(() => formOf(source));
  const test = useMutation({
    mutationFn: async () => (await testErrorSource({ path: { id: productId }, body: { linearWorkspaceId, source: bodyOf(form) }, throwOnError: true })).data,
  });
  const save = useMutation({
    mutationFn: async () => {
      const body = { linearWorkspaceId, source: bodyOf(form) };
      const saved = source === null
        ? await createErrorSource({ path: { id: productId }, body, throwOnError: true })
        : await updateErrorSource({ path: { id: productId, sourceId: source.id }, body, throwOnError: true });
      return saved.data.scheduleError;
    },
    onSuccess: onDone,
  });
  // Any change makes an earlier test result stale, so the result goes.
  const update = (patch: Partial<SourceForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    test.reset();
  };
  const setting = (key: keyof SourceForm["settings"]) => ({
    value: form.settings[key],
    onChange: (event: { target: { value: string } }) => update({ settings: { ...form.settings, [key]: event.target.value } }),
  });
  const rule = (index: number, patch: Partial<SourceForm["serviceRules"][number]>) => update({ serviceRules: form.serviceRules.map((entry, at) => (at === index ? { ...entry, ...patch } : entry)) });
  const names = secrets.data?.map((secret) => secret.name) ?? [];

  return (
    <form
      className="enter mb-4 flex flex-col gap-4 rounded-control border border-hairline-strong bg-raised/50 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <p className="t-section">{source === null ? "New error source" : `Edit ${source.name}`}</p>
      <FieldGrid>
        <Field label="Name">{(props) => <Input {...props} required maxLength={60} autoComplete="off" placeholder="Production" value={form.name} onChange={(event) => update({ name: event.target.value })} />}</Field>
        <Field label="Tool">
          {(props) => (
            <Select {...props} value={form.tool} disabled={source !== null} onChange={(event) => update({ tool: event.target.value as Tool, secrets: {} })}>
              {(Object.keys(TOOL) as Tool[]).map((tool) => (
                <option key={tool} value={tool}>
                  {TOOL[tool]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {form.tool === "sentry" ? (
          <>
            <Field label="Sentry URL" hint="https://us.sentry.io, https://de.sentry.io, or your own Sentry.">
              {(props) => <Input {...props} mono required type="url" {...setting("url")} />}
            </Field>
            <Field label="Organization slug">{(props) => <Input {...props} mono required autoComplete="off" {...setting("organization")} />}</Field>
          </>
        ) : null}
        {form.tool === "newrelic" ? (
          <>
            <Field label="Region">
              {(props) => (
                <Select {...props} {...setting("region")}>
                  <option value="us">US</option>
                  <option value="eu">EU</option>
                </Select>
              )}
            </Field>
            <Field label="Account ID">{(props) => <Input {...props} mono required inputMode="numeric" pattern="[0-9]+" autoComplete="off" {...setting("accountId")} />}</Field>
            <Field label="Environment attribute" hint="The attribute that holds the name of the environment.">
              {(props) => <Input {...props} mono required autoComplete="off" {...setting("environmentAttribute")} />}
            </Field>
          </>
        ) : null}
        {form.tool === "datadog" ? (
          <Field label="Site">
            {(props) => (
              <Select {...props} {...setting("site")}>
                {DATADOG_SITES.map((site) => (
                  <option key={site}>{site}</option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        <Field label="Environments" hint="Names with a comma between them. Factoree reads no other environment.">
          {(props) => <Input {...props} mono required autoComplete="off" value={form.environments} onChange={(event) => update({ environments: event.target.value })} />}
        </Field>
        {KEYS[form.tool].map(({ key, label, hint, placeholder }) => {
          const value = form.secrets[key] ?? "";
          const missing = value !== "" && secrets.data !== undefined && !names.includes(value);
          return (
            <Field key={key} label={label} hint={hint} errors={missing ? [`The product holds no secret ${value}. Add it under Secrets.`] : undefined}>
              {(props) => (
                <Input {...props} mono required autoComplete="off" list={`${productId}-secrets`} placeholder={placeholder} value={value} onChange={(event) => update({ secrets: { ...form.secrets, [key]: event.target.value.trim() } })} />
              )}
            </Field>
          );
        })}
      </FieldGrid>
      <datalist id={`${productId}-secrets`}>
        {names.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <div className="flex flex-col gap-3">
        <div>
          <p className="t-label">Service rules</p>
          <p className="t-hint mt-1">The repository of a service, when the tool holds no repository link for it. Factoree reads the stack trace when no rule matches.</p>
        </div>
        {form.serviceRules.map((entry, index) => (
          <div key={index} className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_1fr_auto]">
            <Field label="Service">{(props) => <Input {...props} mono required autoComplete="off" value={entry.service} onChange={(event) => rule(index, { service: event.target.value })} />}</Field>
            <Field label="Repository">
              {(props) => (
                <Select {...props} required value={entry.repository} onChange={(event) => rule(index, { repository: event.target.value })}>
                  <option value="">Choose…</option>
                  {[...new Set([...repositories, ...(entry.repository === "" ? [] : [entry.repository])])].map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </Select>
              )}
            </Field>
            <Button size="sm" variant="ghost" aria-label={`Remove the rule ${entry.service || index + 1}`} onClick={() => update({ serviceRules: form.serviceRules.filter((_, at) => at !== index) })}>
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
              Remove
            </Button>
          </div>
        ))}
        <Button size="sm" className="self-start" onClick={() => update({ serviceRules: [...form.serviceRules, { service: "", repository: "" }] })}>
          <Plus className="h-3.5 w-3.5" aria-hidden />
          Add service rule
        </Button>
      </div>
      <Switch checked={form.enabled} onCheckedChange={(enabled) => update({ enabled })} label="Enabled" />
      {test.data ? <TestResult result={test.data} /> : null}
      <ErrorAlert error={test.error} title="The test did not run" />
      <ErrorAlert error={save.error} title="The source was not saved" />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {save.isPending ? "Saving…" : "Save source"}
        </Button>
        <Button
          disabled={test.isPending}
          onClick={(event) => {
            if (event.currentTarget.form?.reportValidity()) test.mutate();
          }}
        >
          {test.isPending ? "Testing…" : "Test the connection"}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function TestResult({ result }: { result: Awaited<ReturnType<typeof testErrorSource<true>>>["data"] }) {
  if (!result.ok) {
    return (
      <Alert tone="danger" title={result.missing ? `Missing: ${result.missing}` : "The tool did not answer"}>
        {result.reason}
      </Alert>
    );
  }
  return (
    <Alert tone="success" title={`The connection works. ${result.services.length} ${result.services.length === 1 ? "service" : "services"}.`}>
      <ul className="mt-1 flex max-h-72 flex-col gap-1 overflow-auto">
        {result.services.map((service) => (
          <li key={service.name} className="break-words">
            <span className="t-value text-ink">{service.name}</span>:{" "}
            {service.repository === null ? "no repository link and no rule. Factoree reads the stack trace." : `${service.repository}, from ${service.match === "link" ? "the repository link" : "a service rule"}`}
          </li>
        ))}
      </ul>
      {result.notes.map((note) => (
        <p key={note} className="mt-1.5">
          {note}
        </p>
      ))}
    </Alert>
  );
}
