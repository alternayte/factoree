import type { ErrorTool } from "~/domain/error-watch/error-tool.js";
import { ErrorToolError } from "~/domain/error-watch/error-tool.js";
import { errorSourceInputSchema, TOOL_LABELS } from "~/domain/error-watch/source-settings.js";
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
  const key = async (name: string): Promise<string> => {
    const value = (await secret(name))?.trim();
    if (value === undefined || value === "") throw new ErrorToolError(`The product holds no secret ${name}. Add it as a service credential for ${TOOL_LABELS[input.tool]}.`, `the product secret ${name}`);
    // A header holds visible ASCII only. The message names the secret and never its value.
    if (!/^[\x21-\x7e]+$/.test(value)) throw new ErrorToolError(`The product secret ${name} holds a character that no header can carry, such as a line break.`);
    return value;
  };
  switch (input.tool) {
    case "sentry":
      return new SentryTool(input.settings, await key(input.secrets.token), input.environments);
    case "datadog":
      return new DatadogTool(input.settings, { apiKey: await key(input.secrets.apiKey), applicationKey: await key(input.secrets.applicationKey) }, input.environments);
    case "newrelic":
      return new NewRelicTool(input.settings, await key(input.secrets.apiKey), input.environments);
  }
};
