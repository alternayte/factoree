import { z } from "zod";
import { AUTHORITY_CLASSES, type AuthorityClass } from "./authority.js";

/**
 * SDD section 53 requires a `ContextSourceConfiguration` entity. SDD section 17 fixes the source
 * list of Version 1. Linear and the GitHub repositories are always present and need no row, so a
 * row configures a Backstage catalog, a generic MCP server, or an llms.txt file
 * (docs/specs/external-context-delivery.md).
 */
export const CONTEXT_SOURCE_KINDS = ["backstage", "mcp", "llms_txt", "github_repository"] as const;

export type ContextSourceKind = (typeof CONTEXT_SOURCE_KINDS)[number];

/** The identifiers the built-in sources own. A configuration must not shadow one. */
/** docs/specs/error-watch.md. The production error behind the issue of a run. */
export const PRODUCTION_ERROR_SOURCE_ID = "production-error";

export const RESERVED_CONTEXT_SOURCE_IDS = ["linear", "repository", PRODUCTION_ERROR_SOURCE_ID] as const;

const SOURCE_ID = /^[a-z0-9][a-z0-9._:-]*$/;

export class ContextSourceConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContextSourceConfigurationError";
  }
}

export const assertContextSourceId = (id: string): void => {
  if (!SOURCE_ID.test(id)) {
    throw new ContextSourceConfigurationError(
      `The context source identifier "${id}" must be lower case letters, digits, dot, colon, ` +
        "underscore, or hyphen, and must start with a letter or a digit.",
    );
  }
  if ((RESERVED_CONTEXT_SOURCE_IDS as readonly string[]).includes(id)) {
    throw new ContextSourceConfigurationError(
      `The context source identifier "${id}" is reserved for a built-in source.`,
    );
  }
};

/**
 * SDD section 18 forbids organization-wide unbounded retrieval by default, so every bound below
 * has a ceiling a configuration cannot raise.
 */
export const backstageSettingsSchema = z
  .object({
    kind: z.literal("backstage").default("backstage"),
    /**
     * The catalog entity to start from, as `component:default/name`. When it is null the source
     * finds the entity of the primary repository instead.
     */
    primaryComponent: z.string().min(1).nullable().default(null),
    maxEntities: z.number().int().min(1).max(200).default(50),
    includeOwnership: z.boolean().default(true),
  })
  .strict();

export const mcpSettingsSchema = z
  .object({
    kind: z.literal("mcp").default("mcp"),
    discoverTool: z.string().min(1),
    fetchTool: z.string().min(1),
    /**
     * SDD section 58. A tool call is denied unless this list names the tool. The two tools the
     * source calls are always added, because configuring a tool and forbidding it is a mistake,
     * not a policy.
     */
    allowedTools: z.array(z.string().min(1)).default([]),
    authority: z.enum(AUTHORITY_CLASSES as unknown as [string, ...string[]]).default(
      "prose_documentation",
    ),
    maxCandidates: z.number().int().min(1).max(100).default(20),
  })
  .strict();

/** docs/specs/external-context-delivery.md. The page caps a configuration can never raise past. */
export const LLMS_TXT_MAX_PAGES = 20;
export const LLMS_TXT_MAX_PAGE_BYTES = 1024 * 1024;

/**
 * docs/specs/external-context-delivery.md. An llms.txt source. The endpoint is the URL of the
 * llms.txt file itself. DI-5.11 gives prose documentation as the default authority.
 */
export const llmsTxtSettingsSchema = z
  .object({
    kind: z.literal("llms_txt").default("llms_txt"),
    authority: z.enum(AUTHORITY_CLASSES as unknown as [string, ...string[]]).default(
      "prose_documentation",
    ),
    maxPages: z.number().int().min(1).max(LLMS_TXT_MAX_PAGES).default(5),
    maxPageBytes: z.number().int().min(1).max(LLMS_TXT_MAX_PAGE_BYTES).default(256 * 1024),
  })
  .strict();

/** docs/specs/github-repository-context-source.md. A path or a glob relative to the repository root. */
const REPOSITORY_GLOB = z
  .string()
  .min(1)
  .max(300)
  .refine(
    (value) => !value.startsWith("/") && !value.startsWith("./") && !value.split("/").includes(".."),
    "must be relative to the repository root, with no leading ./",
  );

/**
 * docs/specs/github-repository-context-source.md. A second GitHub repository read through the
 * GitHub App of the tenant. `ref` null reads the default branch. `paths` limits the files, and
 * `authority` holds the globs of the Markdown files that carry architecture authority, as the
 * `context.authority` of a repository config does. The page caps are those of llms.txt.
 */
export const githubRepositorySettingsSchema = z
  .object({
    kind: z.literal("github_repository").default("github_repository"),
    ref: z.string().min(1).max(255).nullable().default(null),
    paths: z.array(REPOSITORY_GLOB).max(100).default([]),
    authority: z.array(REPOSITORY_GLOB).max(100).default([]),
    maxPages: z.number().int().min(1).max(LLMS_TXT_MAX_PAGES).default(5),
    maxPageBytes: z.number().int().min(1).max(LLMS_TXT_MAX_PAGE_BYTES).default(256 * 1024),
  })
  .strict();

export type GitHubRepositorySourceSettings = z.infer<typeof githubRepositorySettingsSchema>;

export type BackstageSourceSettings = z.infer<typeof backstageSettingsSchema>;

export interface LlmsTxtSourceSettings {
  kind: "llms_txt";
  authority: AuthorityClass;
  maxPages: number;
  maxPageBytes: number;
}

export interface McpSourceSettings {
  kind: "mcp";
  discoverTool: string;
  fetchTool: string;
  allowedTools: string[];
  authority: AuthorityClass;
  maxCandidates: number;
}

export type ContextSourceSettings =
  | BackstageSourceSettings
  | McpSourceSettings
  | LlmsTxtSourceSettings
  | GitHubRepositorySourceSettings;

const describeIssue = (issue: z.core.$ZodIssue): string => {
  const path = issue.path.length === 0 ? "settings" : issue.path.join(".");
  const keys = issue.code === "unrecognized_keys" ? ` (${issue.keys.join(", ")})` : "";
  return `${path}: ${issue.message}${keys}`;
};

/**
 * Validates the settings of one configuration row. SDD section 15 requires that an unknown key
 * fails validation, and the same rule is right here: a typo must never pass as a default.
 */
export const parseContextSourceSettings = (
  kind: ContextSourceKind,
  settings: unknown,
): ContextSourceSettings => {
  const schema =
    kind === "backstage"
      ? backstageSettingsSchema
      : kind === "mcp"
        ? mcpSettingsSchema
        : kind === "llms_txt"
          ? llmsTxtSettingsSchema
          : githubRepositorySettingsSchema;
  const parsed = schema.safeParse(settings ?? {});
  if (!parsed.success) {
    const detail = parsed.error.issues.map(describeIssue).join("; ");
    throw new ContextSourceConfigurationError(
      `The ${kind} context source settings are invalid: ${detail}`,
    );
  }
  if (parsed.data.kind === "backstage" || parsed.data.kind === "github_repository") return parsed.data;
  if (parsed.data.kind === "llms_txt") {
    return {
      kind: "llms_txt",
      authority: parsed.data.authority as AuthorityClass,
      maxPages: parsed.data.maxPages,
      maxPageBytes: parsed.data.maxPageBytes,
    };
  }
  const data = parsed.data;
  return {
    kind: "mcp",
    discoverTool: data.discoverTool,
    fetchTool: data.fetchTool,
    allowedTools: [...new Set([...data.allowedTools, data.discoverTool, data.fetchTool])].sort(),
    authority: data.authority as AuthorityClass,
    maxCandidates: data.maxCandidates,
  };
};

/**
 * The endpoint must be a URL an operator can repair now, not a fault inside a Run. SDD section 60:
 * a credential in the userinfo, the query or the fragment would reach a log line, an error message
 * and the Context Contract, so each is refused, and no message echoes the value.
 */
export const assertContextSourceEndpoint = (
  sourceId: string,
  endpoint: string,
  kind?: ContextSourceKind,
  secretName?: string | null,
): void => {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new ContextSourceConfigurationError(`The endpoint "${endpoint}" is not a valid URL.`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ContextSourceConfigurationError(
      `The endpoint of the context source "${sourceId}" must be an http or https URL.`,
    );
  }
  if (url.username !== "" || url.password !== "") {
    throw new ContextSourceConfigurationError(
      `The endpoint of the context source "${sourceId}" carries a user name or a ` +
        "password. Remove the credential from the URL, and name a Product secret instead.",
    );
  }
  if (url.search !== "" || url.hash !== "") {
    throw new ContextSourceConfigurationError(
      `The endpoint of the context source "${sourceId}" carries a query string or a ` +
        "fragment. An endpoint is a base address, and a credential belongs in a Product secret.",
    );
  }
  if (kind === "github_repository") {
    githubRepositoryOfEndpoint(sourceId, endpoint);
    // docs/specs/github-repository-context-source.md. The GitHub App reads the repository, so a
    // secret would be a second credential that nothing reads.
    if (secretName !== undefined && secretName !== null) {
      throw new ContextSourceConfigurationError(
        `The GitHub repository context source "${sourceId}" reads through the GitHub App and names no Product secret.`,
      );
    }
  }
};

/** docs/specs/github-repository-context-source.md. The repository an endpoint names. */
export interface GitHubRepositoryEndpoint {
  /** The web origin, such as `https://github.com`. */
  origin: string;
  /** The `owner/name` of the repository. */
  fullName: string;
  /** The clone URL. */
  cloneUrl: string;
}

const GITHUB_NAME = /^[A-Za-z0-9_.-]+$/;

/**
 * docs/specs/github-repository-context-source.md. The endpoint is `https://<host>/<owner>/<name>`:
 * the web address of one repository, with no `.git` and no further path.
 */
export const githubRepositoryOfEndpoint = (sourceId: string, endpoint: string): GitHubRepositoryEndpoint => {
  const refuse = (): never => {
    throw new ContextSourceConfigurationError(
      `The endpoint of the GitHub repository context source "${sourceId}" must be ` +
        "https://<host>/<owner>/<name>, the web address of one repository.",
    );
  };
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return refuse();
  }
  if (url.protocol !== "https:" || url.search !== "" || url.hash !== "" || url.username !== "" || url.password !== "") return refuse();
  const parts = url.pathname.replace(/\/+$/, "").split("/").slice(1);
  const [owner, name] = parts;
  if (parts.length !== 2 || owner === undefined || name === undefined) return refuse();
  if (!GITHUB_NAME.test(owner) || !GITHUB_NAME.test(name) || name.endsWith(".git")) return refuse();
  return { origin: url.origin, fullName: `${owner}/${name}`, cloneUrl: `${url.origin}/${owner}/${name}.git` };
};

export interface ContextSourceConfigurationRecord {
  id: string;
  tenantId: string;
  productId: string;
  /** The value `ContextSource.id()` returns for the built source. */
  sourceId: string;
  kind: ContextSourceKind;
  enabled: boolean;
  /** The base URL of the catalog, the MCP server URL, or the URL of the llms.txt file. */
  endpoint: string;
  /**
   * SDD section 30. A credential never lives in this row. The column names one `ProductSecret`
   * of the same Product, and the value is read at the moment the source is built.
   */
  secretName: string | null;
  settings: ContextSourceSettings;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateContextSourceConfigurationInput {
  tenantId: string;
  productId: string;
  sourceId: string;
  kind: ContextSourceKind;
  endpoint: string;
  enabled?: boolean;
  secretName?: string | null;
  settings?: unknown;
}

/** SDD section 52. Every method filters on the tenant. */
export interface ContextSourceConfigurationStore {
  put(input: CreateContextSourceConfigurationInput): Promise<ContextSourceConfigurationRecord>;
  list(tenantId: string, productId: string): Promise<ContextSourceConfigurationRecord[]>;
  remove(tenantId: string, productId: string, sourceId: string): Promise<boolean>;
  /**
   * DI-15.18. For each source of the Product, the time of the newest Context Contract that holds
   * an item from it. A source with no such item is absent from the map.
   */
  lastReads(tenantId: string, productId: string): Promise<Map<string, Date>>;
}
