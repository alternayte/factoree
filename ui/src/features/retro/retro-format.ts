import type { GetRetroResponse, GetTestReviewResponse, ListRetrosResponse, ListTestReviewsResponse } from "@/api/types.gen";

/** docs/specs/retro-agent.md. The shared formatting of the Retro pages. */
export type RetroSummary = ListRetrosResponse["retros"][number];
export type RetroDetail = GetRetroResponse;
export type Finding = RetroDetail["findings"][number];
/** docs/specs/retro-web-research.md. A stored search hit or page of a retro. */
export type WebResultRef = RetroDetail["webResults"][number];
export type SignalResultRef = RetroDetail["signalResults"][number];

/** formatDay renders a published date as a day, since a source date has no reliable time. */
export const formatDay = (value: string | null): string => {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(undefined, { dateStyle: "medium" });
};

export const formatBytes = (bytes: number): string =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1024 / 1024).toFixed(1)} MiB`;

/** webResultLabel names a web result by its title, or by its URL when it has none. */
export const webResultLabel = (result: { title: string | null; url: string }): string => result.title?.trim() || result.url;

export const retroTone = (status: RetroSummary["status"]) =>
  status === "running" ? "accent" : status === "succeeded" ? "success" : "danger";

export const KIND_TONE = { factory: "accent", error: "danger", idea: "warning", test: "accent" } as const;

/** docs/specs/test-review.md. */
export type TestReviewSummary = ListTestReviewsResponse["reviews"][number];
export type TestReviewDetail = GetTestReviewResponse;
export type TestCheck = TestReviewDetail["checks"][number];

export const CHECK_STATUS = {
  pending: { tone: "accent", label: "being checked" },
  stands: { tone: "success", label: "stands" },
  dropped: { tone: "neutral", label: "dropped" },
  not_checked: { tone: "warning", label: "not checked" },
} as const;

export const CHECK_KIND_LABEL = { speed_up: "speed-up", removal: "removal" } as const;

/** The time of a test or of a whole run. */
export const formatTestTime = (ms: number): string => {
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1_000);
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};

export const FINDING_STATUS_LABEL: Record<Finding["status"], string> = {
  proposed: "proposed",
  created: "issue created",
  dismissed: "dismissed",
  already_proposed: "already proposed",
};

const runs = (count: number): string => `${count} ${count === 1 ? "run" : "runs"}`;

/**
 * DI-21.412. The Factoree release range of a finding's cited runs. A run with no recorded version
 * ran before `firstVersionedRelease`, which the API sends, so the page and the prompt agree.
 */
export const formatVersionRange = (range: NonNullable<Finding["runVersionRange"]>, firstVersionedRelease: string): string => {
  const known =
    range.oldest === null || range.newest === null ? null : range.oldest === range.newest ? range.oldest : `${range.oldest} to ${range.newest}`;
  const unknown = range.unknownRuns === 0 ? null : `${runs(range.unknownRuns)} before ${firstVersionedRelease}`;
  const builds = range.unknownBuilds === 0 ? null : `${runs(range.unknownBuilds)} of an unknown build`;
  return [known, unknown, builds].filter((part) => part !== null).join(", ");
};

export const percent = (rate: number | null): string => (rate === null ? "—" : `${Math.round(rate * 100)}%`);

export const decimal = (value: number | null): string => (value === null ? "—" : value.toFixed(value < 10 ? 2 : 1));

/** The ISO weekdays, as the retro settings number them: 1 is Monday. */
export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

export const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
export const hourLabel = (hour: number): string => `${String(hour).padStart(2, "0")}:00`;

export const browserTimeZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

export const isTimeZone = (value: string): boolean => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

/** The IANA zones the browser knows, for the time zone suggestions. */
export const timeZones = (): string[] => {
  try {
    return (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    return [];
  }
};
