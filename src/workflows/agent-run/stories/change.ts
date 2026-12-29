import type { Run } from "../run.js";
import type { EarlyFinding } from "~/domain/review/sayso.js";
import { personFilesLine } from "../../../domain/publishing/person-files-line.js";
import { runAttempts } from "../stages/attempts.js";
import type { EarlyPullRequest } from "../stages/early-review.js";
import { pinTargetBases, resolveFirstContext } from "../stages/context.js";
import { prepareWorkspace, type StartPoint } from "../stages/preparation.js";
import { publish, type ExistingPullRequest } from "../stages/publication.js";
import { runRefiner, type FailedCheckPlan } from "../stages/refiner.js";
import type { DecisionAnswer, DecisionCriterion } from "~/domain/refinement/refiner-proposal.js";
import type { MergeConflictFacts, PrFollowUpInput } from "~/domain/pull-requests/pr-follow-up.js";
import type { RefinerDecisionLine } from "~/prompts/refiner.js";
import { refine } from "../stages/refinement.js";
import { reportL0 } from "../stages/reports.js";
import { selectRunTargets, type TargetRule } from "../stages/targets.js";
import { freezeValidationContract } from "../stages/validation-contract.js";
import { readWorkItem } from "../stages/work-item.js";

/** What one kind of run that changes code chooses. Each stage takes these values, never the kind. */
export interface ChangePlan {
  /** The work item text the run refines. A run on a pull request adds the review to it. */
  description: string;
  /** The repository refinement reads as primary before target selection. */
  primaryRepository: string;
  targets: (linearProject: string | null) => TargetRule;
  /** The base each target reads its context at, or null for the default branch. */
  pinnedBaseOf: ((slug: string, primary: boolean) => string | null) | null;
  startPoint: StartPoint;
  /** DI-21.138. The refiner may add a target. */
  targetsOpen: boolean;
  /** The findings the first implementer attempt repairs. */
  initialFindings: string[];
  /** DI-21.159. The edges of the change set a run on a pull request holds. */
  edges: Array<{ provider: string; consumer: string }>;
  /** DI-21.303. The conflicted merge a bring-current PR follow-up run starts on. Absent for every other run. */
  mergeConflict?: MergeConflictFacts;
  /** docs/specs/sayso-integration.md. The Sayso findings among `initialFindings`. Absent when there is none. */
  saysoFindings?: EarlyFinding[];
  /** Null publishes new pull requests. */
  pullRequest: ExistingPullRequest | null;
  /**
   * docs/specs/pr-feedback-loop.md, DI-21.215. The human decisions of a PR follow-up run that the
   * refiner reads, and what the run does with the refiner's answers before the contract freezes. It
   * may end the run ANSWERED. Absent for every other run.
   */
  decisions?: {
    lines: RefinerDecisionLine[];
    afterRefiner: (answers: DecisionAnswer[], criteria: DecisionCriterion[] | undefined) => Promise<void>;
  };
  /** docs/specs/outside-failures.md. Set for a PR follow-up run with failed CI checks. */
  failedChecks?: FailedCheckPlan;
  /**
   * Issue #157, DI-21.370. A step after the L0 report and before the work sprite, which gives the
   * work item text the refiner reads. Absent for every run whose decisions reference no open finding.
   */
  beforeRefiner?: () => Promise<string>;
}

/** docs/specs/sayso-early-review.md. The pull requests a PR follow-up run changes. Any other run opens new ones. */
const changedPullRequestsOf = (followUp: PrFollowUpInput | undefined): EarlyPullRequest[] =>
  followUp === undefined
    ? []
    : (followUp.changeSet?.members ?? [{ ...followUp, state: "open" }]).map((member) => ({
        repository: member.repositoryFullName,
        number: member.number,
        pullRequestId: member.pullRequestId,
        merged: member.state === "merged",
      }));

/**
 * The stages of a run that changes code, in order: read the issue, refine, select the targets,
 * resolve and pin the context, prepare the work sprite, refine with an agent, freeze the Validation
 * Contract, implement and check until one attempt passes, publish.
 */
export const runChange = async (run: Run, plan: ChangePlan): Promise<never> => {
  const { input } = run;
  await run.ensureTime();
  const workItem = await readWorkItem(run, plan.description);
  let refined = await refine(run, { description: plan.description, facts: workItem, primaryRepository: plan.primaryRepository });
  const targets = await selectRunTargets(run, plan.targets(workItem.linearProject));
  const primary = targets[0];
  const source = { refined, workItem, installationId: primary?.githubInstallationId ?? "" };
  const firstContext = await resolveFirstContext(run, source, targets, plan.pinnedBaseOf);
  await run.checkpoint();
  const bases = await pinTargetBases(run, firstContext, targets);
  if (refined.autonomyLevel === "L0") await reportL0(run, refined, firstContext);
  const refinerDescription = plan.beforeRefiner === undefined ? plan.description : await plan.beforeRefiner();

  const workspace = await prepareWorkspace(run, {
    context: firstContext,
    bases,
    workItem,
    goal: refined.goal,
    startPoint: plan.startPoint,
    targetsOpen: plan.targetsOpen,
    mergeConflict: plan.mergeConflict ?? null,
  });
  const refiner = await runRefiner(
    run,
    {
      ...source,
      description: refinerDescription,
      ...(plan.decisions === undefined ? {} : { humanDecisions: plan.decisions.lines }),
      ...(plan.pullRequest === null ? {} : { onOpenPullRequest: true }),
      ...(plan.failedChecks === undefined ? {} : { failedChecks: plan.failedChecks }),
    },
    firstContext,
    workspace,
  );
  // docs/specs/outside-failures.md. The contract and the later sessions do not read an outside failure as work.
  if (plan.failedChecks !== undefined) {
    refined = { ...refined, goal: plan.failedChecks.goalOf(refined.goal) };
    workspace.goal = refined.goal;
  }
  // docs/specs/pr-comments.md, DI-21.454. The criteria that cite each decision, absent in an older history.
  if (plan.decisions !== undefined) await plan.decisions.afterRefiner(refiner.decisionAnswers, refiner.proposal.decisionCriteria);
  const validation = await freezeValidationContract(run, refined, refiner.contractCriteria, refiner.proposal.openSpec ?? []);
  // docs/specs/openspec.md. Each check sprite capture renders the frozen changes.
  workspace.openSpec = validation.openSpec ?? [];
  const edges = refiner.edges ?? plan.edges;
  // DI-21.726. The implementer, the reviewer and Sayso read which files are the work of a person.
  const personFiles = personFilesLine(workspace.work.personFiles ?? []);
  const verified = await runAttempts(run, {
    workspace,
    context: refiner.context,
    validation,
    brief: { goal: refined.goal, contextContract: refiner.context.document, constraints: [...refined.constraints, ...refiner.factRequirements, ...(personFiles === null ? [] : [personFiles])], unchecked: refiner.unchecked, forYourEye: refiner.forYourEye, edges },
    initialFindings: plan.initialFindings,
    earlyReview: refined.autonomyLevel === "L1" ? null : { pullRequests: changedPullRequestsOf(input.prFollowUp), criteria: refiner.contractCriteria.map((criterion) => criterion.statement), findings: plan.saysoFindings ?? [] },
  });

  // docs/specs/proof-pack-and-visual-evidence.md and run-recovery.md. The gap the human accepted at
  // refinement, or a follow-up whose reply replaced the browser checks of the failed run.
  const dropped = input.followUpBrowserAssertions ?? [];
  const visualEvidenceGap =
    refiner.proposal.visualEvidenceGap ??
    (dropped.length > 0 && (validation.browserAssertionIds ?? ["unknown"]).length === 0
      ? `No visual evidence: the follow-up guidance replaced the browser ${dropped.length === 1 ? "check" : "checks"} ` +
        `${dropped.join(", ")} of the failed run, and this run froze no browser check. Look at the visible change yourself.`
      : null);
  return await publish(run, {
    refined,
    context: refiner.context,
    validation,
    workspace,
    verified,
    edges,
    forYourEye: refiner.forYourEye,
    visualEvidenceGap,
    pullRequest: plan.pullRequest,
  });
};
