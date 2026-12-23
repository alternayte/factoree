import { DAY_MS, ERROR_WINDOW_MS, HOUR_MS, hourStart, type ChosenAs, type DeployMeasurement, type ErrorState } from "./error-watch.js";
import type { TimeRange } from "./error-tool.js";

/** The events of one error in one hour. */
export interface HourCount {
  hour: Date;
  events: number;
}

export const SPIKE_MIN_EVENTS = 50;
export const SPIKE_FACTOR = 10;
const SPIKE_WEEK_MS = 7 * DAY_MS;
/** After an investigation, a spike gives a new one only this long later, so one spike starts one session. */
const SPIKE_REST_MS = DAY_MS;
/** A deploy often comes after its issue closes, so events count as a return from this long after it. */
const CLOSED_GRACE_MS = DAY_MS;

const sum = (counts: readonly HourCount[], from: number, to: number): number =>
  counts.reduce((total, count) => (count.hour.getTime() >= from && count.hour.getTime() < to ? total + count.events : total), 0);

export const eventsSince = (counts: readonly HourCount[], since: Date): number => sum(counts, since.getTime(), Number.POSITIVE_INFINITY);

/** The events of the last 14 days. */
export const eventsInWindow = (counts: readonly HourCount[], now: Date): number => sum(counts, hourStart(now).getTime() - ERROR_WINDOW_MS, Number.POSITIVE_INFINITY);

/**
 * docs/specs/error-watch.md. True when one of the hours holds at least 50 events and 10 times the
 * hourly mean of the 7 days before it. Factoree computes it from the stored counts, for each tool.
 */
export const isSpiking = (counts: readonly HourCount[], hours: readonly Date[]): boolean =>
  hours.some((hour) => {
    const at = hour.getTime();
    const events = sum(counts, at, at + HOUR_MS);
    const mean = sum(counts, at - SPIKE_WEEK_MS, at) / (SPIKE_WEEK_MS / HOUR_MS);
    return events >= SPIKE_MIN_EVENTS && events >= SPIKE_FACTOR * mean;
  });

/** What the choice reads of the newest issue of the error. */
export interface IssueFacts {
  closedAt: Date | null;
  canceled: boolean;
  /** A merged pull request of the issue whose deploy Factoree did not measure yet. */
  measurementPending: boolean;
  lastMeasurement: Pick<DeployMeasurement, "at"> | null;
}

export interface ChoiceInput {
  state: ErrorState;
  stateAt: Date;
  existedBefore: boolean;
  /** The last event that Factoree knew before this read, or null for an error it sees for the first time. */
  previousLastSeenAt: Date | null;
  lastSeenAt: Date;
  counts: readonly HourCount[];
  issue: IssueFacts | null;
  minEvents: number;
  now: Date;
}

/** `keep` changes nothing. */
export type Choice = { kind: "keep" } | { kind: "choose"; as: ChosenAs } | { kind: "dismiss" };

const KEEP: Choice = { kind: "keep" };

/**
 * docs/specs/error-watch.md, "Choose". What Factoree does with one error after a read. An error with an
 * open issue gets no second one. An error returns when it had no event for 14 days, or when it goes on
 * after its issue is done.
 */
export const chooseError = (input: ChoiceInput): Choice => {
  const { counts, now, state } = input;
  if (state === "dismissed" || state === "investigating") return KEEP;
  const recent = [hourStart(now), new Date(hourStart(now).getTime() - HOUR_MS)];
  const enough = eventsInWindow(counts, now) >= input.minEvents;
  const silent = input.previousLastSeenAt !== null && input.lastSeenAt.getTime() - input.previousLastSeenAt.getTime() >= ERROR_WINDOW_MS;
  const returning = silent && enough;

  if (state === "issue") {
    const issue = input.issue;
    if (issue === null || issue.closedAt === null) return KEEP;
    if (issue.canceled) return { kind: "dismiss" };
    if (issue.measurementPending) return KEEP;
    const measuredAt = issue.lastMeasurement === null ? 0 : new Date(issue.lastMeasurement.at).getTime();
    const since = new Date(Math.max(measuredAt, issue.closedAt.getTime() + CLOSED_GRACE_MS));
    return eventsSince(counts, hourStart(new Date(since.getTime() + HOUR_MS - 1))) >= input.minEvents ? { kind: "choose", as: "returning" } : KEEP;
  }
  if (state === "inconclusive" || state === "fixed_on_default_branch") {
    if (returning) return { kind: "choose", as: "returning" };
    const rested = recent.filter((hour) => hour.getTime() >= input.stateAt.getTime() + SPIKE_REST_MS);
    return isSpiking(counts, rested) ? { kind: "choose", as: "spiking" } : KEEP;
  }
  if (isSpiking(counts, recent)) return { kind: "choose", as: "spiking" };
  if (state !== "seen") return KEEP;
  if (returning) return { kind: "choose", as: "returning" };
  return enough ? { kind: "choose", as: input.existedBefore ? "old" : "new" } : KEEP;
};

/** The order of the waiting errors: new, returning and spiking first, then the old ones, by users and then by events. */
export const compareWaiting = (
  a: { chosenAs: ChosenAs | null; users: number; events: number; id: string },
  b: { chosenAs: ChosenAs | null; users: number; events: number; id: string },
): number => {
  const rank = (chosenAs: ChosenAs | null): number => (chosenAs === "old" ? 1 : 0);
  return rank(a.chosenAs) - rank(b.chosenAs) || b.users - a.users || b.events - a.events || (a.id < b.id ? -1 : 1);
};

/** A read of more than this is a first read or a long outage, so Factoree reads whole days of it. */
const HOURLY_READ_MS = 2 * DAY_MS;

/**
 * The ranges of one read, oldest first. Each range starts at an hour, and its count is stored at that
 * hour and replaces the old one, so a second read of the same hour counts nothing twice. A range of a
 * day gives its events to its first hour: a mean over 7 days and a sum over 14 days stay right.
 */
export const readRanges = (position: Date | null, now: Date): TimeRange[] => {
  const end = now.getTime();
  const oldest = hourStart(new Date(end - ERROR_WINDOW_MS)).getTime();
  let at = position === null ? oldest : Math.max(oldest, hourStart(position).getTime());
  const ranges: TimeRange[] = [];
  while (at < end) {
    const step = end - at > HOURLY_READ_MS ? DAY_MS : HOUR_MS;
    const to = Math.min(at + step, end);
    ranges.push({ from: new Date(at), to: new Date(to) });
    at = to;
  }
  return ranges;
};
