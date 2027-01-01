import { prProofSettingsSchema } from "~/http/admin/pr-proof.routes.js";
import type { z } from "zod";
import { ENV_DOCS } from "~/config/env-docs.js";
import { FACTOREE_CONFIG_SCHEMA, PRIVILEGE_KEYS, parseFactoreeConfig } from "~/domain/products/factoree-config.js";
import {
  CONFIG_DOCS,
  CONFIG_EXAMPLE,
  CONFIG_PREVIEW,
  PRIVILEGE_KEY_DOCS,
  STEP_DOCS,
  type ConfigPath,
} from "~/domain/products/factoree-config-docs.js";
import { PRODUCT_GOAL_MAX_BYTES } from "~/domain/products/product-registry.js";
import { defaultQaSettings, qaSettingsInputSchema } from "~/domain/qa-sweep/qa-settings.js";
import { DEFAULT_RISK_CAPS } from "~/domain/refinement/risk.js";
import { defaultRetroSettings, retroSettingsInputSchema } from "~/domain/retro/retro-settings.js";
import { selfRetroSettingsInputSchema } from "~/domain/self-retro/self-retro-settings.js";
import { DEFAULT_KILN_SANDBOX_SIZE } from "~/domain/settings/install-settings.js";
import { providerMaximum } from "~/domain/settings/sandbox-providers.js";
import { errorWatchSettingsSchema } from "~/http/admin/error-watch.routes.js";
import { productUpdateSchema } from "~/http/admin/products.routes.js";
import { installSettingsUpdateSchema, sandboxProviderCreateSchema } from "~/http/admin/schemas.js";
import {
  ERROR_WATCH_DOCS,
  INSTALL_SETTING_DOCS,
  PR_PROOF_DOCS,
  PRODUCT_SETTING_DOCS,
  QA_SWEEP_DOCS,
  RETRO_DOCS,
  ROLE_DOCS,
  SANDBOX_PROVIDER_DOCS,
  SELF_RETRO_DOCS,
  type SettingDoc,
} from "~/http/admin/settings-docs.js";
import { columnDefaults, fieldsOf, showDefault, type Field } from "./fields.js";
import { blocks, code, fence, previewNote, table, type Page } from "./markdown.js";

const DASH = "—";
const typeAndLimits = (field: Field, more?: string): string => {
  const limits = [field.limits, more ?? ""].filter((text) => text !== "").join("; ");
  return limits === "" ? field.type : `${field.type}; ${limits}`;
};

// ---- .factoree/config.yaml

/** The steps have their own table, and the commit types are one map. */
const withoutOmitted = (fields: Field[]): Field[] => fields.filter(({ path }) => !path.startsWith("accounts[].steps[]") && !path.startsWith("accounts[].check."));

const configDefault = (field: Field): string => (field.required ? "Required" : showDefault(field.fallback) || DASH);

const configMeaning = (path: string): string => {
  const meaning = CONFIG_DOCS[path as ConfigPath];
  if (meaning === undefined) throw new Error(`the config key ${path} has no text in factoree-config-docs.ts`);
  return `${meaning}${previewNote(CONFIG_PREVIEW[path as ConfigPath])}`;
};

export const configPage = (): Page => {
  parseFactoreeConfig(CONFIG_EXAMPLE);
  const fields = withoutOmitted(fieldsOf(FACTOREE_CONFIG_SCHEMA));
  const topLevel = fields.filter(({ path }) => !path.includes("."));
  const sections = topLevel.map((top) => {
    const nested = fields.filter(({ path }) => path !== top.path && [".", "["].includes(path.charAt(top.path.length)) && path.startsWith(top.path));
    const facts = top.required ? "Required." : nested.length > 0 || top.fallback === undefined ? "Optional." : `Optional. Default: ${showDefault(top.fallback)}.`;
    const type = nested.length > 0 && top.type === "block" ? "" : ` Type: ${typeAndLimits(top)}.`;
    return blocks(
      `## \`${top.path}\``,
      configMeaning(top.path),
      `${facts}${type}`,
      nested.length === 0
        ? null
        : table(
            ["Key", "Type and limits", "Default", "Meaning"],
            nested.map((field) => [code(field.path), typeAndLimits(field), configDefault(field), configMeaning(field.path)]),
          ),
      top.path === "accounts" ? blocks("The actions of a step:", table(["Action", "Meaning"], Object.entries(STEP_DOCS).map(([action, text]) => [code(action), text]))) : null,
    );
  });
  return {
    slug: "config-yaml",
    title: "The config.yaml file",
    description: "Every key of .factoree/config.yaml, with its type, default, limits and meaning, and a complete example.",
    body: blocks(
      "`.factoree/config.yaml` tells Factoree how to build, start and check one repository. A setup run writes it and opens a pull request with it. A run reads the file from the commit that it starts from. An unknown key makes the file invalid, and the message names the key. The block `agents` is the exception: Factoree accepts it and ignores it.",
      "## Example",
      fence("yaml", CONFIG_EXAMPLE),
      ...sections,
      "## Keys that a repository must not set",
      "An agent can write to the repository, so the file cannot raise a permission. The product owns these keys. A file that holds one of them is invalid.",
      table(["Key", "What it is"], PRIVILEGE_KEYS.map((key) => [code(key), PRIVILEGE_KEY_DOCS[key]])),
    ),
  };
};

// ---- settings

interface SettingGroup {
  /** Where the UI shows the settings, when it is not the place that the page names first. */
  intro?: string;
  schema: z.ZodType;
  docs: Record<string, SettingDoc>;
  fallbackOf: (path: string) => unknown;
  moreLimits?: Record<string, string>;
}

/** The default column text of a field that the database does not hold as it is. */
class Shown {
  constructor(readonly text: string) {}
}

const camel = (path: string): string => path.replaceAll(/\.(\w)/g, (_match, letter: string) => letter.toUpperCase());

/** Reads the default of a field from its column. A field with no column fails, so a renamed column cannot go stale. */
const columnOf =
  (model: string, columnName: (path: string) => string, special: Record<string, unknown> = {}) =>
  (path: string): unknown => {
    if (path in special) return special[path];
    const columns = columnDefaults(model);
    const name = [columnName(path), `${columnName(path)}Cipher`].find((candidate) => columns.has(candidate));
    if (name === undefined) throw new Error(`the setting ${path} has no column in ${model}`);
    return columns.get(name);
  };

const settingRow = (field: Field, doc: SettingDoc, group: SettingGroup): string[] => {
  const fallback = group.fallbackOf(field.path);
  return [
    doc.label === null ? "API only" : `**${doc.label}**`,
    code(field.path),
    typeAndLimits(field, group.moreLimits?.[field.path]),
    fallback instanceof Shown ? fallback.text : fallback === undefined ? "Required" : showDefault(fallback),
    `${doc.meaning}${previewNote(doc.preview)}`,
  ];
};

/** One heading per card of the UI. A block that only groups fields gives the first line of its card. */
const settingSections = (groups: readonly SettingGroup[]): string => {
  const sections = new Map<string, { intro: string[]; rows: string[][] }>();
  for (const group of groups) {
    for (const field of fieldsOf(group.schema)) {
      if (/^(runners|models|effort)\./.test(field.path)) continue;
      const doc = group.docs[field.path];
      if (doc === undefined) throw new Error(`the setting ${field.path} has no text in settings-docs.ts`);
      const section = sections.get(doc.section) ?? { intro: group.intro === undefined ? [] : [group.intro], rows: [] };
      sections.set(doc.section, section);
      if (field.block && doc.label === null) section.intro.push(`${doc.meaning}${previewNote(doc.preview)}`);
      else section.rows.push(settingRow(field, doc, group));
    }
  }
  return blocks(
    ...[...sections].map(([name, { intro, rows }]) => blocks(`## ${name}`, ...intro, table(["Setting", "API field", "Type and limits", "Default", "Meaning"], rows))),
  );
};

export const productSettingsPage = (): Page => {
  const perRole = new Shown("Not set");
  const caps = Object.entries(DEFAULT_RISK_CAPS).map(([label, level]) => `${code(label)}: ${code(level)}`);
  const qa = defaultQaSettings("", "");
  const retro = defaultRetroSettings("");
  const errorColumns: Record<string, string> = { minEvents: "errorMinEvents", dailyIssueCap: "errorDailyIssueCap", dailyCostCapUsd: "errorDailyCostCapUsd" };
  return {
    slug: "product-settings",
    title: "Product settings",
    description: "Every setting of a product, of its background work and of the workspace retro, with the API field, type, default and limits.",
    body: blocks(
      "You find the settings on the page of the product. Each member of the Linear workspace can read them, and an admin of the workspace can change them. The API field is the name in the HTTP API. A default is the value of a new product.",
      settingSections([
        {
          schema: productUpdateSchema,
          docs: PRODUCT_SETTING_DOCS,
          fallbackOf: columnOf("Product", camel, {
            name: undefined,
            skillRegistry: null,
            riskCaps: new Shown(caps.join(", ")),
            runners: perRole,
            models: perRole,
            effort: perRole,
          }),
          moreLimits: { productGoal: `at most ${String(PRODUCT_GOAL_MAX_BYTES / 1024)} KiB` },
        },
      ]),
      "## Roles",
      "Each role can have its own runner, model and effort. In the API, the key of the map is the role.",
      table(["Role", "What it does"], Object.entries(ROLE_DOCS).map(([role, text]) => [code(role), text])),
      settingSections([
        { schema: errorWatchSettingsSchema, docs: ERROR_WATCH_DOCS, fallbackOf: columnOf("Product", (path) => errorColumns[path] ?? path) },
        { schema: prProofSettingsSchema, docs: PR_PROOF_DOCS, fallbackOf: (path) => ({ mode: "off", failsCheck: false })[path] },
        { schema: qaSettingsInputSchema, docs: QA_SWEEP_DOCS, fallbackOf: (path) => qa[path as keyof typeof qa] },
        {
          intro: "These settings apply to the whole Linear workspace. You find them on the **Retro** page.",
          schema: retroSettingsInputSchema,
          docs: RETRO_DOCS,
          fallbackOf: (path) => retro[path as keyof typeof retro],
        },
      ]),
    ),
  };
};

export const installSettingsPage = (): Page => {
  const size = DEFAULT_KILN_SANDBOX_SIZE;
  const largest = (type: "kiln" | "e2b") => providerMaximum({ type, maxVcpus: null, maxMemoryMb: null, memoryBudgetMb: null });
  const installColumn = (path: string): string => camel(path.replace(/^objectStore\./, "transcriptS3.").replace(/^webSearch\./, ""));
  const locks = new Map<string, string[]>();
  for (const [name, doc] of Object.entries(ENV_DOCS)) if (doc.locks !== undefined) locks.set(doc.locks, [...(locks.get(doc.locks) ?? []), code(name)]);
  return {
    slug: "install-settings",
    title: "Install settings",
    description: "Every setting of a Factoree install, of its sandbox providers and of the self retro, with the API field, type, default and limits.",
    body: blocks(
      "You find the settings in **Install settings**. Only an install admin can change them: an admin of the Linear workspace that set up the install. A change applies with no restart.",
      "## Settings that the environment locks",
      "When one of these variables is set, it wins and the UI shows the control as locked.",
      table(["Control", "Variables"], [...locks].map(([control, names]) => [control, names.join(", ")])),
      settingSections([
        { schema: installSettingsUpdateSchema, docs: INSTALL_SETTING_DOCS, fallbackOf: columnOf("InstallSettings", installColumn) },
        {
          schema: sandboxProviderCreateSchema,
          docs: SANDBOX_PROVIDER_DOCS,
          fallbackOf: columnOf("SandboxProvider", camel, {
            vcpus: new Shown(`${code(String(size.vcpus))} for Kiln and E2B`),
            memoryMb: new Shown(`${code(String(size.memoryMb))} for Kiln and E2B`),
            maxVcpus: new Shown(`${code(String(largest("kiln").vcpus))} for Kiln, ${code(String(largest("e2b").vcpus))} for E2B`),
            maxMemoryMb: new Shown(`The memory budget for Kiln, ${code(String(largest("e2b").memoryMb))} for E2B`),
          }),
        },
        {
          schema: selfRetroSettingsInputSchema,
          docs: SELF_RETRO_DOCS,
          fallbackOf: columnOf("InstallSettings", (path) => (path === "upstreamReports" ? path : `selfRetro${path.charAt(0).toUpperCase()}${path.slice(1)}`)),
        },
      ]),
    ),
  };
};

