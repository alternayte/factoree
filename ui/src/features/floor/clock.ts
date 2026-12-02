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

/** The longest wall time one frame may move the clock: a hidden tab does not fast-forward the replay. */
export const MAX_FRAME_MS = 250;

/**
 * The highest speed of the looping motion (belt stripes, pistons, wheels, blinks, bobbing, shake,
 * steam). Above it a loop passes faster than a 60 fps frame can show, and it flickers or seems to
 * run backward. DI-21.374.
 */
export const LOOP_SPEED_MAX = 10;

type Mode = { kind: "live"; offset: number } | { kind: "replay"; to: number; spans: ReplaySpans; lead: number };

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
  private wall: number | null = null;
  private mode: Mode = { kind: "live", offset: 0 };

  constructor(at: number) {
    this.at = at;
  }

  /** Live: the floor time is the wall time plus the offset to the server clock. */
  live(offset: number): void {
    this.mode = { kind: "live", offset };
  }

  replay(to: number, spans: ReplaySpans, lead: number): void {
    this.mode = { kind: "replay", to, spans, lead };
  }

  seek(at: number): void {
    this.at = at;
    this.jumps += 1;
  }

  /** Moves the clock to the wall time `wall`, in epoch milliseconds. */
  advance(wall: number): void {
    const last = this.wall;
    this.wall = wall;
    const elapsed = last === null ? 0 : Math.max(0, Math.min(MAX_FRAME_MS, wall - last));
    const before = this.at;
    if (this.mode.kind === "live") {
      this.at = wall + this.mode.offset;
    } else if (this.playing && elapsed > 0) {
      const step = elapsed * this.speed;
      this.at = replayAdvance(before, step, this.mode.spans, this.mode.to, this.mode.lead);
      // More than the step is a jump over quiet time.
      if (this.at > before + step + 1) this.jumps += 1;
    }
    this.delta = this.at - before;
    // A loop moves as far as the floor moved, at most LOOP_SPEED_MAX times the wall time: paused
    // or at the window end it stands still.
    this.loopDelta = this.mode.kind === "live" ? elapsed : Math.min(LOOP_SPEED_MAX * elapsed, Math.max(0, this.delta));
    this.loop += this.loopDelta;
  }
}
