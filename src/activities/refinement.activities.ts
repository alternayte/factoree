import type { RunErrors } from "~/domain/error-watch/error-context-source.js";
import { withReproductionCriterion } from "~/domain/error-watch/investigation.js";
import { withFindingCriterion, type RunFindings } from "~/domain/qa-sweep/replay.js";
import type { Logger } from "~/telemetry/logger.js";
import type { CommitType } from "~/domain/publishing/commit-types.js";
import type { CommitTypeStore } from "~/domain/publishing/commit-type-store.js";
import type { RegistryMappingSource } from "~/domain/products/registry-mappings.js";
import type { Redactor } from "~/telemetry/redaction.js";
import type { Sandbox } from "~/domain/runs/sandbox.js";
import { checkGatewayReachable, type GatewayReachability } from "~/domain/runs/gateway-reachability.js";
import type { AgentRunResult, AgentRunner, AgentRunnerRegistry } from "~/domain/runs/agent-runner.js";
import {
  refinerSessionKey,
  refinerLimitCorrectionSessionKey,
  refinerProposalName,
  type AgentSessionStore,
} from "~/domain/runs/agent-session.js";
import {
  hangOf,
  providerUnreachableOf,
  recordAgentSession,
  recordSessionRetries,
  type AgentHang,
  type AgentProviderUnreachable,
} from "./agent-session-recording.js";
import { unfinishedNote } from "./source-session.js";
import { UnknownAgentRunnerError } from "~/domain/runs/agent-runner.js";
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";
import type { AgentExecutionRepository } from "~/domain/runs/agent-execution.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import { attachRunnerEnvironment } from "~/domain/products/runner-credentials.js";
import { registerProjectSecrets } from "~/domain/products/redaction-loader.js";
import { buildActionPolicy } from "~/domain/policy/action-policy.js";
import { setFingerprintOf, worktreeFingerprint } from "~/domain/review/source-diff.js";
import type { ValidationCriterion } from "~/domain/validation/validation-contract-builder.js";
import type { FactoreeDecision } from "~/domain/runs/factoree-decision.js";
import {
  DEFAULT_REFINER_CRITERIA_LIMIT,
  gateRefinerProposal,
  shellTargetsOf,
  gateCommitType,
  overLimitMessage,
  proposalOverLimitOf,
  refinementDecisions,
  type GatedRefinement,
  type GateRepository,
  parseRefinerProposal,
  REFINER_PROPOSAL_SCHEMA,
  REFINER_QUESTIONS_LIMIT,
  RefinerProposalError,
  citationKey,
  gateTargetProposals,
  type AddedTarget,
  type GatedTargets,
  gateDecisionAnswers,
  type DecisionAnswer,
  type DecisionCriterion,
} from "~/domain/refinement/refiner-proposal.js";
import {
  REFINER_LIMIT_CORRECTION_VERSION,
  REFINER_PROMPT_VERSION,
  renderRefinerLimitCorrectionPrompt,
  renderRefinerSpecCorrectionPrompt,
  renderRefinerPrompt,
  type RefinerDecisionLine,
} from "~/prompts/refiner.js";
import { metrics } from "~/telemetry/metrics.js";
import type {
  RecordedDecision,
  RefinementEngine,
  RefinementProject,
  RefinementQuestion,
} from "~/domain/refinement/refinement-engine.js";
import { splitMissingFacts, withFactAnswers, type FactAnswer, type MissingFact } from "~/domain/refinement/missing-facts.js";
import { gateOutsideFailures, type FailedCheck, type OutsideFailure } from "~/domain/refinement/outside-failures.js";
import type { WorkItemSource } from "~/domain/refinement/work-item.js";
import type { RunStageStore } from "~/domain/runs/run-stage.js";
import { gateMissingHosts, type EgressFacts, type MissingHost } from "~/domain/runs/egress.js";
import type { ForYourEyeCriterion } from "~/domain/validation/for-your-eye.js";
import type { TargetEdge } from "~/domain/runs/merge-order.js";
import type { ConflictReport } from "~/domain/context/conflicts.js";
import type { RepositoryRef } from "~/domain/context/context-source.js";
import {
  CONTEXT_GATEWAY_SERVER_NAME,
  CONTEXT_GATEWAY_TOKEN_TTL_MS,
  contextGatewayUrlOf,
  gateContextSelection,
  newContextGatewayToken,
  type ContextGatewayHit,
  type SelectedGatewayContext,
} from "~/domain/context/context-gateway.js";
import type { PrismaContextGatewayStore } from "~/persistence/prisma/context-gateway.prisma.js";
import type { SessionMcpServer } from "~/domain/runs/agent-runner.js";
import { recordRunEvent, type RunEventRecorder } from "~/domain/diagnostics/run-event.js";
import { runAgentActivity, sessionDeadlineOf, type AgentSessionSteps } from "./agent-session-steps.js";
import { gateOpenSpec, parseOpenSpecFacts, readOpenSpecFacts, specFaultDecisions } from "~/domain/openspec/refiner-openspec.js";
import { describeSpecFaults, type OpenSpecChange } from "~/domain/openspec/spec-change.js";
import { archiveDateOf } from "~/domain/openspec/openspec-workspace.js";

export interface RefineActivityInput {
  runId: string;
  tenantId: string;
  productId: string;
  source: WorkItemSource;
  project: RefinementProject;
  decisions: RecordedDecision[];
  /** True when the labels of the Work Item could not be read. */
  labelsUnreadable?: boolean;
}

export interface RefineActivityOutput {
  status: "ready" | "needs_input";
  goal: string;
  primaryRepository: string;
  referenceRepositories: string[];
  /** The statements only. The workflow needs them for the context topics. */
  acceptanceCriteria: string[];
  /**
   * The proposed acceptance criteria with their identifiers. SDD section 24 requires each
   * validation assertion to name its source requirement, and the identifier is that name.
   * `acceptanceCriteria` above stays a list of statements, because the context topics need the
   * statements only.
   */
  criteria: Array<{ id: string; statement: string; source: string }>;
  /** Every reference the Work Item declared, as written. */
  workItemReferences: string[];
  risks: string[];
  /** SDD section 7 and section 40. The constraints the Work Item stated. */
  constraints: string[];
  unresolvedQuestions: RefinementQuestion[];
  autonomyLevel: string;
  /** docs/specs/autonomy-levels.md. One sentence for each rule that lowered the level. */
  autonomyReasons: string[];
  /**
   * docs/specs/self-retro.md. Set on a `self-improvement` work item, with the prediction of its issue.
   * Absent in a history from before the self retro.
   */
  selfImprovement?: { prediction: string | null } | null;
}

export interface RefinementActivityDependencies {
  /** docs/specs/commit-format.md. Where the frozen change type of a run is kept. Absent keeps none. */
  commitTypes?: Pick<CommitTypeStore, "record"> | undefined;
  /** docs/specs/run-diagnostics.md. The writer of run events, absent in a test that records none. */
  events?: RunEventRecorder | undefined;
  refinement: RefinementEngine;
  /** docs/specs/error-watch.md. Finds the production error of a run. Absent, no run has one. */
  productionErrors?: Pick<RunErrors, "ofRun"> | undefined;
  /** docs/specs/qa-sweep.md. Finds the QA finding of a run. Absent, no run has one. */
  qaFindings?: RunFindings | undefined;
  logger: Logger;
  /** docs/specs/refiner-agent.md. The ports the refiner agent session needs. */
  agent?: {
    sandbox: Sandbox;
    runners: AgentRunnerRegistry;
    executions: AgentExecutionRepository;
    /** docs/specs/agent-session-usage-and-hangs.md. One row per agent session. */
    sessions: AgentSessionStore;
    /** docs/specs/run-speed.md. The stage rows of each run. */
    stages?: RunStageStore | undefined;
    secrets: SecretStore;
    redactor: Redactor;
    /** docs/specs/registry-mapping.md. The registry mappings of each product. Absent means none. */
    registryMappings?: RegistryMappingSource | undefined;
  };
  /**
   * docs/specs/refiner-context-search.md. The context gateway: its store and the base URL at which a
   * sandbox reaches it (docs/specs/sandbox-url.md). Absent, a refiner session gets no gateway.
   */
  contextGateway?: {
    sandboxUrl: string;
    store: Pick<PrismaContextGatewayStore, "open" | "end" | "recordHits" | "reads">;
    clock?: () => Date;
  };
}

/** docs/specs/refiner-context-search.md. The context gateway of one refiner session. */
export interface RefinerContextSearchInput {
  /** The primary repository of the run: an MCP discover tool receives its slug. */
  primaryRepository: RepositoryRef;
  /** The context suggestions of the upfront pass, which the prompt lists and `read_context` opens. */
  suggestions: ContextGatewayHit[];
}

/** docs/specs/refiner-context-search.md. One document the refiner selected and the gateway read. */
export type SelectedContext = SelectedGatewayContext;

/** docs/specs/refiner-agent.md. One refiner session in the work sprite. */
export interface ProposeRefinementActivityInput {
  runId: string;
  tenantId: string;
  productId: string;
  runnerName: string;
  spriteId: string;
  adapter: string;
  workspacePath: string;
  primaryPath: string;
  /** docs/specs/change-sets.md. Every target of a change set in the work sprite. Absent for one target. */
  targets?: Array<{ repository: string; path: string }>;
  /** docs/specs/change-sets.md. The `owner/repo` name of the primary target. Absent in an older history. */
  primaryRepository?: string;
  /**
   * docs/specs/change-sets.md, DI-21.138. The other repositories of the product, cloned read-only
   * at their default-branch head. Absent when the run can add no target.
   */
  siblings?: Array<{ repository: string; path: string; commitSha: string }>;
  /**
   * DI-21.139. True when the gate takes the proposed targets and edges. False or absent for a PR
   * follow-up run, a bring-current run and an older history: the proposal then adds nothing.
   */
  targetsOpen?: boolean;
  /** The ticket title and description, as Linear holds them. The gate checks quotes against it. */
  workItemText: string;
  goal: string;
  statedCriteria: string[];
  contextContract: string;
  /**
   * docs/specs/external-context-delivery.md. One line per context file of the work sprite. Absent
   * in a history recorded before the delivery existed.
   */
  contextFiles?: string[];
  /**
   * docs/specs/work-item-images-and-links.md. One line per image file of the sandbox. Absent in a
   * history recorded before the images existed.
   */
  imageFiles?: string[];
  skills: string[];
  /** docs/specs/proof-pack-and-visual-evidence.md. True when the repository has an enabled preview. */
  previewConfigured: boolean;
  timeoutMs: number;
  /** docs/specs/agent-reattach.md. The absolute Run deadline. Absent in an older history. */
  deadline?: number;
  /**
   * docs/specs/agent-session-usage-and-hangs.md. True for the one fresh session that follows a
   * hung one. It writes its own proposal file and its own rows.
   */
  afterHang?: boolean;
  /**
   * docs/specs/provider-unreachable.md. 1 or 2 for the fresh session that follows an unreachable
   * provider. It writes its own files and its own rows, as the session after a hang does.
   */
  unreachableRetry?: number;
  /**
   * docs/specs/egress-honesty-and-issue-status.md. The effective allow list of the work sprite and
   * the hosts only the bootstrap reached. Absent in a history recorded before it existed.
   */
  egress?: EgressFacts | null;
  /** GitHub issue 93, DI-21.192. The proven verify commands. Absent in an old history. */
  verifyCommands?: Array<{ name: string; run: string }>;
  /** DI-21.736. The probes a check may name. Absent in an old history and when none. */
  probes?: Array<{ name: string; description: string }>;
  /**
   * Issue #39, DI-21.66. The most criteria the proposal may hold, the Product setting. Absent in
   * a history recorded before the setting existed, where the cap was 20.
   */
  criteriaLimit?: number;
  /**
   * docs/specs/pr-feedback-loop.md, DI-21.215. The human decisions of a PR follow-up run, with the
   * place each one sits. Absent for every other run, and in an older history.
   */
  humanDecisions?: RefinerDecisionLine[];
  /**
   * docs/specs/proof-without-a-page.md, DI-21.695. True for a PR follow-up run, whose worktree holds the
   * change of its pull request. Absent for every other run, and in an older history.
   */
  onOpenPullRequest?: boolean;
  /** DI-21.727. The line that names the files that people added to the pull request. Absent when there is none. */
  personFiles?: string;
  /**
   * docs/specs/refiner-context-search.md. Set when the product has a context source to search: the
   * session then gets the context gateway. Absent otherwise, and in an older history.
   */
  contextSearch?: RefinerContextSearchInput;
  /**
   * docs/specs/commit-format.md. Set when the repository's commit subject names `{type}`: the refiner
   * proposes the change type, and the gate freezes it. Absent otherwise, and in an older history.
   */
  commitType?: { labels: string[] };
  /**
   * docs/specs/openspec.md. The Linear URL and the title of the work item, which name the OpenSpec
   * change. Absent in an older history: the run then writes no OpenSpec change.
   */
  workItemUrl?: string | null;
  workItemTitle?: string;
  /**
   * docs/specs/missing-facts.md. True when the run can ask a person for a fact the ticket needs.
   * Absent for a PR follow-up run, and in an older history: Factoree then takes each proposal.
   */
  asksMissingFacts?: boolean;
  /** docs/specs/pr-proof.md. True in a PR proof, where another author already wrote the change. */
  proof?: boolean;
  /** docs/specs/missing-facts.md. The answers a person gave so far, in order. Absent for the first session. */
  factAnswers?: FactAnswer[];
  /** docs/specs/outside-failures.md. The failed CI checks of a PR follow-up run. Absent for every other run, and in an older history. */
  failedChecks?: FailedCheck[];
}

export interface ProposeRefinementActivityOutput {
  /**
   * `unavailable`: the refiner wrote no valid proposal. `worktree_changed`: it changed a file of
   * the primary worktree, which the refiner role must never do.
   */
  status: "proposed" | "unavailable" | "worktree_changed";
  /** The criteria that freeze, implied ones included. */
  accepted: ValidationCriterion[];
  /**
   * docs/specs/own-proposals-and-parallel-runs.md. The proposals Factoree takes without asking:
   * implied criteria, criteria not built, dropped criteria, the refiner's answers and a visual gap.
   */
  decisions: FactoreeDecision[];
  /** docs/specs/proof-pack-and-visual-evidence.md. The visual evidence gap Factoree accepted. */
  visualEvidenceGap: string | null;
  /**
   * docs/specs/by-eye-criteria-and-selector-recheck.md. The criteria a person judges by eye. They
   * never freeze. Absent in a history recorded before they existed.
   */
  forYourEye?: ForYourEyeCriterion[];
  /**
   * docs/specs/requirements-without-a-check.md. The criteria of the ticket that no check
   * proves, for the implementer and the reviewer. Absent in a history recorded before they existed.
   */
  unchecked?: string[];
  reason: string;
  /**
   * Issue #39, DI-21.66. The whole failure message, when the human must act on it: the proposal
   * stayed over a cap after the correction round. Absent otherwise, and in an older history.
   */
  message?: string;
  /** docs/specs/agent-session-usage-and-hangs.md. Set when the session wrote no output for the silence limit. */
  hang: AgentHang;
  /** docs/specs/provider-unreachable.md. Set when the session could not reach the model provider. */
  providerUnreachable?: AgentProviderUnreachable;
  /**
   * docs/specs/egress-honesty-and-issue-status.md, DI-21.48. The named hosts the effective allow
   * list does not hold. Any one ends the Run. Absent in a history recorded before it existed.
   */
  missingHosts?: MissingHost[];
  /** docs/specs/missing-facts.md. The facts a person must give before anything freezes. Absent when there is none. */
  missingFacts?: MissingFact[];
  /** docs/specs/outside-failures.md. The failed CI checks that no change repairs. Absent when there is none. */
  outsideFailures?: OutsideFailure[];
  /**
   * docs/specs/change-sets.md, DI-21.139. The targets the gate accepted, each with its decision,
   * which the workflow records once the target joins the run. Absent when no target is open.
   */
  addedTargets?: AddedTarget[];
  /** DI-21.139. The edges the gate accepted, between targets of the set after the additions. */
  edges?: TargetEdge[];
  /**
   * docs/specs/context-authority-and-cited-conflicts.md. The conflicts the refiner reported, as it
   * wrote them. The context resolver checks each one. Absent when it reported none, and in an older
   * history.
   */
  conflicts?: ConflictReport[];
  /**
   * DI-21.215. One answer per human decision of the input, in its order. Absent when the input
   * carried none.
   */
  decisionAnswers?: DecisionAnswer[];
  /**
   * docs/specs/refiner-context-search.md. The documents the refiner selected that the context
   * gateway read in this run, with the refiner's reason. Absent when it selected none.
   */
  selectedContext?: SelectedContext[];
  /**
   * docs/specs/sandbox-url.md. True when the work sprite could not reach the context gateway, so the
   * refiner ran without it and the context suggestions freeze as keyword hits.
   */
  contextGatewayUnreachable?: boolean;
  /**
   * docs/specs/pr-comments.md, DI-21.454. Each criterion that names a human decision of the input,
   * with what the gate did with it. Absent when the input carried no decision.
   */
  decisionCriteria?: DecisionCriterion[];
  /** docs/specs/commit-format.md. The frozen change type of the commit subject. Absent when the input asked for none. */
  commitType?: CommitType;
  /**
   * docs/specs/openspec.md. The OpenSpec change of each target that holds the Factoree schema. It
   * freezes with the validation contract. Absent when no target has one.
   */
  openSpec?: OpenSpecChange[];
}

/**
 * docs/specs/change-sets.md, DI-21.139. One cited line of a file in a checkout, or null when the
 * path leaves the checkout, names no file, or the file holds no such line. The sandbox resolves
 * every link first, so a link cannot read outside the checkout.
 */
const readCitation = async (
  sandbox: Sandbox,
  ref: { id: string; adapter: string; workspacePath: string },
  root: string,
  file: string,
  line: number,
): Promise<string | null> => {
  if (file.startsWith("/") || file.split("/").includes("..") || !Number.isInteger(line) || line < 1) return null;
  const result = await sandbox.exec(ref, {
    file: "sh",
    args: [
      "-c",
      'r=$(realpath -e -- "$0") || exit 3; p=$(realpath -e -- "$0/$1") || exit 3; case "$p" in "$r"/*) ;; *) exit 4;; esac; ' +
        '[ -f "$p" ] || exit 5; awk -v n="$2" \'NR == n { print; found = 1; exit } END { exit found ? 0 : 6 }\' "$p"',
      root,
      file,
      String(line),
    ],
    cwd: "/",
  });
  return result.exitCode === 0 ? result.stdout.replace(/\n$/, "") : null;
};

/** Gates a proposal text, or answers null when the text is not a valid proposal. */
const gateOrNull = (
  text: string,
  workItemText: string,
  repository: GateRepository,
  criteriaLimit: number,
): GatedRefinement | null => {
  try {
    return gateRefinerProposal(parseRefinerProposal(text, criteriaLimit), workItemText, repository);
  } catch {
    return null;
  }
};

/**
 * SDD section 63 names this file. SDD section 8 puts Refinement before the readiness gate and
 * before a sandbox exists. The activity therefore holds no sandbox and no agent runner. It is a
 * pure function of its input, so a Temporal retry causes no side effect.
 */
export const createRefinementActivities = (dependencies: RefinementActivityDependencies) => ({
  refine(input: RefineActivityInput): Promise<RefineActivityOutput> {
    const started = Date.now();
    const output = dependencies.refinement.refine({
      source: input.source,
      project: input.project,
      decisions: input.decisions,
      ...(input.labelsUnreadable === undefined ? {} : { labelsUnreadable: input.labelsUnreadable }),
    });
    // A Temporal workflow must stay deterministic, so the metric belongs here.
    metrics.refinementDuration.observe(
      { tenant_id: input.tenantId, product_id: input.productId },
      (Date.now() - started) / 1000,
    );
    dependencies.logger.info("run refined", {
      tenant_id: input.tenantId,
      product_id: input.productId,
      run_id: input.runId,
      step: "refine",
      status: output.status,
    });
    return Promise.resolve({
      status: output.status,
      goal: output.goal,
      primaryRepository: output.primaryRepository,
      referenceRepositories: output.referenceRepositories,
      acceptanceCriteria: output.proposedAcceptanceCriteria.map((criterion) => criterion.statement),
      criteria: output.proposedAcceptanceCriteria.map((criterion) => ({
        id: criterion.id,
        statement: criterion.statement,
        source: criterion.source,
      })),
      workItemReferences: output.workItem.references.map((reference) => reference.value),
      risks: output.risks,
      constraints: output.workItem.constraints,
      unresolvedQuestions: output.unresolvedQuestions,
      autonomyLevel: output.autonomyLevel,
      autonomyReasons: output.autonomyReasons,
      selfImprovement: output.selfImprovement,
    });
  },

  /**
   * docs/specs/refiner-agent.md. A fresh refiner session reads the work sprite and writes one
   * proposal. The gate decides what of it may freeze. The session must not change the primary
   * worktree, and the fingerprint before and after proves it.
   */
  async proposeRefinement(input: ProposeRefinementActivityInput): Promise<ProposeRefinementActivityOutput> {
    const agent = dependencies.agent;
    if (agent === undefined) {
      throw new Error("the refiner activity needs the agent ports, and this worker holds none");
    }
    // docs/specs/agent-reattach.md. A worker shutdown leaves the process to the next attempt.
    return await runAgentActivity(
      { sessions: agent.sessions, sandbox: agent.sandbox, logger: dependencies.logger, events: dependencies.events },
      {
        tenantId: input.tenantId,
        runId: input.runId,
        role: "refiner",
        attempt: 1,
        runner: input.runnerName,
        stage: "REFINING",
        label: "refiner",
        ref: { id: input.spriteId, adapter: input.adapter, workspacePath: input.workspacePath },
      },
      (steps) => proposeRefinementOf(dependencies)(input, agent, steps),
    );
  },
});

/**
 * docs/specs/agent-reattach.md. One attempt of `proposeRefinement`. `runAgentActivity` decides what a
 * worker shutdown and a retry mean, and `steps` runs only the steps after the one an earlier attempt
 * left running.
 */
const proposeRefinementOf = (dependencies: RefinementActivityDependencies) =>
  async (
    input: ProposeRefinementActivityInput,
    agent: NonNullable<RefinementActivityDependencies["agent"]>,
    steps: AgentSessionSteps,
  ): Promise<ProposeRefinementActivityOutput> => {
    // docs/specs/refiner-context-search.md. The session gets the context gateway when the product
    // has a source to search. The token stops working when the session ends.
    const gateway = dependencies.contextGateway;
    if (gateway === undefined || input.contextSearch === undefined) return proposeRefinementIn(dependencies)(input, agent, steps, null);
    // docs/specs/sandbox-url.md. A sandbox that cannot reach the gateway gets no dead MCP server: the
    // refiner runs without it, the run records why, and the suggestions freeze as keyword hits.
    const url = contextGatewayUrlOf(gateway.sandboxUrl);
    const ref = { id: input.spriteId, adapter: input.adapter, workspacePath: input.workspacePath };
    const reachability = await steps.fact("context-gateway-reachable", async () => JSON.stringify(await checkGatewayReachable(agent.sandbox, ref, url)));
    const reached = JSON.parse(reachability) as GatewayReachability;
    if (!reached.reachable) {
      await recordRunEvent(dependencies.events, {
        tenantId: input.tenantId,
        subject: { runId: input.runId },
        stage: "REFINING",
        attempt: 1,
        role: "refiner",
        kind: "context_gateway_unreachable",
        message: `The work sprite could not reach the context gateway at ${url}, so the refiner ran without it and the context suggestions freeze as keyword hits. Set FACTOREE_SANDBOX_URL to a URL a sandbox reaches.`,
        detail: { url, error: reached.error },
        idempotencyKey: `run:${input.runId}:refine:${input.afterHang === true ? "after-hang:" : ""}${(input.unreachableRetry ?? 0) > 0 ? `unreachable-${input.unreachableRetry}:` : ""}context-gateway-unreachable${(input.factAnswers ?? []).length > 0 ? `:answers-${(input.factAnswers ?? []).length}` : ""}`,
      });
      return { ...(await proposeRefinementIn(dependencies)(input, agent, steps, null)), contextGatewayUnreachable: true };
    }
    const now = gateway.clock ?? (() => new Date());
    const { token, sha256 } = newContextGatewayToken();
    const session = await gateway.store.open({
      tenantId: input.tenantId,
      productId: input.productId,
      runId: input.runId,
      tokenSha256: sha256,
      primaryRepository: input.contextSearch.primaryRepository,
      expiresAt: new Date(now().getTime() + CONTEXT_GATEWAY_TOKEN_TTL_MS),
    });
    await gateway.store.recordHits(session, "suggestion", null, input.contextSearch.suggestions);
    const output = await proposeRefinementIn(dependencies)(input, agent, steps, {
      name: CONTEXT_GATEWAY_SERVER_NAME,
      url,
      bearerToken: token,
    });
    // A failed attempt leaves the token to its expiry: a worker shutdown leaves the session running
    // for the next attempt to reattach (docs/specs/agent-reattach.md), and it still calls the gateway.
    await gateway.store.end(session.id, now());
    return output;
  };

const proposeRefinementIn = (dependencies: RefinementActivityDependencies) =>
  async (
    given: ProposeRefinementActivityInput,
    agent: NonNullable<RefinementActivityDependencies["agent"]>,
    steps: AgentSessionSteps,
    contextGateway: SessionMcpServer | null,
  ): Promise<ProposeRefinementActivityOutput> => {
    // docs/specs/missing-facts.md. The answers are ticket text for the session and for each quote of a
    // criterion. A missing fact quotes the ticket alone.
    const factAnswers = given.factAnswers ?? [];
    const input = { ...given, workItemText: withFactAnswers(given.workItemText, factAnswers) };
    const eventKey = `run:${input.runId}:refine:${factAnswers.length > 0 ? `answers-${factAnswers.length}:` : ""}`;
    await registerProjectSecrets(agent.redactor, agent.secrets, input.tenantId, input.productId, dependencies.logger);

    let runner: AgentRunner;
    try {
      runner = agent.runners.get(input.runnerName);
    } catch (error) {
      if (!(error instanceof UnknownAgentRunnerError)) throw error;
      throw new RunConfigurationError(
        `The Product selects the refiner runner "${input.runnerName}", and it is not registered. ` +
          `Registered runners: ${agent.runners.names().join(", ")}. Repair the refiner runner on the product page.`,
      );
    }

    const ref = { id: input.spriteId, adapter: input.adapter, workspacePath: input.workspacePath };
    await attachRunnerEnvironment(agent.sandbox, ref, agent.secrets, input.tenantId, input.productId, await agent.registryMappings?.forRun(input.tenantId, input.productId, input.runId));
    const directory = `${input.workspacePath}/refinement`;
    await agent.sandbox.exec(ref, { file: "mkdir", args: ["-p", directory] });
    const unreachableRetry = input.unreachableRetry ?? 0;
    const afterHang = input.afterHang === true || unreachableRetry > 0;
    // docs/specs/run-diagnostics.md. Only a hang writes `retry_started` here. A retry after an
    // outage also sets `afterHang` for its keys and files, but the session did not hang.
    await recordSessionRetries(dependencies.events, { tenantId: input.tenantId, runId: input.runId, role: "refiner", attempt: 1, stage: "REFINING", afterHang: input.afterHang === true, unreachableRetry });
    // A hung session can leave a partial proposal, and the fresh session must never read it.
    const proposalBase = refinerProposalName(afterHang, unreachableRetry, factAnswers.length);
    const proposalPath = `${directory}/${proposalBase}.json`;
    const fingerprint = { sandbox: agent.sandbox, redactor: agent.redactor };
    // docs/specs/change-sets.md. The refiner must not change any target of a change set.
    const setTargets = input.targets !== undefined && input.targets.length > 1 ? input.targets : null;
    const treeOf = (): Promise<string> =>
      setTargets === null
        ? worktreeFingerprint(fingerprint, { ref, primaryPath: input.primaryPath })
        : setFingerprintOf(setTargets, (path) => worktreeFingerprint(fingerprint, { ref, primaryPath: path }));
    // docs/specs/agent-reattach.md. A later attempt reads the tree the first attempt took.
    const before = await steps.fact("tree", treeOf);
    // docs/specs/openspec.md. The OpenSpec state of each target, read before any agent writes. Its
    // digest freezes with the change, so an implementer edit of openspec/ shows at capture.
    const openSpecRoots =
      input.workItemTitle === undefined
        ? []
        : (setTargets ?? (input.primaryRepository === undefined ? [] : [{ repository: input.primaryRepository, path: input.primaryPath }]));
    const openSpecFacts =
      openSpecRoots.length === 0
        ? []
        : parseOpenSpecFacts(await steps.fact("openspec", async () => JSON.stringify(await readOpenSpecFacts(agent.sandbox, ref, openSpecRoots))));
    for (const fact of openSpecFacts.filter((candidate) => candidate.schemaChanged)) {
      await recordRunEvent(dependencies.events, {
        tenantId: input.tenantId,
        subject: { runId: input.runId },
        stage: "REFINING",
        attempt: 1,
        role: "refiner",
        kind: "openspec_schema_changed",
        message:
          `${fact.repository} holds a changed openspec/schemas/factoree/, so Factoree only reads its OpenSpec specs in this run and writes no change. ` +
          "The next setup run of the repository proposes the shipped schema again.",
        detail: { repository: fact.repository },
        idempotencyKey: `run:${input.runId}:refine:openspec-schema-changed:${fact.repository}`,
      });
    }
    const openSpecWrites = openSpecFacts.filter((fact) => fact.mode === "write");
    const openSpecMeta = {
      runId: input.runId,
      workItemTitle: input.workItemTitle ?? "",
      workItemUrl: input.workItemUrl ?? null,
      archiveDate: archiveDateOf(new Date(Number(await steps.fact("openspec-date", () => Promise.resolve(String(Date.now())))))),
    };
    /** docs/specs/openspec.md. The spec faults of a proposal text, or none when it does not parse. */
    const specFaultsOf = (text: string): string[] => {
      try {
        const parsed = parseRefinerProposal(text, input.criteriaLimit ?? DEFAULT_REFINER_CRITERIA_LIMIT);
        const frozen = new Set(gateRefinerProposal(parsed, input.workItemText, { previewConfigured: input.previewConfigured }).accepted.map((criterion) => criterion.id));
        return describeSpecFaults(gateOpenSpec(parsed.specChanges, openSpecWrites, frozen, openSpecMeta).faults);
      } catch {
        return [];
      }
    };

    const repository = { previewConfigured: input.previewConfigured };
    const actionPolicy = buildActionPolicy({ role: "refiner" });
    const criteriaLimit = input.criteriaLimit ?? DEFAULT_REFINER_CRITERIA_LIMIT;
    const promptFor = (path: string): string =>
      renderRefinerPrompt({
        workItem: input.workItemText,
        goal: input.goal,
        statedCriteria: input.statedCriteria,
        contextContract: input.contextContract,
        contextFiles: input.contextFiles ?? [],
        imageFiles: input.imageFiles ?? [],
        primaryRepositoryPath: input.primaryPath,
        ...(setTargets === null ? {} : { targetRepositories: setTargets }),
        ...(input.targetsOpen === true && (input.siblings ?? []).length > 0 ? { siblingRepositories: input.siblings } : {}),
        proposalPath: path,
        proposalSchema: REFINER_PROPOSAL_SCHEMA,
        criteriaLimit,
        questionsLimit: REFINER_QUESTIONS_LIMIT,
        skills: input.skills,
        egress: input.egress ?? null,
        ...((input.verifyCommands ?? []).length === 0 ? {} : { verifyCommands: input.verifyCommands }),
        ...((input.probes ?? []).length === 0 ? {} : { probes: (input.probes ?? []).map((probe) => `${probe.name}: ${probe.description}`) }),
        ...((input.humanDecisions ?? []).length === 0 ? {} : { humanDecisions: input.humanDecisions }),
        ...((input.failedChecks ?? []).length === 0 ? {} : { failedChecks: (input.failedChecks ?? []).map(({ key, name }) => ({ key, name })) }),
        ...(input.onOpenPullRequest === true ? { onOpenPullRequest: true } : {}),
        ...(input.personFiles === undefined ? {} : { personFiles: input.personFiles }),
        ...(input.asksMissingFacts === true ? { asksMissingFacts: true } : {}),
        ...(input.proof === true ? { proof: true } : {}),
        ...(contextGateway === null || input.contextSearch === undefined
          ? {}
          : { contextSearch: { tools: `mcp__${CONTEXT_GATEWAY_SERVER_NAME}__`, suggestions: input.contextSearch.suggestions } }),
        ...(input.commitType === undefined ? {} : { commitType: true }),
        ...(openSpecWrites.length === 0
          ? {}
          : {
              openSpec: openSpecWrites.map((fact) => ({
                repository: fact.repository,
                path: fact.path,
                capabilities: Object.keys(fact.specs).sort(),
                config: fact.config,
              })),
            }),
      });
    const prompt = promptFor(proposalPath);

    const deadline = sessionDeadlineOf(input);
    const sessionKey = refinerSessionKey(input.runId, afterHang, unreachableRetry, factAnswers.length);
    const invocation = {
      runId: input.runId,
      tenantId: input.tenantId,
      role: "refiner" as const,
      sandbox: agent.sandbox,
      ref,
      workingDirectory: directory,
      repositoryPath: input.primaryPath,
      environment: {},
      actionPolicy,
      deadline,
    };
    /** docs/specs/agent-reattach.md. One resume of the CLI session, as a step of the pass row. */
    const resumeStep = (name: string, cliSessionId: string, prompt: string): Promise<AgentRunResult> =>
      steps.step(name, { key: sessionKey, continues: cliSessionId }, (control) => runner.resume({ ...invocation, ...control, cliSessionId, prompt }));
    const cliSessionOf = (result: AgentRunResult): string | null =>
      result.session.sessionId === result.session.processId ? null : result.session.sessionId;

    const invocations: AgentRunResult[] = [];
    // Issue #39. A fresh session that corrects an over-limit proposal writes its own rows.
    const correctionInvocations: AgentRunResult[] = [];
    const correctionKey = refinerLimitCorrectionSessionKey(input.runId, afterHang, unreachableRetry, factAnswers.length);
    const result = await steps.step("pass", { key: sessionKey, continues: null }, (control) =>
      runner.run({ ...invocation, ...control, prompt, promptVersion: REFINER_PROMPT_VERSION, ...(contextGateway === null ? {} : { mcpServer: contextGateway }) }),
    );
    invocations.push(result);
    // A reminder is pointless once the session hung. The workflow decides what follows.
    const live = (): boolean =>
      !steps.stopRequested &&
      hangOf([...invocations, ...correctionInvocations]) === null &&
      providerUnreachableOf([...invocations, ...correctionInvocations]) === null;
    let read = await agent.sandbox.exec(ref, { file: "cat", args: [proposalPath] });
    const firstSession = cliSessionOf(result);
    if (read.exitCode !== 0 && live() && firstSession !== null) {
      // A session can answer in a message and forget the file. One reminder recovers it.
      invocations.push(
        await resumeStep(
          "reminder",
          firstSession,
          `You wrote no proposal. Write it now, as one JSON document, to ${proposalPath}. Write the file and nothing else.`,
        ),
      );
      read = await agent.sandbox.exec(ref, { file: "cat", args: [proposalPath] });
    }
    // Issue #39, DI-21.66. A proposal whose only fault is too many criteria or questions gets
    // one correction round: the same session when it resumes, one fresh session otherwise. The
    // corrected proposal goes to a new file, so a session that writes nothing leaves the first.
    let currentPath = proposalPath;
    const over = read.exitCode === 0 && live() ? proposalOverLimitOf(read.stdout, criteriaLimit) : null;
    if (over !== null) {
      const correctedPath = `${directory}/${proposalBase}-corrected.json`;
      const correction = renderRefinerLimitCorrectionPrompt({ ...over, proposalPath: correctedPath });
      dependencies.logger.warn("the refiner proposal is over its limits; asking the refiner to correct it", {
        tenant_id: input.tenantId,
        run_id: input.runId,
        step: "propose_refinement",
        criteria: over.criteria?.count ?? null,
        questions: over.questions?.count ?? null,
        criteria_limit: criteriaLimit,
      });
      // The last invocation is the live CLI session. A runner that never learned a CLI session
      // identifier names the session by its process, and that cannot be resumed.
      const last = cliSessionOf(invocations.at(-1)!) ?? firstSession;
      let resumed: AgentRunResult | null = null;
      if (last !== null) {
        resumed = await resumeStep("correction", last, correction);
        invocations.push(resumed);
      }
      let corrected = await agent.sandbox.exec(ref, { file: "cat", args: [correctedPath] });
      // docs/specs/provider-unreachable.md. An outage is not a session that cannot be resumed.
      // It leaves the fallback, so a fresh correction is not started and then thrown away by the
      // outage the workflow retries on.
      const resumeFailed =
        resumed === null ||
        (!resumed.completed && !resumed.cancelled && resumed.outcome !== "hung" && resumed.outcome !== "unreachable");
      if (resumeFailed && corrected.exitCode !== 0 && !steps.stopRequested) {
        await recordRunEvent(dependencies.events, {
          tenantId: input.tenantId,
          subject: { runId: input.runId },
          stage: "REFINING",
          attempt: 1,
          role: "refiner",
          kind: "retry_started",
          message: "The refiner session could not be resumed, so Factoree started one fresh session to correct the proposal.",
          detail: { what: "refiner correction session", reason: "the session could not be resumed" },
          idempotencyKey: `${eventKey}${afterHang ? "after-hang:" : ""}fresh-correction`,
        });
        dependencies.logger.warn("the refiner session cannot be resumed; starting one fresh session to correct the proposal", {
          tenant_id: input.tenantId,
          run_id: input.runId,
          step: "propose_refinement",
          resumed: resumed !== null,
        });
        // The fresh session reads the normal prompt, with the corrected proposal path, and then
        // the same correction message.
        const promptVersion = `${REFINER_PROMPT_VERSION}+${REFINER_LIMIT_CORRECTION_VERSION}`;
        const fresh = await steps.step("fresh-correction", { key: correctionKey, continues: null }, (control) =>
          runner.run({ ...invocation, ...control, prompt: `${promptFor(correctedPath)}\n\n${correction}`, promptVersion }),
        );
        correctionInvocations.push(fresh);
        await agent.executions.record({
          tenantId: input.tenantId,
          runId: input.runId,
          role: "refiner",
          runner: runner.name,
          model: null,
          sessionRef: fresh.session.sessionId,
          promptVersion,
          durationMs: fresh.durationMs,
          finalResult: {
            completed: fresh.completed,
            exitCode: fresh.exitCode,
            cancelled: fresh.cancelled,
            summary: fresh.summary,
          },
          idempotencyKey: correctionKey,
        });
        corrected = await agent.sandbox.exec(ref, { file: "cat", args: [correctedPath] });
      }
      if (corrected.exitCode === 0) {
        read = corrected;
        currentPath = correctedPath;
      }
    }
    // docs/specs/proof-pack-and-visual-evidence.md. A visible criterion in a repository with a
    // preview needs a browser check. One reminder asks for it before the gap reaches a human.
    if (read.exitCode === 0 && input.previewConfigured && live() && firstSession !== null) {
      const first = gateOrNull(read.stdout, input.workItemText, repository, criteriaLimit);
      if (first !== null && first.visualEvidenceGap !== null) {
        const reminder = await resumeStep(
          "visual-reminder",
          firstSession,
          `${first.visualEvidenceGap} The repository has a preview, so give each visible criterion ` +
            'the method "browser" and a target route that starts with "/". Rewrite ' +
            `${currentPath} with the whole proposal. Write the file and nothing else.`,
        );
        invocations.push(reminder);
        read = await agent.sandbox.exec(ref, { file: "cat", args: [currentPath] });
      }
    }
    // DI-21.738. No change can pass a check that the shell cannot parse, so it goes back to the refiner once.
    // `bash -n` reads the text and runs nothing.
    const unparseableOf = async (text: string): Promise<Map<string, string>> => {
      const faults = new Map<string, string>();
      let targets: string[];
      try {
        targets = shellTargetsOf(parseRefinerProposal(text, criteriaLimit));
      } catch {
        return faults;
      }
      for (const target of targets) {
        const parsedBy = await agent.sandbox.exec(ref, { file: "bash", args: ["-n", "-c", target] });
        if (parsedBy.exitCode === 2) faults.set(target, parsedBy.stderr.trim());
      }
      return faults;
    };
    const unparseable = read.exitCode === 0 ? await unparseableOf(read.stdout) : new Map<string, string>();
    if (unparseable.size > 0 && live() && firstSession !== null) {
      dependencies.logger.warn("the shell cannot parse a check of the refiner; asking the refiner to correct it", {
        tenant_id: input.tenantId,
        run_id: input.runId,
        step: "propose_refinement",
        checks: unparseable.size,
      });
      const last = cliSessionOf(invocations.at(-1)!) ?? firstSession;
      invocations.push(
        await resumeStep(
          "command-correction",
          last,
          `bash cannot parse these \`command\` targets, so no change could pass them:\n\n${[...unparseable].map(([target, fault]) => `- ${target}\n  ${fault}`).join("\n")}\n\n` +
            "Correct each target. Prefer a simple command with no nested quotes. " +
            `Rewrite ${currentPath} with the whole proposal. Write the file and nothing else.`,
        ),
      );
      read = await agent.sandbox.exec(ref, { file: "cat", args: [currentPath] });
    }
    // docs/specs/openspec.md. Spec deltas that break the writing limits, or that do not match the
    // base spec, go back to the refiner once. What still breaks a rule after that does not freeze.
    if (read.exitCode === 0 && openSpecWrites.length > 0 && live() && firstSession !== null) {
      const faults = specFaultsOf(read.stdout);
      if (faults.length > 0) {
        const last = cliSessionOf(invocations.at(-1)!) ?? firstSession;
        invocations.push(
          await resumeStep("spec-correction", last, renderRefinerSpecCorrectionPrompt({ faults: faults.slice(0, 40), proposalPath: currentPath })),
        );
        read = await agent.sandbox.exec(ref, { file: "cat", args: [currentPath] });
      }
    }
    const hang = hangOf([...invocations, ...correctionInvocations]);
    const providerUnreachable = providerUnreachableOf([...invocations, ...correctionInvocations]);

    await agent.executions.record({
      tenantId: input.tenantId,
      runId: input.runId,
      role: "refiner",
      runner: runner.name,
      model: null,
      sessionRef: result.session.sessionId,
      promptVersion: REFINER_PROMPT_VERSION,
      durationMs: result.durationMs,
      finalResult: {
        completed: result.completed,
        exitCode: result.exitCode,
        cancelled: result.cancelled,
        summary: result.summary,
      },
      idempotencyKey: sessionKey,
    });
    // The refiner runs before the first Implementer attempt, so its row carries attempt 1.
    await recordAgentSession(
      { sessions: agent.sessions, logger: dependencies.logger, stages: agent.stages, events: dependencies.events },
      {
        tenantId: input.tenantId,
        productId: input.productId,
        runId: input.runId,
        role: "refiner",
        attempt: 1,
        runner: runner.name,
        idempotencyKey: sessionKey,
        sandboxId: input.spriteId,
        egress: { sandbox: agent.sandbox, ref, allowList: input.egress?.allowed ?? null },
      },
      invocations,
    );
    if (correctionInvocations.length > 0) {
      await recordAgentSession(
        { sessions: agent.sessions, logger: dependencies.logger, stages: agent.stages, events: dependencies.events },
        {
          tenantId: input.tenantId,
          productId: input.productId,
          runId: input.runId,
          role: "refiner",
          attempt: 1,
          runner: runner.name,
          idempotencyKey: correctionKey,
          sandboxId: input.spriteId,
          egress: { sandbox: agent.sandbox, ref, allowList: input.egress?.allowed ?? null },
        },
        correctionInvocations,
      );
    }

    const after = await treeOf();
    const empty = { accepted: [], decisions: [], visualEvidenceGap: null, hang: null };
    if (after !== before) {
      return {
        status: "worktree_changed",
        ...empty,
        reason: `The refiner changed the primary worktree. Tree before: ${before}. Tree after: ${after}.`,
      };
    }
    // docs/specs/agent-session-usage-and-hangs.md. A hung session proves nothing, even when a
    // partial proposal exists. The workflow starts one fresh session.
    if (hang !== null) {
      return { status: "unavailable", ...empty, hang, reason: "The refiner session wrote no output for the silence limit." };
    }
    // docs/specs/provider-unreachable.md. The session could not reach the model provider, so it
    // wrote no proposal. The workflow retries it.
    if (providerUnreachable !== null) {
      return { status: "unavailable", ...empty, providerUnreachable, reason: "The refiner session could not reach the model provider." };
    }
    if (read.exitCode !== 0) {
      // DI-21.743. The reason reaches Linear, so it names the fault of a session that did not finish.
      const note = unfinishedNote(agent.redactor, invocations.at(-1)!);
      return { status: "unavailable", ...empty, reason: `The refiner wrote no proposal.${note === "" ? "" : `${note.replace(/\.$/, "")}.`}` };
    }
    let gated;
    let parsed;
    try {
      parsed = parseRefinerProposal(read.stdout, criteriaLimit);
      gated = gateRefinerProposal(parsed, input.workItemText, repository, new Set((await unparseableOf(read.stdout)).keys()));
    } catch (error) {
      // Issue #39. Still over a cap after the correction round: the human splits the Work Item
      // or raises the limit, so the message names that and not the schema.
      const problem =
        error instanceof RefinerProposalError && error.overLimit !== null ? overLimitMessage(error.overLimit) : agent.redactor.redactText(String(error));
      await recordRunEvent(dependencies.events, {
        tenantId: input.tenantId,
        subject: { runId: input.runId },
        stage: "REFINING",
        attempt: 1,
        role: "refiner",
        kind: "proposal_rejected",
        message: `Factoree could not use the refiner proposal: ${problem}`,
        detail: { problem },
        idempotencyKey: `${eventKey}${afterHang ? "after-hang:" : ""}proposal-rejected`,
      });
      if (error instanceof RefinerProposalError && error.overLimit !== null) {
        return { status: "unavailable", ...empty, reason: problem, message: problem };
      }
      return { status: "unavailable", ...empty, reason: problem };
    }
    // docs/specs/missing-facts.md. Without the flag Factoree takes each proposal, as it did before.
    const { facts, questions } = input.asksMissingFacts === true ? splitMissingFacts(gated.questions, given.workItemText) : { facts: [], questions: gated.questions };
    gated = { ...gated, questions };
    const outside = gateOutsideFailures(parsed.outsideFailures, input.failedChecks ?? []);
    // docs/specs/error-watch.md. The check that Factoree itself reproduced the error with is the acceptance check.
    const productionError = (await dependencies.productionErrors?.ofRun(input.runId)) ?? null;
    if (productionError !== null) {
      gated = { ...gated, accepted: withReproductionCriterion(gated.accepted, parsed.criteria.map((criterion) => criterion.quote), productionError) };
    }
    // docs/specs/qa-sweep.md. So is the check that showed the defect of a QA sweep.
    const qaFinding = (await dependencies.qaFindings?.ofRun(input.runId)) ?? null;
    if (qaFinding !== null) {
      gated = { ...gated, accepted: withFindingCriterion(gated.accepted, parsed.criteria.map((criterion) => criterion.quote), qaFinding) };
    }
    // DI-21.48. A host the allow list already holds is a misread fault, not a missing host.
    const hosts = gateMissingHosts(gated.missingHosts, input.egress?.allowed ?? []);
    if (hosts.dropped.length > 0) {
      dependencies.logger.warn("the refiner named hosts the allow list already holds, and Factoree dropped them", {
        tenant_id: input.tenantId,
        run_id: input.runId,
        step: "propose_refinement",
        hosts: hosts.dropped.map((entry) => entry.host).join(", "),
      });
    }
    // docs/specs/change-sets.md, DI-21.139. Each citation is read from the clone it names before the
    // gate decides, so the gate itself stays a pure function of the proposal and the lines.
    let targetGate: GatedTargets | null = null;
    if (input.targetsOpen === true) {
      const primaryName = input.primaryRepository ?? null;
      const targetRoots = setTargets ?? (primaryName === null ? [] : [{ repository: primaryName, path: input.primaryPath }]);
      const roots = new Map<string, { repository: string; path: string }>();
      for (const root of [...targetRoots, ...(input.siblings ?? [])]) roots.set(root.repository.toLowerCase(), root);
      const citations = new Map<string, string | null>();
      const wanted = [
        ...parsed.targets.map((target) => ({ repository: target.repository, file: target.file, line: target.line })),
        ...parsed.edges.map((edge) => ({ repository: edge.consumer, file: edge.file, line: edge.line })),
      ];
      for (const citation of wanted) {
        const root = roots.get(citation.repository.trim().toLowerCase());
        const key = citationKey(citation.repository.trim(), citation.file, citation.line);
        if (root === undefined || citations.has(key)) continue;
        const text = await readCitation(agent.sandbox, ref, root.path, citation.file, citation.line);
        citations.set(key, text === null ? null : agent.redactor.redactText(text));
      }
      targetGate = gateTargetProposals(parsed, {
        targets: targetRoots.map((root) => root.repository),
        siblings: (input.siblings ?? []).map((sibling) => ({ repository: sibling.repository, commitSha: sibling.commitSha })),
        cited: (name, file, line) => citations.get(citationKey(name, file, line)) ?? null,
      });
    }
    // docs/specs/refiner-context-search.md. Only a ref the gateway read in this run freezes.
    let selectedContext: SelectedContext[] = [];
    if (parsed.context.length > 0) {
      const reads = dependencies.contextGateway === undefined ? [] : await dependencies.contextGateway.store.reads(input.runId);
      const gate = gateContextSelection(parsed.context, reads);
      selectedContext = gate.selected.map((entry) => ({ ...entry, reason: agent.redactor.redactText(entry.reason).slice(0, 500) }));
      if (gate.dropped.length > 0) {
        await recordRunEvent(dependencies.events, {
          tenantId: input.tenantId,
          subject: { runId: input.runId },
          stage: "REFINING",
          attempt: 1,
          role: "refiner",
          kind: "context_selection_dropped",
          message: `Factoree dropped ${gate.dropped.length} document(s) of the refiner's context list, because the context gateway recorded no read of them.`,
          detail: { refs: gate.dropped.map((entry) => ({ ref: entry.ref.slice(0, 500), reason: entry.reason })) },
          idempotencyKey: `${eventKey}${afterHang ? "after-hang:" : ""}${unreachableRetry > 0 ? `unreachable-${unreachableRetry}:` : ""}context-dropped`,
        });
      }
    }
    // docs/specs/openspec.md. The spec deltas freeze only for frozen criteria, within the limits.
    const specGate =
      openSpecWrites.length === 0
        ? null
        : gateOpenSpec(parsed.specChanges, openSpecWrites, new Set(gated.accepted.map((criterion) => criterion.id)), openSpecMeta);
    // docs/specs/commit-format.md. The change type freezes with the contract, so every publication of the run reads it.
    const commitType = input.commitType === undefined ? null : gateCommitType(parsed.commitType, input.commitType.labels, input.workItemText);
    if (commitType !== null) await dependencies.commitTypes?.record(input.tenantId, input.runId, commitType.type);
    dependencies.logger.info("refinement proposed", {
      tenant_id: input.tenantId,
      run_id: input.runId,
      step: "propose_refinement",
      accepted: gated.accepted.length,
      implied: gated.implied.length,
      not_built: gated.notBuilt.length,
      for_your_eye: gated.forYourEye.length,
      targets_added: targetGate?.added.length ?? 0,
      edges: targetGate?.edges.length ?? 0,
      conflicts: parsed.conflicts.length,
    });
    return {
      status: "proposed",
      accepted: gated.accepted,
      decisions: [
        ...refinementDecisions(gated),
        ...(targetGate?.refused ?? []),
        ...(commitType === null ? [] : [commitType.decision]),
        ...(specGate === null ? [] : specFaultDecisions(specGate.faults).map((decision) => ({ ...decision, reason: agent.redactor.redactText(decision.reason) }))),
      ],
      visualEvidenceGap: gated.visualEvidenceGap,
      forYourEye: gated.forYourEye,
      ...(gated.unchecked.length === 0 ? {} : { unchecked: gated.unchecked }),
      reason: "",
      hang: null,
      missingHosts: hosts.missing,
      ...(outside.length === 0 ? {} : { outsideFailures: outside.map((failure) => ({ ...failure, quote: agent.redactor.redactText(failure.quote) })) }),
      ...(facts.length === 0
        ? {}
        : { missingFacts: facts.map((fact) => ({ question: agent.redactor.redactText(fact.question), quote: agent.redactor.redactText(fact.quote) })) }),
      ...(targetGate === null ? {} : { addedTargets: targetGate.added, edges: targetGate.edges }),
      ...(parsed.conflicts.length === 0 ? {} : { conflicts: parsed.conflicts }),
      ...(selectedContext.length === 0 ? {} : { selectedContext }),
      ...(commitType === null ? {} : { commitType: commitType.type }),
      ...(specGate === null ? {} : { openSpec: specGate.changes }),
      ...((input.humanDecisions ?? []).length === 0
        ? {}
        : {
            decisionAnswers: gateDecisionAnswers(
              parsed.decisionAnswers.map((answer) => ({ ...answer, answer: agent.redactor.redactText(answer.answer) })),
              (input.humanDecisions ?? []).map((decision) => decision.key),
            ),
            // DI-21.454. Only the keys of the input count: a criterion that names another key names none.
            decisionCriteria: gated.decisionCriteria.flatMap((criterion) => {
              const known = new Set((input.humanDecisions ?? []).map((decision) => decision.key));
              const decisions = criterion.decisions.filter((key) => known.has(key));
              return decisions.length === 0 ? [] : [{ ...criterion, statement: agent.redactor.redactText(criterion.statement), decisions }];
            }),
          }),
    };
  };
