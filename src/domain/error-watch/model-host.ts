import { claudeApiHostOf, type ResolvedRoleSettings } from "~/domain/products/agent-settings.js";
import type { RawCatalog } from "~/domain/products/model-catalog.js";

/** The API host of the providers whose catalog entry names none. */
const PROVIDER_HOSTS: Record<string, string> = {
  anthropic: "api.anthropic.com",
  openai: "api.openai.com",
  google: "generativelanguage.googleapis.com",
  xai: "api.x.ai",
  mistral: "api.mistral.ai",
  groq: "api.groq.com",
  cohere: "api.cohere.com",
  togetherai: "api.together.xyz",
  perplexity: "api.perplexity.ai",
  deepinfra: "api.deepinfra.com",
  cerebras: "api.cerebras.ai",
};

const hostOf = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  try {
    return new URL(value).hostname || null;
  } catch {
    return null;
  }
};

/**
 * docs/specs/error-watch.md, DI-21.603. The one host that an investigator session reaches, or null when
 * Factoree does not know the host of the model. A session with no model has no known host on opencode,
 * because its CLI chooses the provider.
 */
export const investigatorModelHost = (role: ResolvedRoleSettings, environment: Record<string, string>, catalog: RawCatalog | null): string | null => {
  if (role.runner === "claude") return claudeApiHostOf(environment);
  if (role.model === null) return null;
  const [providerId = "", ...rest] = role.model.split("/");
  const provider = catalog?.[providerId];
  const model = provider?.models?.[rest.join("/")]?.["provider"] as { api?: unknown } | undefined;
  return hostOf(model?.api) ?? hostOf(provider?.["api"]) ?? PROVIDER_HOSTS[providerId] ?? null;
};
