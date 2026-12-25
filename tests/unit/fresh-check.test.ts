import { describe, expect, it } from "vitest";
import { prepareFreshSandbox, type FreshSandboxDependencies, type FreshSandboxInput } from "~/activities/fresh-check.js";

describe("the check sprite of the background work", () => {
  // docs/specs/sandbox-provider-spillover.md. The code of a product stays on the providers it allows.
  it("starts on a sandbox provider that the product allows", async () => {
    const asked: unknown[] = [];
    const started: unknown[] = [];
    const dependencies = {
      leases: { sandboxesOf: () => Promise.resolve([]) },
      repositoryBaseUrl: () => Promise.resolve("https://github.com"),
      providerSelector: { selectForSetup: (request: unknown) => (asked.push(request), Promise.resolve("own-kiln")) },
      sandboxManager: { prepare: (input: unknown) => (started.push(input), Promise.resolve({ ref: {} })) },
    } as unknown as FreshSandboxDependencies;
    await prepareFreshSandbox(dependencies, {
      runId: "run-1",
      product: { id: "product-1", tenantId: "tenant-1", sandboxProviderIds: ["own-kiln"], allowedDomains: [] },
      repository: { fullName: "acme/shop", githubInstallationId: "" },
      sha: "a".repeat(40),
      testFile: null,
      environment: {},
      owner: "the explorer",
      taken: () => Promise.resolve(false),
    } as unknown as FreshSandboxInput);
    expect(asked).toEqual([expect.objectContaining({ tenantId: "tenant-1", allowedProviderIds: ["own-kiln"] })]);
    expect(started).toEqual([expect.objectContaining({ provider: "own-kiln" })]);
  });
});
