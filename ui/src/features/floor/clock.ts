/**
 * docs/specs/floor-replay.md, DI-21.373. The one floor clock of the floor page. Every moving and
 * time-based part of the floor reads it: the crates, the belts, the crew, the props, the labels,
 * the clock text and the scrubber. Live it is the server time (speed 1). Replay it moves at the
 * replay speed, stops on pause and jumps over the quiet time between runs. The scene advances it
 * once per animation frame. It has no DOM and no three.js, so it is tested alone.
 */

/** What replay needs to jump the quiet time: the spans while a run is on the line, and every change time, in order. */
export interface ReplaySpans {
  busy: ReadonlyArray<readonly [number, number]>;
  changes: readonly number[];
}

/**
 * Where replay is after `delta` floor milliseconds from `at`. Inside a busy span it plays; outside
 * one it jumps to `lead` before the next change, or to the window end when no change follows.
 */
export const replayAdvance = (at: number, delta: number, spans: ReplaySpans, to: number, lead: number): number => {
  const next = Math.min(to, at + delta);
  if (spans.busy.some(([start, end]) => start <= next && next <= end)) return next;
  const upcoming = spans.changes.find((time) => time > next);
  return upcoming === undefined ? to : Math.min(to, Math.max(next, upcoming - lead));
};

/** DI-21.377. The first of the sorted change `times` after `at`, or Infinity: when the floor moment can next change. */
export const nextChangeAfter = (times: readonly number[], at: number): number => {
  let low = 0;
  let high = times.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (times[middle]! <= at) low = middle + 1;
    else high = middle;
  }
  return times[low] ?? Infinity;
};

/** The longest wall time one frame may move the clock: a hidden tab does not fast-forward the replay. */
export const MAX_FRAME_MS = 250;

/**
 * The highest speed of the looping motion (belt stripes, pistons, wheels, blinks, bobbing, shake,
 * steam). Above it a loop passes faster than a 60 fps frame can show, and it flickers or seems to
 * run backward. DI-21.374.
 */
export const LOOP_SPEED_MAX = 10;

/** DI-21.376. How long the live clock takes to move most of the way to a new server offset. */
export const OFFSET_SMOOTH_MS = 1000;

type Mode = { kind: "live"; offset: number; target: number } | { kind: "replay"; to: number; spans: ReplaySpans; lead: number };

export class FloorClock {
  /** The floor time now, in epoch milliseconds. */
  at: number;
  /** Floor milliseconds per wall millisecond. Live is always 1. */
  speed = 1;
  playing = true;
  /**
   * Counts each jump of the clock: a seek, a new window, or a jump over quiet time. A part of the
   * floor that sees a new count stands where the new moment puts it, and does not walk there.
   */
  jumps = 0;
  /** The looping motion time: floor time, but never faster than LOOP_SPEED_MAX. It stops on pause. */
  loop = 0;
  /** The floor and loop milliseconds the last advance moved. */
  delta = 0;
  loopDelta = 0;
  private frame: number | null = null;
  private mode: Mode | null = null;

  /** `now` reads the wall time in epoch milliseconds. */
  constructor(
    at: number,
    private readonly now: () => number = Date.now,
  ) {
    this.at = at;
  }

  /**
   * Live: the floor time is the wall time plus the offset to the server clock. DI-21.376: a new
   * offset of the same live mode is a target that the clock moves to over about OFFSET_SMOOTH_MS,
   * so the latency of each poll does not shake the floor.
   */
  live(offset: number): void {
    if (this.mode?.kind === "live") {
      this.mode.target = offset;
      return;
    }
    this.mode = { kind: "live", offset, target: offset };
    this.seek(this.now() + offset);
  }

  replay(to: number, spans: ReplaySpans, lead: number): void {
    this.mode = { kind: "replay", to, spans, lead };
  }

  seek(at: number): void {
    this.at = at;
    this.jumps += 1;
  }

  /**
   * Moves the clock to the animation frame at `frameTime`, in the milliseconds of
   * requestAnimationFrame. The frame time gives only the elapsed time of replay and the loops; live
   * reads the wall time, which a sleep of the computer does not stop (DI-21.375).
   */
  advance(frameTime: number): void {
    const last = this.frame;
    this.frame = frameTime;
    const elapsed = last === null ? 0 : Math.max(0, Math.min(MAX_FRAME_MS, frameTime - last));
    const before = this.at;
    const mode = this.mode;
    if (mode?.kind === "live") {
      mode.offset += (mode.target - mode.offset) * Math.min(1, elapsed / OFFSET_SMOOTH_MS);
      // A smaller offset never moves the floor back: it holds until the time catches up.
      this.at = Math.max(before, this.now() + mode.offset);
    } else if (mode?.kind === "replay" && this.playing && elapsed > 0) {
      const step = elapsed * this.speed;
      this.at = replayAdvance(before, step, mode.spans, mode.to, mode.lead);
      // More than the step is a jump over quiet time.
      if (this.at > before + step + 1) this.jumps += 1;
    }
    this.delta = this.at - before;
    // A loop moves as far as the floor moved, at most LOOP_SPEED_MAX times the wall time: paused
    // or at the window end it stands still.
    this.loopDelta = mode?.kind === "live" ? elapsed : Math.min(LOOP_SPEED_MAX * elapsed, Math.max(0, this.delta));
    this.loop += this.loopDelta;
  }
}
