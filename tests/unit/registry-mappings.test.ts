import { describe, expect, it } from "vitest";
import { setupInputKeyOf, type SetupPromptInputs } from "~/activities/setup.activities.js";
import { forwardText, goEnvironmentOf, GoMappingConflictError, urlIsMapped, validateRegistryMappings, type RegistryMapping } from "~/domain/products/registry-mappings.js";
import { deriveHosts, uncoveredDerivedHosts } from "~/domain/setup/derived-hosts.js";

/** docs/specs/registry-mapping.md. */
const GO: RegistryMapping = { kind: "go", source: "git.acme.example/team", target: "https://goproxy.acme-cloud.example" };
const URL_MAPPING: RegistryMapping = { kind: "url", source: "https://nuget.acme.internal/v3/", target: "https://pkgs.acme-cloud.example/nuget/v3/" };

describe("Go environment of the registry mappings (DI-21.383)", () => {
  it("puts the target before the Go default with a pipe, and keeps a mapped module off the direct path", () => {
    expect(goEnvironmentOf([GO, URL_MAPPING], {})).toEqual({
      // A pipe falls through on a 401 or a 403 from the target too, a comma only on a 404 or a 410.
      GOPROXY: "https://goproxy.acme-cloud.example|https://proxy.golang.org,direct",
      GOPRIVATE: "git.acme.example/team",
      GONOSUMDB: "git.acme.example/team",
      // An unset GONOPROXY means GOPRIVATE to Go, which fetches the module direct from its private host.
      GONOPROXY: "none",
    });
  });

  it("keeps the existing values after the mapping, and drops each direct pattern the mapped prefix covers", () => {
    const environment = goEnvironmentOf([GO], {
      GOPROXY: "https://proxy.example.test",
      GOPRIVATE: "github.com/acme,git.acme.example/team/tools",
    });
    expect(environment).toEqual({
      GOPROXY: "https://goproxy.acme-cloud.example|https://proxy.example.test",
      GOPRIVATE: "git.acme.example/team,github.com/acme,git.acme.example/team/tools",
      GONOSUMDB: "git.acme.example/team,github.com/acme,git.acme.example/team/tools",
      GONOPROXY: "github.com/acme",
    });
  });

  it("fails on a direct pattern wider than the mapped prefix, so no private module goes to a public proxy (DI-21.391)", () => {
    expect(() => goEnvironmentOf([GO], { GOPRIVATE: "github.com/acme,*.acme.example" })).toThrow(GoMappingConflictError);
    expect(() => goEnvironmentOf([GO], { GONOPROXY: "git.acme.example" })).toThrow(
      "GONOPROXY holds the pattern git.acme.example, which also names modules outside git.acme.example/team",
    );
  });

  it("reads an empty variable as unset", () => {
    expect(goEnvironmentOf([GO], { GOPRIVATE: "", GONOPROXY: "", GOPROXY: "" })).toMatchObject({
      GOPROXY: "https://goproxy.acme-cloud.example|https://proxy.golang.org,direct",
      GONOPROXY: "none",
      GONOSUMDB: "git.acme.example/team",
    });
  });

  it("sets nothing for a product with no Go mapping", () => {
    expect(goEnvironmentOf([URL_MAPPING], { GOPROXY: "off" })).toEqual({});
  });
});

describe("registry mapping checks (DI-21.381)", () => {
  it("refuses a source that holds a target, so the reverse rewrite cannot change a source", () => {
    const problems = validateRegistryMappings([
      { kind: "url", source: "https://feed.acme.internal/a/", target: "https://cloud.example/x/" },
      { kind: "url", source: "https://cloud.example/x/private/", target: "https://cloud.example/y/" },
    ]);
    expect(problems.join(" ")).toContain("holds the target https://cloud.example/x/");
  });

  it("refuses a URL prefix with no closing slash, which would match another host (DI-21.392)", () => {
    const problems = validateRegistryMappings([{ kind: "url", source: "https://npm.acme.internal", target: "https://acme.jfrog.example/npm" }]);
    expect(problems.join(" ")).toContain('the source "https://npm.acme.internal" must end with "/"');
    expect(problems.join(" ")).toContain('the target "https://acme.jfrog.example/npm" must end with "/"');
  });
});

describe("setup input key of the registry mappings", () => {
  const prompt: SetupPromptInputs = {
    repository: "acme/shop",
    productSlug: "shop",
    linearTeamKey: "SHOP",
    testSecretNames: [],
    ecosystemHosts: ["registry.npmjs.org"],
    existingConfig: null,
    previousNotProven: [],
    requestedChanges: [],
    previousProven: [],
    repositoryInstructions: null,
  };
  const head = "a".repeat(40);

  it("changes when a mapping is added or its target changes, so the next setup is not skipped", () => {
    const none = setupInputKeyOf(head, prompt);
    // A setup after a denied host was allowed must run.
    expect(setupInputKeyOf(head, prompt, ["cdn.example.com"])).not.toBe(none);
    expect(setupInputKeyOf(head, prompt, ["b.example.com", "a.example.com"])).toBe(setupInputKeyOf(head, prompt, ["a.example.com", "b.example.com"]));
    const one = setupInputKeyOf(head, { ...prompt, registryMappings: [URL_MAPPING] });
    const moved = setupInputKeyOf(head, { ...prompt, registryMappings: [{ ...URL_MAPPING, target: "https://pkgs.acme-cloud.example/nuget2/v3/" }] });
    expect(new Set([none, one, moved]).size).toBe(3);
    expect(setupInputKeyOf(head, { ...prompt, registryMappings: [] })).toBe(none);
  });
});

describe("a URL source without its closing slash (DI-21.401)", () => {
  const mappings: RegistryMapping[] = [{ kind: "url", source: "https://npm.acme.internal/", target: "https://mirror.example/npm/" }];

  it("maps the source where the URL ends, and never a longer host", () => {
    expect(forwardText('npm config set registry "https://npm.acme.internal" && curl https://npm.acme.internal/x', mappings)).toBe(
      'npm config set registry "https://mirror.example/npm" && curl https://mirror.example/npm/x',
    );
    expect(forwardText("https://npm.acme.internal", mappings)).toBe("https://mirror.example/npm");
    const others = "https://npm.acme.internal-mirror.example/ https://npm.acme.internal.example https://npm.acme.internal:8443/";
    expect(forwardText(others, mappings)).toBe(others);
    expect(urlIsMapped("https://npm.acme.internal", mappings)).toBe(true);
    expect(forwardText("GOPROXY=https://npm.acme.internal,direct", mappings)).toBe("GOPROXY=https://mirror.example/npm,direct");
    expect(urlIsMapped("https://npm.acme.internal-mirror.example", mappings)).toBe(false);
    expect(urlIsMapped("https://npm.acme.internal-mirror.example/npm/", mappings)).toBe(false);
  });

  it("refuses a prefix that holds a quote, an angle bracket, a hash, a comma or a closing brace", () => {
    const problems = validateRegistryMappings([{ kind: "url", source: "https://npm.acme.internal/#a/", target: "https://mirror.example/npm/" }]);
    expect(problems.join(" ")).toContain('holds a quote, "<", ">", "#", "," or "}"');
    expect(validateRegistryMappings([{ kind: "url", source: "https://npm.acme.internal/a,b/", target: "https://mirror.example/npm/" }])).toHaveLength(1);
  });
});

describe("derived hosts that a registry mapping covers (DI-21.386, DI-21.390, DI-21.402)", () => {
  const coverage = { allowedDomains: [], credentialHosts: [], githubRepositories: [] };
  const leftOf = (derived: ReturnType<typeof deriveHosts>) => uncoveredDerivedHosts(derived, coverage).map((entry) => `${entry.host} ${entry.repository ?? ""}`.trim());
  const npm: RegistryMapping[] = [{ kind: "url", source: "https://npm.acme.internal/", target: "https://mirror.example/npm/" }];

  it("drops an entry only when a source starts the literal text of each URL the repository names for it", () => {
    const mappings: RegistryMapping[] = [
      { kind: "url", source: "https://npm.acme.internal/repository/npm/", target: "https://acme.jfrog.example/npm/" },
      { kind: "url", source: "https://github.com/acme/", target: "https://git.acme-cloud.example/acme/" },
    ];
    const derived = deriveHosts(
      [
        { path: ".npmrc", text: "registry=https://npm.acme.internal/repository/npm/\n" },
        { path: "tools/.npmrc", text: "@tools:registry=https://npm.acme.internal/repository/tools/\n" },
        {
          path: "package.json",
          text: JSON.stringify({ dependencies: { a: "git+https://github.com/acme/a.git", b: "git+https://github.com/other/b.git", c: "github:acme/c" } }),
        },
      ],
      mappings,
    );
    // The tools feed on the same host is not mapped, other/b is another repository, and the shorthand
    // github:acme/c is text the rewrite never touches.
    expect(leftOf(derived)).toEqual(["github.com acme/c", "github.com other/b", "npm.acme.internal"]);
  });

  it("covers a lockfile entry with 200 URLs on the mapped host, and keeps one with an unmapped URL past the cut", () => {
    const urls = Array.from({ length: 200 }, (_, index) => `"resolved": "https://npm.acme.internal/p${index}/-/p${index}-1.0.0.tgz"`);
    const covered = deriveHosts([{ path: "package-lock.json", text: `{${urls.join(",\n")}}` }], npm);
    expect(covered[0]).toMatchObject({ partial: true, mapped: true });
    expect(covered[0]?.urls).toHaveLength(20);
    expect(leftOf(covered)).toEqual([]);

    const other = [...urls, '"resolved": "https://npm.acme.internal:8443/q/-/q-1.0.0.tgz"'];
    const uncovered = deriveHosts([{ path: "package-lock.json", text: `{${other.join(",\n")}}` }], npm);
    expect(uncovered[0]?.mapped).toBeUndefined();
    expect(leftOf(uncovered)).toEqual(["npm.acme.internal"]);
  });

  it("covers a source written without its closing slash, and keeps an entry with no stored coverage or another entry of the host", () => {
    expect(deriveHosts([{ path: ".npmrc", text: "registry=https://npm.acme.internal\n" }], npm)[0]?.mapped).toBe(true);
    expect(leftOf([{ host: "npm.acme.internal", source: ".npmrc", kind: "registry", urls: ["https://npm.acme.internal/"] }])).toEqual(["npm.acme.internal"]);
    const unnamed = deriveHosts(
      [
        { path: ".npmrc", text: "registry=https://npm.acme.internal/\n" },
        { path: "pnpm-lock.yaml", text: "resolution: {tarball: https://npm.acme.internal/a.tgz}\n" },
        { path: ".github/workflows/ci.yml", text: "env:\n  GOPRIVATE: npm.acme.internal\n" },
      ],
      npm,
    );
    expect(leftOf(unnamed)).toEqual(["npm.acme.internal"]);
  });

  it("keeps a git dependency apart from a Go module pattern of the same host", () => {
    const derived = deriveHosts(
      [
        { path: ".github/workflows/ci.yml", text: "env:\n  GOPRIVATE: git.acme.example/team\n" },
        { path: "requirements.txt", text: "git+ssh://git@git.acme.example/tools/lib.git\n" },
      ],
      [{ kind: "go", source: "git.acme.example/team", target: "https://goproxy.acme-cloud.example" }],
    );
    const left = uncoveredDerivedHosts(derived, coverage);
    expect(left.map((entry) => `${entry.kind} ${entry.host} ${(entry.modules ?? []).join(",")}`.trim())).toEqual(["git git.acme.example"]);
  });
});
