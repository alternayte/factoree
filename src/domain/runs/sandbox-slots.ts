import type { Logger } from "~/telemetry/logger.js";
import { isBackgroundSandboxRunId } from "~/domain/runs/background-sandbox.js";
import type { SandboxRef } from "./sandbox.js";
import { SandboxSlotUnavailableError } from "./sandbox-slot-error.js";

/** A retained sandbox: the work sandbox of a Run that ended, kept for inspection until retention ends. */
export interface RetainedSandbox {
  leaseId: string;
  adapter: string;
  sandboxId: string;
  tenantId: string;
  runId: string;
  /** docs/specs/waiting-slot.md. The work sprite of a run that waits for an answer. */
  waiting?: boolean;
}

export type SandboxReservation =
  | { kind: "granted"; leaseId: string }
  /**
   * The provider is at its limit. This caller deletes the marked sandbox: a retained one, then the
   * work sprite of a run that waits for an answer (docs/specs/waiting-slot.md), then one of a test
   * review (docs/specs/test-review.md, DI-21.551).
   */
  | { kind: "evict"; victim: RetainedSandbox }
  /** The provider is at its limit, and no retained sandbox can go. */
  | { kind: "full"; live: number; memoryMb: number };

/**
 * docs/specs/sandbox-provider-spillover.md and docs/specs/sandbox-memory-and-size.md. The limits a
 * create or a hold counts against: the live sandbox limit, and the memory budget of the provider.
 * `memoryMb` is the memory of each sandbox or slot asked for. A lease from before the memory budget
 * holds no memory, and counts as `fallbackMemoryMb`, the provider size.
 */
export interface SlotLimits {
  maxLive: number | null;
  memoryBudgetMb: number | null;
  memoryMb: number;
  fallbackMemoryMb: number;
}

/** True when `count` more sandboxes of `limits.memoryMb` fit the limits, next to what is live. */
export const slotsFit = (limits: SlotLimits, live: number, usedMemoryMb: number, count: number): boolean =>
  (limits.maxLive === null || live + count <= limits.maxLive) &&
  (limits.memoryBudgetMb === null || usedMemoryMb + count * limits.memoryMb <= limits.memoryBudgetMb);

/**
 * docs/specs/release-0-1-0.md, DI-15.14. One lease per live sandbox of a provider, from the
 * reservation before the create to the delete. `reserve` counts and grants under one lock per
 * provider, so concurrent creates on any worker never pass `maxLive`.
 */
export interface SandboxLeaseStore {
  /**
   * `maxLive` null records the lease and enforces no limit. docs/specs/sandbox-provider-spillover.md:
   * a run that holds an unused slot on the provider takes that slot, and counts nothing.
   */
  reserve(input: { adapter: string; runId: string } & SlotLimits): Promise<SandboxReservation>;
  /**
   * docs/specs/sandbox-provider-spillover.md. Holds `count` slots of the provider for the run, the
   * slots it already holds or uses included. Granted answers an empty lease id.
   */
  hold(input: { adapter: string; runId: string; count: number } & SlotLimits): Promise<SandboxReservation>;
  /** The provider where the run holds slots, or null. */
  heldProviderOf(runId: string): Promise<string | null>;
  /**
   * docs/specs/waiting-slot.md. The provider of the work sprite of a run that gave back its slots, or
   * null when the run holds its slots or another run took the sprite.
   */
  waitingProviderOf(runId: string): Promise<string | null>;
  /** Gives back the held slots of the run that no sandbox uses. */
  releaseHolds(runId: string): Promise<void>;
  /**
   * The live leases of each provider, and how many of them a run can take: the retained sandboxes, and
   * the work sprites of runs that wait for an answer.
   */
  usage(): Promise<Record<string, { live: number; retained: number }>>;
  /** The create returned this sandbox. */
  bind(leaseId: string, sandboxId: string): Promise<void>;
  /** The create failed, so the reservation goes. */
  abandon(leaseId: string): Promise<void>;
  /**
   * The sandbox is deleted, so its lease goes. A held slot of a run that has not ended stays held.
   * A sandbox with no lease is ignored.
   */
  release(adapter: string, sandboxId: string): Promise<void>;
  /** The evicted sandbox is deleted: its lease goes, and its Run no longer names it. */
  evicted(victim: RetainedSandbox): Promise<void>;
  /** The delete failed: the sandbox stays live and can be chosen again. */
  evictionFailed(victim: RetainedSandbox): Promise<void>;
  /** Marks the lease of a sandbox whose delete at the provider failed. */
  destroyFailed(adapter: string, sandboxId: string): Promise<void>;
  /** The sandboxes whose delete failed, oldest mark first, then those an ended test review left. */
  failedDestroys(limit: number): Promise<Array<{ adapter: string; sandboxId: string }>>;
}

export interface SandboxSlotsOptions {
  store: SandboxLeaseStore;
  /** Deletes a sandbox at the provider, with no lease bookkeeping. */
  destroy: (ref: SandboxRef) => Promise<void>;
  /** Every adapter uses one fixed workspace path, and `destroy` needs a complete ref. */
  workspacePath: string;
  logger?: Logger;
  onEvicted?: (victim: RetainedSandbox) => void;
  /** How long one acquire waits for a slot before it gives the wait back to the workflow. */
  waitMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_WAIT_MS = 60_000;
const DEFAULT_POLL_MS = 5_000;

/**
 * DI-15.14. Gives each sandbox create a slot of the provider's `sandboxMaxLive`. At the limit it
 * deletes the oldest retained sandbox. With none retained it waits a short time, then throws
 * `SandboxSlotUnavailableError`, and the workflow waits on, bounded by the Run budget. A long
 * wait in the workflow survives a worker restart, and a wait inside an activity does not.
 */
export class SandboxSlots {
  constructor(private readonly options: SandboxSlotsOptions) {}

  /** Answers the lease id of the reserved slot. */
  async acquire(adapter: string, runId: string, limits: SlotLimits): Promise<string> {
    const waitMs = this.options.waitMs ?? DEFAULT_WAIT_MS;
    const pollMs = this.options.pollMs ?? DEFAULT_POLL_MS;
    const sleep = this.options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const deadline = Date.now() + waitMs;
    for (;;) {
      const reservation = await this.options.store.reserve({ adapter, runId, ...limits });
      if (reservation.kind === "granted") return reservation.leaseId;
      if (reservation.kind === "evict") {
        if (await this.evict(reservation.victim, runId)) continue;
      } else if (Date.now() >= deadline) {
        throw new SandboxSlotUnavailableError(
          `the ${adapter} provider runs ${reservation.live} sandboxes of Factoree with ${reservation.memoryMb} MB, its limit is ${limits.maxLive ?? "none"} and its memory budget ${limits.memoryBudgetMb === null ? "none" : `${limits.memoryBudgetMb} MB`}, and none is retained`,
        );
      }
      await sleep(pollMs);
    }
  }

  private async evict(victim: RetainedSandbox, runId: string): Promise<boolean> {
    try {
      await this.options.destroy({ id: victim.sandboxId, adapter: victim.adapter, workspacePath: this.options.workspacePath });
    } catch (error) {
      this.options.logger?.error("the retained sandbox was not deleted, so it still takes a slot", {
        sprite_id: victim.sandboxId,
        adapter: victim.adapter,
        run_id: victim.runId,
        error: String(error),
        step: "sandbox_limit",
      });
      await this.options.store.evictionFailed(victim);
      return false;
    }
    await this.options.store.evicted(victim);
    this.options.onEvicted?.(victim);
    this.options.logger?.info(`${isBackgroundSandboxRunId(victim.runId) ? "a sandbox of a test review, an error investigation, a QA sweep or a trial" : victim.waiting === true ? "the work sprite of a run that waits for an answer" : "the oldest retained sandbox"} is deleted to free a slot of the provider limit`, {
      sprite_id: victim.sandboxId,
      adapter: victim.adapter,
      retained_run_id: victim.runId,
      run_id: runId,
      step: "sandbox_limit",
    });
    return true;
  }

  /**
   * docs/specs/sandbox-provider-spillover.md. Holds `count` slots of the provider for the run. At the
   * limit it deletes retained sandboxes of that provider, one at a time. False when the provider
   * has no room: the caller then tries the next provider.
   */
  async hold(adapter: string, runId: string, count: number, limits: SlotLimits): Promise<boolean> {
    for (;;) {
      const reservation = await this.options.store.hold({ adapter, runId, count, ...limits });
      if (reservation.kind === "granted") return true;
      if (reservation.kind === "full") return false;
      if (!(await this.evict(reservation.victim, runId))) return false;
    }
  }

  bind(leaseId: string, sandboxId: string): Promise<void> {
    return this.options.store.bind(leaseId, sandboxId);
  }

  abandon(leaseId: string): Promise<void> {
    return this.options.store.abandon(leaseId);
  }

  release(adapter: string, sandboxId: string): Promise<void> {
    return this.options.store.release(adapter, sandboxId);
  }

  destroyFailed(adapter: string, sandboxId: string): Promise<void> {
    return this.options.store.destroyFailed(adapter, sandboxId);
  }

  failedDestroys(limit: number): Promise<Array<{ adapter: string; sandboxId: string }>> {
    return this.options.store.failedDestroys(limit);
  }
}
