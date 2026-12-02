import { describe, expect, it } from "vitest";
import { FloorClock, LOOP_SPEED_MAX, MAX_FRAME_MS, replayAdvance } from "../../ui/src/features/floor/clock.js";

// docs/specs/floor-replay.md, DI-21.373. The one floor clock that moves every part of the floor.
const LEAD = 20_000;
const FROM = 1_000_000;
const TO = FROM + 3_600_000;
// One run on the line from +100 s to +400 s, and the next change at +2000 s.
const spans = { busy: [[FROM + 100_000, FROM + 400_000]] as Array<[number, number]>, changes: [FROM + 100_000, FROM + 400_000, FROM + 2_000_000] };

const replayClock = (at: number, speed: number): FloorClock => {
  const clock = new FloorClock(at);
  clock.replay(TO, spans, LEAD);
  clock.speed = speed;
  clock.advance(0);
  return clock;
};

/** Advances the clock frame by frame at 60 fps for `ms` of wall time. */
const play = (clock: FloorClock, from: number, ms: number): number => {
  let wall = from;
  for (const end = from + ms; wall < end; ) {
    wall = Math.min(end, wall + 1000 / 60);
    clock.advance(wall);
  }
  return wall;
};

describe("floor clock", () => {
  it("moves the floor at the replay speed per frame, not in steps", () => {
    for (const speed of [1, 10, 60, 120]) {
      const clock = replayClock(FROM + 150_000, speed);
      clock.advance(1000 / 60);
      expect(clock.at - (FROM + 150_000)).toBeCloseTo((1000 / 60) * speed, 6);
      play(clock, 1000 / 60, 1000 - 1000 / 60);
      expect(clock.at - (FROM + 150_000)).toBeCloseTo(1000 * speed, 6);
    }
  });

  it("stands still on pause, the loops too, and plays on from there", () => {
    const clock = replayClock(FROM + 150_000, 60);
    clock.playing = false;
    const loop = clock.loop;
    play(clock, 0, 2000);
    expect(clock.at).toBe(FROM + 150_000);
    expect(clock.loop).toBe(loop);
    clock.playing = true;
    clock.advance(2000 + 100);
    expect(clock.at).toBe(FROM + 150_000 + 100 * 60);
  });

  it("counts a seek as a jump and moves from the new time", () => {
    const clock = replayClock(FROM + 150_000, 10);
    const jumps = clock.jumps;
    clock.seek(FROM + 300_000);
    expect(clock.jumps).toBe(jumps + 1);
    clock.advance(100);
    expect(clock.at).toBe(FROM + 300_000 + 1000);
  });

  it("jumps over quiet time to the lead before the next change, and counts the jump", () => {
    const clock = replayClock(FROM + 399_000, 10);
    const jumps = clock.jumps;
    clock.advance(200);
    expect(clock.at).toBe(FROM + 2_000_000 - LEAD);
    expect(clock.jumps).toBe(jumps + 1);
    // The loops do not race through the jump.
    expect(clock.loopDelta).toBe(200 * LOOP_SPEED_MAX);
  });

  it("stops at the window end with no change after it", () => {
    expect(replayAdvance(FROM + 2_100_000, 1000, spans, TO, LEAD)).toBe(TO);
    const clock = replayClock(TO - 10, 120);
    clock.advance(100);
    expect(clock.at).toBe(TO);
    clock.advance(200);
    expect(clock.loopDelta).toBe(0);
  });

  it("runs the loops at the speed up to LOOP_SPEED_MAX", () => {
    const slow = replayClock(FROM + 150_000, 1);
    slow.advance(100);
    expect(slow.loopDelta).toBe(100);
    const fast = replayClock(FROM + 150_000, 120);
    fast.advance(100);
    expect(fast.loopDelta).toBe(100 * LOOP_SPEED_MAX);
  });

  it("does not fast-forward over a long frame, as after a hidden tab", () => {
    const clock = replayClock(FROM + 150_000, 10);
    clock.advance(60_000);
    expect(clock.at).toBe(FROM + 150_000 + MAX_FRAME_MS * 10);
  });

  it("follows the server time live, whatever the speed and the pause", () => {
    const clock = new FloorClock(0);
    clock.live(-500);
    clock.speed = 120;
    clock.playing = false;
    clock.advance(1_000_000);
    clock.advance(1_000_016);
    expect(clock.at).toBe(1_000_016 - 500);
    expect(clock.loopDelta).toBe(16);
  });
});
