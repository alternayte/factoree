import { describe, expect, it } from "vitest";
import { setupInputKeyOf, type SetupPromptInputs } from "~/activities/setup.activities.js";
import { goEnvironmentOf, type RegistryMapping } from "~/domain/products/registry-mappings.js";

/** docs/specs/registry-mapping.md. */
const GO: RegistryMapping = { kind: "go", source: "git.acme.example/team", target: "https://goproxy.acme-cloud.example" };
const URL_MAPPING: RegistryMapping = { kind: "url", source: "https://nuget.acme.internal/v3/", target: "https://pkgs.acme-cloud.example/nuget/v3/" };

describe("Go environment of the registry mappings (DI-21.383)", () => {
  it("puts the target before the Go default, and keeps a mapped module off the direct path", () => {
    expect(goEnvironmentOf([GO, URL_MAPPING], {})).toEqual({
      GOPROXY: "https://goproxy.acme-cloud.example,https://proxy.golang.org,direct",
      GOPRIVATE: "git.acme.example/team",
      GONOSUMDB: "git.acme.example/team",
      // An unset GONOPROXY means GOPRIVATE to Go, which fetches the module direct from its private host.
      GONOPROXY: "none",
    });
  });

  it("keeps the existing values after the mapping", () => {
    const environment = goEnvironmentOf([GO], { GOPROXY: "https://proxy.example.test", GOPRIVATE: "github.com/acme" });
    expect(environment).toEqual({
      GOPROXY: "https://goproxy.acme-cloud.example,https://proxy.example.test",
      GOPRIVATE: "git.acme.example/team,github.com/acme",
      GONOSUMDB: "git.acme.example/team,github.com/acme",
      GONOPROXY: "github.com/acme",
    });
  });

  it("sets nothing for a product with no Go mapping", () => {
    expect(goEnvironmentOf([URL_MAPPING], { GOPROXY: "off" })).toEqual({});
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
