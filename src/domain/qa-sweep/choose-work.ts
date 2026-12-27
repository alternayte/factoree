import { LONGEST_WAIT_TURN, MIN_QA_SESSION_USD, REFUTER_RESERVE_USD, SESSION_BUDGET_USD, type QaAreaRecord, type QaRole, type QaSessionRecord } from "./qa-sweep.js";

/** One repository that the sweep covers. */
export interface WorkRepository {
  repositoryFullName: string;
  /** The head of its default branch when the sweep started. */
  sha: string;
  /** The commit that the mapper read last, or null. */
  mappedSha: string | null;
  /** When an explorer of the product started on it last, in this sweep or an earlier one. */
  lastExplorerAt: Date | null;
}

export interface WorkInput {
  repositories: readonly WorkRepository[];
  /** Every active area of these repositories. */
  areas: readonly QaAreaRecord[];
  /** The sessions of this sweep. */
  sessions: ReadonlyArray<Pick<QaSessionRecord, "role" | "repositoryFullName" | "areaId" | "status">>;
  /** The explorers of the product before this one, in all sweeps. */
  explorersBefore: number;
}

export type WorkChoice =
  | { kind: "map"; repository: WorkRepository }
  | { kind: "explore"; repository: WorkRepository; area: QaAreaRecord }
  /** Another session must end first. */
  | { kind: "wait" }
  | { kind: "none" };

const time = (at: Date | null): number => at?.getTime() ?? Number.NEGATIVE_INFINITY;

/** Never explored by rank, then changed, then explored longest ago. */
const compareAreas = (left: QaAreaRecord, right: QaAreaRecord): number => {
  const group = (area: QaAreaRecord): number => (area.lastExploredAt === null ? 0 : area.changed ? 1 : 2);
  if (group(left) !== group(right)) return group(left) - group(right);
  const inside = group(left) === 0 ? left.rank - right.rank : time(left.lastExploredAt) - time(right.lastExploredAt);
  return inside !== 0 ? inside : left.rank - right.rank || left.name.localeCompare(right.name);
};

/** When an area started to wait: its last exploration, or when the mapper named it first. */
const waitsSince = (area: QaAreaRecord): number => (area.lastExploredAt ?? area.createdAt).getTime();

/**
 * docs/specs/qa-sweep.md, "Areas". The next session of a sweep. The repositories take turns, a
 * repository with a new commit gets its map first, and one explorer in three takes the area of the
 * product that waited longest. An area is explored once per commit, and once per sweep.
 */
export const chooseWork = (input: WorkInput): WorkChoice => {
  const mapped = (repository: WorkRepository): "done" | "running" | "open" => {
    const own = input.sessions.filter((session) => session.role === "mapper" && session.repositoryFullName === repository.repositoryFullName);
    if (own.some((session) => session.status === "running")) return "running";
    // A mapper that failed in this sweep does not start again, and the last list stays in use.
    return repository.mappedSha === repository.sha || own.length > 0 ? "done" : "open";
  };
  const tried = new Set(input.sessions.flatMap((session) => (session.role === "explorer" && session.areaId !== null ? [session.areaId] : [])));
  const open = (repository: WorkRepository): QaAreaRecord[] =>
    input.areas.filter((area) => area.active && area.repositoryFullName === repository.repositoryFullName && area.lastExploredSha !== repository.sha && !tried.has(area.id));

  const ready = input.repositories.filter((repository) => mapped(repository) === "done");
  if ((input.explorersBefore + 1) % LONGEST_WAIT_TURN === 0) {
    const longest = ready.flatMap((repository) => open(repository).map((area) => ({ repository, area }))).sort((left, right) => waitsSince(left.area) - waitsSince(right.area) || compareAreas(left.area, right.area))[0];
    if (longest !== undefined) return { kind: "explore", ...longest };
  }
  const turns = [...input.repositories].sort((left, right) => time(left.lastExplorerAt) - time(right.lastExplorerAt) || left.repositoryFullName.localeCompare(right.repositoryFullName));
  for (const repository of turns) {
    const state = mapped(repository);
    if (state === "open") return { kind: "map", repository };
    if (state === "running") continue;
    const area = open(repository).sort(compareAreas)[0];
    if (area !== undefined) return { kind: "explore", repository, area };
  }
  return input.repositories.some((repository) => mapped(repository) === "running") ? { kind: "wait" } : { kind: "none" };
};

/** What the sessions of a sweep use of its cost cap. A running session holds its budget, and so does one that ended with no known cost. */
export const usedOf = (sessions: ReadonlyArray<Pick<QaSessionRecord, "status" | "budgetUsd" | "costUsd">>): number =>
  sessions.reduce((sum, session) => sum + (session.status === "running" ? Math.max(session.budgetUsd, session.costUsd ?? 0) : (session.costUsd ?? session.budgetUsd)), 0);

/** The budget of the next session of a role, or null when the money that is left starts none. */
export const sessionBudgetOf = (role: QaRole, leftUsd: number): number | null => {
  const budget = Math.min(SESSION_BUDGET_USD[role], role === "refuter" ? leftUsd : leftUsd - REFUTER_RESERVE_USD);
  return budget < MIN_QA_SESSION_USD ? null : budget;
};

/** One session of a sweep, as the reason of the sweep reads it. */
export type EndedSession = Pick<QaSessionRecord, "role" | "repositoryFullName" | "areaId" | "findingId" | "status"> & { reason: string | null };

/**
 * DI-21.704. Why a sweep that ran out of work left some undone, or null when each piece of work gave
 * a result. A piece of work has more than one session when a run took its sandbox, so only one with
 * no finished session counts, with the reason of its last session. `sessions` is in start order.
 */
export const unfinishedWorkReason = (sessions: readonly EndedSession[]): string | null => {
  const work = new Map<string, EndedSession[]>();
  for (const session of sessions) {
    const key = JSON.stringify([session.role, session.repositoryFullName, session.areaId, session.findingId]);
    work.set(key, [...(work.get(key) ?? []), session]);
  }
  const lost = [...work.values()].filter((starts) => !starts.some((session) => session.status === "finished")).map((starts) => starts.at(-1)!);
  if (lost.length === 0) return null;
  const lines = new Set(lost.map((session) => `The ${session.role} of ${session.repositoryFullName}: ${session.reason ?? "it gave no reason."}`));
  return `${lost.length === 1 ? "One session" : `${String(lost.length)} sessions`} gave no result, so the next sweep takes the work again. ${[...lines].join(" ")}`;
};
