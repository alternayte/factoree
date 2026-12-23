import type { ListProductionErrorsResponse, ReadProductionErrorResponse } from "@/api/types.gen";

export type ErrorSummary = ListProductionErrorsResponse["errors"][number];
export type ErrorDetail = ReadProductionErrorResponse;
export type Investigation = ErrorDetail["investigations"][number];
export type ErrorState = ErrorSummary["state"];
type Tone = "neutral" | "accent" | "success" | "warning" | "danger";

export const STATE: Record<ErrorState, { label: string; tone: Tone }> = {
  seen: { label: "Too few events", tone: "neutral" },
  waiting: { label: "Waiting", tone: "neutral" },
  choose_repository: { label: "Choose a repository", tone: "warning" },
  investigating: { label: "Investigating", tone: "accent" },
  inconclusive: { label: "Inconclusive", tone: "warning" },
  issue: { label: "Issue created", tone: "accent" },
  fixed_on_default_branch: { label: "Fixed on the default branch", tone: "success" },
  dismissed: { label: "Dismissed", tone: "neutral" },
};

type DeployResult = NonNullable<ErrorSummary["deployResult"]>;
export const DEPLOY: Record<DeployResult, { label: string; tone: Tone }> = {
  stopped: { label: "Stopped", tone: "success" },
  continues: { label: "Continues", tone: "danger" },
  not_enough_data: { label: "Not enough data", tone: "neutral" },
  not_checked: { label: "Not checked", tone: "neutral" },
};

export const TOOL: Record<ErrorSummary["tool"], string> = { newrelic: "New Relic", sentry: "Sentry", datadog: "Datadog" };

export const CHOSEN: Record<NonNullable<ErrorSummary["chosenAs"]>, string> = {
  new: "a new error",
  returning: "an error that returned",
  spiking: "an error that spikes",
  old: "an error from before the connection",
};

export const MATCH: Record<NonNullable<ErrorSummary["repositoryMatch"]>, string> = {
  link: "from the repository link of the tool",
  rule: "from a service rule",
  stack: "from the stack trace",
  person: "chosen by a person",
};

/** The last part of a class name with its namespace, such as NullReferenceException. */
export const shortClass = (errorClass: string): string => errorClass.split(/::|[./\\]/).filter(Boolean).at(-1) ?? errorClass;

export const numberOf = (value: number): string => value.toLocaleString("en-US");

export type ErrorsSearch = { ws?: string; product?: string; state?: ErrorState | "all"; page?: number };

export const STATE_FILTERS = Object.keys(STATE) as ErrorState[];

export function errorsSearch(search: Record<string, unknown>): ErrorsSearch {
  const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);
  const state = text(search.state);
  const page = Number(search.page);
  return {
    ...(text(search.ws) ? { ws: text(search.ws) } : {}),
    ...(text(search.product) ? { product: text(search.product) } : {}),
    ...(state === "all" || STATE_FILTERS.includes(state as ErrorState) ? { state: state as ErrorState | "all" } : {}),
    ...(Number.isInteger(page) && page > 1 ? { page } : {}),
  };
}
