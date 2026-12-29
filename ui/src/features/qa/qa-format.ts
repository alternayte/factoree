import type { ListQaAreasResponse, ListQaFindingsResponse, ListQaSweepsResponse, ReadQaFindingResponse } from "@/api/types.gen";

export type Sweep = ListQaSweepsResponse["sweeps"][number];
export type Area = ListQaAreasResponse["areas"][number];
export type FindingSummary = ListQaFindingsResponse["findings"][number];
export type FindingDetail = ReadQaFindingResponse;
export type FindingState = FindingSummary["state"];
type Tone = "neutral" | "accent" | "success" | "warning" | "danger";

export const STATE: Record<FindingState, { label: string; tone: Tone }> = {
  open: { label: "Open", tone: "warning" },
  issue: { label: "Issue created", tone: "accent" },
  fixed: { label: "Fixed", tone: "success" },
  dismissed: { label: "Dismissed", tone: "neutral" },
  counted: { label: "Counts on another finding", tone: "neutral" },
};

export const KIND: Record<FindingSummary["kind"], { label: string; hint: string }> = {
  fault: { label: "Fault", hint: "The app broke." },
  expectation: { label: "Expectation", hint: "The app works, and does something else than a source says." },
  look: { label: "Look", hint: "Something looks wrong. No check proves it." },
};

const RUNNING = { label: "Repeating", tone: "accent" } as const;
const RESULT: Record<NonNullable<FindingSummary["result"]>, { label: string; tone: Tone }> = {
  proven: { label: "Failed 3 of 3", tone: "danger" },
  flaky: { label: "Flaky", tone: "warning" },
  step_failed: { label: "Step failed", tone: "neutral" },
  not_reproduced: { label: "Not reproduced", tone: "neutral" },
  not_checked: { label: "Not checked", tone: "neutral" },
  shown: { label: "Screenshot", tone: "neutral" },
};
export const resultOf = (result: FindingSummary["result"]): { label: string; tone: Tone } => (result === null ? RUNNING : RESULT[result]);

export const VERDICT: Record<NonNullable<FindingSummary["verdict"]>, { label: string; tone: Tone }> = {
  real: { label: "Real", tone: "danger" },
  not_a_bug: { label: "Not a bug", tone: "neutral" },
  unsure: { label: "Unsure", tone: "warning" },
};

export const DISMISS: Record<NonNullable<FindingDetail["dismissReason"]>, string> = { not_a_bug: "Not a bug", will_not_fix: "Will not fix", duplicate: "Duplicate" };

/** A finding that counts on another one is no work, so the list leaves it out. */
export const STATE_FILTERS = ["open", "issue", "fixed", "dismissed"] as const satisfies readonly FindingState[];

export type QaSearch = { ws?: string; product?: string; state?: (typeof STATE_FILTERS)[number]; page?: number };

export function qaSearch(search: Record<string, unknown>): QaSearch {
  const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);
  const state = STATE_FILTERS.find((candidate) => candidate === search.state);
  const page = Number(search.page);
  return {
    ...(text(search.ws) ? { ws: text(search.ws) } : {}),
    ...(text(search.product) ? { product: text(search.product) } : {}),
    ...(state ? { state } : {}),
    ...(Number.isInteger(page) && page > 1 ? { page } : {}),
  };
}
