import type { ListBenchmarksResponse, ReadBenchmarkResponse, ReadBenchmarkSetupResponse } from "@/api/types.gen";
import { DEFAULT_EFFORT, DEFAULT_MODEL } from "@/features/products/model-defaults";

export type BenchmarkSummary = ListBenchmarksResponse["benchmarks"][number];
export type BenchmarkDetail = ReadBenchmarkResponse;
export type Trial = BenchmarkDetail["results"][number];
export type Configuration = BenchmarkSummary["configurations"][number];
export type PastRun = ReadBenchmarkSetupResponse["pastRuns"][number];

export const BENCHMARK_STATUS = {
  running: { label: "Running", tone: "accent" },
  finished: { label: "Finished", tone: "success" },
  stopped: { label: "Stopped", tone: "neutral" },
  failed: { label: "Failed", tone: "danger" },
} as const satisfies Record<BenchmarkSummary["status"], unknown>;

export const TRIAL_STATUS = {
  open: { label: "Waiting", tone: "neutral" },
  running: { label: "Running", tone: "accent" },
  passed: { label: "Passed", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
  not_run: { label: "Not run", tone: "neutral" },
} as const satisfies Record<Trial["status"], unknown>;

export const modelOf = ({ runner, model }: Configuration): string => model ?? DEFAULT_MODEL[runner];
export const effortOf = ({ effort }: Configuration): string => effort ?? DEFAULT_EFFORT;

/**
 * The estimated cost, with the rule of the server: each past run costs what it cost before, and one with
 * no recorded cost counts as the mean of the others. Null when none recorded a cost.
 */
export function estimateOf(costs: Array<number | null>, configurations: number, trialsPerPair: number): number | null {
  const known = costs.filter((cost) => cost !== null);
  if (known.length === 0) return null;
  const mean = known.reduce((sum, cost) => sum + cost, 0) / known.length;
  return costs.reduce<number>((sum, cost) => sum + (cost ?? mean), 0) * configurations * trialsPerPair;
}

/** The mean of the known values, or null when there is none. */
export function meanOf(values: Array<number | null>): number | null {
  const known = values.filter((value) => value !== null);
  return known.length === 0 ? null : known.reduce((sum, value) => sum + value, 0) / known.length;
}

export type BenchmarkSearch = { ws?: string; product?: string };

export function benchmarkSearch(search: Record<string, unknown>): BenchmarkSearch {
  const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);
  return { ...(text(search.ws) ? { ws: text(search.ws) } : {}), ...(text(search.product) ? { product: text(search.product) } : {}) };
}
