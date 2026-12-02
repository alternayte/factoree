import { describe, expect, it } from "vitest";
import { delegationTimeOf, type TimedRun } from "~/domain/results/results.js";

/** docs/specs/results-page.md, DI-21.359. The waits of runs of one work item count once. */
describe("delegationTimeOf", () => {
  const at = (hour: number) => new Date(Date.UTC(2026, 10, 2, hour));
  const waiting = (status: string): TimedRun => ({
    createdAt: at(9),
    completedAt: at(13),
    waitedMs: 0,
    changes: [
      { status: "REFINING", at: at(9) },
      { status, at: at(10) },
      { status: "IMPLEMENTING", at: at(12) },
      { status: "READY_FOR_HUMAN", at: at(13) },
    ],
  });

  it("counts two runs that wait for an answer from 10:00 to 12:00 as 2 hours of human time", () => {
    const time = delegationTimeOf(at(14), [waiting("WAITING_FOR_INPUT"), waiting("WAITING_FOR_INPUT")]);
    // 9:00 to 14:00: 2 hours waiting, 1 hour after both runs ended, 2 hours of work.
    expect(time).toEqual({ totalMs: 5 * 3_600_000, humanMs: 3 * 3_600_000, blockerMs: 0, slotMs: 0, factoryMs: 2 * 3_600_000, settled: true });
  });

  it("counts two runs held from 10:00 to 12:00 as 2 hours of blocker time", () => {
    const time = delegationTimeOf(at(13), [waiting("WAITING_FOR_BLOCKERS"), waiting("WAITING_FOR_UPDATE")]);
    expect(time.blockerMs).toBe(2 * 3_600_000);
    expect(time.factoryMs).toBe(2 * 3_600_000);
  });

  it("marks a split with a live run as not settled", () => {
    expect(delegationTimeOf(at(14), [{ ...waiting("WAITING_FOR_INPUT"), completedAt: null }]).settled).toBe(false);
  });
});
