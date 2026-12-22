import { checksOfApp, isCheckOfFactoree, type CheckOnCommit } from "./review-apps.js";

/**
 * docs/specs/unattended-runs.md, DI-21.518. The checks that hold back an L4 merge of the verified
 * head. GitHub merges an `unstable` pull request with a failed optional check, so Factoree reads
 * every check run and commit status of the head itself.
 */
export interface HeadCheckHold {
  /** pending: the check still runs. failed: it failed, and the base passes it. not_started: the head has no check yet. */
  reason: "pending" | "failed" | "not_started";
  /** The check run names or the status contexts, in the order GitHub lists them. Empty for not_started. */
  names: string[];
}

/** A check run that ended with one of these did not pass. `success`, `neutral` and `skipped` hold nothing. */
const FAILED_CHECK_RUN = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure", "stale"]);

const failed = (check: CheckOnCommit): boolean =>
  check.completed &&
  (check.kind === "check_run" ? FAILED_CHECK_RUN.has(check.conclusion ?? "") : check.conclusion === "failure" || check.conclusion === "error");

/** A base check excuses the same failure on the head only when it failed itself. A cancelled or stale one proves nothing. */
const EXCUSING_CHECK_RUN = new Set(["failure", "timed_out", "startup_failure"]);

const excuses = (check: CheckOnCommit): boolean => failed(check) && (check.kind === "status" || EXCUSING_CHECK_RUN.has(check.conclusion ?? ""));

const keyOf = (check: CheckOnCommit): string => `${check.kind}:${check.appSlug ?? ""}:${check.name}`;

/**
 * The newest check run per app and name, and the newest commit status per context. GitHub answers the
 * latest run of each check suite, so a head with two suites holds an old run next to a newer one. The
 * run ids grow, and GitHub lists the statuses newest first.
 */
const newestOf = (checks: readonly CheckOnCommit[]): CheckOnCommit[] => {
  const newest = new Map<string, CheckOnCommit>();
  for (const check of checks) {
    const known = newest.get(keyOf(check));
    if (known === undefined || (check.id ?? 0) > (known.id ?? 0)) newest.set(keyOf(check), check);
  }
  return [...newest.values()];
};

/** GitHub creates the checks of a push a few seconds after it, and an outside CI service some minutes after it. */
export const CHECK_START_GRACE_MS = 10 * 60_000;

/**
 * Each pending check and each failed check of the head. A failed check that also failed on the
 * verified base holds nothing. Factoree's own state check and change-set status never count, or the
 * gate would wait for itself. The checks of a review app are the condition of DI-21.212.
 * `inGrace` holds a head with no check while the base has some (DI-21.521).
 */
export const headCheckHolds = (input: {
  head: readonly CheckOnCommit[];
  base: readonly CheckOnCommit[];
  reviewApps: readonly string[];
  factoreeSlug: string | null;
  inGrace: boolean;
}): HeadCheckHold[] => {
  const counted = (checks: readonly CheckOnCommit[]) =>
    newestOf(checks).filter((check) => !isCheckOfFactoree(check, input.factoreeSlug) && !input.reviewApps.some((app) => checksOfApp([check], app).length > 0));
  const head = counted(input.head);
  const base = counted(input.base);
  if (head.length === 0) return input.inGrace && base.length > 0 ? [{ reason: "not_started", names: [] }] : [];
  const excused = new Set(base.filter(excuses).map(keyOf));
  const names = (matching: readonly CheckOnCommit[]) => [...new Set(matching.map((check) => check.name))];
  const pending = names(head.filter((check) => !check.completed));
  const broken = names(head.filter((check) => failed(check) && !excused.has(keyOf(check))));
  return [
    ...(broken.length === 0 ? [] : [{ reason: "failed" as const, names: broken }]),
    ...(pending.length === 0 ? [] : [{ reason: "pending" as const, names: pending }]),
  ];
};

/** One sentence per hold, for the auto-merge reason and the state check. */
export const headCheckHoldLine = (hold: HeadCheckHold): string => {
  if (hold.reason === "not_started") return "The checks of the head commit did not start yet.";
  const one = hold.names.length === 1;
  const checks = `${one ? "The check" : "The checks"} ${hold.names.join(", ")}`;
  return hold.reason === "failed" ? `${checks} failed on the head commit.` : `${checks} ${one ? "is" : "are"} still pending on the head commit.`;
};
