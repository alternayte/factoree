import { useQuery } from "@tanstack/react-query";
import { Check, Search, TriangleAlert } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { getModelCatalogOptions } from "@/api/@tanstack/react-query.gen";
import type { GetModelCatalogResponse } from "@/api/types.gen";
import { Button } from "@/components/button";
import { Field, Input, Switch } from "@/components/form";
import { Alert, Section } from "@/components/layout";
import { cn } from "@/lib/utils";
import { EFFORT_ROLES } from "@/lib/workspace";
import { CLAUDE_EFFORTS, DEFAULT_EFFORT, DEFAULT_MODEL } from "./model-defaults";
import { resolvedRole, type ProductForm, type Runner } from "./product-form";
import { PreviewTitle } from "@/components/preview-badge";

/**
 * docs/specs/model-picker.md. One summary row per role, and a dialog that offers only valid
 * combinations: the models of the chosen runner, the efforts of the chosen model, and the key
 * each provider needs. The catalog comes from the Factoree API, never from models.dev directly.
 */

type Role = (typeof EFFORT_ROLES)[number];
type Catalog = GetModelCatalogResponse;
type Provider = Catalog["providers"][number];
type Model = Provider["models"][number];

const RUNNERS: Runner[] = ["opencode", "claude"];
export const RUNNER_LABEL: Record<Runner, string> = { opencode: "opencode", claude: "Claude Code" };
/** The keys Claude Code reads. The catalog names only the first. */
const CLAUDE_KEYS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"];
/** The most rows the list renders. Search narrows the rest. */
const SHOWN = 150;

const ROLE_LABEL: Record<Role, string> = {
  implementer: "Implementer",
  refiner: "Refiner",
  validator: "Validator",
  reviewer: "Reviewer",
  setup: "Setup",
  investigator: "Investigator",
  mapper: "Mapper",
  explorer: "Explorer",
  refuter: "Refuter",
};

function useCatalog(runner: Runner) {
  return useQuery({ ...getModelCatalogOptions({ query: { runner } }), staleTime: 60 * 60 * 1000 });
}

/** The listed model a runner model names. opencode names `provider/model`, claude the Anthropic id. */
function lookup(
  catalog: Catalog | undefined,
  runner: Runner,
  model: string,
): { provider: Provider; model: Model } | null {
  if (!catalog || !model) return null;
  const slash = model.indexOf("/");
  const providerId = runner === "claude" ? "anthropic" : model.slice(0, slash);
  const modelId = runner === "claude" ? model : model.slice(slash + 1);
  const provider = catalog.providers.find((p) => p.id === providerId);
  const found = provider?.models.find((m) => m.id === modelId);
  return provider && found ? { provider, model: found } : null;
}

const runnerModelOf = (runner: Runner, provider: Provider, model: Model): string =>
  runner === "claude" ? model.id : `${provider.id}/${model.id}`;

/** The key names a runner and provider accept, and the one to add. */
function keyNamesOf(runner: Runner, provider: Provider | null): string[] {
  if (runner === "claude") return CLAUDE_KEYS;
  return provider?.env ?? [];
}

const formatTokens = (n: number | null) =>
  n === null ? null : n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M` : `${Math.round(n / 1000)}k`;
const formatCost = (n: number | null) => (n === null ? "?" : n === 0 ? "free" : `$${n}`);

export function AgentsSection({
  form,
  setForm,
  disabled,
  secretNames,
  onAddKey,
}: {
  form: ProductForm;
  setForm: React.Dispatch<React.SetStateAction<ProductForm>>;
  disabled: boolean;
  /** The names of the product secrets. A provider key counts when its name is here. */
  secretNames: Set<string> | null;
  onAddKey: (name: string) => void;
}) {
  const opencode = useCatalog("opencode");
  const claude = useCatalog("claude");
  const catalogs: Record<Runner, Catalog | undefined> = { opencode: opencode.data, claude: claude.data };
  const [editing, setEditing] = useState<Role | "default" | null>(null);

  const summary = (runner: Runner, model: string, effort: string | null) => {
    const found = lookup(catalogs[runner], runner, model);
    const keys = keyNamesOf(runner, found?.provider ?? null);
    const missing =
      model && secretNames !== null && keys.length > 0 && !keys.some((name) => secretNames.has(name)) ? keys[0]! : null;
    return { name: found?.model.name ?? (model || DEFAULT_MODEL[runner]), missing, effort };
  };

  const rows: {
    key: Role | "default";
    label: string;
    runner: Runner;
    model: string;
    effort: string | null;
    inherits: boolean;
  }[] = [
    {
      key: "default",
      label: "Default",
      runner: form.defaultRunner,
      model: form.model.trim(),
      effort: null,
      inherits: false,
    },
    ...EFFORT_ROLES.map((role) => {
      const resolved = resolvedRole(form, role);
      return {
        key: role,
        label: ROLE_LABEL[role],
        runner: resolved.runner,
        model: resolved.model,
        effort: resolved.effort,
        inherits: !form.runners[role] && !form.models[role].trim(),
      };
    }),
  ];

  return (
    <Section
      title={<PreviewTitle features={["model-picker", "claude-code-runner"]}>Agents per role</PreviewTitle>}
      description="The coding agent, the model and the reasoning effort of each role. A role without its own choice takes the default."
    >
      {opencode.data?.available === false ? (
        <Alert tone="warning" className="mb-3">
          The model catalog did not load, because Factoree could not reach models.dev. Type the model ids by hand.
        </Alert>
      ) : null}
      <ul className="-my-2 divide-y divide-hairline">
        {rows.map((row) => {
          const s = summary(row.runner, row.model, row.effort);
          return (
            <li key={row.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-sm font-medium text-ink">{row.label}</span>
                  {row.inherits ? <span className="text-xs text-mute">default</span> : null}
                </div>
                <p className="text-sm text-body">
                  {RUNNER_LABEL[row.runner]} · <span className="font-mono text-ink">{s.name}</span>
                  {row.key === "default" ? null : (
                    <>
                      {" "}
                      · effort <span className="font-mono text-ink">{s.effort || DEFAULT_EFFORT}</span>
                    </>
                  )}
                </p>
                {row.key === "refuter" && row.inherits ? <p className="t-hint">A model of another family than the explorer's, when the product has a key for one.</p> : null}
                {s.missing ? (
                  <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-warning">
                    <TriangleAlert className="size-3.5" aria-hidden />
                    needs <span className="font-mono">{s.missing}</span>
                    {!disabled ? (
                      <button
                        type="button"
                        className="underline underline-offset-2"
                        onClick={() => onAddKey(s.missing!)}
                      >
                        Add key
                      </button>
                    ) : null}
                  </p>
                ) : null}
              </div>
              <Button size="sm" disabled={disabled} onClick={() => setEditing(row.key)}>
                Change
              </Button>
            </li>
          );
        })}
      </ul>
      {editing !== null ? (
        <PickerDialog
          key={editing}
          target={pickerTarget(form, editing, catalogs)}
          catalogs={catalogs}
          loading={opencode.isPending || claude.isPending}
          secretNames={secretNames}
          onAddKey={(name) => {
            setEditing(null);
            onAddKey(name);
          }}
          onClose={() => setEditing(null)}
          onApply={(choice) => {
            setForm((f) =>
              editing === "default"
                ? { ...f, defaultRunner: choice.runner, model: choice.model }
                : {
                    ...f,
                    runners: { ...f.runners, [editing]: choice.inherit ? "" : choice.runner },
                    models: { ...f.models, [editing]: choice.inherit ? "" : choice.model },
                    effort: { ...f.effort, [editing]: choice.effort },
                  },
            );
            setEditing(null);
          }}
        />
      ) : null}
    </Section>
  );
}

type Choice = { runner: Runner; model: string; effort: string; inherit: boolean };

/** What the dialog edits: its title, its first values, the default it may keep, and its effort. */
type PickerTarget = {
  title: string;
  initial: Choice;
  /**
   * The default the row may keep, or null for a row that is the default. A known runner and model
   * let the dialog offer the efforts of the default; `effort` false hides the effort while it keeps it.
   */
  inherit: { label: string; runner?: Runner; model?: string; effort: boolean } | null;
  /** The effort choice, or null for a row with no effort. */
  effort: { hint: string; defaultLabel: string } | null;
};

/** pickerTarget reads the dialog values of one row of the product form. */
function pickerTarget(
  form: ProductForm,
  target: Role | "default",
  catalogs: Record<Runner, Catalog | undefined>,
): PickerTarget {
  if (target === "default") {
    return {
      title: "Default runner and model",
      initial: { runner: form.defaultRunner, model: form.model.trim(), effort: "", inherit: false },
      inherit: null,
      effort: null,
    };
  }
  const runner = form.runners[target] || form.defaultRunner;
  const defaultName =
    lookup(catalogs[form.defaultRunner], form.defaultRunner, form.model.trim())?.model.name ??
    (form.model.trim() || DEFAULT_MODEL[form.defaultRunner]);
  return {
    title: `${ROLE_LABEL[target]} agent`,
    initial: {
      runner,
      model: form.models[target].trim() || (runner === form.defaultRunner ? form.model.trim() : ""),
      effort: form.effort[target].trim(),
      inherit: !form.runners[target] && !form.models[target].trim(),
    },
    inherit: {
      label: `Use the default: ${RUNNER_LABEL[form.defaultRunner]} · ${defaultName}`,
      runner: form.defaultRunner,
      model: form.model.trim(),
      effort: true,
    },
    effort:
      target === "setup"
        ? { hint: "Empty takes the implementer effort.", defaultLabel: "implementer" }
        : { hint: "Empty takes the model default.", defaultLabel: "default" },
  };
}

/** The runner, the model and the effort of the retro. A null runner takes each product's default. */
export type RetroAgent = { runner: Runner | null; model: string | null; effort: string | null };

/**
 * docs/specs/retro-agent.md and docs/specs/model-picker.md. The retro row on the Retro settings: the
 * same dialog as a product role. Each retro session runs with its product's credential, so the row
 * names no key.
 */
export function RetroAgentRow({
  value,
  onChange,
  disabled,
  title = "Retro agent",
  inheritText = "Each product's default runner and model",
  inheritLabel = "Use each product's default runner and model",
}: {
  value: RetroAgent;
  onChange: (next: RetroAgent) => void;
  disabled: boolean;
  /** docs/specs/self-retro.md. The self retro reuses the row, and its default is Claude Code. */
  title?: string;
  inheritText?: string;
  inheritLabel?: string;
}) {
  const opencode = useCatalog("opencode");
  const claude = useCatalog("claude");
  const catalogs: Record<Runner, Catalog | undefined> = { opencode: opencode.data, claude: claude.data };
  const [editing, setEditing] = useState(false);
  const name =
    value.runner === null
      ? null
      : (lookup(catalogs[value.runner], value.runner, value.model ?? "")?.model.name ??
        (value.model || DEFAULT_MODEL[value.runner]));
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <div className="min-w-0 flex-1">
        <span className="text-sm font-medium text-ink">{title}</span>
        <p className="text-sm text-body">
          {value.runner === null ? (
            inheritText
          ) : (
            <>
              {RUNNER_LABEL[value.runner]} · <span className="font-mono text-ink">{name}</span> · effort{" "}
              <span className="font-mono text-ink">{value.effort || DEFAULT_EFFORT}</span>
            </>
          )}
        </p>
      </div>
      <Button size="sm" disabled={disabled} onClick={() => setEditing(true)}>
        Change
      </Button>
      {editing ? (
        <PickerDialog
          target={{
            title,
            initial: {
              runner: value.runner ?? "claude",
              model: value.model ?? "",
              effort: value.effort ?? "",
              inherit: value.runner === null,
            },
            inherit: { label: inheritLabel, effort: false },
            effort: { hint: "Empty takes the model default.", defaultLabel: "default" },
          }}
          catalogs={catalogs}
          loading={opencode.isPending || claude.isPending}
          secretNames={null}
          onAddKey={() => undefined}
          onClose={() => setEditing(false)}
          onApply={(choice) => {
            onChange(
              choice.inherit
                ? { runner: null, model: null, effort: null }
                : { runner: choice.runner, model: choice.model || null, effort: choice.effort || null },
            );
            setEditing(false);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * docs/specs/benchmark.md. One configuration of a benchmark, with the same dialog. It has no default to
 * keep: an empty model is the default model of its runner. `secretNames` holds the keys of the product.
 */
export function ConfigurationRow({
  title,
  value,
  onChange,
  secretNames,
  onAddKey,
}: {
  title: string;
  value: { runner: Runner; model: string | null; effort: string | null };
  onChange: (next: { runner: Runner; model: string | null; effort: string | null }) => void;
  secretNames: Set<string> | null;
  onAddKey: () => void;
}) {
  const opencode = useCatalog("opencode");
  const claude = useCatalog("claude");
  const catalogs: Record<Runner, Catalog | undefined> = { opencode: opencode.data, claude: claude.data };
  const [editing, setEditing] = useState(false);
  const found = lookup(catalogs[value.runner], value.runner, value.model ?? "");
  const name = found?.model.name ?? (value.model || DEFAULT_MODEL[value.runner]);
  const keys = value.model === null ? [] : keyNamesOf(value.runner, found?.provider ?? null);
  const missing = secretNames !== null && keys.length > 0 && !keys.some((key) => secretNames.has(key)) ? keys[0]! : null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <div className="min-w-0 flex-1">
        <span className="text-sm font-medium text-ink">{title}</span>
        <p className="text-sm text-body">
          {RUNNER_LABEL[value.runner]} · <span className="font-mono text-ink">{name}</span> · effort <span className="font-mono text-ink">{value.effort || DEFAULT_EFFORT}</span>
        </p>
        {missing ? (
          <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-warning">
            <TriangleAlert className="size-3.5" aria-hidden />
            needs <span className="font-mono">{missing}</span>
            <button type="button" className="underline underline-offset-2" onClick={onAddKey}>
              Add key
            </button>
          </p>
        ) : null}
      </div>
      <Button size="sm" onClick={() => setEditing(true)}>
        Change
      </Button>
      {editing ? (
        <PickerDialog
          target={{
            title,
            initial: { runner: value.runner, model: value.model ?? "", effort: value.effort ?? "", inherit: false },
            inherit: null,
            effort: { hint: "Empty takes the model default.", defaultLabel: "default" },
          }}
          catalogs={catalogs}
          loading={opencode.isPending || claude.isPending}
          secretNames={secretNames}
          onAddKey={onAddKey}
          onClose={() => setEditing(false)}
          onApply={(choice) => {
            onChange({ runner: choice.runner, model: choice.model || null, effort: choice.effort || null });
            setEditing(false);
          }}
        />
      ) : null}
    </div>
  );
}

function PickerDialog({
  target,
  catalogs,
  loading,
  secretNames,
  onAddKey,
  onApply,
  onClose,
}: {
  target: PickerTarget;
  catalogs: Record<Runner, Catalog | undefined>;
  loading: boolean;
  secretNames: Set<string> | null;
  onAddKey: (name: string) => void;
  onApply: (choice: Choice) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const listId = useId();
  const [inherit, setInherit] = useState(target.inherit !== null && target.initial.inherit);
  const [runner, setRunner] = useState<Runner>(target.initial.runner);
  const [model, setModel] = useState(target.initial.model);
  const [effort, setEffort] = useState(target.initial.effort);
  const [query, setQuery] = useState("");
  const catalog = catalogs[runner];
  const listed = lookup(catalog, runner, model);
  const [custom, setCustom] = useState(Boolean(model) && catalog?.available === true && listed === null);
  const [active, setActive] = useState(0);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  // What the role runs while it keeps the default: the default runner and model, when known.
  const effectiveRunner = inherit ? target.inherit?.runner : runner;
  const effectiveModel = inherit ? (target.inherit?.model ?? "") : model;
  const effective = effectiveRunner === undefined ? null : lookup(catalogs[effectiveRunner], effectiveRunner, effectiveModel);
  const efforts: string[] | null = effective
    ? effective.model.efforts
    : effectiveRunner === "claude"
      ? [...CLAUDE_EFFORTS]
      : null;
  const showEffort = target.effort !== null && (!inherit || target.inherit?.effort === true);

  const matches = useMemo(() => {
    if (!catalog?.available) return [] as { provider: Provider; model: Model }[];
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    const out: { provider: Provider; model: Model }[] = [];
    // The providers the product holds a key for come first, so the usual choice is at the top.
    const hasKey = (provider: Provider) => {
      const keys = keyNamesOf(runner, provider);
      return secretNames !== null && keys.some((name) => secretNames.has(name));
    };
    const ordered = [...catalog.providers].sort((a, b) => Number(hasKey(b)) - Number(hasKey(a)));
    for (const provider of ordered) {
      for (const m of provider.models) {
        const text = `${provider.name} ${provider.id} ${m.name} ${m.id}`.toLowerCase();
        if (terms.every((term) => text.includes(term))) out.push({ provider, model: m });
      }
    }
    return out;
  }, [catalog, query, runner, secretNames]);
  const shown = matches.slice(0, SHOWN);

  const choose = (entry: { provider: Provider; model: Model }) => {
    setModel(runnerModelOf(runner, entry.provider, entry.model));
    // An effort the new model does not take would fail the save.
    if (effort && !entry.model.efforts.includes(effort)) setEffort("");
  };

  const onListKey = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActive((i) => Math.max(0, Math.min(shown.length - 1, i + (event.key === "ArrowDown" ? 1 : -1))));
    } else if (event.key === "Enter" && shown[active]) {
      event.preventDefault();
      choose(shown[active]!);
    }
  };

  useEffect(() => {
    document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, listId]);

  const title = target.title;
  let lastProvider = "";

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="dialog m-auto flex max-h-[min(44rem,calc(100dvh-2rem))] w-[min(40rem,calc(100vw-2rem))] flex-col rounded-card border border-hairline-strong bg-panel p-0 text-body"
    >
      <div className="border-b border-hairline p-4">
        <h2 id={titleId} className="t-section">
          {title}
        </h2>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        {target.inherit !== null ? (
          <Switch checked={inherit} onCheckedChange={setInherit} label={target.inherit.label} />
        ) : null}

        {!inherit ? (
          <>
            <div role="radiogroup" aria-label="Runner" className="segmented">
              {RUNNERS.map((r) => (
                <button
                  key={r}
                  type="button"
                  role="radio"
                  aria-checked={runner === r}
                  className={cn("segment", runner === r && "segment-on")}
                  onClick={() => {
                    if (r === runner) return;
                    setRunner(r);
                    setModel("");
                    setEffort("");
                    setCustom(false);
                    setActive(0);
                  }}
                >
                  {RUNNER_LABEL[r]}
                </button>
              ))}
            </div>

            {catalog?.available && !custom ? (
              <div className="flex min-h-0 flex-col gap-2">
                <label className="relative block">
                  <span className="sr-only">Search models</span>
                  <Search
                    className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-mute"
                    aria-hidden
                  />
                  <Input
                    autoFocus
                    role="combobox"
                    aria-expanded
                    aria-controls={listId}
                    aria-activedescendant={shown[active] ? `${listId}-${active}` : undefined}
                    className="pl-9"
                    placeholder={runner === "claude" ? "Search Anthropic models" : "Search models or providers"}
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setActive(0);
                    }}
                    onKeyDown={onListKey}
                  />
                </label>
                <ul
                  id={listId}
                  role="listbox"
                  aria-label="Models"
                  className="max-h-72 overflow-y-auto rounded-control border border-hairline"
                >
                  <li
                    role="option"
                    aria-selected={!model}
                    className={cn("model-option", !model && "model-option-on")}
                    onClick={() => {
                      setModel("");
                      setEffort("");
                    }}
                  >
                    <span className="flex-1">{DEFAULT_MODEL[runner]}</span>
                    {!model ? <Check className="size-4 text-accent-text" aria-hidden /> : null}
                  </li>
                  {shown.map((entry, index) => {
                    const id = runnerModelOf(runner, entry.provider, entry.model);
                    const header = entry.provider.id !== lastProvider;
                    lastProvider = entry.provider.id;
                    const keys = keyNamesOf(runner, entry.provider);
                    const hasKey =
                      secretNames === null || keys.length === 0 || keys.some((name) => secretNames.has(name));
                    return (
                      <li key={id} role="presentation">
                        {header ? (
                          <div className="flex flex-wrap items-center gap-2 border-t border-hairline bg-raised/60 px-3 py-1.5 text-xs first:border-t-0">
                            <span className="font-medium text-ink">{entry.provider.name}</span>
                            {keys[0] ? (
                              hasKey ? (
                                <span className="text-success">
                                  key{" "}
                                  <span className="font-mono">
                                    {keys.find((name) => secretNames?.has(name)) ?? keys[0]}
                                  </span>{" "}
                                  ✓
                                </span>
                              ) : (
                                <span className="flex items-center gap-1.5 text-warning">
                                  needs <span className="font-mono">{keys[0]}</span>
                                  <button
                                    type="button"
                                    className="underline underline-offset-2"
                                    onClick={() => onAddKey(keys[0]!)}
                                  >
                                    Add key
                                  </button>
                                </span>
                              )
                            ) : null}
                          </div>
                        ) : null}
                        <div
                          id={`${listId}-${index}`}
                          role="option"
                          aria-selected={model === id}
                          className={cn(
                            "model-option",
                            model === id && "model-option-on",
                            index === active && "model-option-active",
                          )}
                          onMouseEnter={() => setActive(index)}
                          onClick={() => choose(entry)}
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-ink">{entry.model.name}</span>
                            <span className="block truncate font-mono text-xs text-mute">{id}</span>
                          </span>
                          <span className="hidden shrink-0 text-right text-xs text-mute sm:block">
                            {formatTokens(entry.model.contextTokens)
                              ? `${formatTokens(entry.model.contextTokens)} ctx · `
                              : ""}
                            {formatCost(entry.model.costInput)}/{formatCost(entry.model.costOutput)}
                            {entry.model.efforts.length > 0 ? " · effort" : ""}
                          </span>
                          {model === id ? <Check className="size-4 shrink-0 text-accent-text" aria-hidden /> : null}
                        </div>
                      </li>
                    );
                  })}
                  {matches.length > SHOWN ? (
                    <li className="px-3 py-2 text-xs text-mute">
                      {matches.length - SHOWN} more. Type to narrow the list.
                    </li>
                  ) : null}
                  {matches.length === 0 ? <li className="px-3 py-2 text-xs text-mute">No model matches.</li> : null}
                </ul>
                <p className="text-xs text-mute">
                  Prices are US dollars per million input and output tokens, from models.dev.
                </p>
              </div>
            ) : loading ? (
              <p className="text-sm text-mute">Loading the model catalog…</p>
            ) : (
              <Field
                label="Model id"
                hint={runner === "opencode" ? "provider/model." : "opus, sonnet, haiku, fable or a full claude-* id."}
              >
                {(props) => (
                  <Input
                    {...props}
                    mono
                    autoFocus
                    placeholder={runner === "opencode" ? "provider/model" : "claude-sonnet-5-5"}
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                  />
                )}
              </Field>
            )}
            {catalog?.available ? (
              <button
                type="button"
                className="self-start text-xs text-mute underline underline-offset-2"
                onClick={() => setCustom((c) => !c)}
              >
                {custom ? "Pick from the list" : "Use a model id not in the list"}
              </button>
            ) : null}
          </>
        ) : null}

        {showEffort && target.effort !== null ? (
          efforts === null ? (
            <Field label="Effort" hint={target.effort.hint}>
              {(props) => (
                <Input
                  {...props}
                  placeholder="low, high, max"
                  value={effort}
                  onChange={(e) => setEffort(e.target.value)}
                />
              )}
            </Field>
          ) : efforts.length === 0 ? (
            <p className="text-sm text-mute">This model takes no reasoning effort.</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              <span className="t-label">Effort</span>
              <div role="radiogroup" aria-label="Effort" className="segmented flex-wrap">
                {["", ...efforts].map((value) => (
                  <button
                    key={value || "default"}
                    type="button"
                    role="radio"
                    aria-checked={effort === value}
                    className={cn("segment", effort === value && "segment-on")}
                    onClick={() => setEffort(value)}
                  >
                    {value || target.effort?.defaultLabel}
                  </button>
                ))}
              </div>
            </div>
          )
        ) : null}
        {showEffort && efforts !== null && effort && !efforts.includes(effort) ? (
          <p className="text-sm text-warning">The effort {effort} does not fit this model. Pick one above.</p>
        ) : null}
      </div>
      <div className="flex justify-end gap-2 border-t border-hairline px-4 py-3">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          onClick={() => onApply({ runner, model: model.trim(), effort: effort.trim(), inherit })}
        >
          Use these
        </Button>
      </div>
    </dialog>
  );
}
