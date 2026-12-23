import { describe, expect, it } from "vitest";
import { isPublicAddress, publicGet } from "~/adapters/http/public-get.js";
import { testHeaderCredential, testRegistryCredential } from "~/adapters/registry/host-credential-tester.js";
import { testStateOf } from "~/domain/products/host-credential-health.js";
import { hostCredentialRefusalOf } from "~/domain/products/host-credential-refusal.js";
import type { HostCredential } from "~/domain/products/host-credentials.js";

/** docs/specs/host-credential-health.md. */
const credential = (fields: Partial<HostCredential>): HostCredential => ({
  kind: "header",
  host: "nuget.pkg.github.com",
  username: null,
  headerName: "Authorization",
  pathPrefix: "/acme/",
  realmHost: null,
  realmPath: null,
  redirectHosts: [],
  repositories: [],
  githubInstallationId: null,
  ...fields,
});

const nuget = credential({});
const npm = credential({ host: "npm.pkg.github.com", pathPrefix: null });
const maven = credential({ host: "maven.pkg.github.com", pathPrefix: null });
const ghcr = credential({ kind: "registry", host: "ghcr.io", username: "bot", headerName: null, pathPrefix: null, realmHost: "ghcr.io", realmPath: "/token" });
const pypi = credential({ host: "pypi.acme.dev", pathPrefix: "/simple/" });
const hostsIn = (log: string, credentials: HostCredential[]): string[] => hostCredentialRefusalOf(log, credentials)?.hosts ?? [];

const GITHUB_TEXT =
  "warning : Your request could not be authenticated by the GitHub Packages service. Please ensure your access token is valid and has the appropriate scopes configured.";

describe("a refused host credential in a log", () => {
  it.each([
    [
      "NuGet, GitHub issue 238",
      `  Determining projects to restore...\n/src/App.csproj : \u001b[33m${GITHUB_TEXT}\u001b[0m\n/src/App.csproj : ${GITHUB_TEXT}\n/src/App.csproj : error NU1301: Failed to retrieve information about 'Acme.Core' from remote source 'https://nuget.pkg.github.com/Acme/download/acme.core/index.json'.`,
      nuget,
    ],
    [
      "NuGet, the status on the next line",
      "error NU1301: Unable to load the service index for source https://nuget.pkg.github.com/acme/index.json.\nerror NU1301:   Response status code does not indicate success: 401 (Unauthorized).",
      nuget,
    ],
    ["the GitHub Packages text with no host", GITHUB_TEXT, nuget],
    ["npm", "npm error code E401\nnpm error 401 Unauthorized - GET https://npm.pkg.github.com/@acme%2fui - unauthenticated: User cannot be authenticated with the token provided.", npm],
    ["pnpm", " ERR_PNPM_FETCH_401  GET https://npm.pkg.github.com/@acme%2Fui: Unauthorized - 401", npm],
    [
      "Maven",
      "[ERROR] Could not transfer artifact com.acme:core:pom:1.0 from/to github (https://maven.pkg.github.com/acme/core): status code: 401, reason phrase: Unauthorized (401) -> [Help 1]",
      maven,
    ],
    ["Gradle", "> Could not GET 'https://maven.pkg.github.com/acme/core/com/acme/core/1.0/core-1.0.pom'. Received status code 401 from server: Unauthorized", maven],
    ["Docker", 'app Error Head "https://ghcr.io/v2/acme/app/manifests/1": denied: denied', ghcr],
    [
      "BuildKit",
      'failed to resolve reference "ghcr.io/acme/app:1": failed to authorize: failed to fetch anonymous token: unexpected status from GET request to https://ghcr.io/token?scope=x: 403 Forbidden',
      ghcr,
    ],
    ["pip", "WARNING: 401 Error, Credentials not correct for https://pypi.acme.dev/simple/core/", pypi],
    ["Yarn Berry, the request on the next lines", "➤ YN0041: │ Invalid authentication (as an unknown user)\n➤ YN0041: │   Request URL: https://npm.pkg.github.com/@acme%2fui", npm],
    ["Docker, the short form", 'Error response from daemon: Head "https://ghcr.io/v2/acme/app/manifests/1": unauthorized', ghcr],
  ])("ties %s to its credential", (_name, log, refused) => {
    expect(hostsIn(log, [refused])).toEqual([refused.host]);
  });

  it.each([
    ["another host", "npm error 401 Unauthorized - GET https://npm.acme.dev/@acme%2fui - no token"],
    ["another host beside a covered one", "from/to a (https://npm.acme.dev/x): status code: 401; from/to b (https://npm.pkg.github.com/@acme%2fui): not found"],
    ["no host", "npm http fetch GET 200 https://npm.pkg.github.com/@acme%2fui 90ms\ncurl: (22) The requested URL returned error: 401"],
    ["a path outside the prefix", "error: 'https://nuget.pkg.github.com/other/index.json' 401 (Unauthorized)"],
    ["a failure that is no refusal", "npm error 404 Not Found - GET https://npm.pkg.github.com/@acme%2fui - npm package \"ui\" does not exist"],
    ["the GitHub text of an uncovered GitHub host", `${GITHUB_TEXT}\nerror NU1301: remote source 'https://nuget.pkg.github.com/other/download/x/index.json'.`],
    ["the word unauthorized in a path", "npm error 404 Not Found - GET https://npm.pkg.github.com/@acme/unauthorized/-/unauthorized-2.0.0.tgz"],
    ["the word unauthorized in a package name", "npm error notarget No matching version found for @acme/unauthorized-page@2.0.0 from https://npm.pkg.github.com/"],
    ["the word unauthorized in a sentence", "error CS0103: the page for unauthorized users, see https://npm.pkg.github.com/@acme/docs"],
    ["a Yarn refusal with no host near it", `Invalid authentication (as an unknown user)\n${"done\n".repeat(5)}GET https://npm.pkg.github.com/@acme%2fui 200`],
    ["a Yarn refusal beside another host", "Invalid authentication (as an unknown user)\nRequest URL: https://npm.acme.dev/ui\nRequest URL: https://npm.pkg.github.com/@acme%2fui"],
    ["an npm publish", "npm error 401 Unauthorized - PUT https://npm.pkg.github.com/@acme%2fui - unauthenticated"],
    [
      "a NuGet push",
      "  PUT https://nuget.pkg.github.com/acme/\n  Unauthorized https://nuget.pkg.github.com/acme/ 120ms\nerror: Response status code does not indicate success: 401 (Unauthorized).",
    ],
    ["a longer host name", "401 Unauthorized: npm.pkg.github.com.evil.dev"],
  ])("leaves a 401 that names %s", (_name, log) => {
    expect(hostCredentialRefusalOf(log, [nuget, npm])).toBeNull();
  });
});

describe("credentials that share one token service host", () => {
  const login = (host: string, realmPath: string) => credential({ kind: "registry", host, username: "bot", headerName: null, pathPrefix: null, realmHost: "art.acme.dev", realmPath });
  const first = login("a.acme.dev", "/a/token");
  const second = login("b.acme.dev", "/b/token");
  const refused = (rest: string) => `failed to authorize: failed to fetch anonymous token: unexpected status from GET request to https://art.acme.dev${rest}: 401 Unauthorized`;

  it("takes the login whose token service path answered", () => {
    expect(hostsIn(refused("/b/token?scope=x"), [first, second])).toEqual(["b.acme.dev"]);
    expect(hostsIn(refused("/c/token"), [first, second])).toEqual([]);
  });

  it("takes the registry that the line names, and else each login of the token service", () => {
    const [one, two] = [login("a.acme.dev", "/token"), login("b.acme.dev", "/token")];
    expect(hostsIn(`failed to resolve reference "b.acme.dev/app:1": ${refused("/token")}`, [one, two])).toEqual(["b.acme.dev"]);
    expect(hostsIn(refused("/token"), [one, two])).toEqual(["a.acme.dev", "b.acme.dev"]);
  });

  it("looks past a header credential of the host whose prefix does not cover the token service", () => {
    expect(hostsIn(refused("/b/token"), [credential({ host: "art.acme.dev", pathPrefix: "/npm/" }), second])).toEqual(["b.acme.dev"]);
  });
});

describe("the test of a host credential", () => {
  const answering = (status: number, asked: string[] = []) => (url: string) => {
    asked.push(url);
    return Promise.resolve({ status, headers: new Headers() });
  };

  it("asks GitHub Packages on a path that answers 401 to a refused token", async () => {
    const asked: string[] = [];
    for (const entry of [
      nuget,
      npm,
      // npm.pkg.github.com answers 404 to any token on a bare scope, which reads as accepted.
      credential({ host: "npm.pkg.github.com", pathPrefix: "/@acme/" }),
      credential({ host: "maven.pkg.github.com", pathPrefix: "/acme" }),
      credential({ host: "rubygems.pkg.github.com" }),
      credential({ host: "feed.acme.dev", pathPrefix: "/npm/" }),
      credential({ host: "feed.acme.dev", pathPrefix: null }),
    ]) {
      await testHeaderCredential(entry, "Basic x", answering(200, asked));
    }
    expect(asked).toEqual([
      "https://nuget.pkg.github.com/acme/query?q=factoree&take=1",
      "https://npm.pkg.github.com/@github%2fcatalyst",
      "https://npm.pkg.github.com/@github%2fcatalyst",
      "https://maven.pkg.github.com/acme/factoree/credential/test/maven-metadata.xml",
      "https://rubygems.pkg.github.com/acme/specs.4.8.gz",
      "https://feed.acme.dev/npm/",
      "https://feed.acme.dev/",
    ]);
  });

  it("refuses only on a 401, and never shows the secret of a failed request", async () => {
    const results: string[] = [];
    for (const status of [200, 404, 401, 403, 302, 429, 503]) results.push((await testHeaderCredential(nuget, "Basic x", answering(status))).result);
    expect(results).toEqual(["accepted", "accepted", "refused", "undecided", "undecided", "undecided", "undecided"]);
    const failed = await testHeaderCredential(nuget, "Basic c2VjcmV0", () => Promise.reject(new TypeError('Headers.append: "Basic c2VjcmV0" is invalid')));
    expect(failed).toEqual({ result: "undecided", answer: "the request failed" });
  });

  it("does not blame the secret for a 401 at the root of a host it does not know", async () => {
    const root = credential({ host: "feed.acme.dev", pathPrefix: null });
    expect(await testHeaderCredential(root, "Basic x", answering(401))).toEqual({
      result: "undecided",
      answer: "answered 401. A path prefix lets Factoree test this credential",
    });
    expect((await testHeaderCredential({ ...root, pathPrefix: "/npm/" }, "Basic x", answering(401))).result).toBe("refused");
    expect((await testHeaderCredential(npm, "Bearer x", answering(401))).result).toBe("refused");
  });

  it("does not read a limited registry as a refused login", async () => {
    // With no challenge, the check falls back to Basic on /v2/, which a registry with a token service refuses.
    const limited = (_url: string, init: { headers: Record<string, string> }) =>
      Promise.resolve({ status: init.headers.authorization === undefined ? 429 : 401, headers: new Headers() });
    expect((await testRegistryCredential(ghcr, "pat", limited)).result).toBe("undecided");
    const challenge = new Headers({ "www-authenticate": 'Bearer realm="https://ghcr.io/token",service="ghcr.io"' });
    const refusing = (url: string) => Promise.resolve(url.includes("/token") ? { status: 403, headers: new Headers() } : { status: 401, headers: challenge });
    expect((await testRegistryCredential(ghcr, "pat", refusing)).result).toBe("refused");
  });

  it("keeps a refusal through an undecided test and clears it on an accepted one", () => {
    const at = (hour: number) => new Date(Date.UTC(2026, 11, 23, hour));
    const refused = testStateOf(null, { result: "refused", answer: "answered 401" }, at(1));
    const undecided = testStateOf(refused, { result: "undecided", answer: "answered 503" }, at(2));
    expect(undecided).toMatchObject({ testedAt: at(2), refusedAt: at(1) });
    expect(testStateOf(undecided, { result: "refused", answer: "answered 401" }, at(3)).refusedAt).toEqual(at(1));
    expect(testStateOf(undecided, { result: "accepted", answer: "answered 200" }, at(3)).refusedAt).toBeNull();
  });
});

describe("publicGet", () => {
  it("refuses every address that is not public", async () => {
    for (const address of ["127.0.0.1", "10.0.0.5", "169.254.169.254", "172.20.0.1", "192.168.1.1", "100.64.0.1", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.5", "2002:a00:5::1", "64:ff9b::10.0.0.5", "64:ff9b::7f00:1", "64:ff9b::", "64:ff9b:1::8c52:7021"]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    expect(isPublicAddress("140.82.112.33")).toBe(true);
    expect(isPublicAddress("2606:50c0:8000::153")).toBe(true);
    // DNS64 gives this form of 140.82.112.33.
    expect(isPublicAddress("64:ff9b::8c52:7021")).toBe(true);
    const init = { headers: {}, redirect: "manual" as const, signal: AbortSignal.timeout(5_000) };
    // An address in the URL skips the DNS lookup, and a name takes it.
    await expect(publicGet("https://0x7f.1/", init)).rejects.toThrow("does not resolve to a public address");
    await expect(publicGet("https://localhost/", init)).rejects.toThrow("does not resolve to a public address");
  });
});
