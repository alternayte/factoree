import { describe, expect, it } from "vitest";
import {
  SandboxProviderSelector,
  selectionOrder,
  type ProviderSelectionPorts,
  type ProviderSelectionRequest,
  type ProviderUsage,
} from "~/domain/runs/provider-selection.js";
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";
import type { SandboxCapabilities } from "~/domain/runs/sandbox.js";
import { SandboxSlotUnavailableError } from "~/domain/runs/sandbox-slot-error.js";
import type { SandboxProviderSettings } from "~/domain/settings/sandbox-providers.js";
import { largestMinimum, sandboxSizeOf, type SandboxMinimum } from "~/domain/settings/install-settings.js";

// docs/specs/sandbox-provider-spillover.md. The rule that picks the sandbox provider of a run.

const NOW = new Date("2026-11-10T12:00:00Z");

const provider = (id: string, overrides: Partial<SandboxProviderSettings> = {}): SandboxProviderSettings => ({
  id,
  name: id,
  type: id.startsWith("e2b") ? "e2b" : "kiln",
  url: null,
  apiKey: "key",
  maxLive: 6,
  vcpus: null,
  memoryMb: null,
  memoryBudgetMb: null,
  maxVcpus: null,
  maxMemoryMb: null,
  priority: 1,
  enabled: true,
  downUntil: null,
  downReason: null,
  ...overrides,
});

const capabilities = (supportsDocker: boolean): SandboxCapabilities => ({
  enforcesNetworkPolicy: true,
  supportsCheckpoints: false,
  supportsExposedServices: true,
  supportsCustomImage: true,
  supportsDocker,
  bindsCredentials: true,
});

const request = (overrides: Partial<ProviderSelectionRequest> = {}): ProviderSelectionRequest => ({
  runId: "run-1",
  tenantId: "tenant-1",
  allowedProviderIds: [],
  repositoryUrl: "https://github.com/acme/app.git",
  needsDocker: false,
  ...overrides,
});

/** Ports over a fixed provider list. `hold` grants while the usage leaves room, and records the attempts. */
const ports = (
  providers: SandboxProviderSettings[],
  usage: Record<string, ProviderUsage> = {},
  options: { failed?: string[]; noDocker?: string[]; broken?: string[]; held?: string | null; waiting?: string } = {},
) => {
  const holds: string[] = [];
  const value: ProviderSelectionPorts = {
    refresh: () => Promise.resolve(),
    providers: () => providers,
    capabilities: (id) => (options.broken?.includes(id) ? null : capabilities(!(options.noDocker ?? []).includes(id))),
    usage: () => Promise.resolve(usage),
    hold: (id, _runId, count) => {
      holds.push(id);
      const entry = providers.find((candidate) => candidate.id === id);
      const used = usage[id] ?? { live: 0, retained: 0 };
      return Promise.resolve(entry?.maxLive === null || (entry?.maxLive ?? 0) - used.live + used.retained >= count);
    },
    releaseHolds: () => Promise.resolve(),
    heldProviderOf: () => Promise.resolve(options.held ?? null),
    waitingProviderOf: () => Promise.resolve(options.waiting ?? null),
    failedBuildAheads: () => Promise.resolve(options.failed ?? []),
  };
  return { value, holds };
};

describe("SandboxProviderSelector.selectForRun", () => {
  it("takes the best priority with room, and spills to a worse priority only when it is full", async () => {
    const kiln = provider("kiln", { priority: 1 });
    const e2b = provider("e2b", { priority: 2, maxLive: null });
    const { value } = ports([e2b, kiln], { kiln: { live: 3, retained: 0 } });
    expect(await new SandboxProviderSelector(value).selectForRun(request(), NOW)).toBe("kiln");

    const full = ports([e2b, kiln], { kiln: { live: 6, retained: 0 } });
    expect(await new SandboxProviderSelector(full.value).selectForRun(request(), NOW)).toBe("e2b");
    expect(full.holds).toEqual(["kiln", "e2b"]);
  });

  it("counts retained sandboxes as room, because the limit deletes them", async () => {
    const { value } = ports([provider("kiln"), provider("e2b", { priority: 2 })], { kiln: { live: 6, retained: 3 } });
    expect(await new SandboxProviderSelector(value).selectForRun(request(), NOW)).toBe("kiln");
  });

  it("spreads runs over providers of one priority by their free slots", async () => {
    const { value } = ports([provider("kiln"), provider("kiln-2")], { kiln: { live: 3, retained: 0 } });
    expect(await new SandboxProviderSelector(value).selectForRun(request(), NOW)).toBe("kiln-2");
  });

  // docs/specs/waiting-slot.md. The work sprite of the run is still on the worse provider.
  it("asks the provider of its work sprite first after a wait, and moves when that one is full", async () => {
    const providers = [provider("kiln"), provider("e2b", { priority: 2 })];
    expect(await new SandboxProviderSelector(ports(providers, {}, { waiting: "e2b" }).value).selectForRun(request(), NOW)).toBe("e2b");
    const full = { e2b: { live: 6, retained: 0 } };
    expect(await new SandboxProviderSelector(ports(providers, full, { waiting: "e2b" }).value).selectForRun(request(), NOW)).toBe("kiln");
  });

  it("keeps the provider a run already holds slots on", async () => {
    const { value, holds } = ports([provider("kiln")], {}, { held: "e2b" });
    expect(await new SandboxProviderSelector(value).selectForRun(request(), NOW)).toBe("e2b");
    expect(holds).toEqual([]);
  });

  it("uses only the providers the product allows", async () => {
    const { value } = ports([provider("kiln"), provider("e2b", { priority: 2 })], { kiln: { live: 6, retained: 0 } });
    await expect(
      new SandboxProviderSelector(value).selectForRun(request({ allowedProviderIds: ["kiln"] }), NOW),
    ).rejects.toBeInstanceOf(SandboxSlotUnavailableError);
  });

  it("is a configuration fault when no enabled, complete provider is allowed", async () => {
    const { value } = ports([provider("kiln", { enabled: false }), provider("e2b")], {}, { broken: ["e2b"] });
    await expect(new SandboxProviderSelector(value).selectForRun(request(), NOW)).rejects.toBeInstanceOf(RunConfigurationError);
  });

  it("skips a provider that is down, and waits when every one is down", async () => {
    const down = { downUntil: new Date(NOW.getTime() + 60_000), downReason: "connection refused" };
    const { value } = ports([provider("kiln", down), provider("e2b", { priority: 2 })]);
    expect(await new SandboxProviderSelector(value).selectForRun(request(), NOW)).toBe("e2b");

    const all = ports([provider("kiln", down)]);
    await expect(new SandboxProviderSelector(all.value).selectForRun(request(), NOW)).rejects.toBeInstanceOf(
      SandboxSlotUnavailableError,
    );
  });

  it("prefers a provider where the build-ahead did not fail, and keeps a failed one when it is the only one", async () => {
    const { value } = ports([provider("kiln"), provider("e2b", { priority: 2 })], {}, { failed: ["kiln"] });
    expect(await new SandboxProviderSelector(value).selectForRun(request(), NOW)).toBe("e2b");

    const only = ports([provider("kiln")], {}, { failed: ["kiln"] });
    expect(await new SandboxProviderSelector(only.value).selectForRun(request(), NOW)).toBe("kiln");
  });

  it("prefers a provider with Docker when the repository needs it", async () => {
    const { value } = ports([provider("sprites"), provider("e2b", { priority: 2 })], {}, { noDocker: ["sprites"] });
    expect(await new SandboxProviderSelector(value).selectForRun(request({ needsDocker: true }), NOW)).toBe("e2b");
    expect(await new SandboxProviderSelector(value).selectForRun(request({ needsDocker: false }), NOW)).toBe("sprites");
  });
});

describe("the sandbox minimum of a repository (docs/specs/sandbox-memory-and-size.md)", () => {
  it("skips a provider below the minimum, holds the minimum, and is a configuration fault when none fits", async () => {
    const holds: Array<SandboxMinimum | null> = [];
    const { value } = ports([provider("e2b", { priority: 1 }), provider("kiln", { priority: 2 })]);
    const selector = new SandboxProviderSelector({
      ...value,
      hold: (id, runId, count, minimum) => {
        holds.push(minimum);
        return value.hold(id, runId, count, minimum);
      },
    });
    const minimum = { vcpus: null, memoryMb: 16_384, diskMb: null };
    // E2B takes 8192 MB unless the operator sets more, so the run goes to Kiln.
    expect(await selector.selectForRun(request({ minimum }), NOW)).toBe("kiln");
    expect(holds).toEqual([minimum]);

    const { value: budgeted } = ports([provider("e2b"), provider("kiln", { memoryBudgetMb: 12_288 })]);
    await expect(new SandboxProviderSelector(budgeted).selectForRun(request({ minimum }), NOW)).rejects.toThrow(
      /16384 MB.*e2b: 8 vCPUs, 8192 MB; kiln: 32 vCPUs, 12288 MB/,
    );
    await expect(new SandboxProviderSelector(budgeted).selectForRun(request({ minimum }), NOW)).rejects.toBeInstanceOf(RunConfigurationError);
  });

  it("sizes a sandbox by the larger of the minimum and the provider size, and a change set by its largest target", () => {
    expect(sandboxSizeOf({ vcpus: 4, memoryMb: 4096 }, { vcpus: 2, memoryMb: 8192, diskMb: null })).toEqual({ vcpus: 4, memoryMb: 8192, diskMb: 16_384 });
    expect(sandboxSizeOf({ vcpus: 4, memoryMb: 4096 }, null)).toEqual({ vcpus: 4, memoryMb: 4096, diskMb: 16_384 });
    expect(
      largestMinimum([
        { vcpus: 8, memoryMb: null, diskMb: null },
        null,
        { vcpus: 2, memoryMb: 6144, diskMb: 32_768 },
      ]),
    ).toEqual({ vcpus: 8, memoryMb: 6144, diskMb: 32_768 });
    expect(largestMinimum([null, null])).toBeNull();
  });
});

describe("SandboxProviderSelector.selectForSetup", () => {
  it("takes the first provider in order with a free slot, and holds nothing", async () => {
    const { value, holds } = ports([provider("kiln", { maxLive: 2 }), provider("e2b", { priority: 2 })], {
      kiln: { live: 2, retained: 0 },
    });
    expect(await new SandboxProviderSelector(value).selectForSetup(request(), NOW)).toBe("e2b");
    expect(holds).toEqual([]);
  });
});

describe("the order of providers with one priority", () => {
  it("shares the load between providers that have no limit", () => {
    const providers = [provider("a", { maxLive: null }), provider("b", { maxLive: null })];
    expect(selectionOrder(providers, { a: { live: 3, retained: 0 } }).map(({ id }) => id)).toEqual(["b", "a"]);
  });
});
