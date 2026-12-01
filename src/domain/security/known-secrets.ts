import type { GitHubTokenProvider } from "~/domain/products/github-token-provider.js";
import { HOST_CREDENTIAL_SECRET_PREFIX } from "~/domain/products/host-credentials.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import type { KnownSecret } from "./secret-scan.js";

/**
 * docs/specs/secret-in-patch.md. The named set of secret values Factoree holds for one run, built
 * on the worker: every product secret by name (a runner credential and a host credential secret are
 * product secrets), and the GitHub tokens the worker minted for the run's installations. It does not
 * read the `Redactor`, which holds the values of every product with no names.
 */
export const loadKnownSecrets = async (
  dependencies: { secrets: Pick<SecretStore, "list" | "get">; tokens?: Pick<GitHubTokenProvider, "mintedTokens"> | undefined },
  input: { tenantId: string; productId: string; githubInstallationIds: readonly string[] },
): Promise<KnownSecret[]> => {
  const known: KnownSecret[] = [];
  for (const descriptor of await dependencies.secrets.list(input.tenantId, input.productId)) {
    const value = await dependencies.secrets.get(input.tenantId, input.productId, descriptor.name);
    if (value === null || value === "") continue;
    const name = descriptor.name.startsWith(HOST_CREDENTIAL_SECRET_PREFIX)
      ? `host credential ${descriptor.name.slice(HOST_CREDENTIAL_SECRET_PREFIX.length)}`
      : descriptor.name;
    // A test secret whose value the repository already holds is no leak (DI-21.284). A runner
    // credential, a host credential and a retired credential kind are never legitimately in it.
    known.push({ name, value, ...(descriptor.kind === "test" ? { heldIsExempt: true } : {}) });
  }
  for (const installationId of new Set(input.githubInstallationIds)) {
    if (installationId === "") continue;
    for (const token of dependencies.tokens?.mintedTokens?.(installationId) ?? []) known.push({ name: "GitHub App installation token", value: token });
  }
  return known;
};
