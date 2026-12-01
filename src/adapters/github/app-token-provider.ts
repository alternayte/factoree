import { createPrivateKey, createSign } from "node:crypto";
import type { GitHubTokenOptions, GitHubTokenProvider, GitHubTokenScope } from "~/domain/products/github-token-provider.js";

/** Refresh under this margin. A long operation must not race the expiry boundary. */
const REFRESH_MARGIN_MS = 300_000;

export class GitHubAppAuthError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly githubInstallationId: string,
    /** The repository names the mint asked for, or absent for every repository of the installation. */
    readonly repositories?: readonly string[],
    /** The `message` GitHub answered with, such as which repository is not accessible. */
    readonly githubMessage?: string,
  ) {
    super(message);
    this.name = "GitHubAppAuthError";
  }
}

const base64Url = (input: Buffer): string =>
  input.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/**
 * A canonical key for a scope, independent of the order its fields were written in. Ruling 2
 * requires the cache key to include the scope, so a cached write-scoped token can never answer a
 * read request. Two scopes with the same fields in a different order must resolve to one entry.
 */
const scopeKey = (scope: GitHubTokenScope | undefined): string =>
  JSON.stringify(
    Object.entries(scope ?? {}).sort(([left], [right]) => left.localeCompare(right)),
  );

/**
 * The repository names GitHub expects: the name without the owner, because an installation
 * belongs to one account. Sorted and unique, so one set always gives one key.
 */
const repositoryNames = (repositories: readonly string[] | undefined): string[] | undefined =>
  repositories === undefined
    ? undefined
    : [...new Set(repositories.map((full) => full.split("/").pop() ?? full))].sort();

/** The cache key and the in-flight key of one installation, mixed with one scope and one repository set. */
const cacheKey = (
  githubInstallationId: string,
  scope: GitHubTokenScope | undefined,
  repositories: string[] | undefined,
): string => `${githubInstallationId}::${scopeKey(scope)}::${(repositories ?? ["*"]).join(",")}`;

type CacheEntry = { token: string; expiresAtMs: number };

/** The App identity. docs/specs/release-0-1-0.md: the install settings hold it. */
export interface GitHubAppCredentials {
  appId: string;
  /** The PEM of the App private key. */
  privateKey: string;
  apiBaseUrl: string;
}

/** The fields a `GitHubAppTokenProvider` needs to mint a token for one installation. */
export interface GitHubAppTokenProviderOptions {
  /** Read for each mint, so a changed App identity applies with no restart. */
  credentials: () => Promise<GitHubAppCredentials>;
  fetch?: typeof fetch;
  now?: () => number;
}

/** Signs the App JWT. `iat` is backdated against clock skew. `exp` sits inside the ten-minute ceiling. */
export const signGitHubAppJwt = (appId: string, privateKeyPem: string, nowMs: number): string => {
  const header = base64Url(Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const seconds = Math.floor(nowMs / 1000);
  const payload = base64Url(Buffer.from(JSON.stringify({ iat: seconds - 60, exp: seconds + 540, iss: appId })));
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  signer.end();
  return `${header}.${payload}.${base64Url(signer.sign(createPrivateKey(privateKeyPem)))}`;
};

/**
 * Mints a GitHub App installation access token. The provider signs a short-lived App JWT with
 * `node:crypto`, then exchanges it for a token scoped to one installation. It caches the minted
 * token per installation and refreshes it before the five-minute margin runs out, because a long
 * operation must not race the expiry boundary.
 *
 * The provider never holds a token at construction. The caller passes the installation id on
 * every call, because a held token belongs to one installation and reads another.
 */
export class GitHubAppTokenProvider implements GitHubTokenProvider {
  private readonly cache = new Map<string, CacheEntry>();
  /** A mint in flight for one installation. A second concurrent call awaits it, rather than minting again. */
  private readonly inflight = new Map<string, Promise<CacheEntry>>();
  /**
   * docs/specs/secret-in-patch.md, DI-21.285. Every token minted per installation until it expires. A
   * refresh replaces the cache entry of a key while the older token still works, so the cache alone
   * would forget a live token.
   */
  private readonly minted = new Map<string, CacheEntry[]>();

  constructor(private readonly options: GitHubAppTokenProviderOptions) {}

  async tokenForInstallation(
    githubInstallationId: string,
    scope?: GitHubTokenScope,
    repositories?: readonly string[],
    options?: GitHubTokenOptions,
  ): Promise<string> {
    const now = this.options.now?.() ?? Date.now();
    const names = repositoryNames(repositories);
    const key = cacheKey(githubInstallationId, scope, names);
    const margin = Math.max(REFRESH_MARGIN_MS, options?.minRemainingMs ?? 0);
    const cached = this.cache.get(key);
    if (cached !== undefined && cached.expiresAtMs - now > margin) return cached.token;

    const existing = this.inflight.get(key);
    if (existing !== undefined) {
      const minted = await existing;
      if (minted.expiresAtMs - now > margin) return minted.token;
    }

    const mintPromise = this.mint(githubInstallationId, now, scope, names).finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, mintPromise);

    const minted = await mintPromise;
    this.cache.set(key, minted);
    const live = (this.minted.get(githubInstallationId) ?? []).filter((entry) => entry.expiresAtMs > now);
    this.minted.set(githubInstallationId, [...live, minted]);
    return minted.token;
  }

  /** docs/specs/secret-in-patch.md. Every token this provider minted for one installation that has not expired. */
  mintedTokens(githubInstallationId: string): string[] {
    const now = this.options.now?.() ?? Date.now();
    return (this.minted.get(githubInstallationId) ?? []).filter((entry) => entry.expiresAtMs > now).map((entry) => entry.token);
  }

  private async mint(
    githubInstallationId: string,
    nowMs: number,
    scope: GitHubTokenScope | undefined,
    repositories: string[] | undefined,
  ): Promise<CacheEntry> {
    const credentials = await this.options.credentials();
    const base = credentials.apiBaseUrl.replace(/\/+$/, "");
    const url = `${base}/app/installations/${githubInstallationId}/access_tokens`;
    const fetchImpl = this.options.fetch ?? fetch;
    const response = await fetchImpl(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${signGitHubAppJwt(credentials.appId, credentials.privateKey, nowMs)}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(scope === undefined && repositories === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(scope === undefined && repositories === undefined
        ? {}
        : {
            body: JSON.stringify({
              ...(scope === undefined ? {} : { permissions: scope }),
              ...(repositories === undefined ? {} : { repositories }),
            }),
          }),
    });
    if (response.status !== 201) {
      // GitHub answers 422 both for a permission the installation lacks and for a repository it
      // cannot read, and only its message tells which.
      let githubMessage: string | undefined;
      try {
        const answer = (await response.json()) as { message?: unknown };
        if (typeof answer.message === "string" && answer.message.length > 0) githubMessage = answer.message.slice(0, 300);
      } catch {
        githubMessage = undefined;
      }
      throw new GitHubAppAuthError(
        `the GitHub API answered ${String(response.status)} while it minted a token for installation ${githubInstallationId}` +
          (githubMessage === undefined ? "" : `: ${githubMessage}`),
        response.status,
        githubInstallationId,
        repositories,
        githubMessage,
      );
    }
    const body = (await response.json()) as { token?: unknown; expires_at?: unknown };
    if (typeof body.token !== "string" || typeof body.expires_at !== "string") {
      throw new GitHubAppAuthError(
        `the GitHub API returned no token for installation ${githubInstallationId}`,
        null,
        githubInstallationId,
      );
    }
    return { token: body.token, expiresAtMs: Date.parse(body.expires_at) };
  }
}
