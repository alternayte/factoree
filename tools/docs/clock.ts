// The clock of the demo world. The API process loads this file with `node --import`, the seed imports
// it, and the browser gets the same stop through an init script. So a retake shows the same dates, the
// same "3h ago" and the same period of the results.

/** Wednesday, 10:24 UTC. Every date of the demo data counts back from here. */
export const DEMO_NOW = new Date("2026-12-16T10:24:00.000Z");

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

let now = DEMO_NOW.getTime();

const RealDate = Date;
// A proxy keeps one prototype, so `instanceof Date` holds for a date made before the clock stopped.
globalThis.Date = new Proxy(RealDate, {
  construct: (target, args, newTarget) => Reflect.construct(target, args.length === 0 ? [now] : args, newTarget) as Date,
  get: (target, key) => (key === "now" ? () => now : (Reflect.get(target, key) as unknown)),
});

/** A time before the demo "now". */
export const ago = (ms: number): Date => new RealDate(DEMO_NOW.getTime() - ms);

/** Runs one write of the seed at another time, for a store that takes the time from the clock. One at a time. */
export const at = async <T>(time: Date, write: () => Promise<T>): Promise<T> => {
  now = time.getTime();
  try {
    return await write();
  } finally {
    now = DEMO_NOW.getTime();
  }
};
