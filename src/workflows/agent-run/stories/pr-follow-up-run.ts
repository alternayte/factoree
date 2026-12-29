import { patched } from "@temporalio/workflow";
import type { HumanDecision, PrFollowUpInput, PrReviewFinding, ReviewAppFinding, TriagedFinding } from "~/domain/pull-requests/pr-follow-up.js";
import type { NamedFinding } from "~/domain/pull-requests/review-apps.js";
import type { DecisionAnswer, DecisionCriterion } from "~/domain/refinement/refiner-proposal.js";
// The workflow bundler resolves a relative path only, so value imports do not use the `~/` alias.
import {
  answeredResponse,
  answersProgress,
  baseUpdateFindingLines,
  ciFindingLines,
  decisionBodyWithFindings,
  decisionContextLines,
  decisionPlace,
  earlyFindingOfProven,
  failedCheckOf,
  goalWithoutOutsideFailures,
  findingPlace,
  followUpParts,
  isProven,
  keptFindingLines,
  keptProvenFinding,
  namedFindingLines,
  renderPrFollowUpDescription,
} from "../../../domain/pull-requests/pr-follow-up.js";
import { outsideFailureResponse, type OutsideFailure } from "../../../domain/refinement/outside-failures.js";
import { saysoFindingKey } from "../../../domain/review/sayso.js";
import type { PullRequestFollowUpFacts } from "../stages/proof-pack.js";
import { activities, pullRequestReplyActivities } from "../activities.js";
import { notify } from "../failures.js";
import { PATCH } from "../patches.js";
import { RunEnded, type Run, type RunEnding } from "../run.js";
import type { PrepareInput } from "../stages/preparation.js";
import { triageReferencedFindings, triageReviewerFindings } from "../stages/triage.js";
import type { HandledThreads } from "../stages/publication.js";
import { runChange, type ChangePlan } from "./change.js";
import { deployFailureFindings } from "./new-run.js";
import { automaticSources, deciders, reviewerName } from "../../../domain/pull-requests/start-post.js";

export { prFollowUpGreeting } from "../../../domain/pull-requests/start-post.js";

/**
 * docs/specs/pr-review-merge-and-deploy.md. A PR follow-up run takes no Linear reply and no draft:
 * the pull request it follows is open already, and a review there starts the next one.
 */
export const prFollowUpEnding = (followUp: PrFollowUpInput): RunEnding => ({
  failureNote:
    `This PR follow-up run pushed no commit to ${followUp.url}. To start another one, mention Factoree on the pull request with what to change, ` +
    "request changes there, or reply here.",
  draftOnInternalError: false,
});

/**
 * DI-19.04. A human review is a decision, as a Linear reply is, so the implementer follows it.
 * docs/specs/pr-feedback-loop.md: every human decision of the run is one. DI-21.316: the findings that
 * a decision the refiner read as a question references are not part of a change request, so the
 * input leaves them out once the refiner answered.
 */
export const humanReviewInput = (followUp: PrFollowUpInput, questions: ReadonlySet<string> = new Set()): string | null => {
  if (followUp.trigger !== "human") return null;
  if (followUp.decisions === undefined) {
    return [
      `${followUp.reviewerLogin ?? "A human"} requested changes on the pull request ${followUp.url}:`,
      ...(followUp.findings ?? []).map((finding) => `- ${findingPlace(finding)}: ${finding.body}`),
    ].join("\n");
  }
  return [
    `Humans decided on the pull request ${followUp.url}:`,
    ...followUp.decisions.flatMap((decision) => [
      `- ${decision.author} (${decisionPlace(decision)}): ${decision.body}`,
      // docs/specs/pr-comments.md, DI-21.458. The thread, the outdated hunk and the suggestions of the decision.
      ...decisionContextLines(decision),
      ...(questions.has(decision.key) ? [] : namedFindingLines(decision)),
    ]),
  ].join("\n");
};

/** docs/specs/pr-feedback-loop.md. Each dropped review app finding with its place and the reason, for the proof pack. */
const droppedFindingsOf = (followUp: PrFollowUpInput, triaged: readonly TriagedFinding[]): Array<{ place: string; reason: string }> => {
  const parts = followUpParts(followUp);
  const findings = followUp.trigger === "reviewer" ? (followUp.findings ?? []) : parts.reviewAppFindings;
  const byKey = new Map(findings.map((finding) => [finding.key, finding]));
  return triaged
    .filter((finding) => !finding.kept)
    .map((finding) => {
      const source = byKey.get(finding.key);
      return { place: source === undefined ? "the pull request" : `${source.author} at ${findingPlace(source)}`, reason: finding.reason };
    });
};

/** Issue #157. A finding a decision references, as the triage reads a review app finding. */
const referencedFindingOf = (finding: NamedFinding): ReviewAppFinding => ({
  key: `comment-${String(finding.commentId)}`,
  appSlug: finding.appSlug,
  label: finding.label,
  reviewId: 0,
  commentId: finding.commentId,
  author: `${finding.appSlug}[bot]`,
  path: finding.path,
  line: finding.line,
  body: finding.body,
});

/**
 * docs/specs/sayso-integration.md, DI-21.677. The Sayso findings among the review app findings, each with
 * its key in the ledger of Sayso.
 */
const saysoKeysOf = (followUp: PrFollowUpInput, findings: readonly ReviewAppFinding[]): Record<string, string> =>
  Object.fromEntries(
    findings.flatMap((finding) =>
      isProven(finding) || (followUp.saysoApp !== undefined && finding.appSlug.toLowerCase() === followUp.saysoApp.toLowerCase())
        ? [[finding.key, saysoFindingKey(finding.label ?? "", followUp.repositoryFullName)]]
        : [],
    ),
  );

/** The place of a triaged finding for the proof pack. */
const droppedPlaceOf = (source: ReviewAppFinding | undefined): string => `${source?.author ?? "a review app"} at ${findingPlace(source ?? { path: null, line: null })}`;

/**
 * D2 and slice 4. The work sprite holds the full change of the pull request: the verified base,
 * with the diff to the head the run read. A base update merges the head into the new base,
 * conflict markers and all. DI-21.159: a set applies each open pull request to its own target, and
 * leaves each merged one at its merge commit.
 */
const pullRequestStartPoint =
  (followUp: PrFollowUpInput) =>
  (base: PrepareInput): PrepareInput => {
    const members = followUp.changeSet?.members;
    // DI-21.724. A human decision can ask to remove a file, and a base update moves the files of the base.
    const keeps = (followUp.decisions ?? []).length === 0 && followUp.baseUpdate === undefined;
    const verifiedHeadOf = (of: { verifiedHeadSha?: string }) => (keeps && of.verifiedHeadSha !== undefined ? { verifiedHead: of.verifiedHeadSha } : {});
    if (members !== undefined && base.targets !== undefined) {
      return {
        ...base,
        targets: base.targets.map((target) => {
          const member = members.find((candidate) => candidate.repositoryFullName.toLowerCase() === target.repository.toLowerCase());
          if (member === undefined || member.state !== "open") return target;
          const merges = followUp.baseUpdate !== undefined && member.pullRequestId === followUp.pullRequestId;
          return { ...target, pullRequestHead: member.headSha, ...verifiedHeadOf(member), ...(merges ? { pullRequestMerge: true } : {}) };
        }),
      };
    }
    return { ...base, pullRequestHead: followUp.headSha, ...verifiedHeadOf(followUp), ...(followUp.baseUpdate === undefined ? {} : { pullRequestMerge: true }) };
  };

/**
 * docs/specs/pr-review-merge-and-deploy.md, slice 3. A PR follow-up run changes the open pull
 * request that a failed PR reviewer check, a human request-changes review or a base conflict
 * started it on, and pushes one new verified commit there. A failed reviewer check is triaged
 * first. The run keeps the repository, or the change set, of its pull request.
 */
export const prFollowUpRun = async (run: Run, followUp: PrFollowUpInput): Promise<never> => {
  const { input } = run;
  const members = followUp.changeSet?.members ?? null;
  const memberOf = (slug: string) => members?.find((member) => member.repositoryFullName.toLowerCase() === slug.toLowerCase()) ?? null;
  const parts = followUpParts(followUp);
  const decisions = followUp.decisions ?? [];
  // Issue #157, DI-21.363. Each open finding that any human decision references joins the triage
  // before the refiner, once per thread. The refiner does not yet know which decision is a question.
  const referencedOpen = new Map<number, NamedFinding>();
  for (const decision of decisions) {
    for (const finding of decision.namedFindings ?? []) if (finding.state === "open") referencedOpen.set(finding.commentId, finding);
  }
  const pretriage = referencedOpen.size > 0 && patched(PATCH.questionFindingPretriage);
  const reviewAppComments = new Set(parts.reviewAppFindings.map((finding) => finding.commentId));
  const referenced: ReviewAppFinding[] = pretriage ? [...referencedOpen.values()].filter((finding) => !reviewAppComments.has(finding.commentId)).map(referencedFindingOf) : [];
  /**
   * DI-21.363, DI-21.370. The verdicts of the referenced findings, which count only once the refiner
   * reads their decisions as questions. Empty when the triage did not run.
   */
  let referencedVerdicts: TriagedFinding[] = [];
  let triaged: TriagedFinding[] = [];
  let description = followUp.trigger === "reviewer" ? input.workItem.description : renderPrFollowUpDescription({ description: input.workItem.description, followUp, kept: [] });
  let initialFindings = [
    ...(followUp.baseUpdate === undefined ? [] : baseUpdateFindingLines(followUp.baseUpdate)),
    ...deployFailureFindings(input),
    ...ciFindingLines(parts.ciFindings),
  ];
  // docs/specs/sayso-early-review.md. A finding that Sayso proved skips the triage.
  const provenFindings = parts.reviewAppFindings.filter(isProven);
  const proven = provenFindings.map(keptProvenFinding);
  const toTriage = parts.reviewAppFindings.filter((finding) => !isProven(finding));
  // A reviewer run of an open history triages always, as it did before the review apps.
  if (followUp.trigger === "reviewer" || toTriage.length > 0) {
    // docs/specs/pr-feedback-loop.md, DI-21.210. A run with failed CI checks or human decisions goes
    // on when the triage keeps nothing. Only an automatic run counts toward the limit.
    const legacy = followUp.trigger === "reviewer";
    triaged = await triageReviewerFindings(
      run,
      {
        pullRequestId: followUp.pullRequestId,
        url: followUp.url,
        repositoryId: followUp.repositoryId,
        repositoryFullName: followUp.repositoryFullName,
        baseSha: followUp.baseSha,
        headSha: followUp.headSha,
        reviewerName: legacy ? reviewerName(followUp) : [...new Set(toTriage.map((finding) => finding.appSlug))].join(", "),
        findings: legacy ? (followUp.findings ?? []) : toTriage,
      },
      legacy ? undefined : { endWhenNothingKept: followUp.trigger === "automatic" && parts.ciFindings.length === 0 && proven.length === 0, count: followUp.trigger === "automatic" },
    );
  }
  triaged = [...proven, ...triaged];
  if (followUp.trigger === "reviewer" || parts.reviewAppFindings.length > 0) {
    const kept = triaged.filter((finding) => finding.kept);
    description = renderPrFollowUpDescription({ description: input.workItem.description, followUp, kept });
    initialFindings = [...initialFindings, ...keptFindingLines(kept, parts.reviewAppFindings)];
  }
  // DI-21.210. An automatic run with failed CI checks, or with a proven finding, counts once, by its run id, whatever the triage kept.
  if (followUp.trigger === "automatic" && parts.ciFindings.length + proven.length > 0) {
    await activities.countReviewerFollowUp({ tenantId: input.tenantId, pullRequestId: followUp.pullRequestId, runId: run.id });
  }
  // docs/specs/pr-feedback-loop.md, DI-21.216. The threads the run handles: each kept review app
  // finding, and each human decision that asks for a change. The refiner stage drops the questions.
  const sourceFindings: Array<PrReviewFinding & { fingerprint?: string }> = followUp.trigger === "reviewer" ? (followUp.findings ?? []) : parts.reviewAppFindings;
  const findingByKey = new Map(sourceFindings.map((finding) => [finding.key, finding]));
  const keptFindings = triaged.filter((finding) => finding.kept);
  const handled: HandledThreads = {
    kept: keptFindings.flatMap((finding) => {
      const source = findingByKey.get(finding.key);
      return source === undefined ? [] : [{ finding: source, defect: finding.defect }];
    }),
    decisions,
    sayso: saysoKeysOf(followUp, parts.reviewAppFindings),
  };
  /** docs/specs/outside-failures.md. The failed CI checks that the run repairs. The refiner stage drops the ones that no change repairs. */
  let ciToRepair = parts.ciFindings;
  const nothingElseToRepair = (): boolean => keptFindings.length === 0 && ciToRepair.length === 0 && followUp.baseUpdate === undefined && deployFailureFindings(input).length === 0;
  const proofPack: PullRequestFollowUpFacts & Required<Pick<PullRequestFollowUpFacts, "droppedFindings">> = {
    contractRevision: followUp.contractRevision,
    trigger: followUp.trigger,
    startedBy: followUp.trigger === "base" ? followUp.baseBranch : followUp.trigger === "human" ? deciders(followUp) : automaticSources(followUp),
    kept: triaged.filter((finding) => finding.kept).map((finding): PullRequestFollowUpFacts["kept"][number] => ({ key: finding.key, evidence: finding.evidence, defect: finding.defect, rule: finding.rule })),
    dropped: triaged.filter((finding) => !finding.kept).length,
    droppedFindings: droppedFindingsOf(followUp, triaged),
    ...(parts.ciFindings.length === 0 ? {} : { ciFailures: parts.ciFindings.map((finding) => finding.name) }),
  };
  /**
   * Issue #157, DI-21.363. The verdicts of the triage before the refiner, for the open findings that
   * only question decisions reference. A kept one joins the repairs, the threads to answer and the
   * proof pack; a dropped one gets the usual reply and joins the dropped list. The verdicts of the
   * findings a change-request decision references are discarded: the human owns them (DI-21.312).
   */
  const countQuestionVerdicts = async (open: ReadonlyMap<number, NamedFinding>): Promise<void> => {
    const byKey = new Map(referenced.map((finding) => [finding.key, finding]));
    const keys = new Set([...open.keys()].map((commentId) => `comment-${String(commentId)}`));
    const verdicts = referencedVerdicts.filter((finding) => keys.has(finding.key));
    const kept = verdicts.filter((finding) => finding.kept);
    initialFindings.push(...keptFindingLines(kept, referenced));
    for (const finding of kept) {
      const source = byKey.get(finding.key);
      if (source !== undefined) handled.kept.push({ finding: source, defect: finding.defect });
      keptFindings.push(finding);
      proofPack.kept.push({ key: finding.key, evidence: finding.evidence, defect: finding.defect, rule: finding.rule });
    }
    const dropped = verdicts.filter((finding) => !finding.kept);
    if (dropped.length === 0) return;
    await notify(() => pullRequestReplyActivities.answerDroppedFindings({ tenantId: input.tenantId, pullRequestId: followUp.pullRequestId, findings: referenced, dropped }));
    proofPack.dropped += dropped.length;
    proofPack.droppedFindings.push(...dropped.map((finding) => ({ place: droppedPlaceOf(byKey.get(finding.key)), reason: finding.reason })));
  };
  /**
   * Issue #157, DI-21.316. A label in a decision is a reference, not an order. When the refiner reads
   * a decision as a question, its referenced findings leave the implementer input, and each open one
   * that no change-request decision also references goes back to the triage of this run, as if no
   * decision had named it. A kept one joins the repairs, the threads to answer and the proof pack.
   */
  const retriageQuestionFindings = async (asked: ReadonlySet<string>): Promise<void> => {
    const review = humanReviewInput(followUp);
    const index = review === null ? -1 : run.control.humanInputs.indexOf(review);
    const narrowed = humanReviewInput(followUp, asked);
    if (index >= 0 && narrowed !== null) run.control.humanInputs[index] = narrowed;
    const owned = new Set(handled.decisions.flatMap((decision) => (decision.namedFindings ?? []).map((finding) => finding.commentId)));
    const open = new Map<number, NamedFinding>();
    for (const decision of decisions) {
      if (!asked.has(decision.key)) continue;
      for (const finding of decision.namedFindings ?? []) if (finding.state === "open" && !owned.has(finding.commentId)) open.set(finding.commentId, finding);
    }
    if (open.size === 0) return;
    // DI-21.363. A run that triaged the referenced findings before the refiner takes their verdicts.
    // The triage after the refiner serves the histories from before 0.31.1 only.
    if (pretriage) {
      await countQuestionVerdicts(open);
      return;
    }
    if (!patched(PATCH.questionFindingTriage)) return;
    const findings: ReviewAppFinding[] = [...open.values()].map(referencedFindingOf);
    const again = await triageReviewerFindings(
      run,
      {
        pullRequestId: followUp.pullRequestId,
        url: followUp.url,
        repositoryId: followUp.repositoryId,
        repositoryFullName: followUp.repositoryFullName,
        baseSha: followUp.baseSha,
        headSha: followUp.headSha,
        reviewerName: [...new Set(findings.map((finding) => finding.appSlug))].join(", "),
        findings,
      },
      { endWhenNothingKept: false, count: false },
    );
    const byKey = new Map(findings.map((finding) => [finding.key, finding]));
    const kept = again.filter((finding) => finding.kept);
    initialFindings.push(...keptFindingLines(kept, findings));
    for (const finding of kept) {
      const source = byKey.get(finding.key);
      if (source !== undefined) handled.kept.push({ finding: source, defect: finding.defect });
      keptFindings.push(finding);
      proofPack.kept.push({ key: finding.key, evidence: finding.evidence, defect: finding.defect, rule: finding.rule });
    }
    const dropped = again.filter((finding) => !finding.kept);
    proofPack.dropped += dropped.length;
    proofPack.droppedFindings.push(...dropped.map((finding) => ({ place: droppedPlaceOf(byKey.get(finding.key)), reason: finding.reason })));
  };
  /** docs/specs/pr-comments.md, DI-21.454. The decisions the refiner read as questions, for the result of the run. */
  let answeredKeys: string[] = [];
  /** DI-21.454. The criteria that cite the decisions, or null before the refiner, or in an older history. */
  let decisionCriteria: DecisionCriterion[] | null = null;
  const answering = decisions.length > 0 && patched(PATCH.decisionAnswers);
  const decisionPlan: ChangePlan["decisions"] = !answering
    ? undefined
    : {
        lines: decisions.map((decision) => ({ key: decision.key, author: decision.author, place: decisionPlace(decision), body: decisionBodyWithFindings(decision) })),
        afterRefiner: async (answers, criteria) => {
          if (criteria !== undefined && patched(PATCH.decisionCriteria)) {
            decisionCriteria = criteria;
            // DI-21.454. Only a decision that a frozen criterion cites gets "Done in" at publication.
            handled.cited = [...new Set(criteria.filter((criterion) => criterion.fate === "frozen").flatMap((criterion) => criterion.decisions))];
          }
          const questions = questionsOf(decisions, answers);
          const asked = new Set(questions.map(({ decision }) => decision.key));
          answeredKeys = [...asked];
          handled.decisions = decisions.filter((decision) => !asked.has(decision.key));
          // Issue #157, DI-21.316. Only a decision with referenced findings, so an older history
          // takes none of this.
          if (questions.some(({ decision }) => (decision.namedFindings ?? []).length > 0)) await retriageQuestionFindings(asked);
          if (questions.length === 0) return;
          await notify(() => pullRequestReplyActivities.answerHumanDecisions({ tenantId: input.tenantId, pullRequestId: followUp.pullRequestId, answers: questions }));
          // DI-21.215. Questions only, and nothing else to repair: the run answered, and it pushes nothing.
          const nothingElse =
            handled.decisions.length === 0 && nothingElseToRepair();
          if (nothingElse) return await run.answer(answeredResponse(followUp.url, questions));
          await run.progress(answersProgress(followUp.url, questions));
        },
      };
  /**
   * docs/specs/outside-failures.md. Factoree says on the pull request which checks no change repairs. With
   * nothing else to do the run ends here. Else it repairs nothing for them and lists each one.
   */
  let outsideFailures: OutsideFailure[] = [];
  const outside = async (failures: OutsideFailure[]): Promise<void> => {
    outsideFailures = failures;
    const keys = new Set(failures.map((failure) => failure.key));
    const dropped = ciFindingLines(ciToRepair.filter((finding) => keys.has(finding.key)));
    ciToRepair = ciToRepair.filter((finding) => !keys.has(finding.key));
    await notify(() => pullRequestReplyActivities.answerOutsideFailures({ tenantId: input.tenantId, pullRequestId: followUp.pullRequestId, headSha: followUp.headSha, failures }));
    if (decisions.length === 0 && nothingElseToRepair()) {
      try {
        await run.answer(outsideFailureResponse(followUp.url, failures));
      } catch (error) {
        if (error instanceof RunEnded) error.result = { ...error.result, noCommit: "outside_failure" };
        throw error;
      }
    }
    for (const line of dropped) initialFindings.splice(initialFindings.indexOf(line), 1);
    if (ciToRepair.length === 0) delete proofPack.ciFailures;
    else proofPack.ciFailures = ciToRepair.map((finding) => finding.name);
    for (const failure of failures) {
      await run.takeDecision({
        kind: "dropped",
        statement: `did not repair the failed CI check "${failure.name}"`,
        reason: `its output says "${failure.quote}", and no change of the repository repairs that`,
      });
    }
  };
  /**
   * Issue #157, DI-21.363, DI-21.370. After an L0 report could end the run and before the work sprite,
   * the referenced findings go to their own triage. The refiner reads each verdict under the decision
   * that references its finding, never as a defect to repair, so the decision stays the authority.
   */
  const beforeRefiner =
    referenced.length === 0
      ? undefined
      : async (): Promise<string> => {
          const verdicts = await triageReferencedFindings(run, {
            pullRequestId: followUp.pullRequestId,
            url: followUp.url,
            repositoryId: followUp.repositoryId,
            repositoryFullName: followUp.repositoryFullName,
            baseSha: followUp.baseSha,
            headSha: followUp.headSha,
            reviewerName: [...new Set(referenced.map((finding) => finding.appSlug))].join(", "),
            findings: referenced,
          });
          referencedVerdicts = verdicts ?? [];
          return renderPrFollowUpDescription({
            description: input.workItem.description,
            followUp,
            kept: triaged.filter((finding) => finding.kept),
            referencedVerdicts: verdicts === null ? null : new Map(verdicts.map((finding) => [finding.key, finding])),
          });
        };
  try {
    return await runChange(run, {
    ...(decisionPlan === undefined ? {} : { decisions: decisionPlan }),
    ...(beforeRefiner === undefined ? {} : { beforeRefiner }),
    ...(parts.ciFindings.length === 0 ? {} : { failedChecks: { checks: parts.ciFindings.map(failedCheckOf), outside, goalOf: (goal: string) => goalWithoutOutsideFailures(goal, parts.ciFindings, outsideFailures) } }),
    description,
    primaryRepository: followUp.repositoryFullName,
    targets: () => ({
      kind: "pullRequest",
      repositoryId: followUp.repositoryId,
      repositoryFullName: followUp.repositoryFullName,
      url: followUp.url,
      setMembers: members,
    }),
    pinnedBaseOf: (slug, primary) => memberOf(slug)?.baseSha ?? (primary ? followUp.baseSha : null),
    startPoint: pullRequestStartPoint(followUp),
    targetsOpen: false,
    initialFindings,
    ...(provenFindings.length === 0 ? {} : { saysoFindings: provenFindings.map((finding) => earlyFindingOfProven(finding, members === null ? null : followUp.repositoryFullName)) }),
    ...(followUp.baseUpdate === undefined || followUp.baseUpdate.conflicts.length === 0
      ? {}
      : { mergeConflict: { url: followUp.url, baseBranch: followUp.baseBranch, files: followUp.baseUpdate.conflicts } }),
    edges: (followUp.changeSet?.edges ?? []).map((edge) => ({ provider: edge.provider, consumer: edge.consumer })),
    pullRequest: {
      pullRequestId: followUp.pullRequestId,
      url: followUp.url,
      number: followUp.number,
      headBranch: followUp.headBranch,
      headSha: followUp.headSha,
      baseBranch: followUp.baseBranch,
      baseSha: followUp.baseSha,
      contractRevision: followUp.contractRevision,
      mergesBase: followUp.baseUpdate !== undefined,
      ...(followUp.baseUpdate === undefined ? {} : { baseCause: followUp.baseUpdate.conflicts.length > 0 ? ("base-conflict" as const) : ("bring-current" as const) }),
      setMembers: members,
      ...(patched(PATCH.handledThreadReplies) ? { handled } : {}),
      proofPack,
    },
  });
  } catch (error) {
    // docs/specs/pr-comments.md, DI-21.454. The result names the decisions the refiner answered.
    if (error instanceof RunEnded) {
      if (answeredKeys.length > 0) error.result = { ...error.result, answeredDecisions: answeredKeys };
      // DI-21.454. The criteria that cite each decision, so the PR workflow gives `done` only to a cited one.
      if (decisionCriteria !== null) error.result = { ...error.result, decisionCriteria };
      // docs/specs/sayso-integration.md, DI-21.679. The decisions whose every check proves nothing.
      if ((handled.notProven ?? []).length > 0) error.result = { ...error.result, notProvenDecisions: handled.notProven ?? [] };
    }
    throw error;
  }
};

/**
 * DI-21.215. The human decisions the refiner read as questions, each with its answer, in the order of
 * the decisions. A decision with no answer, or a change request, is not a question.
 */
export const questionsOf = (decisions: readonly HumanDecision[], answers: readonly DecisionAnswer[]): Array<{ decision: HumanDecision; answer: string }> => {
  const byKey = new Map(answers.map((answer) => [answer.key, answer]));
  return decisions.flatMap((decision) => {
    const answer = byKey.get(decision.key);
    return answer === undefined || answer.changeRequested || answer.answer.trim() === "" ? [] : [{ decision, answer: answer.answer }];
  });
};
