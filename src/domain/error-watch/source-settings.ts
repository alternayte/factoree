import { z } from "zod";
import { REPOSITORY_SLUG } from "~/domain/refinement/work-item.js";
import { ERROR_TOOLS, type ErrorToolName } from "./error-watch.js";

/** docs/specs/error-watch.md. What each tool needs beside its environments and its service rules. */
export const NEWRELIC_REGIONS = ["us", "eu"] as const;
/** The Datadog sites, by the host that the API of the site has after `api.`. */
export const DATADOG_SITES = ["datadoghq.com", "us3.datadoghq.com", "us5.datadoghq.com", "datadoghq.eu", "ap1.datadoghq.com", "ap2.datadoghq.com", "ddog-gov.com"] as const;

const attribute = z.string().regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,99}$/, "use letters, digits, dot, hyphen and underscore");

export const newRelicSettingsSchema = z
  .object({
    region: z.enum(NEWRELIC_REGIONS),
    accountId: z.number().int().positive(),
    /** New Relic has no one field for the environment, so the operator names the attribute that holds it. */
    environmentAttribute: attribute.default("tags.environment"),
  })
  .strict();
export type NewRelicSettings = z.infer<typeof newRelicSettingsSchema>;

export const sentrySettingsSchema = z
  .object({
    /** `https://us.sentry.io`, `https://de.sentry.io` or the URL of a self-hosted Sentry. */
    url: z.url({ protocol: /^https?$/ }).refine((value) => new URL(value).username === "" && new URL(value).search === "", "use a URL with no credential and no query"),
    organization: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/, "use the slug of the organization"),
  })
  .strict();
export type SentrySettings = z.infer<typeof sentrySettingsSchema>;

export const datadogSettingsSchema = z.object({ site: z.enum(DATADOG_SITES) }).strict();
export type DatadogSettings = z.infer<typeof datadogSettingsSchema>;

const secretName = z.string().regex(/^[A-Z][A-Z0-9_]{0,99}$/, "name a product secret in capitals");

export const serviceRuleSchema = z
  .object({
    service: z.string().trim().min(1).max(200),
    repository: z.string().regex(REPOSITORY_SLUG, "use owner/repository"),
  })
  .strict();

const common = {
  name: z.string().trim().min(1).max(60).regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/, "use letters, digits, spaces, dot, underscore and hyphen"),
  environments: z.array(z.string().trim().min(1).max(100).regex(/^[^\s"'\\,()]+$/, "use the name of the environment, with no space or quote")).min(1).max(10).default(["production"]),
  serviceRules: z.array(serviceRuleSchema).max(200).default([]),
  enabled: z.boolean().default(true),
};

export const errorSourceInputSchema = z.discriminatedUnion("tool", [
  z.object({ ...common, tool: z.literal("newrelic"), settings: newRelicSettingsSchema, secrets: z.object({ apiKey: secretName }).strict() }).strict(),
  z.object({ ...common, tool: z.literal("sentry"), settings: sentrySettingsSchema, secrets: z.object({ token: secretName }).strict() }).strict(),
  z.object({ ...common, tool: z.literal("datadog"), settings: datadogSettingsSchema, secrets: z.object({ apiKey: secretName, applicationKey: secretName }).strict() }).strict(),
]);
export type ErrorSourceInput = z.infer<typeof errorSourceInputSchema>;

export const isErrorTool = (value: string): value is ErrorToolName => (ERROR_TOOLS as readonly string[]).includes(value);

export const TOOL_LABELS: Record<ErrorToolName, string> = { newrelic: "New Relic", sentry: "Sentry", datadog: "Datadog" };
