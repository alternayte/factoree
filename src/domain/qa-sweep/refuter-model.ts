import { hasClaudeCredential, resolveRole, type ProductAgentSettings, type ResolvedRoleSettings } from "~/domain/products/agent-settings.js";
import { catalogFor, type RawCatalog } from "~/domain/products/model-catalog.js";

/** The names that a model id carries, by the family that trained it. */
const FAMILIES: ReadonlyArray<[string, RegExp]> = [
  ["anthropic", /claude/i],
  ["openai", /gpt|codex|(^|\/)o\d/i],
  ["google", /gemini|gemma/i],
  ["xai", /grok/i],
  ["mistral", /mistral|devstral|codestral|magistral/i],
  ["deepseek", /deepseek/i],
  ["alibaba", /qwen/i],
  ["moonshotai", /kimi/i],
  ["zai", /glm/i],
];

/** The family of a model, or null when Factoree cannot tell it. */
export const familyOf = (role: Pick<ResolvedRoleSettings, "runner" | "model">): string | null => {
  if (role.runner === "claude") return "anthropic";
  if (role.model === null) return null;
  return FAMILIES.find(([, pattern]) => pattern.test(role.model!))?.[0] ?? role.model.split("/")[0] ?? null;
};

/** The providers that sell the models of one family with one key, in the order Factoree tries them. */
const DIRECT_PROVIDERS = ["openai", "google", "xai", "mistral", "deepseek"] as const;
const MAX_INPUT_USD = 5;
const NEWEST_WINDOW_MS = 180 * 24 * 60 * 60_000;

/** The strongest reasoning model among the newest ones of a provider. The price is the sign of its size. */
const strongModelOf = (catalog: RawCatalog, providerId: string): string | null => {
  const provider = catalog[providerId];
  const models = provider === undefined ? [] : (catalogFor({ [providerId]: provider }, "opencode")[0]?.models ?? []);
  const priced = models.filter((model) => model.reasoning && model.costInput !== null && model.costInput <= MAX_INPUT_USD && model.releaseDate !== null);
  const newest = Math.max(...priced.map((model) => Date.parse(model.releaseDate!)));
  const [best] = priced
    .filter((model) => newest - Date.parse(model.releaseDate!) <= NEWEST_WINDOW_MS)
    .sort((left, right) => right.costInput! - left.costInput! || right.releaseDate!.localeCompare(left.releaseDate!));
  return best === undefined ? null : `${providerId}/${best.id}`;
};

/**
 * docs/specs/qa-sweep.md, DI-21.619. What the refuter runs. The settings of the product win. With none,
 * it takes a model of another family than the explorer when the product holds a key for one, because a
 * second model finds errors that the first one repeats.
 */
export const refuterRoleOf = (product: ProductAgentSettings, environment: Record<string, string>, catalog: RawCatalog | null): ResolvedRoleSettings => {
  const own = resolveRole(product, "refuter");
  if (product.runners.refuter !== null || product.models.refuter !== null) return own;
  const explorer = familyOf(resolveRole(product, "explorer"));
  // An effort belongs to the model that the operator saw, so another model takes none.
  if (explorer !== "anthropic" && explorer !== null && hasClaudeCredential(environment)) return { runner: "claude", model: null, effort: null };
  if (explorer === null || catalog === null) return own;
  for (const providerId of DIRECT_PROVIDERS) {
    if (providerId === explorer || !(catalog[providerId]?.env ?? []).some((name) => (environment[name] ?? "") !== "")) continue;
    const model = strongModelOf(catalog, providerId);
    if (model !== null) return { runner: "opencode", model, effort: null };
  }
  return own;
};
