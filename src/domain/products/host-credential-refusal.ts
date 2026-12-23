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

/** Yarn Berry prints this with no host. The details of the request stand on the lines next to it. */
const YARN_TEXT = /\binvalid authentication\b/i;

/** The word on its own: not a part of a package name, a file name or a path. */
const UNAUTHORIZED = String.raw`(?<![\w@/.-])unauthori[sz]ed(?![\w/-]|\.\w)`;

/**
 * A line that reports a refused login. Each pattern needs a 401 or the error form of a client, because a
 * package or a path can hold the word "unauthorized". The test reads the line without its URLs.
 */
const REFUSALS: readonly RegExp[] = [
  GITHUB_PACKAGES_TEXT,
  YARN_TEXT,
  // npm `E401`, pnpm `ERR_PNPM_FETCH_401`.
  /(?:\bE|_)401\b/,
  // `401 Unauthorized`, `401 (Unauthorized)`, `401, reason phrase: Unauthorized`.
  new RegExp(String.raw`\b401\b[^\n]{0,40}${UNAUTHORIZED}`, "i"),
  // pnpm `Unauthorized - 401`.
  new RegExp(String.raw`${UNAUTHORIZED}[^\n]{0,20}\b401\b`, "i"),
  // pip `401 Client Error`, `401 Error, Credentials not correct for <url>`.
  /\b401 (?:client )?error\b/i,
  // Docker `unauthorized: authentication required`, and `Error response from daemon: Head "<url>": unauthorized`.
  new RegExp(String.raw`${UNAUTHORIZED}: \S`, "i"),
  new RegExp(String.raw`\b(?:error|failed)\b[^\n]*: ${UNAUTHORIZED}\s*$`, "i"),
  // `status code: 401`, `HTTP 401`, `returned error: 401`, `got 401`.
  /\b(?:status(?: code)?|https?(?:\/\d(?:\.\d)?)?|error|got|returned|response)[:\s=]{1,3}401\b/i,
  // RubyGems.
  /\b(?:bad username or password|authentication is required)\b/i,
  // Docker at the token service of a registry, such as ghcr.io, which answers 403 to a bad login.
  /failed to fetch (?:oauth|anonymous) token\b[^\n]*\b40[13]\b/i,
  /\bdenied: denied\b/i,
];

/** The provider adds a header or a registry login to GET and HEAD only, so a refused write says nothing about the secret. */
const WRITE_REQUEST = /(?<![\w-])(?:PUT|POST|PATCH|DELETE)(?![\w-])/;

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

/** True when the path is the token service of a registry login. One host can serve the tokens of many registries. */
const realmCovered = (realmPath: string | null, path: string | undefined): boolean => {
  if (realmPath === null || realmPath === "" || realmPath === "/" || path === undefined) return true;
  const base = realmPath.toLowerCase().replace(/\/$/, "");
  const asked = path.toLowerCase().replace(/[?#].*$/, "");
  return asked === base || asked.startsWith(`${base}/`);
};

interface Named {
  /** The hosts of the credentials that a request on the line used. */
  covered: string[];
  /** True when the line names a host that no credential covers. */
  other: boolean;
  /** Every host of a URL or a credential on the line. */
  hosts: string[];
  /** True when the line reports a PUT, a POST, a PATCH or a DELETE. */
  write: boolean;
}

const hostsOf = (line: string, credentials: readonly HostCredential[]): Named => {
  /** The credentials whose own host the line names, under their path prefix. */
  const own = new Set<string>();
  /** For each token service on the line, every login that uses it. */
  const services: string[][] = [];
  const hosts = new Set<string>();
  let other = false;
  const visit = (host: string, path: string | undefined): void => {
    hosts.add(host);
    if (credentials.some((entry) => entry.host === host && pathCovered(entry.kind === "header" ? entry.pathPrefix : null, path))) {
      own.add(host);
      return;
    }
    const logins = credentials.filter((entry) => entry.kind === "registry" && entry.realmHost === host && realmCovered(entry.realmPath, path));
    if (logins.length === 0) other = true;
    else services.push(logins.map((entry) => entry.host));
  };
  for (const match of line.matchAll(URLS)) {
    // The sentence around a URL can end it with a mark, as in `https://host/token: 401`.
    visit((match[1] ?? "").toLowerCase().replace(/\.+$/, ""), match[2]?.replace(/[:;,.]+$/, ""));
  }
  // An image reference or a sentence names the host with no scheme.
  const bare = line.replace(URLS, " ");
  const lower = bare.toLowerCase();
  for (const credential of credentials) {
    if (!lower.includes(credential.host)) continue;
    const host = credential.host.replace(/\./g, "\\.");
    for (const match of bare.matchAll(new RegExp(`(?<![\\w.-])${host}(?::\\d+)?(?![\\w-]|\\.\\w)(/[^\\s"'\`<>)\\]]*)?`, "gi"))) visit(credential.host, match[1]);
  }
  const covered = new Set(own);
  for (const logins of services) {
    // Two registries can share one token service. The registry that the line names is the refused one.
    const named = logins.filter((host) => own.has(host));
    for (const host of named.length > 0 ? named : logins) covered.add(host);
  }
  return { covered: [...covered], other, hosts: [...hosts], write: WRITE_REQUEST.test(bare) };
};

/** The nearest line that passes the test, first after `from` and then before it. */
const nearest = (named: readonly Named[], from: number, test: (entry: Named) => boolean): Named | null =>
  named.slice(from + 1).find(test) ?? named.slice(0, from).reverse().find(test) ?? null;

/** A client reports a refusal on a short line. The log is the full output, and a minified file can be one line of it. */
const MAX_LINE = 4000;
/** Yarn prints the request within these lines of its text. */
const YARN_LINES = 3;
/** NuGet prints `PUT <url>`, then the answer with the same URL, and then the status. */
const WRITE_LINES = 3;

/** True when the refusal answers a write to the same host: on its own line, or on one of the lines before it. */
const answersWrite = (named: readonly Named[], index: number, source: Named): boolean =>
  named[index]!.write ||
  source.write ||
  named.slice(Math.max(0, index - WRITE_LINES), index).some((entry) => entry.write && entry.covered.some((host) => source.covered.includes(host)));

/** True when the line reports a refused login. A URL is data and not a report, so its text does not count. */
const isRefusal = (line: string): boolean => {
  const report = line.replace(URLS, " ");
  return REFUSALS.some((pattern) => pattern.test(report));
};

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
    .map((line) => line.slice(0, MAX_LINE).trim())
    .filter((line) => line !== "");
  const refusals = lines.map(isRefusal);
  if (!refusals.includes(true)) return null;
  const named = lines.map((line) => hostsOf(line, credentials));
  const refused = new Set<string>();
  let first: string | null = null;
  for (const [index, line] of lines.entries()) {
    if (refusals[index] !== true) continue;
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
          source = only.length === 1 ? { covered: [only[0]!.host], other: false, hosts: [], write: false } : null;
        }
      } else if (YARN_TEXT.test(line)) {
        const start = Math.max(0, index - YARN_LINES);
        source = nearest(named.slice(start, index + YARN_LINES + 1), index - start, (entry) => entry.hosts.length > 0);
      } else {
        source = NUGET_STATUS.test(line) ? (named[index - 1] ?? null) : null;
      }
    }
    // A line that also names another host does not say which of them refused.
    if (source === null || source.other || source.covered.length === 0 || answersWrite(named, index, source)) continue;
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
