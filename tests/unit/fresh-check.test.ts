import { describe, expect, it } from "vitest";
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";
import { Redactor } from "~/telemetry/redaction.js";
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

  // DI-21.728. The install log of the .NET SDK filled the reason, and the exception after it was cut off.
  it("names the error at the end of a long bootstrap log", async () => {
    const log = Array.from({ length: 60 }, (_, index) => `mise dotnet-install: step ${String(index)} of the download`).join("\n");
    const dependencies = {
      redactor: new Redactor(),
      leases: { sandboxesOf: () => Promise.resolve([]) },
      repositoryBaseUrl: () => Promise.resolve("https://github.com"),
      sandboxManager: {
        prepare: () => Promise.reject(new RunConfigurationError(`the bootstrap command failed with exit code 1: ${log}\nSystem.IO.IOException: One or more system calls failed: lstat("/x")\n${"   at System.Threading.Mutex.Create()\n".repeat(20)}`)),
      },
    } as unknown as FreshSandboxDependencies;
    const result = await prepareFreshSandbox(dependencies, {
      runId: "run-1",
      product: { id: "product-1", tenantId: "tenant-1", sandboxProviderIds: [], allowedDomains: [] },
      repository: { fullName: "acme/shop", githubInstallationId: "" },
      sha: "a".repeat(40),
      testFile: null,
      environment: {},
      owner: "the explorer",
      taken: () => Promise.resolve(false),
    } as unknown as FreshSandboxInput);
    if (!("blocked" in result)) throw new Error("the sandbox started");
    expect(result.blocked).toContain("the bootstrap command failed with exit code 1");
    expect(result.blocked).toContain('IOException: One or more system calls failed: lstat("/x")');
    expect(result.blocked.length).toBeLessThan(1_400);
  });
});
