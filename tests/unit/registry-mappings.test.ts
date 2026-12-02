import { describe, expect, it } from "vitest";
import { setupInputKeyOf, type SetupPromptInputs } from "~/activities/setup.activities.js";
import { goEnvironmentOf, validateRegistryMappings, type RegistryMapping } from "~/domain/products/registry-mappings.js";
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

  it("keeps the existing values after the mapping, and drops each direct pattern that names a mapped module", () => {
    const environment = goEnvironmentOf([GO], {
      GOPROXY: "https://proxy.example.test",
      GOPRIVATE: "github.com/acme,*.acme.example,git.acme.example/team/tools",
    });
    expect(environment).toEqual({
      GOPROXY: "https://goproxy.acme-cloud.example|https://proxy.example.test",
      GOPRIVATE: "git.acme.example/team,github.com/acme,*.acme.example,git.acme.example/team/tools",
      GONOSUMDB: "git.acme.example/team,github.com/acme,*.acme.example,git.acme.example/team/tools",
      GONOPROXY: "github.com/acme",
    });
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
    const one = setupInputKeyOf(head, { ...prompt, registryMappings: [URL_MAPPING] });
    const moved = setupInputKeyOf(head, { ...prompt, registryMappings: [{ ...URL_MAPPING, target: "https://pkgs.acme-cloud.example/nuget2/v3/" }] });
    expect(new Set([none, one, moved]).size).toBe(3);
    expect(setupInputKeyOf(head, { ...prompt, registryMappings: [] })).toBe(none);
  });
});

describe("derived hosts that a registry mapping covers (DI-21.386)", () => {
  const coverage = (registryMappings: RegistryMapping[]) => ({ allowedDomains: [], credentialHosts: [], githubRepositories: [], registryMappings });

  it("drops an entry only when a source covers each URL the repository names for it", () => {
    const derived = deriveHosts([
      { path: ".npmrc", text: "registry=https://npm.acme.internal/repository/npm/\n" },
      { path: "tools/.npmrc", text: "@tools:registry=https://npm.acme.internal/repository/tools/\n" },
      { path: "package.json", text: JSON.stringify({ dependencies: { a: "github:acme/private-a", b: "github:acme/private-b" } }) },
    ]);
    const mappings: RegistryMapping[] = [
      { kind: "url", source: "https://npm.acme.internal/repository/npm/", target: "https://acme.jfrog.example/npm/" },
      { kind: "url", source: "https://github.com/acme/private-a", target: "https://git.acme-cloud.example/private-a" },
    ];
    const left = uncoveredDerivedHosts(derived, coverage(mappings)).map((entry) => `${entry.host} ${entry.repository ?? ""}`.trim());
    // The tools feed on the same host is not mapped, and private-b is another repository of github.com.
    expect(left).toEqual(["github.com acme/private-b", "npm.acme.internal"]);
    const both: RegistryMapping[] = [...mappings, { kind: "url", source: "https://npm.acme.internal/repository/tools/", target: "https://acme.jfrog.example/tools/" }];
    expect(uncoveredDerivedHosts(derived, coverage(both)).map((entry) => entry.repository ?? entry.host)).toEqual(["acme/private-b"]);
  });
});
