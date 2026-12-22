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

/** A run that ended with one of these decided nothing, so a newer run of the same name takes its place. */
const REPLACEABLE_CHECK_RUN = new Set(["cancelled", "stale"]);

/**
 * The newest commit status per context, and each check run that no newer run replaces. GitHub answers
 * the latest run of each check suite, and a check run does not name its workflow. So two runs of one
 * name can be two workflows, and a newer pass must never hide a failed or a pending run. Only a
 * cancelled or stale run gives way to a newer run of the same app and name. The run ids grow, and
 * GitHub lists the statuses newest first.
 */
const currentOf = (checks: readonly CheckOnCommit[]): CheckOnCommit[] =>
  checks.filter((check, index) =>
    check.kind === "status"
      ? checks.findIndex((other) => keyOf(other) === keyOf(check)) === index
      : !check.completed ||
        !REPLACEABLE_CHECK_RUN.has(check.conclusion ?? "") ||
        !checks.some((other) => keyOf(other) === keyOf(check) && (other.id ?? 0) > (check.id ?? 0)),
  );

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
    currentOf(checks).filter((check) => !isCheckOfFactoree(check, input.factoreeSlug) && !input.reviewApps.some((app) => checksOfApp([check], app).length > 0));
  const head = counted(input.head);
  const base = counted(input.base);
  if (head.length === 0) return input.inGrace && base.length > 0 ? [{ reason: "not_started", names: [] }] : [];
  // One pass of that name on the base means that the base does not always fail it, so nothing is excused.
  const basePasses = new Set(base.filter((check) => !excuses(check)).map(keyOf));
  const excused = new Set(base.filter(excuses).map(keyOf).filter((key) => !basePasses.has(key)));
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
