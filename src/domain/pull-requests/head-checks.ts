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

const keyOf = (check: CheckOnCommit): string => `${check.kind}:${check.name}`;

/**
 * Each pending check and each failed check of the head. A failed check whose name also failed on the
 * verified base holds nothing. Factoree's own state check and change-set status never count, or the
 * gate would wait for itself. The checks of a review app are the condition of DI-21.212.
 * `justPublished` holds a head with no check at all while the base has some, because GitHub creates
 * the checks of a push a few seconds after it.
 */
export const headCheckHolds = (input: {
  head: readonly CheckOnCommit[];
  base: readonly CheckOnCommit[];
  reviewApps: readonly string[];
  factoreeSlug: string | null;
  justPublished: boolean;
}): HeadCheckHold[] => {
  const others = (checks: readonly CheckOnCommit[]) => checks.filter((check) => !isCheckOfFactoree(check, input.factoreeSlug));
  const onHead = others(input.head);
  if (onHead.length === 0) return input.justPublished && others(input.base).length > 0 ? [{ reason: "not_started", names: [] }] : [];
  const checks = onHead.filter((check) => !input.reviewApps.some((app) => checksOfApp([check], app).length > 0));
  const failedOnBase = new Set(input.base.filter(failed).map(keyOf));
  const names = (matching: readonly CheckOnCommit[]) => [...new Set(matching.map((check) => check.name))];
  const pending = names(checks.filter((check) => !check.completed));
  const broken = names(checks.filter((check) => failed(check) && !failedOnBase.has(keyOf(check))));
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
