import { BackstageCatalogClient } from "~/adapters/backstage/backstage-catalog-client.js";
import type { RepositoryReader } from "~/adapters/github/git-repository-reader.js";
import { LlmsTxtClient } from "~/adapters/llms-txt/llms-txt-client.js";
import { McpJsonRpcClient } from "~/adapters/mcp/mcp-json-rpc-client.js";
import { BackstageContextSource } from "~/domain/context/backstage-source.js";
import type {
  BackstageSourceSettings,
  ContextSourceKind,
  GitHubRepositorySourceSettings,
  LlmsTxtSourceSettings,
  McpSourceSettings,
} from "~/domain/context/context-source-configuration.js";
import type { ContextSourceFactory } from "~/domain/context/context-source-provider.js";
import { GitHubRepositoryContextSource, type GitHubRepositoryAccess } from "~/domain/context/github-repository-source.js";
import { LlmsTxtContextSource } from "~/domain/context/llms-txt-source.js";
import { McpContextSource } from "~/domain/context/mcp-source.js";
import { buildActionPolicy } from "~/domain/policy/action-policy.js";

/**
 * DI-5.1. One factory per configured context source kind. The worker builds a run's sources with
 * them, and the API builds the context gateway's sources with them (docs/specs/refiner-context-search.md),
 * so both read a source the same way.
 */
export const contextSourceFactories = (dependencies: {
  repositoryReader: RepositoryReader;
  githubRepositoryAccess: GitHubRepositoryAccess;
}): Record<ContextSourceKind, ContextSourceFactory> => ({
  backstage: (record, credential) =>
    new BackstageContextSource({
      sourceId: record.sourceId,
      catalog: new BackstageCatalogClient({ endpoint: record.endpoint, token: credential }),
      settings: record.settings as BackstageSourceSettings,
    }),
  mcp: (record, credential) => {
    const settings = record.settings as McpSourceSettings;
    return new McpContextSource({
      sourceId: record.sourceId,
      settings,
      // SDD section 58. The allow list of this Project is the whole permission.
      policy: buildActionPolicy({ mcpAllowedTools: settings.allowedTools }),
      tools: new McpJsonRpcClient({ endpoint: record.endpoint, token: credential, fetch }),
    });
  },
  // docs/specs/external-context-delivery.md. The endpoint is the URL of the llms.txt file.
  llms_txt: (record, credential) =>
    new LlmsTxtContextSource({
      sourceId: record.sourceId,
      endpoint: record.endpoint,
      settings: record.settings as LlmsTxtSourceSettings,
      pages: new LlmsTxtClient({ endpoint: record.endpoint, token: credential }),
    }),
  // docs/specs/github-repository-context-source.md. A second repository, read through the GitHub
  // App of the tenant. It names no secret.
  github_repository: (record) =>
    new GitHubRepositoryContextSource({
      sourceId: record.sourceId,
      tenantId: record.tenantId,
      endpoint: record.endpoint,
      settings: record.settings as GitHubRepositorySourceSettings,
      reader: dependencies.repositoryReader,
      access: dependencies.githubRepositoryAccess,
    }),
});
