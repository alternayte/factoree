import type { RunStageName } from "./run-stage.js";
import type { ToolKind } from "./session-pulse.js";

/**
 * docs/specs/factory-floor.md. The read model of the factory floor. Live and replay return the
 * same shape: each run, setup run and pull request with its timed changes, so the page computes
 * the floor at any moment of the window.
 */
export interface FloorData {
  generatedAt: Date;
  from: Date;
  to: Date;
  lines: FloorLine[];
  runs: FloorRun[];
  setups: FloorSetup[];
  /** docs/specs/retro-agent.md. The retros of the window: a consultant walks the lines they read. */
  retros: FloorRetro[];
  /** docs/specs/error-watch.md. The error investigations of the window, on the line of their product. */
  investigations: FloorInvestigation[];
  /** docs/specs/qa-sweep.md. The explorers of the window, on the line of their product. */
  explorers: FloorExplorer[];
  /** docs/specs/benchmark.md. The benchmarks of the window, on the line of their product. Their trials are no crates. */
  benchmarks: FloorBenchmark[];
  pulses: FloorPulse[];
  throughput: FloorThroughputDay[];
}

export interface FloorBenchmark {
  id: string;
  productId: string;
  running: boolean;
  /** The trials with a result, of all its trials, now. */
  done: number;
  total: number;
  startedAt: Date;
  endedAt: Date | null;
}

export interface FloorLine {
  productId: string;
  name: string;
  slug: string;
  teamKey: string;
  repositories: string[];
  /**
   * docs/specs/floor-growth.md. The pull requests of the product merged up to the end of the
   * window, over its whole life. The floor grows from it.
   */
  mergedTotal: number;
}

export interface FloorStatusChange {
  status: string;
  at: Date;
}

export interface FloorPullRequest {
  url: string;
  repository: string;
  state: "open" | "merged" | "closed";
  openedAt: Date;
  /** The merge or close time, null while the pull request is open. */
  closedAt: Date | null;
}

export interface FloorDeploy {
  environment: string;
  state: "success" | "failure";
  at: Date;
}

export interface FloorRun {
  id: string;
  productId: string;
  title: string | null;
  url: string | null;
  createdAt: Date;
  repairLimit: number;
  costUsd: number | null;
  /** True when the run works on the pull request of an earlier run: a PR follow-up run. */
  followsPullRequest: boolean;
  /** docs/specs/floor-growth.md. The repositories the run changes: its run targets. */
  repositories: string[];
  /**
   * True for a run from before the status history. Its changes come from the stage rows and the
   * row times, so the page marks them.
   */
  approximate: boolean;
  statuses: FloorStatusChange[];
  pullRequests: FloorPullRequest[];
  deploys: FloorDeploy[];
}

export interface FloorSetup {
  id: string;
  productId: string;
  repository: string;
  approximate: boolean;
  statuses: FloorStatusChange[];
}

/** docs/specs/retro-agent.md. One retro on the floor, with the products it reads in order. */
export interface FloorRetro {
  id: string;
  status: "running" | "succeeded" | "failed";
  productIds: string[];
  startedAt: Date;
  endedAt: Date | null;
}

/** docs/specs/error-watch.md. One investigation of a production error on the floor. */
export interface FloorInvestigation {
  id: string;
  /** The error, whose page the floor links. */
  errorId: string;
  productId: string;
  errorClass: string;
  status: "running" | "finished" | "failed";
  startedAt: Date;
  endedAt: Date | null;
}

/** docs/specs/qa-sweep.md. One explorer of a QA sweep on the floor. */
export interface FloorExplorer {
  id: string;
  productId: string;
  areaName: string;
  status: "running" | "finished" | "failed";
  startedAt: Date;
  endedAt: Date | null;
}

export interface FloorPulse {
  runId: string | null;
  setupId: string | null;
  /** docs/specs/retro-agent.md. The retro and the product of a retro session's pulse. */
  retroId: string | null;
  investigationId: string | null;
  qaSessionId: string | null;
  productId: string | null;
  role: string;
  toolKind: ToolKind;
  lastOutputAt: Date;
  at: Date;
}

export interface FloorThroughputDay {
  /** The UTC day, as YYYY-MM-DD. */
  day: string;
  /** Work items that arrived: runs created that day. */
  arrived: number;
  /** Pull requests merged that day. */
  merged: number;
}

export interface FloorReader {
  live(tenantId: string, now: Date): Promise<FloorData>;
  replay(tenantId: string, from: Date, to: Date): Promise<FloorData>;
}

/** The longest replay window. */
export const MAX_REPLAY_MS = 7 * 24 * 60 * 60 * 1000;

/** How long an ended run stays on the live floor: in the reject bin, at the dock or at the gate. */
export const ENDED_RUN_VISIBLE_MS = 24 * 60 * 60 * 1000;

/** A live pulse older than this belongs to a session that no longer runs. */
export const LIVE_PULSE_MS = 60_000;

/** The status a stage row stands for, in the approximate history of an older run. */
const STAGE_STATUS: Partial<Record<RunStageName, string>> = {
  refiner: "REFINING",
  prepare_sandbox: "PREPARING",
  implementer: "IMPLEMENTING",
  prepare_check_sprite: "VERIFYING",
  verify: "VERIFYING",
  preview_build: "VERIFYING",
  browser_assertions: "USER_VALIDATING",
  base_run: "USER_VALIDATING",
  validator: "USER_VALIDATING",
  reviewer: "REVIEWING",
  publish: "PUBLISHING",
};

/**
 * The approximate status history of a run from before the status history: received at its
 * creation, a status per stage row in time order, an implementer stage after the first as a
 * repair, and its final status at its end. The page marks such a run as approximate.
 */
export const approximateStatuses = (
  run: { createdAt: Date; completedAt: Date | null; status: string },
  stages: Array<{ stage: string; attempt: number; startedAt: Date }>,
): FloorStatusChange[] => {
  const changes: FloorStatusChange[] = [{ status: "RECEIVED", at: run.createdAt }];
  const ordered = [...stages].sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
  for (const stage of ordered) {
    const mapped = STAGE_STATUS[stage.stage as RunStageName];
    if (mapped === undefined) continue;
    const status = mapped === "IMPLEMENTING" && stage.attempt > 1 ? "REPAIRING" : mapped;
    if (changes.at(-1)?.status !== status) changes.push({ status, at: stage.startedAt });
  }
  if (run.completedAt !== null) changes.push({ status: run.status, at: run.completedAt });
  else if (changes.at(-1)?.status !== run.status) changes.push({ status: run.status, at: changes.at(-1)!.at });
  return changes;
};
