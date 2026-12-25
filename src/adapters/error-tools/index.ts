import type { ErrorTool } from "~/domain/error-watch/error-tool.js";
import { ErrorToolError } from "~/domain/error-watch/error-tool.js";
import { errorSourceInputSchema, TOOL_LABELS } from "~/domain/error-watch/source-settings.js";
import { resolveSignalHeaders, signalHeaderSecrets, type SignalHeader } from "~/domain/retro/signal-headers.js";
import type { ErrorSourceRecord } from "~/domain/error-watch/error-watch.js";
import { DatadogTool } from "./datadog-tool.js";
import { NewRelicTool } from "./newrelic-tool.js";
import { SentryTool } from "./sentry-tool.js";

/** Opens the tool of one source. `secret` reads a product secret, and the key stays in this process. */
export type OpenErrorTool = (
  source: Pick<ErrorSourceRecord, "name" | "tool" | "settings" | "secrets" | "environments" | "serviceRules" | "enabled">,
  secret: (name: string) => Promise<string | null>,
) => Promise<ErrorTool>;

export const openErrorTool: OpenErrorTool = async (source, secret) => {
  const parsed = errorSourceInputSchema.safeParse({
    name: source.name,
    tool: source.tool,
    settings: source.settings,
    secrets: source.secrets,
    environments: source.environments,
    serviceRules: source.serviceRules,
    enabled: source.enabled,
  });
  if (!parsed.success) throw new ErrorToolError(`The stored settings of the error source are not valid: ${parsed.error.issues[0]?.message ?? "unknown"}.`);
  const input = parsed.data;
  /** The rules and the secrets of docs/specs/signal-source-headers.md, with the missing secret as the reason. */
  const signIn = async (headers: readonly SignalHeader[]): Promise<Record<string, string>> => {
    const values = new Map<string, string | null>();
    for (const name of signalHeaderSecrets(headers)) {
      const value = await secret(name);
      if (value === null || value.trim() === "") throw new ErrorToolError(`The product holds no secret ${name}. Enter it again in the ${TOOL_LABELS[input.tool]} source, under Error sources.`, `the product secret ${name}`);
      values.set(name, value);
    }
    try {
      return (await resolveSignalHeaders(headers, (name) => Promise.resolve(values.get(name) ?? null))).headers;
    } catch (error) {
      throw new ErrorToolError(error instanceof Error ? error.message : String(error));
    }
  };
  switch (input.tool) {
    case "sentry":
      return new SentryTool(input.settings, await signIn([{ name: "Authorization", value: `Bearer {secret:${input.secrets.token}}` }]), input.environments);
    case "datadog":
      return new DatadogTool(input.settings, await signIn([{ name: "DD-API-KEY", value: `{secret:${input.secrets.apiKey}}` }, { name: "DD-APPLICATION-KEY", value: `{secret:${input.secrets.applicationKey}}` }]), input.environments);
    case "newrelic":
      return new NewRelicTool(input.settings, await signIn([{ name: "API-Key", value: `{secret:${input.secrets.apiKey}}` }]), input.environments);
  }
};
