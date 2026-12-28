import { kilnSandboxSize, sandboxSizeOf, type SandboxMinimum } from "~/domain/settings/install-settings.js";
import { describeMaximum, isProviderDown, providerFits, type SandboxProviderSettings } from "~/domain/settings/sandbox-providers.js";
import { RunConfigurationError } from "./run-configuration-error.js";
import type { SandboxCapabilities } from "./sandbox.js";
import { slotsFit } from "./sandbox-slots.js";
import { SandboxSlotUnavailableError } from "./sandbox-slot-error.js";

/**
 * docs/specs/sandbox-provider-spillover.md, DI-16.03. A run holds up to three live sandboxes: the
 * work sprite and two check sprites. It holds that many slots of its provider from start to end.
 */
export const RUN_HELD_SLOTS = 3;

export interface ProviderUsage {
  live: number;
  /** Retained sandboxes and the work sprites of waiting runs count as free: the limit deletes them (DI-15.14). */
  retained: number;
}

export interface ProviderSelectionPorts {
  /** Reads the provider list again. */
  refresh(): Promise<void>;
  /** The providers of the last refresh. */
  providers(): SandboxProviderSettings[];
  /** The capabilities of a provider, or null when its settings do not let its adapter build. */
  capabilities(providerId: string): SandboxCapabilities | null;
  usage(): Promise<Record<string, ProviderUsage>>;
  /**
   * Holds slots of the provider for the run. False when it has no room. docs/specs/sandbox-memory-and-size.md:
   * each slot holds the memory of the run's size on that provider.
   */
  hold(providerId: string, runId: string, count: number, minimum: SandboxMinimum | null): Promise<boolean>;
  /** Gives back the slots of a trial that did not start. */
  releaseHolds(runId: string): Promise<void>;
  /** The provider where the run already holds slots, or null. */
  heldProviderOf(runId: string): Promise<string | null>;
  /** docs/specs/waiting-slot.md. The provider of the work sprite of a run that gave back its slots, or null. */
  waitingProviderOf(runId: string): Promise<string | null>;
  /** The providers where the last build-ahead of the repository failed. */
  failedBuildAheads(tenantId: string, repositoryUrl: string): Promise<string[]>;
}

export interface ProviderSelectionRequest {
  /** The run id, or the setup sandbox id. */
  runId: string;
  tenantId: string;
  /** The provider ids the product allows. Empty allows every provider. */
  allowedProviderIds: readonly string[];
  /** The primary repository, or null when none is known. */
  repositoryUrl: string | null;
  /** True when the repository config starts Docker or compose services. */
  needsDocker: boolean;
  /**
   * docs/specs/sandbox-memory-and-size.md. The `sandbox` minimum of the repository, or the largest
   * of the targets of a change set. Null asks for nothing.
   */
  minimum?: SandboxMinimum | null;
}

/** "4 vCPUs, 8192 MB": the fields of a minimum that ask for something. */
const describeMinimum = (minimum: SandboxMinimum): string =>
  [
    minimum.vcpus === null ? null : `${minimum.vcpus} vCPUs`,
    minimum.memoryMb === null ? null : `${minimum.memoryMb} MB`,
    minimum.diskMb === null ? null : `${minimum.diskMb} MB disk`,
  ]
    .filter((part): part is string => part !== null)
    .join(", ");

/** The free slots of a provider. A provider with no limit has no end of room. */
export const roomOf = (provider: Pick<SandboxProviderSettings, "maxLive">, usage: ProviderUsage | undefined): number =>
  provider.maxLive === null ? Number.POSITIVE_INFINITY : provider.maxLive - (usage?.live ?? 0) + (usage?.retained ?? 0);

/** The provider with more room first. Infinity minus Infinity is no number, so equal room answers 0 first. */
const byRoom = (left: number, right: number): number => (left === right ? 0 : right - left);

/**
 * The order to try providers in: the best priority first, and among equal priorities the one with
 * the most free slots, so fixed hosts of one priority share the load and a worse priority takes
 * only the spillover.
 */
export const selectionOrder = (
  providers: readonly SandboxProviderSettings[],
  usage: Readonly<Record<string, ProviderUsage>>,
): SandboxProviderSettings[] =>
  [...providers].sort(
    (left, right) =>
      left.priority - right.priority ||
      byRoom(roomOf(left, usage[left.id]), roomOf(right, usage[right.id])) ||
      // Two providers with no limit have equal room, so the one with fewer live sandboxes goes first.
      (usage[left.id]?.live ?? 0) - (usage[right.id]?.live ?? 0) ||
      left.name.localeCompare(right.name) ||
      left.id.localeCompare(right.id),
  );

/**
 * docs/specs/benchmark.md. True when a provider that the product allows could hold a trial and a full run
 * at once with nothing else on it. With none, no trial ever starts, so the benchmark must say so first.
 */
export const hasRoomForTrial = (providers: readonly SandboxProviderSettings[], allowedProviderIds: readonly string[], minimum: SandboxMinimum | null): boolean =>
  providers.some((provider) => {
    if (!provider.enabled || (allowedProviderIds.length > 0 && !allowedProviderIds.includes(provider.id))) return false;
    const size = sandboxSizeOf(kilnSandboxSize(provider), minimum);
    if (minimum !== null && !providerFits(provider, size)) return false;
    return slotsFit({ maxLive: provider.maxLive, memoryBudgetMb: provider.memoryBudgetMb, memoryMb: size.memoryMb, fallbackMemoryMb: size.memoryMb }, 0, 0, 2 * RUN_HELD_SLOTS);
  });

/** Keeps the candidates a soft rule allows, unless the rule would leave none. */
const preferring = (
  candidates: SandboxProviderSettings[],
  keep: (provider: SandboxProviderSettings) => boolean,
): SandboxProviderSettings[] => {
  const kept = candidates.filter(keep);
  return kept.length === 0 ? candidates : kept;
};

/**
 * docs/specs/sandbox-provider-spillover.md. Picks the sandbox provider of a run, or of a setup.
 *
 * The hard rules: the provider is enabled, the product allows it, and its adapter builds. With
 * none left the product cannot run, which is a configuration fault. The soft rules prefer a
 * provider that supports Docker when the repository needs it, and one where the last build-ahead
 * of the repository did not fail; with none left they keep every candidate, and the preparation
 * fails or starts cold as it did with one provider. A provider marked down is skipped until its
 * mark ends.
 */
export class SandboxProviderSelector {
  constructor(private readonly ports: ProviderSelectionPorts) {}

  private async candidates(request: ProviderSelectionRequest, now: Date): Promise<SandboxProviderSettings[]> {
    await this.ports.refresh();
    const allowed = (provider: SandboxProviderSettings): boolean =>
      request.allowedProviderIds.length === 0 || request.allowedProviderIds.includes(provider.id);
    let candidates = this.ports
      .providers()
      .filter((provider) => provider.enabled && allowed(provider) && this.ports.capabilities(provider.id) !== null);
    if (candidates.length === 0) {
      throw new RunConfigurationError(
        request.allowedProviderIds.length === 0
          ? "The install settings hold no enabled sandbox provider that Factoree can use. Check the sandbox providers in Install settings."
          : `The product allows the sandbox providers ${request.allowedProviderIds.join(", ")}, and none of them is enabled and complete. Change the product's sandbox providers, or the providers in Install settings.`,
      );
    }
    // docs/specs/sandbox-memory-and-size.md. A provider below the size the repository needs cannot
    // serve it. With none left the repository cannot run, which is a configuration fault.
    const minimum = request.minimum ?? null;
    if (minimum !== null) {
      const fitting = candidates.filter((provider) => providerFits(provider, sandboxSizeOf(kilnSandboxSize(provider), minimum)));
      if (fitting.length === 0) {
        throw new RunConfigurationError(
          `The repository needs sandboxes of at least ${describeMinimum(minimum)} (the sandbox block of .factoree/config.yaml), and no sandbox provider it may use takes that size. ` +
            `Provider maximum: ${candidates.map(describeMaximum).join("; ")}. Raise the maximum or the memory budget of a provider in Install settings, or lower the sandbox block.`,
        );
      }
      candidates = fitting;
    }
    if (request.needsDocker) {
      candidates = preferring(candidates, (provider) => this.ports.capabilities(provider.id)?.supportsDocker === true);
    }
    if (request.repositoryUrl !== null) {
      const failed = await this.ports.failedBuildAheads(request.tenantId, request.repositoryUrl);
      candidates = preferring(candidates, (provider) => !failed.includes(provider.id));
    }
    return candidates.filter((provider) => !isProviderDown(provider, now));
  }

  /** Gives back the unused slots of a trial that did not start. */
  release(runId: string): Promise<void> {
    return this.ports.releaseHolds(runId);
  }

  /** True when the run holds slots of a provider. */
  async holds(runId: string): Promise<boolean> {
    return (await this.ports.heldProviderOf(runId)) !== null;
  }

  /**
   * Picks the provider of a run and holds `RUN_HELD_SLOTS` slots there. A run that already holds
   * slots keeps its provider, so a retried activity selects nothing new. A run that gave back its
   * slots during a wait for an answer first asks the provider that has its work sprite. Throws
   * `SandboxSlotUnavailableError` when no candidate has room: the workflow asks again later.
   */
  async selectForRun(request: ProviderSelectionRequest, now: Date = new Date()): Promise<string> {
    const held = await this.ports.heldProviderOf(request.runId);
    if (held !== null) return held;
    const candidates = await this.candidates(request, now);
    const usage = await this.ports.usage();
    const waiting = await this.ports.waitingProviderOf(request.runId);
    const ordered = selectionOrder(candidates, usage);
    for (const provider of [...ordered.filter(({ id }) => id === waiting), ...ordered.filter(({ id }) => id !== waiting)]) {
      if (await this.ports.hold(provider.id, request.runId, RUN_HELD_SLOTS, request.minimum ?? null)) return provider.id;
    }
    throw new SandboxSlotUnavailableError(
      candidates.length === 0
        ? "every sandbox provider the run may use is down after a failed create"
        : `no sandbox provider the run may use has ${RUN_HELD_SLOTS} free slots`,
    );
  }

  /**
   * Picks the provider of a setup, which holds no slots: the first in order with a free slot, or
   * the first in order, whose create then waits as before.
   */
  async selectForSetup(request: ProviderSelectionRequest, now: Date = new Date()): Promise<string> {
    const candidates = await this.candidates(request, now);
    const usage = await this.ports.usage();
    const ordered = selectionOrder(candidates, usage);
    const chosen = ordered.find((provider) => roomOf(provider, usage[provider.id]) >= 1) ?? ordered[0];
    if (chosen === undefined) throw new SandboxSlotUnavailableError("every sandbox provider the setup may use is down after a failed create");
    return chosen.id;
  }
}
