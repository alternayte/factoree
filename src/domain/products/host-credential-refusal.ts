import { HOST_CREDENTIAL_REFUSED_MARK } from "../runs/run-configuration-error.js";
import type { HostCredential } from "./host-credentials.js";

/**
 * docs/specs/host-credential-health.md, DI-21.580. An authentication refusal in the log of a failed
 * bootstrap, compose stack or setup proof. A refusal counts only when the log ties it to a host that
 * a host credential of the product covers, so a 401 from any other host stays what it was.
 */
export interface HostCredentialRefusal {
  /** The hosts of the refused credentials, sorted. */
  hosts: string[];
  /** The log line that holds the first refusal, cut to 300 characters. */
  line: string;
}

/** The text GitHub Packages answers to a refused token. NuGet prints it with no host. */
const GITHUB_PACKAGES_TEXT = /could not be authenticated by the GitHub Packages service/i;

/** A line that reports a refused login. It ties to a host only when the line names one. */
const REFUSALS: readonly RegExp[] = [
  GITHUB_PACKAGES_TEXT,
  // npm `E401`, pnpm `ERR_PNPM_FETCH_401`.
  /(?:\bE|_)401\b/,
  // `401 Unauthorized`, `401 (Unauthorized)`, `401, reason phrase: Unauthorized`, `401 Client Error`.
  /\b401\b[^\n]{0,40}\b(?:unauthori[sz]ed|client error)\b/i,
  // Docker `unauthorized: authentication required`, pnpm `Unauthorized - 401`.
  /\bunauthori[sz]ed\b/i,
  // `status code: 401`, `HTTP 401`, `returned error: 401`, `got 401`.
  /\b(?:status(?: code)?|https?(?:\/\d(?:\.\d)?)?|error|got|returned|response)[:\s=]{1,3}401\b/i,
  // RubyGems.
  /\b(?:bad username or password|authentication is required)\b/i,
  // Docker at the token service of a registry, such as ghcr.io, which answers 403 to a bad login.
  /failed to fetch (?:oauth|anonymous) token\b[^\n]*\b40[13]\b/i,
  /\bdenied: denied\b/i,
];

/** NuGet prints the status on the line after the one that names the source. */
const NUGET_STATUS = /response status code does not indicate success: 401\b/i;

const ESCAPES = /\u001b\[[0-9;]*[A-Za-z]/g;
const URLS = /https?:\/\/(?:[^\s/@"'<>]*@)?([a-z0-9.-]+)(?::\d+)?(\/[^\s"'`<>)\]]*)?/gi;

const isGitHubPackages = (host: string): boolean => host.endsWith(".pkg.github.com");

/** True when the provider adds the header to a request for this path. An absent path tells nothing. */
const pathCovered = (prefix: string | null, path: string | undefined): boolean => {
  if (prefix === null || prefix === "/" || path === undefined || path === "/") return true;
  // GitHub reads an owner in any case, and the operator can write the prefix without its last slash.
  return `${path.toLowerCase()}/`.startsWith(prefix.toLowerCase());
};

interface Named {
  /** The credential hosts the line names, under the path prefix of their credential. */
  covered: string[];
  /** True when the line names a host that no credential covers. */
  other: boolean;
  /** Every host of a URL or a credential on the line. */
  hosts: string[];
}

const hostsOf = (line: string, credentials: readonly HostCredential[]): Named => {
  const covered = new Set<string>();
  const hosts = new Set<string>();
  let other = false;
  const visit = (host: string, path: string | undefined): void => {
    hosts.add(host);
    const credential = credentials.find((entry) => entry.host === host || (entry.realmHost === host && entry.kind === "registry"));
    if (credential !== undefined && pathCovered(credential.kind === "header" ? credential.pathPrefix : null, path)) covered.add(credential.host);
    else other = true;
  };
  for (const match of line.matchAll(URLS)) visit((match[1] ?? "").toLowerCase().replace(/\.+$/, ""), match[2]);
  // An image reference or a sentence names the host with no scheme.
  const bare = line.replace(URLS, " ");
  for (const credential of credentials) {
    const host = credential.host.replace(/\./g, "\\.");
    for (const match of bare.matchAll(new RegExp(`(?<![\\w.-])${host}(?::\\d+)?(?![\\w-]|\\.\\w)(/[^\\s"'\`<>)\\]]*)?`, "gi"))) visit(credential.host, match[1]);
  }
  return { covered: [...covered], other, hosts: [...hosts] };
};

/** The nearest line that passes the test, first after `from` and then before it. */
const nearest = (named: readonly Named[], from: number, test: (entry: Named) => boolean): Named | null =>
  named.slice(from + 1).find(test) ?? named.slice(0, from).reverse().find(test) ?? null;

/**
 * Reads the refused host credentials from a log, or null. A `github` credential holds no secret that
 * an operator can replace, so it never counts.
 */
export const hostCredentialRefusalOf = (log: string, all: readonly HostCredential[]): HostCredentialRefusal | null => {
  const credentials = all.filter((credential) => credential.kind !== "github");
  if (credentials.length === 0) return null;
  const lines = log
    .replace(ESCAPES, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (!lines.some((line) => REFUSALS.some((pattern) => pattern.test(line)))) return null;
  const named = lines.map((line) => hostsOf(line, credentials));
  const refused = new Set<string>();
  let first: string | null = null;
  for (const [index, line] of lines.entries()) {
    if (!REFUSALS.some((pattern) => pattern.test(line))) continue;
    const own = named[index]!;
    let source: Named | null = own;
    if (own.hosts.length === 0) {
      if (GITHUB_PACKAGES_TEXT.test(line)) {
        source = nearest(named, index, (entry) => entry.hosts.some(isGitHubPackages));
        if (source !== null) {
          source = { ...source, covered: source.covered.filter(isGitHubPackages), other: false };
        } else {
          // The text names the service, so one GitHub Packages credential is the only reading.
          const only = credentials.filter((credential) => isGitHubPackages(credential.host));
          source = only.length === 1 ? { covered: [only[0]!.host], other: false, hosts: [] } : null;
        }
      } else {
        source = NUGET_STATUS.test(line) ? (named[index - 1] ?? null) : null;
      }
    }
    // A line that also names another host does not say which of them refused.
    if (source === null || source.other || source.covered.length === 0) continue;
    for (const host of source.covered) refused.add(host);
    first ??= line;
  }
  if (first === null) return null;
  return { hosts: [...refused].sort(), line: first.length > 300 ? `${first.slice(0, 300)}…` : first };
};

const listOf = (hosts: readonly string[]): string =>
  hosts.length === 1 ? (hosts[0] ?? "") : `${hosts.slice(0, -1).join(", ")} and ${hosts.at(-1) ?? ""}`;

/** The short reason of one failed part: which host refused. */
export const refusalReasonOf = (refusal: HostCredentialRefusal): string => `${listOf(refusal.hosts)} refused the host credential of this product`;

/**
 * The message a run or a setup ends with. It starts with the mark that the workflow reads. `what` is
 * the failed step, such as "the bootstrap command failed with exit code 1".
 */
export const credentialRefusalMessage = (refusal: HostCredentialRefusal, what: string): string =>
  `${HOST_CREDENTIAL_REFUSED_MARK} ${refusalReasonOf(refusal)}, so ${what}. ` +
  `Replace the secret of the host credential for ${listOf(refusal.hosts)} on the product page. The log says: "${refusal.line}"`;
