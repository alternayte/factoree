import type { GitHubTokenProvider } from "~/domain/products/github-token-provider.js";
import type { GitHubRepositoryEndpoint } from "~/domain/context/context-source-configuration.js";
import type { GitHubRepositoryAccess } from "~/domain/context/github-repository-source.js";
import { GitHubRepositoryAccessError } from "~/domain/context/github-repository-source.js";
import type { RepositoryCredential } from "./git-repository-reader.js";
import { signGitHubAppJwt, type GitHubAppCredentials } from "./app-token-provider.js";

export interface GitHubRepositoryInstallationsOptions {
  credentials: () => Promise<GitHubAppCredentials>;
  tokens: GitHubTokenProvider;
  /** The web origin of the install's GitHub, such as `https://github.com`. */
  webBaseUrl: () => Promise<string>;
  /** The GitHub installation ids that belong to one tenant. */
  tenantInstallations: (tenantId: string) => Promise<string[]>;
  fetch?: typeof fetch;
  now?: () => number;
}

/**
 * docs/specs/github-repository-context-source.md. Finds the installation of the GitHub App on one
 * repository with the App JWT, and accepts it only when it belongs to the tenant: the tenant is the
 * boundary, so no tenant reads another tenant's repository through the shared App.
 */
export class GitHubRepositoryInstallations implements GitHubRepositoryAccess {
  constructor(private readonly options: GitHubRepositoryInstallationsOptions) {}

  async credentialFor(tenantId: string, repository: GitHubRepositoryEndpoint): Promise<RepositoryCredential> {
    const web = new URL(await this.options.webBaseUrl()).origin;
    if (repository.origin !== web) {
      throw new GitHubRepositoryAccessError(
        `${repository.origin}/${repository.fullName} is not on ${web}, the host of the GitHub App of this install.`,
      );
    }
    const installation = await this.installationOf(repository.fullName);
    const owned = await this.options.tenantInstallations(tenantId);
    if (!owned.includes(installation)) {
      throw new GitHubRepositoryAccessError(
        `The GitHub App installation that reaches ${repository.fullName} belongs to no installation of this workspace.`,
      );
    }
    return {
      origin: repository.origin,
      tokens: this.options.tokens,
      githubInstallationId: installation,
      installations: { [repository.fullName.toLowerCase()]: installation },
    };
  }

  private async installationOf(fullName: string): Promise<string> {
    const credentials = await this.options.credentials();
    const base = credentials.apiBaseUrl.replace(/\/+$/, "");
    const now = this.options.now?.() ?? Date.now();
    let response: Response;
    try {
      response = await (this.options.fetch ?? fetch)(`${base}/repos/${fullName}/installation`, {
        headers: {
          authorization: `Bearer ${signGitHubAppJwt(credentials.appId, credentials.privateKey, now)}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
        },
      });
    } catch (cause) {
      throw new GitHubRepositoryAccessError(`GitHub could not be reached to find the installation of ${fullName}.`, { cause });
    }
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined);
      throw new GitHubRepositoryAccessError(
        `The GitHub App is not installed on ${fullName}, or the repository does not exist. Add the repository to the App installation.`,
      );
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new GitHubRepositoryAccessError(`GitHub answered ${response.status} for the installation of ${fullName}.`);
    }
    const body = (await response.json()) as { id?: unknown };
    if (typeof body.id !== "number" && typeof body.id !== "string") {
      throw new GitHubRepositoryAccessError(`GitHub named no installation for ${fullName}.`);
    }
    return String(body.id);
  }
}
