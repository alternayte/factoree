import { isBenchmarkRunId } from "../benchmark/benchmark.js";
import { isPrProofRunId } from "../pr-proof/pr-proof.js";

/**
 * docs/specs/benchmark.md and docs/specs/pr-proof.md. True for a trial of a benchmark and for a PR proof.
 * Each one has a run row, and it is no run of a work item: it takes no run slot, it holds its sandboxes
 * before it starts and takes no others, and no list, number or metric of runs counts it.
 */
export const isBackgroundRunId = (runId: string): boolean => isBenchmarkRunId(runId) || isPrProofRunId(runId);
