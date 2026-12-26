import { CancellationScope } from "@temporalio/workflow";
import type { TriageActivityOutput } from "~/activities/review.activities.js";
import type { PrReviewFinding, TriagedFinding } from "~/domain/pull-requests/pr-follow-up.js";
import { activities, buildSessionActivities, cancelActivities, pullRequestReplyActivities } from "../activities.js";
import { notify } from "../failures.js";
import { CostCapReached, RunEnded, rethrowControl, type Run } from "../run.js";
import { failHung, failProviderUnreachable, hangOf, providerUnreachableOf, runSession, sandboxRefOf, spriteOf } from "../sessions.js";
import { oneOffSpriteInput, prepareOneOffSprite, tryPrepareOneOffSprite } from "./one-off-sprite.js";

/** The review app findings a triage reads (a failed PR reviewer check in a history from before the review apps). */
export interface ReviewerCheck {
  pullRequestId: string;
  url: string;
  repositoryId: string;
  repositoryFullName: string;
  baseSha: string;
  headSha: string;
  reviewerName: string;
  findings: PrReviewFinding[];
}

/** DI-21.404. Ends the run through `end`, and names in the result that the triage kept no finding. */
const keptNone = async (end: Promise<never>): Promise<never> => {
  try {
    return await end;
  } catch (error) {
    if (error instanceof RunEnded) error.result = { ...error.result, noCommit: "triage_kept_none" };
    throw error;
  }
};

/**
 * docs/specs/pr-review-merge-and-deploy.md, DI-21.110. A fresh reviewer session in a check sprite of
 * the pull request head keeps only the findings with a concrete defect, a rule and evidence.
 * Factoree replies on the pull request to each dropped finding. A triage that keeps nothing ends the
 * Run with no change, and it does not count toward the limit. It answers every triaged finding.
 */
export interface TriageOptions {
  /**
   * docs/specs/pr-feedback-loop.md, DI-21.210. A triage that keeps nothing ends the run with no
   * change. A run that also carries failed CI checks or human decisions goes on.
   */
  endWhenNothingKept: boolean;
  /** Only an automatic run counts toward the product limit of automatic follow-up runs. */
  count: boolean;
}

export const triageReviewerFindings = async (
  run: Run,
  check: ReviewerCheck,
  options: TriageOptions = { endWhenNothingKept: true, count: true },
): Promise<TriagedFinding[]> => {
  const { input } = run;
  const outcome = await runTriage(run, check, false);
  if ("skipped" in outcome) return await run.fail(outcome.failureReason, outcome.skipped);
  const triage = outcome.triage;
  const kept = triage.decisions.filter((decision) => decision.kept);
  const dropped = triage.decisions.filter((decision) => !decision.kept);
  if (dropped.length > 0) {
    await notify(() => pullRequestReplyActivities.answerDroppedFindings({ tenantId: input.tenantId, pullRequestId: check.pullRequestId, findings: check.findings, dropped }));
  }
  const triageLine =
    `Factoree triaged ${String(triage.decisions.length)} ${triage.decisions.length === 1 ? "finding" : "findings"} of ${check.reviewerName} on ${check.url}: ` +
    `it kept ${String(kept.length)} and dropped ${String(dropped.length)}.` +
    (dropped.length === 0 ? "" : " It answered each dropped finding on the pull request with the reason.");
  if (kept.length === 0 && options.endWhenNothingKept) {
    // docs/specs/pr-live-state.md, DI-21.404. The PR workflow reads that the triage kept no finding.
    await keptNone(
      run.report(
        [
          "## Factoree triage",
          "",
          triageLine,
          "",
          "No finding names a concrete defect, a rule and evidence, so Factoree changed nothing. This triage does not count toward the automatic follow-up limit.",
        ].join("\n"),
      ),
    );
  }
  await run.progress(triageLine);
  if (options.count) await activities.countReviewerFollowUp({ tenantId: input.tenantId, pullRequestId: check.pullRequestId, runId: run.id });
  return triage.decisions;
};

/**
 * Issue #157, DI-21.363 and DI-21.370. The triage of the open findings that human decisions
 * reference, before the refiner. It answers no finding: each verdict waits until the refiner has
 * read the decision that references it. The run can go on without it, so a fault of the triage
 * records a `triage_skipped` run event and gives null. A stop, the deadline and the cost cap still
 * end the run.
 */
export const triageReferencedFindings = async (run: Run, check: ReviewerCheck): Promise<TriagedFinding[] | null> => {
  const outcome = await runTriage(run, check, true);
  if ("skipped" in outcome) {
    await notify(() =>
      activities.recordTriageSkipped({ tenantId: run.input.tenantId, runId: run.id, stage: "REVIEWING", findings: check.findings.length, reason: outcome.skipped }),
    );
    await run.progress(
      `Factoree could not triage the ${String(check.findings.length)} ${check.findings.length === 1 ? "finding" : "findings"} that human decisions reference on ${check.url}, so the run goes on without a verdict. ${outcome.skipped}`,
    );
    return null;
  }
  const count = outcome.triage.decisions.length;
  await run.progress(
    `Factoree triaged ${String(count)} ${count === 1 ? "finding" : "findings"} of ${check.reviewerName} that human decisions reference on ${check.url}. ` +
      "Each verdict waits until the refiner has read the decision that references the finding.",
  );
  return outcome.triage.decisions;
};

/** One triage session, or why it gave no usable report. Only an optional triage returns the reason. */
type TriageOutcome = { triage: TriageActivityOutput } | { skipped: string; failureReason: "TARGET_UNRESOLVED" | "REVIEW_UNAVAILABLE" };

const runTriage = async (run: Run, check: ReviewerCheck, optional: boolean): Promise<TriageOutcome> => {
  const { input } = run;
  await run.ensureTime();
  await run.waitForRunSlot();
  await run.enter("REVIEWING");
  const repository = input.product.repositories.find((candidate) => candidate.id === check.repositoryId);
  if (repository === undefined) {
    return {
      skipped: `The repository ${check.repositoryFullName} of ${check.url} is no longer part of this product, so Factoree cannot triage its review.`,
      failureReason: "TARGET_UNRESOLVED",
    };
  }
  const spriteInput = { ...oneOffSpriteInput(run, repository, check.baseSha), pullRequestHead: check.headSha };
  const spriteSentence = `Factoree could not prepare the check sandbox of the pull request head of ${check.url}.`;
  const prepare = (sandbox: Parameters<Parameters<typeof prepareOneOffSprite>[2]>[0]) => sandbox.prepareTriageSandbox(spriteInput);
  let sprite: Awaited<ReturnType<typeof prepare>>;
  if (optional) {
    const prepared = await tryPrepareOneOffSprite(run, { repositoryUrl: spriteInput.primary.url }, prepare, spriteSentence);
    if ("error" in prepared) return { skipped: `${spriteSentence} ${errorText(prepared.error)}`, failureReason: "REVIEW_UNAVAILABLE" };
    sprite = prepared.sprite;
  } else {
    sprite = await prepareOneOffSprite(run, { repositoryUrl: spriteInput.primary.url }, prepare, spriteSentence);
  }
  let triage: TriageActivityOutput | null = null;
  let sessionError: unknown = null;
  try {
    triage = await runSession(run, "reviewer", (afterHang, unreachableRetry, afterKill) =>
      run.agentActivity(() =>
        buildSessionActivities(run.remainingMs()).triagePullRequestFindings({
          runId: run.id,
          tenantId: input.tenantId,
          productId: input.productId,
          runnerName: sprite.runtime.reviewerRunner,
          ...spriteOf(sprite),
          baseSha: sprite.baseSha,
          pullRequestUrl: check.url,
          reviewerName: check.reviewerName,
          findings: check.findings,
          repositoryInstructions: sprite.repositoryInstructions,
          timeoutMs: run.remainingMs(),
          // docs/specs/agent-reattach.md. Every attempt of the activity waits until the Run deadline.
          deadline: run.deadline,
          ...(afterHang ? { afterHang: true } : {}),
          ...(afterKill ? { afterKill: true } : {}),
          ...(unreachableRetry > 0 ? { unreachableRetry } : {}),
        }),
        { role: "reviewer", attempt: 0, ref: sandboxRefOf(sprite) },
      ),
    );
  } catch (error) {
    const startSentence = "Factoree could not start the triage session. Repair the reviewer runner on the product page.";
    if (!optional || error instanceof CostCapReached || run.remainingMs() <= 0) await run.failFrom(error, startSentence);
    rethrowControl(error);
    sessionError = error;
  } finally {
    // The triage sprite serves the triage only. A failed delete is logged by the activity.
    await CancellationScope.nonCancellable(() =>
      notify(() => cancelActivities.releaseCheckSandbox({ runId: run.id, spriteId: sprite.spriteId, adapter: sprite.adapter, workspacePath: sprite.workspacePath })),
    );
  }
  if (run.stopped) await run.cancel();
  if (sessionError !== null) return { skipped: `The triage session failed: ${errorText(sessionError)}`, failureReason: "REVIEW_UNAVAILABLE" };
  if (triage === null) {
    await run.ensureTime();
    return { skipped: `The triage of the review app findings on ${check.url} did not finish.`, failureReason: "REVIEW_UNAVAILABLE" };
  }
  const unreachable = providerUnreachableOf(triage);
  if (unreachable !== null) {
    if (!optional) await failProviderUnreachable(run, "reviewer", unreachable);
    return { skipped: "The triage session could not reach the model provider.", failureReason: "REVIEW_UNAVAILABLE" };
  }
  const hang = hangOf(triage);
  if (hang !== null) {
    if (!optional) await failHung(run, "reviewer", hang);
    return { skipped: "The triage session wrote no output for the silence limit, twice.", failureReason: "REVIEW_UNAVAILABLE" };
  }
  if (!triage.reportUsable) {
    return { skipped: `Factoree could not triage the review app findings on ${check.url}. ${triage.reportProblem ?? ""}`.trim(), failureReason: "REVIEW_UNAVAILABLE" };
  }
  return { triage };
};

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));
