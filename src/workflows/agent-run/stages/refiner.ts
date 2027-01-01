import { deprecatePatch, patched } from "@temporalio/workflow";
import type { ProposeRefinementActivityOutput } from "~/activities/refinement.activities.js";
import type { ForYourEyeCriterion } from "~/domain/validation/for-your-eye.js";
import type { DecisionAnswer } from "~/domain/refinement/refiner-proposal.js";
import type { FailedCheck, OutsideFailure } from "~/domain/refinement/outside-failures.js";
import type { RefinerDecisionLine } from "~/prompts/refiner.js";
// The workflow bundler resolves a relative path only, so value imports do not use the `~/` alias.
import { answerDecision, MISSING_FACT_ID } from "../../../domain/runs/factoree-decision.js";
import { factAnswerRequirement, missingFactPost, type FactAnswer, type MissingFact } from "../../../domain/refinement/missing-facts.js";
import { personFilesLine } from "../../../domain/publishing/person-files-line.js";
import { mergeOrderDecision } from "../../../domain/runs/merge-order.js";
import { buildRepositoryUrl } from "../../../domain/products/repository-url.js";
import { activities, buildSandboxActivities, buildSessionActivities } from "../activities.js";
import { PATCH } from "../patches.js";
import type { Run } from "../run.js";
import { egressOf, endIfSessionFailed, runSession, sandboxRefOf, setTargetsInput, spriteOf } from "../sessions.js";
import { resolveContextAgain, verifyIdentity, type ContextSource, type ResolvedContext } from "./context.js";
import { targetsInput, type Workspace } from "./preparation.js";
import type { Refined } from "./refinement.js";

export type Proposal = ProposeRefinementActivityOutput;

export interface RefinerOutcome {
  proposal: Proposal;
  /** A refiner that freezes nothing leaves the criteria the Work Item states. */
  contractCriteria: Refined["criteria"];
  forYourEye: ForYourEyeCriterion[];
  /** docs/specs/requirements-without-a-check.md. The criteria that no check proves. */
  unchecked: string[];
  context: ResolvedContext;
  /** DI-21.141. The cited provider-to-consumer edges of the set, or null when the refiner cited none. */
  edges: Array<{ provider: string; consumer: string }> | null;
  /** docs/specs/pr-feedback-loop.md, DI-21.215. One answer per human decision the run carries, or empty. */
  decisionAnswers: DecisionAnswer[];
  /** docs/specs/pr-proof.md. The facts that nobody answers. Empty for every other run. */
  unclear: MissingFact[];
  /** docs/specs/missing-facts.md. Each answer of a person, as a requirement. */
  factRequirements: string[];
}

/**
 * The text the refiner reads. A PR follow-up run adds its human decisions (DI-21.215), and says that
 * the worktree holds the change of its pull request (DI-21.695).
 */
export type RefinerSource = ContextSource & { description: string; humanDecisions?: RefinerDecisionLine[]; onOpenPullRequest?: boolean; failedChecks?: FailedCheckPlan; /** docs/specs/pr-proof.md. Another author wrote the change, and nobody answers a question. */ proof?: boolean };

/** docs/specs/outside-failures.md. The failed CI checks of a PR follow-up run, and what the run does with the ones that no change repairs. It may end the run. */
export interface FailedCheckPlan {
  checks: FailedCheck[];
  outside: (failures: OutsideFailure[]) => Promise<void>;
  /** The goal that the later stages read, after `outside` ran. */
  goalOf: (goal: string) => string;
}

/**
 * docs/specs/refiner-agent.md. A fresh refiner reads the work sprite and proposes what done means
 * and how to prove it. The gate decides what freezes, and Factoree takes every other proposal
 * itself (docs/specs/own-proposals-and-parallel-runs.md).
 */
const propose = async (run: Run, source: RefinerSource, context: ResolvedContext, workspace: Workspace, factAnswers: FactAnswer[]): Promise<Proposal> => {
  const { input } = run;
  const work = workspace.work;
  const content = source.workItem.content;
  // DI-21.727. Without it the refiner can freeze a decision that removes the file of a person.
  const personFiles = personFilesLine(work.personFiles ?? []);
  await run.enter("REFINING");
  let proposal: ProposeRefinementActivityOutput | null = null;
  try {
    proposal = await runSession(run, "refiner", (afterHang, unreachableRetry) =>
      run.agentActivity(() =>
        buildSessionActivities(run.remainingMs()).proposeRefinement({
          runId: run.id,
          tenantId: input.tenantId,
          productId: input.productId,
          // docs/specs/claude-code-runner.md. An old history holds no refiner runner.
          runnerName: work.runtime.refinerRunner ?? work.runtime.validatorRunner,
          ...spriteOf(work),
          ...setTargetsInput(work),
          // docs/specs/change-sets.md, DI-21.139. The refiner may add a target and cite edges.
          primaryRepository: context.primary.slug,
          ...(work.siblings === undefined ? {} : { siblings: work.siblings }),
          ...(workspace.targetsOpen ? { targetsOpen: true } : {}),
          // DI-21.54. The kept human comments are Work Item text too.
          workItemText:
            content?.comments === null || content?.comments === undefined
              ? `${input.workItem.title}\n\n${source.description}`
              : `${input.workItem.title}\n\n${source.description}\n\n${content.comments}`,
          goal: source.refined.goal,
          statedCriteria: source.refined.acceptanceCriteria,
          contextContract: context.document,
          contextFiles: work.contextFiles ?? [],
          imageFiles: work.imageFiles ?? [],
          skills: work.skills,
          previewConfigured: work.preview !== null && work.preview.enabled,
          egress: egressOf(work),
          // GitHub issue 93, DI-21.192. The refiner builds test checks from the proven verify commands.
          ...(work.verifyCommands.length === 0
            ? {}
            : { verifyCommands: work.verifyCommands.map((command) => ({ name: command.name, run: command.run })) }),
          // DI-21.736. The refiner names a probe for a criterion about the state of a service. A change set has none.
          ...((work.targets ?? []).length > 1 || (work.runtime.probes ?? []).length === 0 ? {} : { probes: work.runtime.probes }),
          timeoutMs: run.remainingMs(),
          // docs/specs/agent-reattach.md. Every attempt of the activity waits until the Run deadline.
          deadline: run.deadline,
          ...(afterHang ? { afterHang: true } : {}),
          ...(unreachableRetry > 0 ? { unreachableRetry } : {}),
          ...(input.product.refinerCriteriaLimit === undefined ? {} : { criteriaLimit: input.product.refinerCriteriaLimit }),
          ...((source.humanDecisions ?? []).length === 0 ? {} : { humanDecisions: source.humanDecisions }),
          // DI-21.695. The worktree holds the change of the pull request, and the base run reads the base alone.
          ...(source.onOpenPullRequest === true ? { onOpenPullRequest: true } : {}),
          ...(personFiles === null ? {} : { personFiles }),
          // docs/specs/missing-facts.md. The pull request of a PR follow-up run is open, so it takes each proposal.
          ...(source.onOpenPullRequest === true ? {} : { asksMissingFacts: true }),
          ...(factAnswers.length === 0 ? {} : { factAnswers }),
          ...(source.failedChecks === undefined ? {} : { failedChecks: source.failedChecks.checks }),
          // docs/specs/openspec.md. The work item names the OpenSpec change of the run.
          // A PR proof writes none.
          ...(source.proof === true ? { proof: true } : { workItemUrl: input.workItem.url ?? null, workItemTitle: input.workItem.title }),
          // docs/specs/commit-format.md. The repository's commit subject names a type, so the refiner proposes one.
          ...(work.runtime.commitTypeWanted === true && source.proof !== true ? { commitType: { labels: source.workItem.labels } } : {}),
          // docs/specs/refiner-context-search.md. The refiner searches the product's context sources.
          ...(context.searchable === true
            ? {
                contextSearch: {
                  primaryRepository: {
                    slug: context.primary.slug,
                    url: buildRepositoryUrl(input.product.repositoryBaseUrl, context.primary.slug),
                    ref: context.primary.sha,
                  },
                  suggestions: context.suggestions ?? [],
                },
              }
            : {}),
        }),
        { role: "refiner", attempt: 1, ref: sandboxRefOf(work) },
      ),
    );
  } catch (error) {
    await run.failFrom(
      error,
      "Factoree could not start the Refiner, because the Run configuration is invalid. Check the refiner runner, its model and its key on the product page.",
    );
  }
  if (run.stopped) await run.cancel();
  if (proposal === null) {
    await run.ensureTime();
    return await run.fail("REFINEMENT_UNAVAILABLE", "The Refiner did not finish, so Factoree published nothing.");
  }
  await endIfSessionFailed(run, "refiner", proposal);
  if (proposal.status !== "proposed") {
    // Issue #39, DI-21.66. A proposal over the criteria limit carries a message for the human.
    return await run.fail(
      "REFINEMENT_UNAVAILABLE",
      proposal.message ?? `Factoree could not use the Refiner proposal. ${proposal.reason} Factoree published nothing.`,
      // docs/specs/unattended-runs.md, DI-21.522. A person splits the ticket or raises the limit, so a new run meets the limit again.
      { recovers: proposal.message === undefined },
    );
  }
  return proposal;
};

/**
 * DI-21.719. The facts that a person gave to an earlier run of the work item. The refiner of this run words its
 * questions anew, so it gets the answers before it asks, and nobody answers twice.
 */
const takeCarriedFacts = (run: Run): FactAnswer[] => {
  const facts = run.carried.filter((decision) => decision.questionId.startsWith(MISSING_FACT_ID));
  if (facts.length === 0 || !patched(PATCH.carriedFacts)) return [];
  for (const fact of facts) run.carried.splice(run.carried.indexOf(fact), 1);
  run.decisions.push(...facts);
  return facts.map(({ question, answer }) => ({ question, answer }));
};

/** docs/specs/missing-facts.md. One question per fact. The wait, its limit and the question cap are those of every human question. */
const askMissingFacts = async (run: Run, facts: MissingFact[], answers: FactAnswer[]): Promise<void> => {
  for (const fact of facts) {
    const answer = await run.ask(
      { id: `${MISSING_FACT_ID}${answers.length + 1}`, question: fact.question, post: missingFactPost(fact) },
      {
        reason: "REFINEMENT_UNRESOLVED",
        message: `Factoree could not start, because the ticket needs a fact that only a person has: ${fact.question} Factoree must not invent it, so it published nothing.`,
      },
    );
    answers.push({ question: fact.question, answer });
  }
};

/**
 * docs/specs/change-sets.md, DI-21.140. Each target the gate accepted joins the Run at the SHA the
 * refiner read, after the identity check of its base. The edges give the merge order (DI-21.141).
 * Then the context resolves again for the set (DI-21.143), and the work sprite prepares again.
 */
const joinAddedTargets = async (
  run: Run,
  source: ContextSource,
  proposal: Proposal,
  context: ResolvedContext,
  workspace: Workspace,
): Promise<{ context: ResolvedContext; edges: Array<{ provider: string; consumer: string }> | null }> => {
  const { input } = run;
  const bases = workspace.bases;
  deprecatePatch(PATCH.changeSetRefiner);
  let joined = 0;
  for (const added of proposal.addedTargets ?? []) {
    const repository = input.product.repositories.find((candidate) => candidate.fullName.toLowerCase() === added.repository.toLowerCase());
    if (repository === undefined) continue;
    await activities.recordRunTarget({
      tenantId: input.tenantId,
      runId: run.id,
      repositoryId: repository.id,
      selectionReason: `the refiner cited ${added.file} line ${String(added.line)}: ${added.reason}`,
    });
    await verifyIdentity(run, { slug: repository.fullName, sha: added.commitSha, githubInstallationId: repository.githubInstallationId });
    await activities.recordRunTargetFacts({ tenantId: input.tenantId, runId: run.id, repositoryId: repository.id, baseSha: added.commitSha });
    bases.push({ id: repository.id, fullName: repository.fullName, githubInstallationId: repository.githubInstallationId, slug: repository.fullName, sha: added.commitSha });
    await run.takeDecision(added.decision);
    joined += 1;
  }
  let edges: Array<{ provider: string; consumer: string }> | null = null;
  const cited = proposal.edges ?? [];
  if (bases.length > 1 && cited.length > 0) {
    edges = cited.map((edge) => ({ provider: edge.provider, consumer: edge.consumer }));
    const order = await activities.recordRunTargetEdges({ tenantId: input.tenantId, runId: run.id, edges: cited });
    const decision = mergeOrderDecision(order, cited);
    if (decision !== null) await run.takeDecision(decision);
  }
  if (joined === 0) return { context, edges };
  if (run.stopped) await run.cancel();
  deprecatePatch(PATCH.changeSetContext);
  const setContext = await resolveContextAgain(run, source, context, bases);
  if (run.stopped) await run.cancel();
  workspace.prepareInput = {
    ...workspace.prepareInput,
    ...(setContext.deliveryRefs === undefined ? {} : { contextRefs: setContext.deliveryRefs }),
    ...targetsInput(run, bases),
  };
  await run.enter("PREPARING");
  await workspace.prepare(workspace.workInput(false));
  await run.checkpoint();
  return { context: setContext, edges };
};

/**
 * docs/specs/refiner-context-search.md. Writes the context files of the new contract into the work
 * sprite, so the implementer reads the documents the refiner selected.
 */
const deliverSelectedContext = async (run: Run, workspace: Workspace, context: ResolvedContext): Promise<void> => {
  workspace.prepareInput = {
    ...workspace.prepareInput,
    ...(context.deliveryRefs === undefined ? {} : { contextRefs: context.deliveryRefs }),
  };
  const work = workspace.work;
  const delivered = await buildSandboxActivities(run.remainingMs()).deliverContextFiles({
    ...spriteOf(work),
    prepare: workspace.prepareInput,
  });
  workspace.prepared = { ...work, contextFiles: delivered.contextFiles, imageFiles: delivered.imageFiles };
  run.control.workSprite = workspace.prepared;
  if (run.stopped) await run.cancel();
};

/**
 * The refiner stage: the proposal, the missing hosts, Factoree's own decisions, the targets the
 * refiner adds, and the context conflicts it cites. docs/specs/context-authority-and-cited-conflicts.md:
 * the context resolves again with the cited conflicts, so a quoted disagreement of one authority
 * class asks a human before anything freezes.
 */
export const runRefiner = async (
  run: Run,
  source: RefinerSource,
  firstContext: ResolvedContext,
  workspace: Workspace,
): Promise<RefinerOutcome> => {
  let context = firstContext;
  const factAnswers = takeCarriedFacts(run);
  let proposal: Proposal;
  for (;;) {
    proposal = await propose(run, source, context, workspace, [...factAnswers]);
    // docs/specs/outside-failures.md. Before the missing hosts: a host that only the CI check reaches stops nothing.
    if (source.failedChecks !== undefined && (proposal.outsideFailures ?? []).length > 0) await source.failedChecks.outside(proposal.outsideFailures ?? []);
    // DI-21.48. A host the work needs and the allow list does not hold stops the Run before anything freezes.
    const missingHosts = proposal.missingHosts ?? [];
    if (missingHosts.length > 0) await workspace.failMissingHosts("refiner", missingHosts, context.primary.slug);
    const facts = proposal.missingFacts ?? [];
    if (facts.length === 0 || source.proof === true) break;
    await askMissingFacts(run, facts, factAnswers);
  }
  // DI-21.722. Before the contract freezes, so the design record and the pull request hold the answers.
  if (factAnswers.length > 0 && patched(PATCH.answerDecisions)) for (const fact of factAnswers) await run.takeDecision(answerDecision(fact));
  for (const decision of proposal.decisions) await run.takeDecision(decision);
  let edges: RefinerOutcome["edges"] = null;
  if (workspace.targetsOpen) ({ context, edges } = await joinAddedTargets(run, source, proposal, context, workspace));
  const conflictReports = proposal.conflicts ?? [];
  // docs/specs/refiner-context-search.md. The documents the refiner selected freeze in the same new
  // resolution as the cited conflicts, and the work sprite then receives their files.
  const selectedContext = proposal.selectedContext ?? [];
  const selects = selectedContext.length > 0 && patched(PATCH.refinerContextSearch);
  // docs/specs/sandbox-url.md. A refiner that could not reach the gateway selected nothing, so the
  // context suggestions freeze as keyword hits and the work sprite receives their files.
  const freezesSuggestions = proposal.contextGatewayUnreachable === true && patched(PATCH.sandboxUrl);
  // docs/specs/missing-facts.md. A new resolution freezes each answer as a human decision.
  if (conflictReports.length > 0 || selects || freezesSuggestions || factAnswers.length > 0) {
    if (conflictReports.length > 0) deprecatePatch(PATCH.citedConflicts);
    context = await resolveContextAgain(
      run,
      source,
      context,
      workspace.bases,
      conflictReports.length > 0 ? conflictReports : undefined,
      selects ? selectedContext : undefined,
      freezesSuggestions,
    );
    if (run.stopped) await run.cancel();
  }
  if (selects || freezesSuggestions) await deliverSelectedContext(run, workspace, context);
  return {
    proposal,
    contractCriteria: proposal.accepted.length === 0 && source.proof !== true ? source.refined.criteria : proposal.accepted,
    forYourEye: proposal.forYourEye ?? [],
    unchecked: proposal.unchecked ?? [],
    context,
    edges,
    decisionAnswers: proposal.decisionAnswers ?? [],
    unclear: source.proof === true ? (proposal.missingFacts ?? []) : [],
    factRequirements: factAnswers.map(factAnswerRequirement),
  };
};
