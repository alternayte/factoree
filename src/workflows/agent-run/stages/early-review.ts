import { CancellationScope, condition, patched } from "@temporalio/workflow";
import type { PrepareCheckSandboxActivityOutput } from "~/activities/sandbox.activities.js";
import type { ReadEarlyReviewOutput, RequestEarlyReviewOutput } from "~/activities/sayso.activities.js";
// The workflow bundler resolves a relative path only, so value imports do not use the `~/` alias.
import {
  EARLY_REVIEW_MAX_MS,
  EARLY_REVIEW_POLL_MS,
  earlyRepairLine,
  type EarlyFinding,
  type EarlyReviewFacts,
} from "../../../domain/review/sayso.js";
import { activities, earlyReviewActivities, earlyReviewReads } from "../activities.js";
import { causeOf, notify } from "../failures.js";
import { PATCH } from "../patches.js";
import { rethrowControl, type Run } from "../run.js";
import { stepBudget } from "./base-run.js";

/** What the early reviews of one attempt gave, over every target. */
export interface EarlyOutcome {
  /** The open findings, the acting ones first per target. */
  findings: EarlyFinding[];
  /** Each target with no verdict, and why. */
  missing: Array<{ repository: string; reason: string; idUnknown?: boolean }>;
}

/** The early reviews of one attempt, beside the reviewer and user validation. */
export interface LiveEarlyReview {
  scope: CancellationScope;
  /** Null when a stop or a cancel ended the wait. It never rejects. */
  branch: Promise<EarlyOutcome | null>;
  /** True once Sayso took a request, so a wait for it needs a line in Linear. */
  requested: boolean;
  settled: boolean;
}

/** One target of the attempt, with the pull request a PR follow-up run changes there. */
interface EarlyTarget {
  repository: string;
  path: string;
  baseSha: string;
  treeSha: string;
  patchSha256: string;
  pullRequest: number | null;
}

/** An existing pull request that the run changes. The ledger of that pull request then applies. */
export interface EarlyPullRequest {
  repository: string;
  number: number;
  /** A merged member of a change set gets no commit, so it gets no early review. */
  merged: boolean;
}

/** The targets of the verified patch. A target with no change gets no commit, so it gets no early review. */
const targetsOf = (checked: PrepareCheckSandboxActivityOutput, primary: string, pullRequests: readonly EarlyPullRequest[]): EarlyTarget[] => {
  const facts = checked.checkedTargets ?? [{ ...checked, repository: primary, path: checked.primaryPath }];
  return facts.flatMap(({ repository, path, baseSha, treeSha, patchSha256, changedFiles }) => {
    const pullRequest = pullRequests.find((candidate) => candidate.repository.toLowerCase() === repository.toLowerCase());
    if (changedFiles.length === 0 || pullRequest?.merged === true) return [];
    return [{ repository, path, baseSha, treeSha, patchSha256, pullRequest: pullRequest?.number ?? null }];
  });
};

const shortCause = (error: unknown): string => causeOf(error).trim().replace(/[.\s]+$/, "").slice(0, 300) || "the step failed";

/** `idUnknown`: the request got no answer, and Sayso can hold it (DI-21.535). */
type TargetResult = { findings: EarlyFinding[] } | { missing: string; idUnknown?: boolean } | null;

/**
 * Waits for one step of the early review, and ends at a stop. Null when the step did not end, at a stop
 * or after `ms`. The step goes on (ABANDON), and its late answer still reaches `work`.
 */
const untilStop = async <T>(run: Run, work: Promise<T>, ms?: number): Promise<{ value: T } | null> => {
  let ended: { value: T } | { error: unknown } | null = null;
  void work.then(
    (value) => (ended = { value }),
    (error: unknown) => (ended = { error }),
  );
  const over = (): boolean => run.stopped || ended !== null;
  if (ms === undefined) await condition(over);
  else await condition(over, ms);
  const result = ended as { value: T } | { error: unknown } | null;
  if (result !== null && "error" in result) throw result.error;
  return result;
};

/**
 * One target: the request, then one short read per timer until the review ends. The wait ends 30
 * minutes after the request, at a stop, and when the run needs its time to publish. The timers live in
 * the workflow, so a worker restart loses nothing.
 */
const reviewTarget = async (
  run: Run,
  live: LiveEarlyReview,
  input: { checked: PrepareCheckSandboxActivityOutput; attempt: number; target: EarlyTarget; changeSet: boolean; previousIds: Map<string, string> },
): Promise<TargetResult> => {
  const { checked, target } = input;
  const key = target.repository.toLowerCase();
  if (run.stopped) return null;
  const asked = stepBudget(run);
  if (asked <= 0) return { missing: "the run deadline left no time to ask Sayso for it" };
  const until = Date.now() + EARLY_REVIEW_MAX_MS;
  let request: RequestEarlyReviewOutput;
  try {
    const { pullRequest, ...rest } = target;
    const answer = earlyReviewActivities.requestEarlyReview({
      tenantId: run.input.tenantId,
      productId: run.input.productId,
      runId: run.id,
      attempt: input.attempt,
      spriteId: checked.spriteId,
      adapter: checked.adapter,
      workspacePath: checked.workspacePath,
      target: rest,
      changeSet: input.changeSet,
      title: run.input.workItem.title,
      previousId: input.previousIds.get(key) ?? null,
      pullRequest,
    });
    // An answer that comes after the wait ended still names the ledger for the next attempt.
    const sent = answer.then((value) => {
      if (value.kind === "requested") input.previousIds.set(key, value.id);
      return value;
    });
    const got = await untilStop(run, sent, asked);
    if (run.stopped) return null;
    if (got === null) return { missing: "the run deadline left no time to wait for the request", idUnknown: true };
    request = got.value;
  } catch (error) {
    rethrowControl(error);
    return { missing: shortCause(error), idUnknown: true };
  }
  if (request.kind === "off") return null;
  if (request.kind === "missing") return { missing: request.reason };
  live.requested = true;
  let fault: string | undefined;
  for (;;) {
    const time = until - Date.now();
    const budget = stepBudget(run);
    if (time <= 0) return { missing: fault ?? "Sayso gave no verdict within 30 minutes of the request" };
    if (budget <= 0) return { missing: "the run deadline left no time to wait for Sayso" };
    if (await condition(() => run.stopped, Math.min(EARLY_REVIEW_POLL_MS, time, budget))) return null;
    let read: ReadEarlyReviewOutput;
    try {
      const answer = earlyReviewReads.readEarlyReview({
        tenantId: run.input.tenantId,
        productId: run.input.productId,
        id: request.id,
        repository: target.repository,
        changeSet: input.changeSet,
        runId: run.id,
        attempt: input.attempt,
      });
      // Its own time out ends a read after 2 minutes, well inside the time that publication keeps.
      const got = await untilStop(run, answer);
      if (got === null || run.stopped) return null;
      read = got.value;
    } catch (error) {
      rethrowControl(error);
      read = { kind: "pending", fault: shortCause(error) };
    }
    if (read.kind === "done") return { findings: read.findings };
    if (read.kind === "missing") return { missing: read.reason };
    fault = read.fault;
  }
};

/**
 * docs/specs/sayso-early-review.md. Starts the early Sayso review of each target once verification
 * passed: the capture of the patch refuses a secret, so the patch is clean here. It runs beside the
 * reviewer and never fails the run. Null in a history from before it, which then takes no other await.
 */
export const startEarlyReview = (
  run: Run,
  input: { checked: PrepareCheckSandboxActivityOutput; attempt: number; primary: string; pullRequests: readonly EarlyPullRequest[]; previousIds: Map<string, string> },
): LiveEarlyReview | null => {
  if (!patched(PATCH.earlyReview)) return null;
  const { checked, attempt } = input;
  const changeSet = checked.checkedTargets !== undefined;
  const scope = new CancellationScope({ cancellable: true });
  const live: LiveEarlyReview = {
    scope,
    requested: false,
    settled: false,
    branch: Promise.resolve(null),
  };
  live.branch = scope.run(async (): Promise<EarlyOutcome | null> => {
    try {
      const targets = targetsOf(checked, input.primary, input.pullRequests);
      const results = await Promise.all(
        targets.map((target) => reviewTarget(run, live, { checked, attempt, target, changeSet, previousIds: input.previousIds })),
      );
      if (run.stopped) return null;
      const missing = results.flatMap((result, index) =>
        result !== null && "missing" in result ? [{ repository: targets[index]?.repository ?? "", reason: result.missing, ...(result.idUnknown === true ? { idUnknown: true } : {}) }] : [],
      );
      if (missing.length > 0) {
        await notify(() => activities.recordMissingEarlyReview({ tenantId: run.input.tenantId, runId: run.id, stage: run.control.status, attempt, missing }));
      }
      return { findings: results.flatMap((result) => (result !== null && "findings" in result ? result.findings : [])), missing };
    } catch {
      // Only a cancel reaches here: a repair replaced the change, or the run ended.
      return null;
    } finally {
      live.settled = true;
    }
  });
  run.liveEarlyReview = live;
  return live;
};

const acting = (finding: EarlyFinding): boolean => finding.rank !== "listed";

const counted = (count: number, what: string): string => `${String(count)} ${what}${count === 1 ? "" : "s"}`;

/**
 * The early reviews of the attempt, once they ended. A line in Linear says that the run waits, because
 * the wait can take 30 minutes, and another one says what came back.
 */
export const awaitEarlyReview = async (run: Run, live: LiveEarlyReview): Promise<EarlyOutcome> => {
  if (!live.settled && live.requested) await run.progress("Factoree waits for the Sayso review of this patch, at most 30 minutes from its request.");
  const outcome = (await live.branch) ?? { findings: [], missing: [] };
  run.liveEarlyReview = null;
  if (live.requested && outcome.missing.length === 0) {
    const act = outcome.findings.filter(acting).length;
    await run.progress(
      `The early Sayso review ended with ${counted(outcome.findings.length, "open finding")}` +
        (outcome.findings.length === 0 ? "." : act === 0 ? ", and none of them needs a repair." : `, and ${String(act)} of them ${act === 1 ? "needs" : "need"} a repair.`),
    );
  }
  if (outcome.missing.length > 0) await run.progress(`${missingLines(outcome).join(" ")} The run goes on without it.`);
  return outcome;
};

const missingLines = (outcome: EarlyOutcome): string[] => outcome.missing.map(({ repository, reason }) => `The early Sayso review of ${repository} is missing: ${reason}.`);

/** The findings that start a repair, as the implementer receives them. */
export const earlyRepairLines = (outcome: EarlyOutcome): string[] => outcome.findings.filter(acting).map(earlyRepairLine);

/** The findings that fail the run when the repair budget ends. */
export const earlyBlockerCount = (outcome: EarlyOutcome): number => outcome.findings.filter((finding) => finding.rank === "blocker").length;

/**
 * What a published run says about its early review, or undefined when it has nothing to say.
 * `budgetLeft` tells a run with no time for another attempt from a run with a spent repair budget.
 */
export const earlyReviewFactsOf = (outcome: EarlyOutcome | null, budgetLeft: boolean): EarlyReviewFacts | undefined => {
  if (outcome === null || (outcome.findings.length === 0 && outcome.missing.length === 0)) return undefined;
  const openMajors = outcome.findings.filter(acting);
  return {
    openMajors,
    ...(openMajors.length === 0 ? {} : { unrepaired: budgetLeft ? "time" : "budget" }),
    listed: outcome.findings.filter((finding) => !acting(finding)),
    missing: outcome.missing.map(({ repository, reason }) => `${repository}: ${reason}`),
  };
};
