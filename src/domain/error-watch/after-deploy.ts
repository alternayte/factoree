import { DAY_MS, type DeployMeasurement, type DeployResult } from "./error-watch.js";
import { DEPLOY_WINDOW_MS } from "~/domain/pull-requests/deploys.js";

/** Fewer events than this before the deploy prove nothing. */
export const MIN_EVENTS_BEFORE = 5;
const STOPPED_SHARE = 0.1;

export const deployVerdict = (before: number, after: number): DeployResult =>
  before < MIN_EVENTS_BEFORE ? "not_enough_data" : after <= before * STOPPED_SHARE ? "stopped" : "continues";

/** One pull request of the issue, with its deploys. */
export interface FixPullRequest {
  id: string;
  state: "open" | "merged" | "closed";
  closedAt: Date | null;
  deploys: Array<{ environment: string; state: "success" | "failure"; createdAt: Date }>;
}

export type MeasurementDue =
  | { kind: "wait" }
  /** No successful deploy of an environment of the source came in the deploy window. */
  | { kind: "not_checked"; pullRequestIds: string[] }
  | { kind: "measure"; pullRequestIds: string[]; deployedAt: Date };

/**
 * docs/specs/error-watch.md. What to measure now. The merged pull requests that no measurement holds
 * are one fix, and it is deployed when each of them has a successful deploy to an environment of the
 * source. Factoree measures when the 24 hours after the last of these deploys are over.
 */
export const measurementDue = (input: {
  pullRequests: readonly FixPullRequest[];
  measured: readonly DeployMeasurement[];
  environments: readonly string[];
  now: Date;
}): MeasurementDue => {
  const done = new Set(input.measured.flatMap((measurement) => measurement.pullRequestIds));
  const merged = input.pullRequests.filter((pullRequest) => pullRequest.state === "merged" && !done.has(pullRequest.id));
  if (merged.length === 0 || input.pullRequests.some((pullRequest) => pullRequest.state === "open")) return { kind: "wait" };
  const environments = new Set(input.environments.map((environment) => environment.toLowerCase()));
  const deployedAt = merged.map((pullRequest) =>
    pullRequest.deploys
      .filter((deploy) => deploy.state === "success" && environments.has(deploy.environment.toLowerCase()))
      .reduce<Date | null>((first, deploy) => (first === null || deploy.createdAt < first ? deploy.createdAt : first), null),
  );
  const pullRequestIds = merged.map((pullRequest) => pullRequest.id);
  const known = deployedAt.filter((at) => at !== null);
  if (known.length === merged.length) {
    const last = new Date(Math.max(...known.map((at) => at.getTime())));
    return input.now.getTime() >= last.getTime() + DAY_MS ? { kind: "measure", pullRequestIds, deployedAt: last } : { kind: "wait" };
  }
  const lastMerge = Math.max(...merged.map((pullRequest) => pullRequest.closedAt?.getTime() ?? 0));
  return input.now.getTime() >= lastMerge + DEPLOY_WINDOW_MS ? { kind: "not_checked", pullRequestIds } : { kind: "wait" };
};
