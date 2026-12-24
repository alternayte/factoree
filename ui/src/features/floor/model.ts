import type { GetFloorResponse } from "@/api/types.gen";

/**
 * docs/specs/factory-floor.md. The floor at one moment, computed from the API answer. Live and
 * replay share it: live asks for the present, replay for a moment of the window.
 */
export type FloorJson = GetFloorResponse;
export type FloorRunJson = FloorJson["runs"][number];
export type FloorSetupJson = FloorJson["setups"][number];
export type FloorRetroJson = FloorJson["retros"][number];
export type ToolKind = FloorJson["pulses"][number]["toolKind"];

/** The stations of one line, in order. The index is the position along the line. */
export const STATIONS = [
  { key: "intake", name: "Intake" },
  { key: "prep", name: "Prep" },
  { key: "refinery", name: "Refinery" },
  { key: "workshop", name: "Workshop" },
  { key: "test", name: "Test bench" },
  { key: "lab", name: "User lab" },
  { key: "inspect", name: "Inspection" },
  { key: "dock", name: "Shipping dock" },
  { key: "yard", name: "PR yard" },
  { key: "gate", name: "Deploy gate" },
] as const;
export type StationKey = (typeof STATIONS)[number]["key"];
export const stationIndex = (key: StationKey): number => STATIONS.findIndex((station) => station.key === key);

/** Where a crate is: a station, the reject bin, or gone through the deploy gate. */
export type Place = StationKey | "bin" | "gone";

/** The station of each running status. */
const STATUS_STATION: Record<string, StationKey> = {
  RECEIVED: "intake",
  WAITING_FOR_BLOCKERS: "intake",
  WAITING_FOR_UPDATE: "intake",
  WAITING_FOR_BUDGET: "intake",
  WAITING_FOR_RECOVERY: "intake",
  QUEUED: "intake",
  REFINING: "refinery",
  WAITING_FOR_INPUT: "refinery",
  BLOCKED_TARGET: "refinery",
  RESOLVING_CONTEXT: "refinery",
  BUILDING_VALIDATION_CONTRACT: "refinery",
  PREPARING: "prep",
  IMPLEMENTING: "workshop",
  REPAIRING: "workshop",
  VERIFYING: "test",
  USER_VALIDATING: "lab",
  REVIEWING: "inspect",
  PUBLISHING: "dock",
};

const REJECTED = new Set(["FAILED", "FAILED_REVIEW", "FAILED_CONFIGURATION", "STALE_BASE", "BLOCKED_ROUTING", "CANCELLED"]);
/** The statuses that wait for a human. */
export const HUMAN_STATUSES = new Set(["WAITING_FOR_INPUT", "BLOCKED_TARGET", "READY_FOR_HUMAN"]);

/** How long an ended crate stays on the floor. */
const ENDED_VISIBLE_MS = 24 * 60 * 60 * 1000;
/** How long a merged crate with no deploy waits at the gate before it leaves. */
const MERGED_VISIBLE_MS = 60 * 60 * 1000;
/** How long a failed check marks its machine. */
export const ALERT_MS = 60_000;
/** A pulse older than this, in replay, belongs to a session that ended. */
const REPLAY_PULSE_MS = 15_000;
/** A session with no output for this long shows how long it is silent. */
export const SILENT_MS = 60_000;

export type Tone = "accent" | "warning" | "danger" | "success" | "idle";

export interface CrateState {
  run: FloorRunJson;
  place: Place;
  status: string;
  /** What the crate shows: the status in words, with its tone. */
  label: string;
  tone: Tone;
  /** When the crate reached its current status. */
  since: number;
  repairs: number;
  /** True while the crate waits for a human. */
  human: boolean;
  /** The station the crate came from, for the path it takes now. */
  from: Place | null;
  /** True when the move from `from` goes back on the repair belt. */
  repair: boolean;
  /** The ended mark at the dock: reported, or draft. */
  mark: "reported" | "draft" | "merged" | "deployed" | null;
}

export interface OperatorState {
  owner: string;
  role: string;
  toolKind: ToolKind;
  lastOutputAt: number;
  productId: string;
}

export interface SetupState {
  setup: FloorSetupJson;
  status: string;
}

/** docs/specs/retro-agent.md. A retro that runs at the moment, and the product its session reads. */
export interface RetroState {
  retro: FloorRetroJson;
  /** The product of the newest session pulse of the retro, or null before its first pulse. */
  productId: string | null;
  toolKind: ToolKind | null;
  lastOutputAt: number | null;
}

/** docs/specs/error-watch.md. An investigation that runs at the moment. */
export interface InvestigationState {
  investigation: FloorJson["investigations"][number];
  toolKind: ToolKind | null;
  lastOutputAt: number | null;
}

/** docs/specs/qa-sweep.md. An explorer that runs at the moment. */
export interface ExplorerState {
  explorer: FloorJson["explorers"][number];
  toolKind: ToolKind | null;
  lastOutputAt: number | null;
}

/** docs/specs/benchmark.md. A benchmark that runs at the moment. Its trials are no crates. */
export type BenchmarkState = FloorJson["benchmarks"][number];

export interface FloorMoment {
  at: number;
  crates: CrateState[];
  operators: OperatorState[];
  setups: SetupState[];
  retros: RetroState[];
  investigations: InvestigationState[];
  explorers: ExplorerState[];
  benchmarks: BenchmarkState[];
  /** The machines whose check failed within ALERT_MS, by product id and station. */
  alerts: Array<{ productId: string; station: StationKey }>;
  human: CrateState[];
  running: number;
}

const ms = (iso: string): number => new Date(iso).getTime();

/** Reads an ISO time as epoch milliseconds. A FloorIndex reads the times it parsed once. */
export type TimeOf = (iso: string) => number;

/** The newest change at or before `at`, or null before the first change. */
const changeAt = <T extends { at: string }>(changes: T[], at: number, time: TimeOf = ms): { change: T; index: number } | null => {
  let found: { change: T; index: number } | null = null;
  changes.forEach((change, index) => {
    if (time(change.at) <= at) found = { change, index };
  });
  return found;
};

const placeOfStatus = (status: string): Place | null => STATUS_STATION[status] ?? (REJECTED.has(status) ? "bin" : null);

/**
 * docs/specs/floor-growth.md. Where the status at `index` puts the crate, read with the statuses
 * before it, so the crate follows the workflow order: the ticket read and the first context before
 * the work sprite are intake work, and the refiner runs in the work sprite after prep. A later
 * PREPARING (the sprite of a change set, a fresh sandbox after an unreachable provider) keeps the
 * crate where it is, so it never walks back to prep.
 */
const placeAtIndex = (statuses: Array<{ status: string }>, index: number): Place | null => {
  const status = statuses[index]!.status;
  const place = placeOfStatus(status);
  const prepared = statuses.slice(0, index).some((change) => change.status === "PREPARING");
  if (place === "refinery" && !prepared && status !== "BUILDING_VALIDATION_CONTRACT") return "intake";
  if (place === "prep" && index > 0) {
    const before = placeAtIndex(statuses, index - 1);
    if (before !== null && before !== "bin" && stationIndex(before as StationKey) > stationIndex("prep")) return before;
  }
  return place;
};

const TONE_OF_STATION: Partial<Record<Place, Tone>> = { intake: "idle", dock: "success", gate: "success", bin: "danger" };

const STATUS_WORDS: Record<string, string> = {
  RECEIVED: "Received",
  WAITING_FOR_BLOCKERS: "Waiting for blockers",
  WAITING_FOR_UPDATE: "Waiting for the update",
  WAITING_FOR_BUDGET: "Waiting for the budget",
  WAITING_FOR_RECOVERY: "Waiting to recover",
  QUEUED: "Queued",
  REFINING: "Refining",
  WAITING_FOR_INPUT: "Waiting for input",
  BLOCKED_TARGET: "Waits for a repository",
  RESOLVING_CONTEXT: "Resolving context",
  BUILDING_VALIDATION_CONTRACT: "Building the contract",
  PREPARING: "Preparing",
  IMPLEMENTING: "Implementing",
  REPAIRING: "Repairing",
  VERIFYING: "Verifying",
  USER_VALIDATING: "User validating",
  REVIEWING: "Reviewing",
  PUBLISHING: "Publishing",
  READY_FOR_HUMAN: "Ready for review",
  REPORTED: "Reported",
  ANSWERED: "Answered",
  DRAFT_PUBLISHED: "Draft published",
  STALE_BASE: "Stale base",
  FAILED_CONFIGURATION: "Failed: configuration",
  FAILED: "Failed",
  FAILED_REVIEW: "Failed review",
  CANCELLED: "Cancelled",
  BLOCKED_ROUTING: "Blocked: routing",
};
export const statusWords = (status: string): string => STATUS_WORDS[status] ?? status;

/**
 * Where one run is at `at`, or null when it is not on the floor: not created yet, or ended so
 * long ago that the floor dropped it.
 */
export const crateAt = (run: FloorRunJson, at: number, time: TimeOf = ms): CrateState | null => {
  const current = changeAt(run.statuses, at, time);
  if (current === null) return null;
  const status = current.change.status;
  const since = time(current.change.at);
  const previous = current.index > 0 ? run.statuses[current.index - 1]!.status : null;
  const previousPlace = current.index > 0 ? placeAtIndex(run.statuses, current.index - 1) : null;
  const repairs = run.statuses.filter((change, index) => index <= current.index && change.status === "REPAIRING").length;
  const base = { run, status, since, repairs, mark: null as CrateState["mark"] };

  const running = placeAtIndex(run.statuses, current.index);
  if (running !== null && running !== "bin") {
    const from = previous === null ? (run.followsPullRequest ? "yard" : null) : previousPlace;
    const repair = running === "workshop" && from !== null && from !== "workshop" && from !== "refinery" && from !== "prep" && from !== "intake";
    const human = HUMAN_STATUSES.has(status);
    const tone: Tone = human ? "warning" : (TONE_OF_STATION[running] ?? "accent");
    return { ...base, place: running, label: statusWords(status), tone, human, from, repair };
  }

  // The run ended. Its pull requests decide where it is now.
  const opened = run.pullRequests.filter((pr) => time(pr.openedAt) <= at);
  const open = opened.filter((pr) => pr.closedAt === null || time(pr.closedAt) > at);
  const merged = opened.filter((pr) => pr.state === "merged" && pr.closedAt !== null && time(pr.closedAt) <= at);
  const closed = opened.filter((pr) => pr.state === "closed" && pr.closedAt !== null && time(pr.closedAt) <= at);
  const fromDock = { from: "dock" as Place, repair: false };
  if (open.length > 0) {
    return { ...base, ...fromDock, place: "yard", label: "PR open · waits for review", tone: "warning", human: true };
  }
  if (merged.length > 0) {
    const mergedAt = Math.max(...merged.map((pr) => time(pr.closedAt!)));
    const deployed = run.deploys.filter((deploy) => deploy.state === "success" && time(deploy.at) <= at);
    if (deployed.length > 0) {
      const deployedAt = Math.max(...deployed.map((deploy) => time(deploy.at)));
      if (at - deployedAt > 60_000) return null;
      return { ...base, from: "gate", repair: false, place: "gone", since: deployedAt, label: `Deployed to ${deployed.at(-1)!.environment}`, tone: "success", human: false, mark: "deployed" };
    }
    if (at - mergedAt > MERGED_VISIBLE_MS) return null;
    const failedDeploy = run.deploys.some((deploy) => deploy.state === "failure" && time(deploy.at) <= at);
    return {
      ...base,
      from: "yard",
      repair: false,
      place: "gate",
      since: mergedAt,
      label: failedDeploy ? "Merged · deploy failed" : "Merged",
      tone: failedDeploy ? "danger" : "success",
      human: false,
      mark: "merged",
    };
  }
  if (at - since > ENDED_VISIBLE_MS) return null;
  if (closed.length > 0) return { ...base, from: "yard", repair: false, place: "bin", label: "PR closed", tone: "danger", human: false };
  if (status === "REPORTED" || status === "ANSWERED" || status === "DRAFT_PUBLISHED" || status === "READY_FOR_HUMAN") {
    return {
      ...base,
      ...fromDock,
      place: "dock",
      label: statusWords(status),
      tone: status === "DRAFT_PUBLISHED" ? "warning" : "success",
      human: status === "READY_FOR_HUMAN",
      mark: status === "REPORTED" ? "reported" : status === "DRAFT_PUBLISHED" ? "draft" : null,
    };
  }
  return { ...base, from: previousPlace, repair: false, place: "bin", label: statusWords(status), tone: "danger", human: false };
};

/** The checks that failed into a repair within ALERT_MS before `at`, by machine. */
const alertsAt = (runs: FloorRunJson[], at: number, time: TimeOf): FloorMoment["alerts"] => {
  const alerts: FloorMoment["alerts"] = [];
  for (const run of runs) {
    run.statuses.forEach((change, index) => {
      if (change.status !== "REPAIRING" || index === 0) return;
      const when = time(change.at);
      if (when > at || at - when > ALERT_MS) return;
      const place = placeAtIndex(run.statuses, index - 1);
      if (place === "test" || place === "lab" || place === "inspect") alerts.push({ productId: run.productId, station: place });
    });
  }
  return alerts;
};

/**
 * The floor at `at`. Live passes the present and the newest pulses. Replay passes a moment of the
 * window, and each session shows its newest pulse of the 15 seconds before it.
 */
export const floorAt = (floor: FloorJson, at: number, live: boolean, time: TimeOf = ms): FloorMoment => {
  const crates = floor.runs.flatMap((run) => {
    const crate = crateAt(run, at, time);
    return crate === null ? [] : [crate];
  });
  // The oldest run takes the first slot of a place, so crates keep their slots from frame to frame.
  crates.sort((a, b) => a.run.createdAt.localeCompare(b.run.createdAt) || a.run.id.localeCompare(b.run.id));
  const productOfRun = new Map(floor.runs.map((run) => [run.id, run.productId]));
  const productOfSetup = new Map(floor.setups.map((setup) => [setup.id, setup.productId]));
  const newest = new Map<string, FloorJson["pulses"][number]>();
  const investigationPulses = new Map<string, FloorJson["pulses"][number]>();
  const explorerPulses = new Map<string, FloorJson["pulses"][number]>();
  const retroPulses = new Map<string, FloorJson["pulses"][number]>();
  for (const pulse of floor.pulses) {
    const when = time(pulse.at);
    if (!live && (when > at || at - when > REPLAY_PULSE_MS)) continue;
    if (pulse.investigationId !== null) {
      const known = investigationPulses.get(pulse.investigationId);
      if (known === undefined || time(known.at) < when) investigationPulses.set(pulse.investigationId, pulse);
      continue;
    }
    if (pulse.qaSessionId !== null) {
      const known = explorerPulses.get(pulse.qaSessionId);
      if (known === undefined || time(known.at) < when) explorerPulses.set(pulse.qaSessionId, pulse);
      continue;
    }
    if (pulse.retroId !== null) {
      const known = retroPulses.get(pulse.retroId);
      if (known === undefined || time(known.at) < when) retroPulses.set(pulse.retroId, pulse);
      continue;
    }
    const key = `${pulse.runId ?? `setup:${pulse.setupId ?? ""}`}:${pulse.role}`;
    const known = newest.get(key);
    if (known === undefined || time(known.at) < when) newest.set(key, pulse);
  }
  const placeOfRun = new Map(crates.map((crate) => [crate.run.id, crate]));
  const operators: OperatorState[] = [];
  for (const pulse of newest.values()) {
    const productId = pulse.runId !== null ? productOfRun.get(pulse.runId) : productOfSetup.get(pulse.setupId ?? "");
    if (productId === undefined) continue;
    // A run that ended has no running session, whatever its last pulse said.
    if (pulse.runId !== null && (placeOfRun.get(pulse.runId) === undefined || isEnded(placeOfRun.get(pulse.runId)!))) continue;
    operators.push({
      owner: pulse.runId ?? `setup:${pulse.setupId ?? ""}`,
      role: pulse.role,
      toolKind: pulse.toolKind,
      lastOutputAt: time(pulse.lastOutputAt),
      productId,
    });
  }
  const setups = floor.setups.flatMap((setup) => {
    const current = changeAt(setup.statuses, at, time);
    if (current === null) return [];
    const status = current.change.status;
    return status === "queued" || status === "running" ? [{ setup, status }] : [];
  });
  // A retro is on the floor from its start until it ends. Live, a retro with no end runs while its status says so.
  const retros = floor.retros.flatMap((retro): RetroState[] => {
    if (time(retro.startedAt) > at) return [];
    if (retro.endedAt === null ? retro.status !== "running" : time(retro.endedAt) <= at) return [];
    const pulse = retroPulses.get(retro.id);
    return [
      {
        retro,
        productId: pulse?.productId ?? null,
        toolKind: pulse?.toolKind ?? null,
        lastOutputAt: pulse === undefined ? null : time(pulse.lastOutputAt),
      },
    ];
  });
  const investigations = floor.investigations.flatMap((investigation): InvestigationState[] => {
    if (time(investigation.startedAt) > at) return [];
    if (investigation.endedAt === null ? investigation.status !== "running" : time(investigation.endedAt) <= at) return [];
    const pulse = investigationPulses.get(investigation.id);
    return [{ investigation, toolKind: pulse?.toolKind ?? null, lastOutputAt: pulse === undefined ? null : time(pulse.lastOutputAt) }];
  });
  const explorers = floor.explorers.flatMap((explorer): ExplorerState[] => {
    if (time(explorer.startedAt) > at) return [];
    if (explorer.endedAt === null ? explorer.status !== "running" : time(explorer.endedAt) <= at) return [];
    const pulse = explorerPulses.get(explorer.id);
    return [{ explorer, toolKind: pulse?.toolKind ?? null, lastOutputAt: pulse === undefined ? null : time(pulse.lastOutputAt) }];
  });
  const benchmarks = floor.benchmarks.filter((benchmark) => time(benchmark.startedAt) <= at && (benchmark.endedAt === null ? benchmark.running : time(benchmark.endedAt) > at));
  const human = crates.filter((crate) => crate.human);
  const running = crates.filter((crate) => !crate.human && !isEnded(crate) && crate.place !== "intake").length;
  return { at, crates, operators, setups, retros, investigations, explorers, benchmarks, alerts: alertsAt(floor.runs, at, time), human, running };
};

/**
 * docs/specs/floor-replay.md, DI-21.377. A floor answer with every time parsed once, and every time
 * at which floorAt can give another answer, in order. Between two of them the moment is the same
 * but for its `at`, so the scene computes it again only when the clock reaches the next one.
 */
export interface FloorIndex {
  json: FloorJson;
  live: boolean;
  time: TimeOf;
  changes: number[];
}

export const indexFloor = (json: FloorJson, live: boolean): FloorIndex => {
  const parsed = new Map<string, number>();
  const time: TimeOf = (iso) => {
    let value = parsed.get(iso);
    if (value === undefined) {
      value = ms(iso);
      parsed.set(iso, value);
    }
    return value;
  };
  return { json, live, time, changes: changeTimes(json, live, time) };
};

/**
 * Every time at which floorAt can change its answer. A rule that compares with `<=` changes at its
 * time, and a rule that compares with `>` one millisecond after. A new time rule in crateAt,
 * alertsAt or floorAt adds its time here.
 */
export const changeTimes = (floor: FloorJson, live: boolean, time: TimeOf = ms): number[] => {
  const times: number[] = [];
  for (const run of floor.runs) {
    run.statuses.forEach((change) => {
      const when = time(change.at);
      times.push(when, when + ENDED_VISIBLE_MS + 1);
      if (change.status === "REPAIRING") times.push(when + ALERT_MS + 1);
    });
    for (const pr of run.pullRequests) {
      times.push(time(pr.openedAt));
      if (pr.closedAt !== null) times.push(time(pr.closedAt), time(pr.closedAt) + MERGED_VISIBLE_MS + 1);
    }
    for (const deploy of run.deploys) times.push(time(deploy.at), time(deploy.at) + 60_000 + 1);
  }
  // Live shows the newest pulse of each session whatever its time.
  if (!live) for (const pulse of floor.pulses) times.push(time(pulse.at), time(pulse.at) + REPLAY_PULSE_MS + 1);
  for (const setup of floor.setups) for (const change of setup.statuses) times.push(time(change.at));
  for (const retro of floor.retros) {
    times.push(time(retro.startedAt));
    if (retro.endedAt !== null) times.push(time(retro.endedAt));
  }
  for (const investigation of floor.investigations) {
    times.push(time(investigation.startedAt));
    if (investigation.endedAt !== null) times.push(time(investigation.endedAt));
  }
  for (const explorer of floor.explorers) {
    times.push(time(explorer.startedAt));
    if (explorer.endedAt !== null) times.push(time(explorer.endedAt));
  }
  for (const benchmark of floor.benchmarks) {
    times.push(time(benchmark.startedAt));
    if (benchmark.endedAt !== null) times.push(time(benchmark.endedAt));
  }
  return times.sort((a, b) => a - b);
};

/** True for a crate whose run ended: in the yard, at the gate, in the bin, gone or at the dock after its end. */
export const isEnded = (crate: CrateState): boolean =>
  crate.place === "yard" || crate.place === "gate" || crate.place === "bin" || crate.place === "gone" || crate.mark !== null || crate.status === "READY_FOR_HUMAN";

/** The machine where each role works. */
export const ROLE_STATION: Record<string, StationKey | "setup"> = {
  refiner: "refinery",
  implementer: "workshop",
  validator: "lab",
  reviewer: "inspect",
  setup: "setup",
};

/** docs/specs/floor-growth.md. The buildings a line gains from its lifetime merged pull requests. */
export const GROWTH = [
  { key: "racks", at: 5, name: "storage racks" },
  { key: "tanks", at: 25, name: "tank farm" },
  { key: "warehouse", at: 100, name: "warehouse" },
  { key: "trucks", at: 250, name: "truck bay" },
] as const;
export type GrowthKey = (typeof GROWTH)[number]["key"];

export const builtAt = (mergedTotal: number): Set<GrowthKey> => new Set(GROWTH.filter((tier) => mergedTotal >= tier.at).map((tier) => tier.key));

/** The next building of a line, or null when it has all of them. */
export const nextBuilding = (mergedTotal: number): (typeof GROWTH)[number] | null => GROWTH.find((tier) => mergedTotal < tier.at) ?? null;

/** The crew of each station: an agent role, or a Factoree bot. */
export const STATION_CREW: Partial<Record<StationKey, { kind: "agent" | "bot"; name: string }>> = {
  refinery: { kind: "agent", name: "refiner" },
  prep: { kind: "bot", name: "prep bot" },
  workshop: { kind: "agent", name: "implementer" },
  test: { kind: "bot", name: "check bot" },
  lab: { kind: "agent", name: "validator" },
  inspect: { kind: "agent", name: "reviewer" },
  dock: { kind: "bot", name: "dock bot" },
};
