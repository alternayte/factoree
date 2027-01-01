import { ApplicationFailure } from "@temporalio/activity";
import { testPathsIn } from "~/domain/validation/original-tests.js";
import { readTestFileChanges } from "~/domain/validation/read-test-file-changes.js";
import { captureWithOpenSpec, openSpecChangeOf, validateOpenSpecInCheckSprite, type OpenSpecCaptureContext } from "./openspec-capture.js";
import type { OpenSpecChange } from "~/domain/openspec/spec-change.js";
import { mergeRepositoryNames, productInstallationRepositories } from "~/activities/repository-credential.js";
import { isBenchmarkRunId } from "~/domain/benchmark/benchmark.js";
import { reachesGitHub, type TrialSandboxes } from "~/domain/benchmark/trial-sandbox.js";
import type { Logger } from "~/telemetry/logger.js";
import type { RunRepository } from "~/domain/runs/run-repository.js";
import type { SandboxManager } from "~/domain/runs/sandbox-manager.js";
import type { SpriteReaper } from "~/domain/runs/sprite-reaper.js";
import { SandboxCreateError, type Sandbox, type SandboxRef } from "~/domain/runs/sandbox.js";
import { SandboxProviderDownError } from "~/domain/runs/sandbox-slot-error.js";
import { PROVIDER_DOWN_MS } from "~/domain/settings/sandbox-providers.js";
import type { BeforeBootstrap, MergeConflict, PreparedSandbox, SiblingCheckout, SiblingReader } from "~/domain/runs/sandbox-manager.js";
import type { EvidenceStore } from "~/domain/evidence/evidence.js";
import type { AgentRunProductRepositoryInput } from "~/domain/runs/product-repository.js";
import { buildSiblingCloner } from "~/domain/runs/sibling-clone.js";
import { buildRepositoryUrl } from "~/domain/products/repository-url.js";
import type { VerifiedPatch } from "~/domain/publishing/patch.js";
import { applyPatch, capturePatch, EmptyPatchError, PatchError, scanCapturedPatch, setPatchSha256 } from "~/domain/publishing/patch.js";
import { loadKnownSecrets } from "~/domain/security/known-secrets.js";
import type { SecretHit } from "~/domain/security/secret-scan.js";
import { recordRunEvent, type RunEventRecorder } from "~/domain/diagnostics/run-event.js";
import { personFilesOf, removedPersonFileFinding, removedPersonFiles } from "~/domain/publishing/person-files.js";
import { PERSON_FILE_REMOVED_TYPE } from "~/domain/publishing/person-files-failure.js";
import { recordSecretHits, secretInPatchFailure } from "./secret-hits.js";
import { checkDefiningFilesOf } from "~/domain/runs/check-defining-files.js";
import { baseSpriteFiles } from "~/domain/validation/base-run.js";
import type {
  PreviewConfig,
  ProjectDefaults,
  ProjectRuntimeConfig,
  VerificationCommand,
} from "~/domain/runs/project-runtime-config.js";
import { refuseUnreachableSubmoduleCommits, type RepositorySpec } from "~/domain/runs/checkout.js";
import { repositorySlugOfUrl } from "~/domain/products/repository-url.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import { loadRunnerEnvironment } from "~/domain/products/runner-credentials.js";
import type { RegistryMappingSource } from "~/domain/products/registry-mappings.js";
import type { PatchDependencies } from "~/domain/publishing/patch.js";
import type { GitHubTokenProvider } from "~/domain/products/github-token-provider.js";
import { asRunConfigurationErrorIfDeterministic } from "~/domain/runs/github-app-auth-fault.js";
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";
import type { Redactor } from "~/telemetry/redaction.js";
import { registerProjectSecrets } from "~/domain/products/redaction-loader.js";
import { metrics } from "~/telemetry/metrics.js";
import type { AgentRunnerRegistry } from "~/domain/runs/agent-runner.js";
import { assertKnownRunners } from "~/domain/runs/agent-runner.js";
import type { ProductRegistry } from "~/domain/products/product-registry.js";
import type { RepositoryRegistry } from "~/domain/products/repository-registry.js";
import { CLAUDE_CREDENTIAL_NAMES, claudeApiHostOf, hasClaudeCredential, resolveRole } from "~/domain/products/agent-settings.js";
import type { RunRunners } from "~/domain/runs/project-runtime-config.js";
import { timeStage, type RunStageStore } from "~/domain/runs/run-stage.js";
import type { RunSkillStore } from "~/domain/runs/run-skill.js";
import type { SkillRegistrySettings, SkillResolution } from "~/domain/runs/skill-registry.js";
import {
  asRunFault,
  frozenSkillsOf,
  redeliverFrozenSkills,
  registryOf,
  type FrozenSkills,
  type SkillRegistryFactory,
} from "./skill-registry.activities.js";
import type { ContextContractStore } from "~/domain/context/context-contract-store.js";
import type { SetCheckFacts } from "~/domain/runs/set-check.js";
import type { ContextDeliverySourceProvider } from "~/domain/context/context-source-provider.js";
import {
  CONTEXT_DELIVERY_DIRECTORY,
  deliverableItems,
  deliverContext,
  deliverImages,
  inContractOrder,
  type ContextDelivery,
  type DeliveredContextEntry,
} from "~/domain/context/context-delivery.js";
import type { SelectedContextItem } from "~/domain/context/conflicts.js";
import type { ContextSource } from "~/domain/context/context-source.js";
import {
  readLinkTarget,
  WORK_ITEM_COMMENTS_REF,
  WORK_ITEM_MAX_IMAGE_BYTES,
  type WorkItemContentPort,
  type WorkItemImage,
  type WorkItemLink,
} from "~/domain/context/work-item-content.js";
import { linkReadersFor } from "./work-item.activities.js";
import { createHash } from "node:crypto";
import { isPrProofRunId } from "~/domain/pr-proof/pr-proof.js";
import { restoreFolder } from "~/domain/publishing/worktree-files.js";

/**
 * docs/specs/sandbox-provider-spillover.md. What the work sprite needs when its create fails at
 * the provider: the provider is marked down, and the run gives back its held slots there.
 */
export interface ProviderFailover {
  markDown(providerId: string, until: Date, reason: string): Promise<void>;
  releaseHolds(runId: string): Promise<void>;
}

/** The folder whose files say how Factoree prepares and checks a repository. */
const FACTOREE_FOLDER = ".factoree";

export interface SandboxActivityDependencies {
  sandboxManager: SandboxManager;
  /**
   * docs/specs/refiner-context-search.md. The host of the Factoree public URL, which serves the
   * context gateway. Absent, no work sprite reaches it.
   */
  contextGatewayHost?: string;
  /**
   * docs/specs/registry-mapping.md. The registry mappings of each product: the Go variables of every
   * exec, and the reverse rewrite around each patch capture. Absent means no product has any.
   */
  registryMappings?: RegistryMappingSource | undefined;
  /** docs/specs/sandbox-provider-spillover.md. Absent in a test with one bare sandbox. */
  failover?: ProviderFailover | undefined;
  sandbox: Sandbox;
  runs: RunRepository;
  reaper: SpriteReaper;
  secrets: SecretStore;
  redactor: Redactor;
  runners: AgentRunnerRegistry;
  logger: Logger;
  /** Mints the read-only clone credential of the target repository, scoped to `contents: read`. */
  tokens: GitHubTokenProvider;
  /** docs/specs/run-speed.md. The stage rows of each run. */
  stages?: RunStageStore | undefined;
  /** docs/specs/skill-registry.md. The skills of each run, and the adapter of each registry kind. */
  skills?: RunSkillStore | undefined;
  registries?: SkillRegistryFactory | undefined;
  /**
   * docs/specs/claude-code-runner.md. The Product selects the runner of each role. Without it
   * every role runs on opencode, which is what a test of another concern does.
   */
  products?: Pick<ProductRegistry, "findById"> | undefined;
  /** The accepted repositories of each product, so a checkout token also reads same-product submodules. */
  repositories?: Pick<RepositoryRegistry, "listByProduct"> | undefined;
  /**
   * docs/specs/external-context-delivery.md. The frozen contract and the configured sources the
   * work sprite delivery reads. Without them the work sprite gets no context files.
   */
  contextContracts?: Pick<ContextContractStore, "findByRun"> | undefined;
  contextDelivery?: ContextDeliverySourceProvider | undefined;
  /**
   * docs/specs/work-item-images-and-links.md. Reads an image and a followed link again for the
   * delivery. Without it an image or a Linear or GitHub link is skipped with the reason.
   */
  workItemContent?: WorkItemContentPort | undefined;
  /**
   * docs/specs/change-sets.md, DI-21.138. Where each sibling clone records its `sibling_read`
   * evidence. Without it the work sprite clones no sibling.
   */
  evidence?: EvidenceStore | undefined;
  /** docs/specs/secret-in-patch.md. Where a secret found in a captured patch is recorded. */
  events?: RunEventRecorder | undefined;
  /** docs/specs/benchmark.md. What a trial changes about its sandboxes. Absent, no run is a trial. */
  trials?: TrialSandboxes | undefined;
  /** docs/specs/pr-proof.md. Says that a run took the sandbox of a PR proof. Absent, no run is a proof. */
  proofs?: { isTaken(runId: string): Promise<boolean> } | undefined;
  /** The host of the install's GitHub, which an agent of a trial does not reach. */
  githubHost?: (() => Promise<string>) | undefined;
}

export interface PrepareSandboxActivityInput {
  runId: string;
  tenantId: string;
  productId: string;
  primary: RepositorySpec;
  /**
   * docs/specs/change-sets.md. Every target of a change set, in set order, at its base SHA, with the
   * installation that grants it. `primary` is the first of them. Absent for a run with one target.
   */
  targets?: TargetInput[];
  references: RepositorySpec[];
  /**
   * docs/specs/change-sets.md, DI-21.138. The other present repositories of the product, which the
   * refiner reads through `clone_sibling`. Only the work sprite of a run that can add a target gets
   * them. Absent for every other sandbox.
   */
  siblings?: { repositoryBaseUrl: string; repositories: AgentRunProductRepositoryInput[] };
  defaults: ProjectDefaults;
  environment: Record<string, string>;
  /** SDD section 16. The organization skills repository of the Project, or null. */
  organizationSkills: RepositorySpec | null;
  /** The GitHub App installation that grants the primary repository. Empty when it holds none. */
  githubInstallationId: string;
  /**
   * docs/specs/skill-registry.md. The skill registry of the Product, or null. Absent in a history
   * recorded before the registry existed.
   */
  skillRegistry?: SkillRegistrySettings | null;
  /**
   * docs/specs/external-context-delivery.md. The refs the delivery fetches, in contract order.
   * Absent in an older history, and then the stored order applies.
   */
  contextRefs?: string[];
  /**
   * docs/specs/work-item-images-and-links.md. The frozen images of the work item. The work sprite
   * and every check sprite receive them. Absent in an older history and for a run with none.
   */
  workItemImages?: WorkItemImage[];
  /** The text of the frozen comments item, which the work sprite receives as a context file. */
  workItemComments?: string | null;
  /** The followed links of the work item, which the work sprite delivery reads again. */
  workItemLinks?: WorkItemLink[];
  /**
   * docs/specs/refiner-context-search.md. True when the refiner gets the context gateway: the work
   * sprite then reaches the host of the Factoree public URL. Absent in an older history.
   */
  contextSearch?: boolean;
  /**
   * docs/specs/pr-review-merge-and-deploy.md, D2. The pull request head of a PR follow-up run. Only
   * its work sprite takes it: the diff from the base to this head lands in the worktree. Absent for
   * every other run.
   */
  pullRequestHead?: string;
  /** DI-21.724. True when the patch may not remove a file that a person added to the pull request. */
  keepPersonFiles?: boolean;
  /**
   * docs/specs/pr-review-merge-and-deploy.md, slice 4, DI-21.119. True for the work sprite of a PR
   * follow-up run that finishes a bring-current update: the base is the new base, and the sprite
   * merges the pull request head into it, conflict markers and all. Absent for every other sandbox.
   */
  pullRequestMerge?: boolean;
}

/** docs/specs/change-sets.md. One target of a change set, at its base SHA. */
export interface TargetInput extends RepositorySpec {
  /** The `owner/repo` name. */
  repository: string;
  githubInstallationId: string;
  /**
   * docs/specs/change-sets.md, slice 9, DI-21.159. The pull request head of this target in the work
   * sprite of a set PR follow-up run, or of a sibling in the check sprite of a set bring-current run.
   */
  pullRequestHead?: string;
  /** DI-21.119 per target. The work sprite merges the head into a new base. */
  pullRequestMerge?: boolean;
}

/** DI-21.159. A check sprite takes the captured patch of each target, never a pull request head. */
const withoutPullRequestHead = (target: TargetInput): TargetInput => {
  const stripped = { ...target };
  delete stripped.pullRequestHead;
  delete stripped.pullRequestMerge;
  return stripped;
};

/** docs/specs/change-sets.md. Where one target is checked out in a sandbox, and at which base. */
export interface SandboxTarget {
  repository: string;
  path: string;
  baseSha: string;
}

/** docs/specs/change-sets.md. The captured patch of one target in a check sprite. */
export interface CheckedTarget extends SandboxTarget {
  patchSha256: string;
  /** The tree of the base SHA plus the patch, before any project code ran in the check sprite. */
  treeSha: string;
  /** Relative to the target checkout. */
  changedFiles: string[];
}

/** docs/specs/change-sets.md. The targets of a sandbox, or null for a sandbox of one target. */
export const setTargetsOf = (prepared: { targets?: SandboxTarget[] }): SandboxTarget[] | null =>
  prepared.targets !== undefined && prepared.targets.length > 1 ? prepared.targets : null;

/** DI-21.726. The files that people added to the pull request of one repository. */
export interface PersonFiles {
  repository: string;
  files: string[];
}

export interface PrepareSandboxActivityOutput {
  spriteId: string;
  adapter: string;
  workspacePath: string;
  /** The primary checkout. In a change set, the target of the work sprite's self-check (DI-21.132, DI-21.147). */
  primaryPath: string;
  baseSha: string;
  /**
   * docs/specs/change-sets.md. Every target, in set order. One entry for a run with one target.
   * Absent in a history recorded before change sets.
   */
  targets?: SandboxTarget[];
  /** DI-21.138. The read-only sibling clones of the work sprite. Absent when it holds none. */
  siblings?: SiblingCheckout[];
  /**
   * docs/specs/change-sets.md, DI-21.146. The set check facts of a check sprite of a change set:
   * each target, the wired pairs and the pairs that run alone. Absent for every other sandbox.
   */
  setCheck?: SetCheckFacts;
  referencePaths: string[];
  /** SDD section 55 requires the recorded commit SHA of every repository. */
  referenceBaseShas: string[];
  baselineCheckpointId: string | null;
  runtime: ProjectRuntimeConfig;
  verifyCommands: VerificationCommand[];
  /** SDD sections 15 and 37. The preview the User Validator starts. */
  preview: PreviewConfig | null;
  repositoryInstructions: string;
  /** SDD sections 16 and 34. The applicable skills, as prompt lines. */
  skills: string[];
  /**
   * SDD section 55. The commit the organization skills checkout resolved to. It is absent when
   * the Project configures no organization skills repository.
   */
  organizationSkillsSha?: string;
  /**
   * docs/specs/proof-pack-and-visual-evidence.md. True when the work sprite holds agent-browser.
   * Absent in a history recorded before the self-check existed.
   */
  selfCheckReady?: boolean;
  /** DI-21.726. The work sprite of a PR follow-up run: the files that people added, for each repository with one. */
  personFiles?: PersonFiles[];
  /**
   * docs/specs/external-context-delivery.md. One prompt line per context file of the work sprite.
   * A check sprite gets none. Absent in a history recorded before the delivery existed.
   */
  contextFiles?: string[];
  /**
   * docs/specs/work-item-images-and-links.md. One prompt line per image file of this sandbox, the
   * work sprite or a check sprite. Absent in a history recorded before the images existed.
   */
  imageFiles?: string[];
  /**
   * docs/specs/egress-honesty-and-issue-status.md, DI-21.46. The effective allow list of the agent
   * phase of this sandbox. Absent in a history recorded before it existed.
   */
  allowedHosts?: string[];
  /**
   * DI-21.301. Each target of the work sprite that starts on a conflicted merge of its pull request
   * head into a new base. Absent when none does, and in a history recorded before it existed.
   */
  mergeConflicts?: MergeConflict[];
}

/** The work sprite of the Run, where the Implementer wrote the change. */
export interface WorkSandbox {
  spriteId: string;
  adapter: string;
  workspacePath: string;
  primaryPath: string;
  baseSha: string;
  /** docs/specs/change-sets.md. Every target of a change set. Absent for a run with one target. */
  targets?: SandboxTarget[];
}

/** docs/specs/check-isolation.md. The preparation input of the Run, and the work sprite to read. */
export interface PrepareCheckSandboxActivityInput extends PrepareSandboxActivityInput {
  work: WorkSandbox;
  /** The check sprite of the previous attempt, destroyed before the new one starts. */
  previous: { spriteId: string; adapter: string; workspacePath: string } | null;
  attempt: number;
  /**
   * docs/specs/run-speed.md. The patch the first check sprite of this attempt holds. The reviewer's
   * check sprite must capture the same patch. Absent for the first check sprite.
   */
  expectedPatchSha256?: string;
  /** DI-21.724. The files of people that the patch may not remove. Absent when a person can ask for it. */
  personFiles?: PersonFiles[];
  /**
   * docs/specs/openspec.md. The frozen OpenSpec changes of the run. The capture renders and archives
   * each one into its target. Absent when the run writes none.
   */
  openSpec?: OpenSpecChange[];
}

export interface PrepareCheckSandboxActivityOutput extends PrepareSandboxActivityOutput {
  /** The SHA-256 of the captured patch. Publication must reproduce it. */
  patchSha256: string;
  /** The tree of base SHA plus the patch, before any project code ran in the check sprite. */
  treeSha: string;
  changedFiles: string[];
  /** The changed files that define a check. docs/specs/check-isolation.md. */
  checkDefiningFiles: string[];
  /**
   * docs/specs/change-sets.md. The patch of each target of a change set. `patchSha256` is then the
   * set patch hash (DI-21.133), and `changedFiles` names each file as `<owner/repo>/<path>`. Absent
   * for a run with one target.
   */
  checkedTargets?: CheckedTarget[];
  /**
   * docs/specs/check-file-policy.md. The test files of the base that the merge of a bring-current run
   * edits or deletes, as `<owner/repo>/<path>` in a change set. A run with a reviewer reads them from
   * the review. Absent in an older history.
   */
  testFiles?: string[];
}

const MILLISECONDS_PER_HOUR = 3_600_000;

/**
 * Deletes one sandbox and reports a failure at error level. A silent failure hides a leak, and
 * an operator must be able to see the sandbox that stayed behind.
 */
const release = async (
  dependencies: SandboxActivityDependencies,
  spriteId: string,
  adapter: string,
  destroy: () => Promise<void>,
): Promise<boolean> => {
  try {
    await destroy();
    return true;
  } catch (error) {
    dependencies.logger.error("the sandbox was not deleted and is now unreferenced", {
      sprite_id: spriteId,
      adapter,
      error: String(error),
      step: "prepare",
    });
    return false;
  }
};

/**
 * The body of `prepareSandbox`. It sits outside the activity, so the activity itself holds only
 * the redaction boundary of SDD section 60 and one path for every error the preparation raises.
 */
/**
 * docs/specs/registry-mapping.md. The patch dependencies of one product: a capture maps each target
 * prefix back to its source first, so the verified patch names only the private sources.
 */
const patchDependenciesOf = async (
  dependencies: SandboxActivityDependencies,
  input: { tenantId: string; productId: string; runId: string },
): Promise<PatchDependencies> => ({
  sandbox: dependencies.sandbox,
  redactor: dependencies.redactor,
  registryMappings: (await dependencies.registryMappings?.forRun(input.tenantId, input.productId, input.runId)) ?? [],
});

const build = async (
  dependencies: SandboxActivityDependencies,
  input: PrepareSandboxActivityInput,
  beforeBootstrap?: BeforeBootstrap,
  /**
   * A work sprite hosts the refiner and the implementer, and a check sprite the validator and the
   * reviewer. Absent, a sandbox with a patch hook is a check sprite.
   */
  kind: "work" | "check" = beforeBootstrap === undefined ? "work" : "check",
  /**
   * docs/specs/provider-unreachable.md, section 4. The skill resolution the run froze with an earlier
   * work sandbox. A work sandbox that replaces it takes exactly these skills.
   */
  frozenSkills: FrozenSkills | null = null,
): Promise<PreparedSandbox> => {
  // docs/specs/benchmark.md. A trial that lost its sandboxes to a run builds no other one: it starts again.
  const trial = isBenchmarkRunId(input.runId) ? await dependencies.trials?.trialOfRun(input.runId) : null;
  if (isBenchmarkRunId(input.runId) && (dependencies.trials === undefined || trial === null || trial === undefined || (await dependencies.trials.isTaken(input.runId)))) {
    throw new RunConfigurationError("A run took the sandboxes of this trial.");
  }
  // docs/specs/pr-proof.md. The same holds for a PR proof.
  if (isPrProofRunId(input.runId) && (dependencies.proofs === undefined || (await dependencies.proofs.isTaken(input.runId)))) {
    throw new RunConfigurationError("A run took the sandboxes of this PR proof.");
  }
  // SDD section 30. A model provider credential of the coding agent reaches the sandbox from the
  // Project secret store, never from a workflow argument, so no Temporal history holds its value.
  // The workflow passes an empty environment, and this activity fills it.
  // docs/specs/registry-mapping.md, DI-21.387. The mappings the run froze at its first read.
  const registryMappings = (await dependencies.registryMappings?.forRun(input.tenantId, input.productId, input.runId)) ?? [];
  const runnerEnvironment = await loadRunnerEnvironment(
    dependencies.secrets,
    input.tenantId,
    input.productId,
    registryMappings,
  );

  // docs/specs/claude-code-runner.md. The Product selects the runner of each role. A claude role
  // needs an Anthropic credential, and the run fails here, before any sandbox exists, without one.
  // Only the sandbox that hosts a claude session gets the model host: the work sprite hosts the
  // refiner and the implementer, and a check sprite the validator and the reviewer.
  const product = dependencies.products === undefined ? null : await dependencies.products.findById(input.tenantId, input.productId);
  const runners: RunRunners = {
    // A trial has no refiner, and its configuration names its implementer.
    refiner: trial?.configuration.runner ?? (product === null ? "opencode" : resolveRole(product, "refiner").runner),
    implementer: trial?.configuration.runner ?? (product === null ? "opencode" : resolveRole(product, "implementer").runner),
    validator: product === null ? "opencode" : resolveRole(product, "validator").runner,
    reviewer: product === null ? "opencode" : resolveRole(product, "reviewer").runner,
  };
  const claudeRoles = (Object.keys(runners) as (keyof RunRunners)[]).filter((role) => runners[role] === "claude");
  if (claudeRoles.length > 0 && !hasClaudeCredential(runnerEnvironment)) {
    throw new RunConfigurationError(
      `The Product runs the ${claudeRoles.join(", ")} on Claude Code, and it holds no Anthropic credential. ` +
        `Add ${CLAUDE_CREDENTIAL_NAMES.join(" or ")} as a runner credential on the product page.`,
    );
  }
  const sandboxRoles: (keyof RunRunners)[] = kind === "work" ? ["refiner", "implementer"] : ["validator", "reviewer"];
  const claudeHost = claudeApiHostOf(runnerEnvironment);
  const agentHosts = [
    ...(sandboxRoles.some((role) => runners[role] === "claude") && claudeHost !== null ? [claudeHost] : []),
    // docs/specs/refiner-context-search.md. The refiner in the work sprite calls the context gateway.
    ...(kind === "work" && input.contextSearch === true && dependencies.contextGatewayHost !== undefined ? [dependencies.contextGatewayHost] : []),
  ];

  // SDD section 30. A private repository needs a read-only credential for the checkout. It never
  // reaches an agent session: `checkout` gives it to the git clone command alone. The provider
  // mints it fresh for this one preparation, scoped to `contents: read`, so the credential this
  // sandbox receives can never push. An empty installation id means the repository carries no
  // GitHub App installation. Factoree then mints no credential.
  // docs/specs/change-sets.md. A target of a change set can belong to another installation. Each
  // installation mints one credential that reads its own targets, and the installation of the
  // primary also reads the references and the organization skills.
  const setTargets = input.targets !== undefined && input.targets.length > 1 ? input.targets : null;
  const mint = async (githubInstallationId: string, urls: string[]): Promise<string | null> => {
    if (githubInstallationId === "") return null;
    try {
      const own = await productInstallationRepositories(dependencies.repositories, input.tenantId, input.productId, githubInstallationId);
      // The clone credential reads the repositories this sandbox checks out and the product's own
      // accepted repositories in this installation, and no other repository of the installation.
      const token = await dependencies.tokens.tokenForInstallation(
        githubInstallationId,
        { contents: "read" },
        mergeRepositoryNames(urls, own),
      );
      dependencies.redactor.addSecret(token);
      return token;
    } catch (error) {
      // A rejected mint of the clone credential is a configuration fault, not an
      // infrastructure fault, so it must map to the same `RunConfigurationError` the publish
      // activity produces. `~/domain/runs/github-app-auth-fault.js` holds the single conversion
      // every mint site applies.
      throw asRunConfigurationErrorIfDeterministic(dependencies.redactor, error);
    }
  };
  const sharedUrls = [
    ...input.references.map((reference) => reference.url),
    ...(input.organizationSkills === null ? [] : [input.organizationSkills.url]),
  ];
  const repositoryCredential = await mint(input.githubInstallationId, [
    ...(setTargets === null
      ? [input.primary.url]
      : setTargets.filter((target) => target.githubInstallationId === input.githubInstallationId).map((target) => target.url)),
    ...sharedUrls,
  ]);
  const targetCredentials = new Map<string, string | null>([[input.githubInstallationId, repositoryCredential]]);
  for (const target of setTargets ?? []) {
    if (targetCredentials.has(target.githubInstallationId)) continue;
    targetCredentials.set(
      target.githubInstallationId,
      await mint(
        target.githubInstallationId,
        setTargets?.filter((other) => other.githubInstallationId === target.githubInstallationId).map((other) => other.url) ?? [],
      ),
    );
  }

  // docs/specs/change-sets.md, DI-21.138. The refiner reads each other repository of the product
  // through `clone_sibling`: the Action Policy decides, the clone is read-only at the head of the
  // default branch, and each clone records `sibling_read` evidence with that SHA. Each installation
  // mints one credential that reads its own siblings. A sibling that does not clone is left out,
  // because a sibling read is context for the refiner and never a precondition of the run.
  let siblings: SiblingReader | undefined;
  const siblingInput = kind === "work" ? (input.siblings ?? null) : null;
  const evidence = dependencies.evidence;
  if (siblingInput !== null && siblingInput.repositories.length > 0 && evidence !== undefined) {
    const urlOf = (fullName: string): string => buildRepositoryUrl(siblingInput.repositoryBaseUrl, fullName);
    const siblingCredentials = new Map<string, string | null>();
    for (const repository of siblingInput.repositories) {
      if (siblingCredentials.has(repository.githubInstallationId)) continue;
      siblingCredentials.set(
        repository.githubInstallationId,
        await mint(
          repository.githubInstallationId,
          siblingInput.repositories.filter((other) => other.githubInstallationId === repository.githubInstallationId).map((other) => urlOf(other.fullName)),
        ),
      );
    }
    siblings = {
      urls: siblingInput.repositories.map((repository) => urlOf(repository.fullName)),
      read: async (sandbox, ref) => {
        const read: SiblingCheckout[] = [];
        for (const repository of siblingInput.repositories) {
          const credential = siblingCredentials.get(repository.githubInstallationId) ?? null;
          try {
            const clone = await buildSiblingCloner({
              sandbox,
              ref,
              evidence,
              tenantId: input.tenantId,
              repositories: siblingInput.repositories,
              repositoryBaseUrl: siblingInput.repositoryBaseUrl,
              ...(credential === null ? {} : { credential }),
            }).cloneSibling({ fullName: repository.fullName, runId: input.runId, role: "refiner" });
            read.push({ repository: repository.fullName, path: clone.path, commitSha: clone.commitSha });
          } catch (error) {
            dependencies.logger.warn("a sibling repository did not clone, so the refiner does not read it", {
              run_id: input.runId,
              repository: repository.fullName,
              error: dependencies.redactor.redactText(String(error)).slice(0, 500),
              step: "prepare",
            });
          }
        }
        return read;
      },
    };
  }

  // docs/specs/skill-registry.md. The worker resolves the registry and checks every archive before
  // the sandbox exists. Only the work sprite gets the skills, because only the implementer reads
  // them. A fault that repeats on a retry is a configuration fault.
  let registrySkills: SkillResolution | null = null;
  if (kind === "work") {
    try {
      const registry = await registryOf(
        { secrets: dependencies.secrets, redactor: dependencies.redactor, logger: dependencies.logger, registries: dependencies.registries },
        {
          tenantId: input.tenantId,
          productId: input.productId,
          skillRegistry: input.skillRegistry ?? null,
          githubInstallationId: input.githubInstallationId,
        },
      );
      if (frozenSkills !== null) {
        registrySkills = await redeliverFrozenSkills(registry, frozenSkills);
      } else {
        const delivery = registry === null ? null : await registry.resolve();
        if (delivery?.kind === "archives") registrySkills = delivery.resolution;
      }
    } catch (error) {
      throw asRunFault(error);
    }
    if (registrySkills !== null && !registrySkills.complete) {
      dependencies.logger.warn("the skill registry left entries of the set out of the resolution", {
        run_id: input.runId,
        set: registrySkills.set,
        resolution_id: registrySkills.id,
        step: "prepare",
      });
    }
  }

  // docs/specs/sandbox-provider-spillover.md. Every sandbox of a run goes to the provider it is
  // pinned to. A run from before the provider list names none, and gets the default provider.
  const provider = (await dependencies.runs.findById(input.tenantId, input.runId))?.sandboxProviderId ?? null;

  // docs/specs/benchmark.md. GitHub holds the original change, so the sprite of the implementer and the
  // sprite of the reviewer do not reach it. The sprite in which Factoree runs the checks keeps the list
  // of the product, because a check of the product can need it.
  const hostsAgent = kind === "work" || (input as Partial<PrepareCheckSandboxActivityInput>).expectedPatchSha256 !== undefined;
  const githubHost = trial === null || trial === undefined ? undefined : await dependencies.githubHost?.();
  const ofTrial =
    trial === null || trial === undefined || dependencies.trials === undefined
      ? {}
      : {
          warmSnapshots: dependencies.trials.snapshotsOf(trial.pastRunId),
          ...(hostsAgent ? { deniedAgentHost: (host: string) => reachesGitHub(host, githubHost === undefined ? [] : [githubHost]) } : {}),
        };

  const prepared = await dependencies.sandboxManager.prepare(
    {
    ...(provider === null ? {} : { provider }),
    ...ofTrial,
    ...(isPrProofRunId(input.runId) ? { savesNoSnapshot: true } : {}),
    runId: input.runId,
    tenantId: input.tenantId,
    productId: input.productId,
    primary: input.primary,
    ...(setTargets === null
      ? {}
      : {
          targets: setTargets.map((target) => {
            const credential = targetCredentials.get(target.githubInstallationId) ?? null;
            return {
              repository: target.repository,
              url: target.url,
              ref: target.ref,
              ...(credential === null ? {} : { credential }),
              ...(target.pullRequestHead === undefined ? {} : { pullRequestHead: target.pullRequestHead }),
              ...(target.pullRequestMerge === true ? { pullRequestMerge: true } : {}),
            };
          }),
        }),
    references: input.references,
    ...(siblings === undefined ? {} : { siblings }),
    // Issue #43, DI-21.67. The Product repair budget applies when the repository sets none.
    defaults: { ...input.defaults, runners, ...(product === null ? {} : { repairMaxAttempts: product.repairMaxAttempts }) },
    environment: { ...input.environment, ...runnerEnvironment },
    registryMappings,
    agentHosts,
    ...(repositoryCredential === null ? {} : { repositoryCredential }),
    ...(input.organizationSkills === null ? {} : { organizationSkills: input.organizationSkills }),
    ...(registrySkills === null ? {} : { registrySkills }),
    // A check sprite applies a patch before its bootstrap. Only the work sprite hosts an agent
    // that checks its own work in a browser.
    browserTools: kind === "work",
    ...(input.pullRequestHead === undefined ? {} : { pullRequestHead: input.pullRequestHead }),
    ...(input.pullRequestMerge === true ? { pullRequestMerge: true } : {}),
    },
    beforeBootstrap,
  );

  // SDD section 14. A runner name the Product selects must resolve to a registered adapter. This fault is a configuration fault, so the Run ends `CONFIGURATION_INVALID`.
  try {
    assertKnownRunners(dependencies.runners, prepared.runtime);
  } catch (error) {
    // The Run holds no reference to this sandbox, and a Temporal retry creates a new one. The
    // unreferenced sandbox must go now.
    await release(dependencies, prepared.ref.id, prepared.ref.adapter, () =>
      dependencies.sandboxManager.release(prepared),
    );
    throw error;
  }
  return prepared;
};

const toOutput = (prepared: PreparedSandbox): PrepareSandboxActivityOutput => ({
  spriteId: prepared.ref.id,
  adapter: prepared.ref.adapter,
  workspacePath: prepared.ref.workspacePath,
  primaryPath: prepared.checkout.primary.path,
  baseSha: prepared.checkout.primary.baseSha,
  targets: prepared.targets.map((target) => ({ repository: target.repository, path: target.checkout.path, baseSha: target.checkout.baseSha })),
  ...(prepared.siblings.length === 0 ? {} : { siblings: prepared.siblings }),
  ...(prepared.setCheck === null ? {} : { setCheck: prepared.setCheck }),
  referencePaths: prepared.checkout.references.map((entry) => entry.path),
  // SDD section 55 requires the recorded SHA of every reference repository, not only the
  // primary one.
  referenceBaseShas: prepared.checkout.references.map((entry) => entry.baseSha),
  baselineCheckpointId: prepared.baselineCheckpoint?.id ?? null,
  runtime: prepared.runtime,
  verifyCommands: prepared.verifyCommands,
  preview: prepared.preview,
  repositoryInstructions: prepared.repositoryInstructions,
  skills: prepared.skills,
  selfCheckReady: prepared.selfCheckReady,
  allowedHosts: prepared.allowedHosts,
  ...(prepared.mergeConflicts.length === 0 ? {} : { mergeConflicts: prepared.mergeConflicts }),
  ...(prepared.organizationSkillsSha === undefined
    ? {}
    : { organizationSkillsSha: prepared.organizationSkillsSha }),
});

/**
 * The context directory of a sandbox. The agent's home is known only inside the sandbox, so the
 * shell makes the directory and prints its absolute path. A fault gives the reason every file is
 * then skipped with.
 */
const contextDirectory = async (
  dependencies: SandboxActivityDependencies,
  ref: SandboxRef,
): Promise<{ directory: string; unavailable: string | null }> => {
  try {
    const made = await dependencies.sandbox.exec(ref, {
      file: "sh",
      args: ["-c", 'mkdir -p -- "$HOME/$0" && cd -- "$HOME/$0" && pwd', CONTEXT_DELIVERY_DIRECTORY],
      cwd: "/",
    });
    const directory = made.stdout.trim();
    if (made.exitCode !== 0 || !directory.startsWith("/")) {
      return { directory, unavailable: `The context directory could not be made: exit code ${made.exitCode}, ${made.stderr.trim()}` };
    }
    return { directory, unavailable: null };
  } catch (error) {
    return { directory: "", unavailable: `The context directory could not be made: ${error instanceof Error ? error.message : String(error)}` };
  }
};

/**
 * DI-21.44. `Sandbox.writeFile` writes text, so the bytes of an image travel as base64 to a file
 * beside the target, the sandbox decodes them, and `sha256sum` reports the hash of the file the
 * agent will open.
 */
const writeBinaryFile = async (
  dependencies: SandboxActivityDependencies,
  ref: SandboxRef,
  path: string,
  bytes: Uint8Array,
): Promise<string> => {
  await dependencies.sandbox.writeFile(ref, `${path}.base64`, Buffer.from(bytes).toString("base64"));
  const decoded = await dependencies.sandbox.exec(ref, {
    file: "sh",
    args: ["-c", 'base64 -d < "$0.base64" > "$0" && rm -f -- "$0.base64" && sha256sum -- "$0"', path],
    cwd: "/",
  });
  if (decoded.exitCode !== 0) throw new Error(`exit code ${decoded.exitCode}, ${decoded.stderr.trim()}`);
  return decoded.stdout.trim().split(/\s+/)[0] ?? "";
};

/** Delivers the frozen images of the run to one sandbox (DI-21.44). */
const deliverRunImages = (
  dependencies: SandboxActivityDependencies,
  input: PrepareSandboxActivityInput,
  ref: SandboxRef,
  place: { directory: string; unavailable: string | null },
): Promise<ContextDelivery> =>
  deliverImages({
    images: input.workItemImages ?? [],
    directory: place.directory,
    unavailable: place.unavailable,
    download: (image) => {
      if (dependencies.workItemContent === undefined) return Promise.reject(new Error("this worker holds no Linear image reader"));
      return dependencies.workItemContent.downloadImage(input.tenantId, image.url, WORK_ITEM_MAX_IMAGE_BYTES);
    },
    write: (path, bytes) => writeBinaryFile(dependencies, ref, path, bytes),
  });

/**
 * docs/specs/work-item-images-and-links.md. The Linear source of the delivery: the comments item
 * from the text the run froze, and a followed Linear or GitHub link read again through the same
 * reader. Delivery compares each with its frozen hash.
 */
const workItemDeliverySource = (dependencies: SandboxActivityDependencies, input: PrepareSandboxActivityInput): ContextSource => ({
  id: () => "linear",
  discover: () => Promise.resolve([]),
  fetch: async (reference) => {
    if (reference.ref === WORK_ITEM_COMMENTS_REF) {
      const comments = input.workItemComments ?? null;
      if (comments === null) throw new Error("the run froze no comment text");
      return { reference, sourceVersion: reference.ref, content: comments };
    }
    const link = (input.workItemLinks ?? []).find((candidate) => candidate.ref === reference.ref);
    if (link === undefined) throw new Error(`the run followed no link "${reference.ref}"`);
    if (dependencies.workItemContent === undefined || dependencies.contextDelivery === undefined) {
      throw new Error("this worker holds no link reader");
    }
    const read = await readLinkTarget(
      link.target,
      linkReadersFor({ content: dependencies.workItemContent, sources: dependencies.contextDelivery }, input.tenantId, input.productId),
      link.visibleOnly === true,
    );
    return { reference, sourceVersion: createHash("sha256").update(read.content, "utf8").digest("hex"), content: read.content };
  },
});

/**
 * docs/specs/external-context-delivery.md. Fetches each required and reference item of an
 * llms.txt, MCP or Backstage source again, and the comments and followed links of the work item
 * (docs/specs/work-item-images-and-links.md), and writes each to `$HOME/.factoree/context` in the
 * work sprite, outside the checkout, so no captured patch holds it. The frozen images go to the
 * same directory. `Run.deliveredContext` records every item. A source fault, a hash mismatch or a
 * sandbox write fault skips the item (DI-5.13); a fault of the control plane store fails the
 * activity, and a retry prepares a new sandbox.
 */
const deliverWorkSpriteContext = async (
  dependencies: SandboxActivityDependencies,
  input: PrepareSandboxActivityInput,
  prepared: Pick<PreparedSandbox, "ref">,
): Promise<{ contextFiles: string[]; imageFiles: string[] }> => {
  const images = input.workItemImages ?? [];
  let items: SelectedContextItem[] = [];
  let stored = false;
  if (dependencies.contextContracts !== undefined && dependencies.contextDelivery !== undefined) {
    const contract = await dependencies.contextContracts.findByRun(input.tenantId, input.runId);
    if (contract !== null) {
      stored = true;
      items = inContractOrder(contract.items, input.contextRefs);
    }
  }
  const deliverable = deliverableItems(items);
  if (deliverable.length === 0 && images.length === 0) {
    if (stored) await dependencies.runs.setDeliveredContext(input.tenantId, input.runId, []);
    return { contextFiles: [], imageFiles: [] };
  }

  const place = await contextDirectory(dependencies, prepared.ref);
  let delivery: ContextDelivery = { entries: [], lines: [] };
  if (deliverable.length > 0 && dependencies.contextDelivery !== undefined) {
    const { sources, kinds } = await dependencies.contextDelivery.configuredSourcesFor(input.tenantId, input.productId);
    sources.register(workItemDeliverySource(dependencies, input));
    delivery = await deliverContext({
      items,
      sources,
      kinds,
      directory: place.directory,
      unavailable: place.unavailable,
      write: (path, content) => dependencies.sandbox.writeFile(prepared.ref, path, content),
    });
  }
  const imageDelivery = await deliverRunImages(dependencies, input, prepared.ref, place);

  // SDD section 60. A reason can hold a server message, and the record is external persistence.
  const entries: DeliveredContextEntry[] = [...delivery.entries, ...imageDelivery.entries].map((entry) =>
    entry.skipReason === null ? entry : { ...entry, skipReason: dependencies.redactor.redactText(entry.skipReason) },
  );
  await dependencies.runs.setDeliveredContext(input.tenantId, input.runId, entries);
  dependencies.logger.info("context delivered to the work sprite", {
    tenant_id: input.tenantId,
    run_id: input.runId,
    sprite_id: prepared.ref.id,
    delivered: delivery.lines.length + imageDelivery.lines.length,
    skipped: entries.length - delivery.lines.length - imageDelivery.lines.length,
    step: "prepare",
  });
  return { contextFiles: delivery.lines, imageFiles: imageDelivery.lines };
};

/**
 * docs/specs/work-item-images-and-links.md. A check sprite receives the frozen images only: the
 * user validator and the reviewer must see the mockup to judge a match. Other context files stay
 * in the work sprite. A check sprite keeps no delivery record, so a skip is logged.
 */
const deliverCheckSpriteImages = async (
  dependencies: SandboxActivityDependencies,
  input: PrepareSandboxActivityInput & { attempt: number },
  ref: SandboxRef,
): Promise<string[]> => {
  if ((input.workItemImages ?? []).length === 0) return [];
  const delivery = await deliverRunImages(dependencies, input, ref, await contextDirectory(dependencies, ref));
  const skipped = delivery.entries.filter((entry) => entry.skipReason !== null);
  dependencies.logger.info("images delivered to the check sprite", {
    tenant_id: input.tenantId,
    run_id: input.runId,
    sprite_id: ref.id,
    attempt: input.attempt,
    delivered: delivery.lines.length,
    skipped: skipped.length,
    ...(skipped.length === 0
      ? {}
      : { skip_reasons: skipped.map((entry) => `${entry.ref}: ${dependencies.redactor.redactText(entry.skipReason ?? "")}`).join("; ") }),
    step: "prepare_check",
  });
  return delivery.lines;
};

/**
 * Deletes the check sprite of the previous attempt before the new one starts, so one Run holds at
 * most three live sandboxes (DI-15.14).
 */
const releasePrevious = async (dependencies: SandboxActivityDependencies, previous: PrepareCheckSandboxActivityInput["previous"]): Promise<void> => {
  if (previous === null) return;
  const destroyed = await release(dependencies, previous.spriteId, previous.adapter, () =>
    dependencies.sandbox.destroy({ id: previous.spriteId, adapter: previous.adapter, workspacePath: previous.workspacePath }),
  );
  if (destroyed) metrics.sandboxesDestroyed.inc({ adapter: previous.adapter, reason: "SUPERSEDED" });
};

/**
 * docs/specs/secret-in-patch.md. Refuses a captured patch that adds a secret, before any check sprite
 * receives it. The scan runs on the worker over the patch bytes, and the hits become repair findings
 * of the implementer. A reviewer's check sprite takes the patch the first sprite of its attempt
 * already scanned, so it skips the scan.
 */
const refuseSecrets = async (
  dependencies: SandboxActivityDependencies,
  input: PrepareCheckSandboxActivityInput,
  scanned: Array<{ repository: string | null; path: string; baseSha: string; patchBase64: string; pullRequestHead?: string | undefined }>,
): Promise<void> => {
  if (input.expectedPatchSha256 !== undefined) return;
  const known = await loadKnownSecrets(dependencies, {
    tenantId: input.tenantId,
    productId: input.productId,
    githubInstallationIds: [input.githubInstallationId, ...(input.targets ?? []).map((target) => target.githubInstallationId)],
  });
  const ref = { id: input.work.spriteId, adapter: input.work.adapter, workspacePath: input.work.workspacePath };
  const hits: SecretHit[] = [];
  for (const patch of scanned) {
    const found = await scanCapturedPatch(
      { sandbox: dependencies.sandbox, redactor: dependencies.redactor },
      { ref, primaryPath: patch.path, baseSha: patch.baseSha, ...(patch.pullRequestHead === undefined ? {} : { pullRequestHead: patch.pullRequestHead }) },
      patch,
      known,
    );
    hits.push(...found.map((hit) => (patch.repository === null ? hit : { ...hit, file: `${patch.repository}/${hit.file}` })));
  }
  if (hits.length === 0) return;
  dependencies.logger.warn("the captured patch holds a secret, so Factoree builds no check sprite", {
    tenant_id: input.tenantId,
    product_id: input.productId,
    run_id: input.runId,
    attempt: input.attempt,
    hits: hits.length,
    step: "prepare_check",
  });
  await recordSecretHits(dependencies.events, {
    tenantId: input.tenantId,
    subject: { runId: input.runId },
    stage: "IMPLEMENTING",
    attempt: input.attempt,
    where: "capture",
    hits,
    idempotencyKey: `run:${input.runId}:secret_in_patch:capture:${String(input.attempt)}`,
  });
  throw secretInPatchFailure(dependencies.redactor, hits);
};

/**
 * DI-21.724. Refuses a captured patch that removes a file a person added to the pull request. The
 * capture staged the worktree, so the index says what the patch holds.
 */
const refuseRemovedPersonFiles = async (
  dependencies: SandboxActivityDependencies,
  input: PrepareCheckSandboxActivityInput,
  target: { repository: string; path: string; pullRequestHead?: string | undefined },
): Promise<void> => {
  const { pullRequestHead } = target;
  const personFiles = input.personFiles?.find((candidate) => candidate.repository === target.repository)?.files ?? [];
  if (input.expectedPatchSha256 !== undefined || pullRequestHead === undefined || personFiles.length === 0) return;
  const ref = { id: input.work.spriteId, adapter: input.work.adapter, workspacePath: input.work.workspacePath };
  const files = await removedPersonFiles({ sandbox: dependencies.sandbox, redactor: dependencies.redactor }, { ref, primaryPath: target.path, personFiles, pullRequestHead });
  if (files.length === 0) return;
  const message = `The implementer removed ${files.join(", ")} in ${target.repository}, which a person added to the pull request.`;
  await recordRunEvent(dependencies.events, {
    tenantId: input.tenantId,
    subject: { runId: input.runId },
    stage: "IMPLEMENTING",
    attempt: input.attempt,
    role: "implementer",
    kind: "person_file_removed",
    message: `${message} The attempt repairs.`,
    detail: { repository: target.repository, files },
    idempotencyKey: `run:${input.runId}:person_file_removed:${String(input.attempt)}:${target.repository}`,
  });
  throw ApplicationFailure.create({ message, type: PERSON_FILE_REMOVED_TYPE, nonRetryable: true, details: [files.map(removedPersonFileFinding)] });
};

/**
 * docs/specs/change-sets.md, docs/specs/check-isolation.md. The check sprite of a change set: each
 * target's patch is captured in the work sprite, applied to the same target in a new check sprite
 * before its bootstrap, and proven to be the same patch there. The set patch hash (DI-21.133) names
 * the whole set.
 */
/** docs/specs/openspec.md. What the OpenSpec capture of one attempt records against. */
const openSpecContextOf = (dependencies: SandboxActivityDependencies, input: PrepareCheckSandboxActivityInput): OpenSpecCaptureContext => ({
  sandbox: dependencies.sandbox,
  redactor: dependencies.redactor,
  events: dependencies.events,
  tenantId: input.tenantId,
  runId: input.runId,
  attempt: input.attempt,
});

const prepareSetCheckSandbox = async (
  dependencies: SandboxActivityDependencies,
  input: PrepareCheckSandboxActivityInput,
  workTargets: SandboxTarget[],
): Promise<PrepareCheckSandboxActivityOutput> => {
  const patchDependencies = await patchDependenciesOf(dependencies, input);
  const workRef = { id: input.work.spriteId, adapter: input.work.adapter, workspacePath: input.work.workspacePath };
  const captured: Array<SandboxTarget & VerifiedPatch> = [];
  const lastPatches = new Map<string, VerifiedPatch>();
  const openSpecCapabilities = new Map<string, string[]>();
  const openSpecContext = openSpecContextOf(dependencies, input);
  for (const target of workTargets) {
    // docs/specs/openspec.md. Each target with a frozen OpenSpec change renders and archives it.
    const capture = await captureWithOpenSpec(openSpecContext, patchDependencies, workRef, target, openSpecChangeOf(input.openSpec, target.repository));
    captured.push({ ...target, ...capture.captured });
    lastPatches.set(target.repository, capture.lastPatch);
    openSpecCapabilities.set(target.repository, capture.capabilities);
    const spec = input.targets?.find((candidate) => candidate.repository === target.repository);
    await refuseRemovedPersonFiles(dependencies, input, { repository: target.repository, path: target.path, pullRequestHead: spec?.pullRequestHead });
    await refuseUnreachableSubmoduleCommits(dependencies.sandbox, workRef, target.path, target.baseSha);
  }
  // docs/specs/run-recovery.md. A follow-up run reads what each target last tried. A failed write
  // costs the follow-up its reference and nothing else.
  for (const target of captured) {
    await dependencies.runs.recordLastPatch(input.tenantId, input.runId, target.repository, (lastPatches.get(target.repository) ?? target).patchBase64, input.attempt).catch((error: unknown) => {
      dependencies.logger.warn("the last patch of a target was not recorded", { run_id: input.runId, repository: target.repository, error: String(error) });
    });
  }
  const setSha256 = setPatchSha256(captured);
  const expected = input.expectedPatchSha256;
  if (expected !== undefined && setSha256 !== expected) {
    throw new PatchError(`the work sprite now holds the set patch ${setSha256}, and this attempt verified the set patch ${expected}.`);
  }
  // DI-21.283. A target of a PR follow-up run starts from its pull request head.
  await refuseSecrets(
    dependencies,
    input,
    captured.map((target) => ({ ...target, pullRequestHead: input.targets?.find((spec) => spec.repository === target.repository)?.pullRequestHead })),
  );
  await releasePrevious(dependencies, input.previous);

  const applied = new Map<string, VerifiedPatch>();
  const checkInput: PrepareSandboxActivityInput = { ...input, ...(input.targets === undefined ? {} : { targets: input.targets.map(withoutPullRequestHead) }) };
  delete checkInput.pullRequestHead;
  delete checkInput.pullRequestMerge;
  const prepared = await build(dependencies, checkInput, async (ref, _primaryPath, targets) => {
    for (const target of captured) {
      const path = targets.find((candidate) => candidate.repository === target.repository)?.path;
      if (path === undefined) throw new PatchError(`the check sprite holds no checkout of ${target.repository}.`);
      await applyPatch(patchDependencies, { ref, primaryPath: path, baseSha: target.baseSha, patchBase64: target.patchBase64 });
      const recaptured = await capturePatch(patchDependencies, { ref, primaryPath: path, baseSha: target.baseSha });
      if (recaptured.patchSha256 !== target.patchSha256) {
        throw new PatchError(
          `the check sprite holds patch ${recaptured.patchSha256} of ${target.repository}, and the work sprite holds patch ` +
            `${target.patchSha256}. Factoree checks only the patch it captured.`,
        );
      }
      applied.set(target.repository, recaptured);
      await validateOpenSpecInCheckSprite(openSpecContext, ref, target.repository, path, openSpecCapabilities.get(target.repository) ?? []);
    }
  });
  const sameBases = captured.every(
    (target) => prepared.targets.find((candidate) => candidate.repository === target.repository)?.checkout.baseSha === target.baseSha,
  );
  if (applied.size !== captured.length || !sameBases) {
    await release(dependencies, prepared.ref.id, prepared.ref.adapter, () => dependencies.sandboxManager.release(prepared));
    throw new PatchError("the check sprite did not check out the base SHA of each target of the work sprite");
  }

  metrics.sandboxesCreated.inc({ tenant_id: input.tenantId, product_id: input.productId, adapter: prepared.ref.adapter });
  dependencies.logger.info("check sandbox prepared", {
    tenant_id: input.tenantId,
    product_id: input.productId,
    run_id: input.runId,
    sprite_id: prepared.ref.id,
    work_sprite_id: input.work.spriteId,
    attempt: input.attempt,
    patch_sha256: setSha256,
    targets: captured.length,
    step: "prepare_check",
  });
  const imageFiles = await deliverCheckSpriteImages(dependencies, input, prepared.ref);
  const checkedTargets: CheckedTarget[] = captured.map((target) => ({
    repository: target.repository,
    path: prepared.targets.find((candidate) => candidate.repository === target.repository)?.checkout.path ?? target.path,
    baseSha: target.baseSha,
    patchSha256: target.patchSha256,
    treeSha: applied.get(target.repository)?.treeSha ?? "",
    changedFiles: target.changedFiles,
  }));
  const changedFiles = checkedTargets.flatMap((target) => target.changedFiles.map((file) => `${target.repository}/${file}`));
  return {
    ...toOutput(prepared),
    imageFiles,
    patchSha256: setSha256,
    // The trees of the set, one line per target, as the set patch hash names the patches.
    treeSha: setPatchSha256(checkedTargets.map((target) => ({ repository: target.repository, patchSha256: target.treeSha }))),
    changedFiles,
    checkDefiningFiles: checkedTargets.flatMap((target) => checkDefiningFilesOf(target.changedFiles).map((file) => `${target.repository}/${file}`)),
    checkedTargets,
  };
};

/**
 * docs/specs/change-sets.md, slice 9, DI-21.161. The check sprite of a merge that brings one pull
 * request of a change set current. The merged target checks out at the new base with the patch of
 * the trusted merge applied and proven, each other open target at its verified base with the diff to
 * its pull request head, and a merged target at its merge commit. No agent touched any of them. The
 * patch of each target is captured before the bootstrap, so the in-between check and the set patch
 * hash name what the sprite holds.
 */
const prepareSetBringCurrentSandbox = async (
  dependencies: SandboxActivityDependencies,
  input: PrepareSandboxActivityInput & { patchSha256: string; mergeRepository: string; testPaths?: string[] },
): Promise<PrepareCheckSandboxActivityOutput> => {
  const patchDependencies = await patchDependenciesOf(dependencies, input);
  const merged = (input.targets ?? []).find((target) => target.repository.toLowerCase() === input.mergeRepository.toLowerCase());
  if (merged === undefined) throw new PatchError(`the change set holds no target ${input.mergeRepository}, so Factoree checks nothing.`);
  const patchBase64 = await dependencies.runs.lastPatch(input.tenantId, input.runId, merged.repository);
  if (patchBase64 === null) throw new PatchError("the run holds no patch of the merge of the base, so Factoree checks nothing.");
  const checkInput: PrepareSandboxActivityInput = { ...input };
  delete checkInput.pullRequestHead;
  delete checkInput.pullRequestMerge;
  const captured = new Map<string, VerifiedPatch>();
  const testFiles: string[] = [];
  const prepared = await build(dependencies, checkInput, async (ref, _primaryPath, targets) => {
    for (const target of targets) {
      const spec = (input.targets ?? []).find((candidate) => candidate.repository === target.repository);
      if (spec === undefined) continue;
      if (spec === merged) {
        await applyPatch(patchDependencies, { ref, primaryPath: target.path, baseSha: spec.ref, patchBase64 });
        const applied = await capturePatch(patchDependencies, { ref, primaryPath: target.path, baseSha: spec.ref });
        if (applied.patchSha256 !== input.patchSha256) {
          throw new PatchError(
            `the check sprite holds patch ${applied.patchSha256} of ${target.repository}, and the trusted merge produced patch ${input.patchSha256}. ` +
              "Factoree checks only the merge it computed.",
          );
        }
        captured.set(target.repository, applied);
      } else {
        captured.set(target.repository, await capturePatch(patchDependencies, { ref, primaryPath: target.path, baseSha: spec.ref }));
      }
      const read = await readTestFileChanges(patchDependencies, {
        ref,
        path: target.path,
        baseSha: spec.ref,
        tree: captured.get(target.repository)?.treeSha ?? null,
        testPaths: testPathsIn(input.testPaths ?? [], target.repository),
      });
      testFiles.push(...read.changes.map((change) => `${target.repository}/${change.path}`));
    }
  });
  const sameBases = (input.targets ?? []).every(
    (spec) => prepared.targets.find((candidate) => candidate.repository === spec.repository)?.checkout.baseSha === spec.ref,
  );
  if (captured.size !== (input.targets ?? []).length || !sameBases) {
    await release(dependencies, prepared.ref.id, prepared.ref.adapter, () => dependencies.sandboxManager.release(prepared));
    throw new PatchError("the check sprite did not check out the base of each target of the change set");
  }
  for (const [repository, patch] of captured) {
    if (repository === merged.repository) continue;
    await dependencies.runs.recordLastPatch(input.tenantId, input.runId, repository, patch.patchBase64, 1).catch((error: unknown) => {
      dependencies.logger.warn("the last patch of a target was not recorded", { run_id: input.runId, repository, error: String(error) });
    });
  }
  metrics.sandboxesCreated.inc({ tenant_id: input.tenantId, product_id: input.productId, adapter: prepared.ref.adapter });
  const checkedTargets: CheckedTarget[] = prepared.targets.map((target) => {
    const patch = captured.get(target.repository);
    return {
      repository: target.repository,
      path: target.checkout.path,
      baseSha: target.checkout.baseSha,
      patchSha256: patch?.patchSha256 ?? "",
      treeSha: patch?.treeSha ?? "",
      changedFiles: patch?.changedFiles ?? [],
    };
  });
  const setSha256 = setPatchSha256(checkedTargets);
  dependencies.logger.info("bring-current check sandbox of a change set prepared", {
    tenant_id: input.tenantId,
    product_id: input.productId,
    run_id: input.runId,
    sprite_id: prepared.ref.id,
    merged_repository: merged.repository,
    patch_sha256: setSha256,
    targets: checkedTargets.length,
    step: "prepare_check",
  });
  const changedFiles = checkedTargets.flatMap((target) => target.changedFiles.map((file) => `${target.repository}/${file}`));
  return {
    ...toOutput(prepared),
    imageFiles: [],
    patchSha256: setSha256,
    treeSha: setPatchSha256(checkedTargets.map((target) => ({ repository: target.repository, patchSha256: target.treeSha }))),
    changedFiles,
    checkDefiningFiles: checkedTargets.flatMap((target) => checkDefiningFilesOf(target.changedFiles).map((file) => `${target.repository}/${file}`)),
    checkedTargets,
    testFiles,
  };
};

const prepare = async (
  dependencies: SandboxActivityDependencies,
  input: PrepareSandboxActivityInput,
): Promise<PrepareSandboxActivityOutput> => {
  // docs/specs/provider-unreachable.md, section 4. A run that already recorded a skill resolution holds
  // an earlier work sandbox, for example the one an unreachable provider replaces. This sandbox takes
  // the same pins, and the record of the run stays as it is.
  const frozenSkills = await frozenSkillsOf(dependencies.skills, input.tenantId, input.runId);
  const prepared = await build(dependencies, input, undefined, "work", frozenSkills);

  // SDD section 51. The Run keeps the sandbox reference and the retention deadline, so
  // `SpriteReaper` can delete the sandbox after the window ends. The workflow never deletes
  // it, because SDD section 32 orders RETAIN before DELETE.
  // A retry of this activity prepares a second sandbox, because `prepare` creates a new one
  // for each call. The sandbox the Run already holds must go, otherwise it becomes
  // unreferenced and the reaper can never find it. `setSandbox` reports what it replaced in
  // one atomic step, so two concurrent attempts never delete the same sandbox. An idempotent
  // `prepare` was the alternative. It was rejected, because a partly prepared sandbox from a
  // crashed attempt has an unknown checkout state, and reuse of it would carry that state into
  // the new attempt.
  const retainUntil = new Date(Date.now() + prepared.runtime.spriteRetentionHours * MILLISECONDS_PER_HOUR);
  let superseded;
  try {
    superseded = await dependencies.runs.setSandbox(input.tenantId, input.runId, {
      spriteId: prepared.ref.id,
      adapter: prepared.ref.adapter,
      retainUntil,
      implementerRunner: prepared.runtime.implementerRunner,
      ...(prepared.organizationSkillsSha === undefined
        ? {}
        : { organizationSkillsSha: prepared.organizationSkillsSha }),
    });
  } catch (error) {
    // The Run holds no reference to this sandbox, and a Temporal retry creates a new one. The
    // unreferenced sandbox must go now.
    await release(dependencies, prepared.ref.id, prepared.ref.adapter, () =>
      dependencies.sandboxManager.release(prepared),
    );
    throw error;
  }

  // docs/specs/skill-registry.md and SDD section 55. The run records each skill it received and
  // the resolution that pins the registry versions. A replacement of a work sandbox keeps the record
  // of the run, so the resolution and the activation flags of its skills survive.
  if (frozenSkills === null) {
    await dependencies.skills?.replace(input.tenantId, input.runId, prepared.skillRecords, prepared.skillResolution);
  }

  // docs/specs/external-context-delivery.md. Only the work sprite gets context files: the user
  // validator and the reviewer start fresh in a check sprite and judge the artefacts. The images
  // of the work item go to every sandbox (docs/specs/work-item-images-and-links.md).
  const { contextFiles, imageFiles } = await deliverWorkSpriteContext(dependencies, input, prepared);

  if (superseded.spriteId !== null && superseded.spriteId !== prepared.ref.id) {
    const staleId = superseded.spriteId;
    const staleAdapter = superseded.adapter ?? dependencies.sandbox.name;
    // The workspace path of the new sandbox serves the old one as well. Every adapter uses one
    // fixed workspace path. `SpriteReaper` documents the same assumption.
    const destroyed = await release(dependencies, staleId, staleAdapter, () =>
      dependencies.sandbox.destroy({
        id: staleId,
        adapter: staleAdapter,
        workspacePath: prepared.ref.workspacePath,
      }),
    );
    // Only a real deletion is counted. A failed deletion is a leak, and the log names it.
    if (destroyed) metrics.sandboxesDestroyed.inc({ adapter: staleAdapter, reason: "SUPERSEDED" });
  }

  metrics.sandboxesCreated.inc({
    tenant_id: input.tenantId,
    product_id: input.productId,
    adapter: prepared.ref.adapter,
  });
  dependencies.logger.info("sandbox prepared", {
    tenant_id: input.tenantId,
    product_id: input.productId,
    run_id: input.runId,
    sprite_id: prepared.ref.id,
    base_sha: prepared.checkout.primary.baseSha,
    step: "prepare",
  });

  // DI-21.726. No agent ran in the sandbox yet, so its git history is the history of GitHub.
  const personFiles: PersonFiles[] = [];
  for (const target of prepared.targets) {
    const pullRequestHead = input.targets === undefined ? input.pullRequestHead : input.targets.find((candidate) => candidate.repository === target.repository)?.pullRequestHead;
    if (pullRequestHead === undefined) continue;
    const files = await personFilesOf(
      { sandbox: dependencies.sandbox, redactor: dependencies.redactor },
      { ref: prepared.ref, primaryPath: target.checkout.path, baseSha: target.checkout.baseSha, pullRequestHead },
    );
    if (files.length > 0) personFiles.push({ repository: target.repository, files });
  }

  return { ...toOutput(prepared), contextFiles, imageFiles, ...(personFiles.length === 0 ? {} : { personFiles }) };
};

/** docs/specs/refiner-context-search.md. The context files of the work sprite, written again after the contract changed. */
export interface DeliverContextFilesActivityInput {
  spriteId: string;
  adapter: string;
  workspacePath: string;
  /** The work sprite input, with the refs of the new contract. */
  prepare: PrepareSandboxActivityInput;
}

export const createSandboxActivities = (dependencies: SandboxActivityDependencies) => ({
  /**
   * docs/specs/refiner-context-search.md. Writes the context files of the new contract into the work
   * sprite that is already prepared, after the refiner selected documents. A retry writes them again.
   */
  async deliverContextFiles(input: DeliverContextFilesActivityInput): Promise<{ contextFiles: string[]; imageFiles: string[] }> {
    return deliverWorkSpriteContext(dependencies, input.prepare, { ref: { id: input.spriteId, adapter: input.adapter, workspacePath: input.workspacePath } });
  },

  async prepareSandbox(input: PrepareSandboxActivityInput): Promise<PrepareSandboxActivityOutput> {
    // SDD section 60: every Project secret must reach the redactor before any output is
    // captured. Preparation clones repositories and runs the bootstrap command, so it captures
    // output long before the Implementer starts.
    await registerProjectSecrets(
      dependencies.redactor,
      dependencies.secrets,
      input.tenantId,
      input.productId,
      dependencies.logger,
    );

    try {
      return await timeStage(
        dependencies.stages,
        dependencies.logger,
        { tenantId: input.tenantId, runId: input.runId, stage: "prepare_sandbox", attempt: 1, sandboxId: null },
        () => prepare(dependencies, input),
        (output) => output.spriteId,
      );
    } catch (error) {
      // docs/specs/sandbox-provider-spillover.md. The work sprite create failed at its provider.
      // No sandbox of the run exists there yet, so the run moves: the provider is down for a while,
      // the run gives back its held slots, and the workflow selects again.
      if (error instanceof SandboxCreateError && dependencies.failover !== undefined) {
        const reason = dependencies.redactor.redactText(error.message);
        await dependencies.failover.markDown(error.providerId, new Date(Date.now() + PROVIDER_DOWN_MS), reason);
        await dependencies.failover.releaseHolds(input.runId);
        await dependencies.runs.setSandboxProvider(input.tenantId, input.runId, null);
        dependencies.logger.warn("the sandbox provider failed the work sprite create, so the run selects again", {
          run_id: input.runId,
          provider: error.providerId,
          error: reason,
          step: "prepare",
        });
        throw new SandboxProviderDownError(reason);
      }
      // SDD section 60: an activity error becomes Temporal history, which is external
      // persistence. The redaction happens here, at the one boundary the whole preparation path
      // passes through, rather than at each throw site. A new error would lose the class, and
      // the workflow reads the class to recognise a configuration fault, so the message of the
      // original error is replaced in place.
      if (error instanceof Error) {
        error.message = dependencies.redactor.redactText(error.message);
        if (error.stack !== undefined) error.stack = dependencies.redactor.redactText(error.stack);
      }
      throw error;
    }
  },

  /**
   * docs/specs/check-isolation.md. Captures the patch of the work sprite with Factoree's own git,
   * builds a new check sprite at the base SHA, applies the patch before the bootstrap, and proves
   * that the check sprite holds the same patch. Verification, user validation, review and
   * publication then run in the check sprite, which no agent has touched.
   */
  async prepareCheckSandbox(
    input: PrepareCheckSandboxActivityInput,
  ): Promise<PrepareCheckSandboxActivityOutput> {
    await registerProjectSecrets(
      dependencies.redactor,
      dependencies.secrets,
      input.tenantId,
      input.productId,
      dependencies.logger,
    );
    const patchDependencies = await patchDependenciesOf(dependencies, input);

    try {
      return await timeStage(
        dependencies.stages,
        dependencies.logger,
        { tenantId: input.tenantId, runId: input.runId, stage: "prepare_check_sprite", attempt: input.attempt, sandboxId: null },
        async () => {
          const workTargets = setTargetsOf(input.work);
          if (workTargets !== null) return await prepareSetCheckSandbox(dependencies, input, workTargets);
          const primaryRepository = repositorySlugOfUrl(input.primary.url);
          const openSpecContext = openSpecContextOf(dependencies, input);
          // docs/specs/openspec.md. The capture renders and archives the frozen OpenSpec change.
          const { captured, lastPatch, capabilities } = await captureWithOpenSpec(
            openSpecContext,
            patchDependencies,
            { id: input.work.spriteId, adapter: input.work.adapter, workspacePath: input.work.workspacePath },
            { repository: primaryRepository, path: input.work.primaryPath, baseSha: input.work.baseSha },
            openSpecChangeOf(input.openSpec, primaryRepository),
          );
          await refuseRemovedPersonFiles(dependencies, input, { repository: primaryRepository, path: input.work.primaryPath, pullRequestHead: input.pullRequestHead });
          await refuseUnreachableSubmoduleCommits(
            dependencies.sandbox,
            { id: input.work.spriteId, adapter: input.work.adapter, workspacePath: input.work.workspacePath },
            input.work.primaryPath,
            input.work.baseSha,
          );
          // docs/specs/run-recovery.md. A follow-up run reads what this run last tried. A failed
          // write costs the follow-up its reference and nothing else.
          await dependencies.runs.recordLastPatch(input.tenantId, input.runId, primaryRepository, lastPatch.patchBase64, input.attempt).catch((error: unknown) => {
            dependencies.logger.warn("the last patch of the run was not recorded", { run_id: input.runId, error: String(error) });
          });
          // docs/specs/run-speed.md. The reviewer's check sprite must hold the patch the first
          // check sprite of this attempt verified.
          const expected = input.expectedPatchSha256;
          if (expected !== undefined && captured.patchSha256 !== expected) {
            throw new PatchError(
              `the work sprite now holds patch ${captured.patchSha256}, and this attempt verified patch ${expected}.`,
            );
          }
          await refuseSecrets(dependencies, input, [
            { repository: null, path: input.work.primaryPath, baseSha: input.work.baseSha, patchBase64: captured.patchBase64, pullRequestHead: input.pullRequestHead },
          ]);

          // The check sprite of the previous attempt checked a patch the repair replaced. It goes
          // before the new one starts, so one Run holds at most three live sandboxes (the work
          // sprite and the two check sprites of docs/specs/run-speed.md), and a Run at the
          // provider limit never waits on a slot its own old sprite holds (DI-15.14).
          await releasePrevious(dependencies, input.previous);

          let applied: VerifiedPatch | null = null;
          // D2. A check sprite takes the captured patch, which already holds the pull request change.
          const checkInput: PrepareSandboxActivityInput = { ...input };
          delete checkInput.pullRequestHead;
          delete checkInput.pullRequestMerge;
          const prepared = await build(dependencies, checkInput, async (ref, primaryPath) => {
            await applyPatch(patchDependencies, {
              ref,
              primaryPath,
              baseSha: input.work.baseSha,
              patchBase64: captured.patchBase64,
            });
            applied = await capturePatch(patchDependencies, { ref, primaryPath, baseSha: input.work.baseSha });
            if (applied.patchSha256 !== captured.patchSha256) {
              throw new PatchError(
                `the check sprite holds patch ${applied.patchSha256}, and the work sprite holds patch ` +
                  `${captured.patchSha256}. Factoree checks only the patch it captured.`,
              );
            }
            await validateOpenSpecInCheckSprite(openSpecContext, ref, primaryRepository, primaryPath, capabilities);
          });
          const recaptured = applied as VerifiedPatch | null;
          if (recaptured === null || prepared.checkout.primary.baseSha !== input.work.baseSha) {
            await release(dependencies, prepared.ref.id, prepared.ref.adapter, () =>
              dependencies.sandboxManager.release(prepared),
            );
            throw new PatchError("the check sprite did not check out the base SHA of the work sprite");
          }

          metrics.sandboxesCreated.inc({
            tenant_id: input.tenantId,
            product_id: input.productId,
            adapter: prepared.ref.adapter,
          });
          dependencies.logger.info("check sandbox prepared", {
            tenant_id: input.tenantId,
            product_id: input.productId,
            run_id: input.runId,
            sprite_id: prepared.ref.id,
            work_sprite_id: input.work.spriteId,
            attempt: input.attempt,
            patch_sha256: captured.patchSha256,
            step: "prepare_check",
          });

          // docs/specs/work-item-images-and-links.md. The images reach every check sprite.
          const imageFiles = await deliverCheckSpriteImages(dependencies, input, prepared.ref);

          return {
            ...toOutput(prepared),
            imageFiles,
            patchSha256: captured.patchSha256,
            treeSha: recaptured.treeSha,
            changedFiles: captured.changedFiles,
            checkDefiningFiles: checkDefiningFilesOf(captured.changedFiles),
          };
        },
        (output) => output.spriteId,
      );
    } catch (error) {
      if (error instanceof Error) {
        error.message = dependencies.redactor.redactText(error.message);
        if (error.stack !== undefined) error.stack = dependencies.redactor.redactText(error.stack);
      }
      throw error;
    }
  },

  /**
   * docs/specs/pr-review-merge-and-deploy.md. The check sprite of a pull request head where the
   * triage session reads the PR reviewer's findings: the verified base with the diff to the head
   * applied, the configuration from the base, and the bootstrap. No agent touched it. The run
   * deletes it with `releaseCheckSandbox` after the triage.
   */
  async prepareTriageSandbox(input: PrepareSandboxActivityInput & { pullRequestHead: string }): Promise<PrepareSandboxActivityOutput> {
    await registerProjectSecrets(dependencies.redactor, dependencies.secrets, input.tenantId, input.productId, dependencies.logger);
    try {
      return await timeStage(
        dependencies.stages,
        dependencies.logger,
        { tenantId: input.tenantId, runId: input.runId, stage: "prepare_check_sprite", attempt: 0, sandboxId: null },
        async () => {
          const prepared = await build(dependencies, input, undefined, "check");
          metrics.sandboxesCreated.inc({ tenant_id: input.tenantId, product_id: input.productId, adapter: prepared.ref.adapter });
          dependencies.logger.info("triage sandbox prepared", {
            tenant_id: input.tenantId,
            product_id: input.productId,
            run_id: input.runId,
            sprite_id: prepared.ref.id,
            base_sha: prepared.checkout.primary.baseSha,
            pull_request_head: input.pullRequestHead,
            step: "prepare_check",
          });
          return toOutput(prepared);
        },
        (output) => output.spriteId,
      );
    } catch (error) {
      if (error instanceof Error) {
        error.message = dependencies.redactor.redactText(error.message);
        if (error.stack !== undefined) error.stack = dependencies.redactor.redactText(error.stack);
      }
      throw error;
    }
  },

  /**
   * docs/specs/pr-review-merge-and-deploy.md, slice 4, D1, DI-21.117. The check sprite of a
   * bring-current update: the new base, with the patch of the trusted merge from the run row applied
   * before the bootstrap, and proven to be the patch the trusted checkout computed. No agent touched
   * it. Verification and the replay of the Validation Plan run there.
   */
  async prepareBringCurrentSandbox(
    input: PrepareSandboxActivityInput & {
      patchSha256: string;
      /**
       * docs/specs/change-sets.md, slice 9, DI-21.161. The target the merge brings current, in a check
       * sprite of a change set. Each other open target takes the diff to its pull request head, and a
       * merged target stays at its merge commit.
       */
      mergeRepository?: string;
      /** docs/specs/check-file-policy.md. The frozen test paths of the contract. Absent in an older history. */
      testPaths?: string[];
    },
  ): Promise<PrepareCheckSandboxActivityOutput> {
    await registerProjectSecrets(dependencies.redactor, dependencies.secrets, input.tenantId, input.productId, dependencies.logger);
    const patchDependencies = await patchDependenciesOf(dependencies, input);
    const baseSha = input.primary.ref;
    try {
      return await timeStage(
        dependencies.stages,
        dependencies.logger,
        { tenantId: input.tenantId, runId: input.runId, stage: "prepare_check_sprite", attempt: 1, sandboxId: null },
        async () => {
          if (input.mergeRepository !== undefined && input.targets !== undefined && input.targets.length > 1) {
            return await prepareSetBringCurrentSandbox(dependencies, { ...input, mergeRepository: input.mergeRepository });
          }
          const patchBase64 = await dependencies.runs.lastPatch(input.tenantId, input.runId, repositorySlugOfUrl(input.primary.url));
          if (patchBase64 === null) throw new PatchError("the run holds no patch of the merge of the base, so Factoree checks nothing.");
          let applied: VerifiedPatch | null = null;
          let testFiles: string[] = [];
          const checkInput: PrepareSandboxActivityInput = { ...input };
          delete checkInput.pullRequestHead;
          delete checkInput.pullRequestMerge;
          const prepared = await build(dependencies, checkInput, async (ref, primaryPath) => {
            await applyPatch(patchDependencies, { ref, primaryPath, baseSha, patchBase64 });
            applied = await capturePatch(patchDependencies, { ref, primaryPath, baseSha });
            if (applied.patchSha256 !== input.patchSha256) {
              throw new PatchError(
                `the check sprite holds patch ${applied.patchSha256}, and the trusted merge produced patch ${input.patchSha256}. ` +
                  "Factoree checks only the merge it computed.",
              );
            }
            const read = await readTestFileChanges(patchDependencies, { ref, path: primaryPath, baseSha, tree: applied.treeSha, testPaths: input.testPaths ?? [] });
            testFiles = read.changes.map((change) => change.path);
          });
          const recaptured = applied as VerifiedPatch | null;
          if (recaptured === null || prepared.checkout.primary.baseSha !== baseSha) {
            await release(dependencies, prepared.ref.id, prepared.ref.adapter, () => dependencies.sandboxManager.release(prepared));
            throw new PatchError("the check sprite did not check out the new base");
          }
          metrics.sandboxesCreated.inc({ tenant_id: input.tenantId, product_id: input.productId, adapter: prepared.ref.adapter });
          dependencies.logger.info("bring-current check sandbox prepared", {
            tenant_id: input.tenantId,
            product_id: input.productId,
            run_id: input.runId,
            sprite_id: prepared.ref.id,
            base_sha: baseSha,
            patch_sha256: input.patchSha256,
            step: "prepare_check",
          });
          return {
            ...toOutput(prepared),
            imageFiles: [],
            patchSha256: recaptured.patchSha256,
            treeSha: recaptured.treeSha,
            changedFiles: recaptured.changedFiles,
            checkDefiningFiles: checkDefiningFilesOf(recaptured.changedFiles),
            testFiles,
          };
        },
        (output) => output.spriteId,
      );
    } catch (error) {
      if (error instanceof Error) {
        error.message = dependencies.redactor.redactText(error.message);
        if (error.stack !== undefined) error.stack = dependencies.redactor.redactText(error.stack);
      }
      throw error;
    }
  },

  /**
   * docs/specs/pr-proof.md. The check sprite of a pull request that Factoree did not open: the merge
   * base with the diff to the head, and the `.factoree/` files of the merge base. A pull request
   * cannot change how Factoree starts the app or what it checks. The patch goes to the run row, so the
   * base sprite can take the test files that a frozen path names.
   */
  async prepareProofSandbox(input: PrepareSandboxActivityInput & { pullRequestHead: string; testPaths: string[] }): Promise<PrepareCheckSandboxActivityOutput> {
    await registerProjectSecrets(dependencies.redactor, dependencies.secrets, input.tenantId, input.productId, dependencies.logger);
    const patchDependencies = await patchDependenciesOf(dependencies, input);
    const baseSha = input.primary.ref;
    try {
      return await timeStage(
        dependencies.stages,
        dependencies.logger,
        { tenantId: input.tenantId, runId: input.runId, stage: "prepare_check_sprite", attempt: 1, sandboxId: null },
        async () => {
          let taken: VerifiedPatch | null = null;
          let testFiles: string[] = [];
          const prepared = await build(
            dependencies,
            input,
            async (ref, primaryPath) => {
              await restoreFolder(patchDependencies, { ref, path: primaryPath }, baseSha, FACTOREE_FOLDER);
              try {
                taken = await capturePatch(patchDependencies, { ref, primaryPath, baseSha });
              } catch (error) {
                if (!(error instanceof EmptyPatchError)) throw error;
                throw new RunConfigurationError("The pull request changes nothing outside the folder `.factoree`, so there is no new code to check.");
              }
              const read = await readTestFileChanges(patchDependencies, { ref, path: primaryPath, baseSha, tree: taken.treeSha, testPaths: input.testPaths });
              testFiles = read.changes.map((change) => change.path);
            },
            "check",
          );
          const patch = taken as VerifiedPatch | null;
          if (patch === null || prepared.checkout.primary.baseSha !== baseSha) {
            await release(dependencies, prepared.ref.id, prepared.ref.adapter, () => dependencies.sandboxManager.release(prepared));
            throw new PatchError("the check sprite did not check out the merge base of the pull request");
          }
          await dependencies.runs.recordLastPatch(input.tenantId, input.runId, repositorySlugOfUrl(input.primary.url), patch.patchBase64, 1);
          metrics.sandboxesCreated.inc({ tenant_id: input.tenantId, product_id: input.productId, adapter: prepared.ref.adapter });
          dependencies.logger.info("PR proof check sandbox prepared", {
            tenant_id: input.tenantId,
            product_id: input.productId,
            run_id: input.runId,
            sprite_id: prepared.ref.id,
            base_sha: baseSha,
            pull_request_head: input.pullRequestHead,
            step: "prepare_check",
          });
          const imageFiles = await deliverCheckSpriteImages(dependencies, { ...input, attempt: 1 }, prepared.ref);
          return {
            ...toOutput(prepared),
            imageFiles,
            patchSha256: patch.patchSha256,
            treeSha: patch.treeSha,
            changedFiles: patch.changedFiles,
            checkDefiningFiles: checkDefiningFilesOf(patch.changedFiles),
            testFiles,
          };
        },
        (output) => output.spriteId,
      );
    } catch (error) {
      if (error instanceof Error) {
        error.message = dependencies.redactor.redactText(error.message);
        if (error.stack !== undefined) error.stack = dependencies.redactor.redactText(error.stack);
      }
      throw error;
    }
  },

  /**
   * docs/specs/proof-without-a-page.md. The base sprite of the base run: a sandbox at the base SHA,
   * from the warm snapshot as a check sprite is, with the patch's version of each changed file that
   * a frozen test path names and no other file of the patch, applied before the bootstrap. Its
   * services, seed and preview start as a check sprite's do. No agent touches it. Kiln and E2B
   * build it through the same sandbox manager.
   */
  async prepareBaseSandbox(
    input: PrepareSandboxActivityInput & {
      work: WorkSandbox;
      /** The changed files of the patch the last passed attempt checked. */
      changedFiles: string[];
      /** The frozen test paths of the contract. */
      testPaths: string[];
      attempt: number;
    },
  ): Promise<PrepareSandboxActivityOutput & { baseFiles: string[] }> {
    await registerProjectSecrets(dependencies.redactor, dependencies.secrets, input.tenantId, input.productId, dependencies.logger);
    const patchDependencies = await patchDependenciesOf(dependencies, input);
    const baseSha = input.work.baseSha;
    try {
      const baseFiles = baseSpriteFiles(input.changedFiles, input.testPaths);
      const patchBase64 =
        baseFiles.length === 0 ? "" : await dependencies.runs.lastPatch(input.tenantId, input.runId, repositorySlugOfUrl(input.primary.url));
      if (patchBase64 === null) throw new PatchError("the run holds no patch of its last attempt, so the base sprite cannot take the test files.");
      const checkInput: PrepareSandboxActivityInput = { ...input, primary: { ...input.primary, ref: baseSha } };
      delete checkInput.pullRequestHead;
      delete checkInput.pullRequestMerge;
      const prepared = await build(dependencies, checkInput, async (ref, primaryPath) => {
        await applyPatch(patchDependencies, { ref, primaryPath, baseSha, patchBase64, include: baseFiles });
      });
      if (prepared.checkout.primary.baseSha !== baseSha) {
        await release(dependencies, prepared.ref.id, prepared.ref.adapter, () => dependencies.sandboxManager.release(prepared));
        throw new PatchError("the base sprite did not check out the base SHA of the work sprite");
      }
      metrics.sandboxesCreated.inc({ tenant_id: input.tenantId, product_id: input.productId, adapter: prepared.ref.adapter });
      dependencies.logger.info("base sandbox prepared", {
        tenant_id: input.tenantId,
        product_id: input.productId,
        run_id: input.runId,
        sprite_id: prepared.ref.id,
        base_sha: baseSha,
        base_files: baseFiles.length,
        attempt: input.attempt,
        step: "prepare_base",
      });
      return { ...toOutput(prepared), baseFiles };
    } catch (error) {
      if (error instanceof Error) {
        error.message = dependencies.redactor.redactText(error.message);
        if (error.stack !== undefined) error.stack = dependencies.redactor.redactText(error.stack);
      }
      throw error;
    }
  },

  /** docs/specs/check-isolation.md. Deletes the last check sprite when the Run ends. */
  async releaseCheckSandbox(input: {
    runId: string;
    spriteId: string;
    adapter: string;
    workspacePath: string;
  }): Promise<void> {
    const destroyed = await release(dependencies, input.spriteId, input.adapter, () =>
      dependencies.sandbox.destroy({
        id: input.spriteId,
        adapter: input.adapter,
        workspacePath: input.workspacePath,
      }),
    );
    if (destroyed) metrics.sandboxesDestroyed.inc({ adapter: input.adapter, reason: "RUN_COMPLETE" });
  },

  /**
   * docs/specs/unattended-runs.md, DI-21.516. After a wait for a human answer: moves the retention
   * deadline of the work sprite to a full window from now, so the reaper does not take it while the
   * run works, and runs one command in it. A sandbox that answers twice with an error has ended.
   */
  async keepWorkSandbox(input: {
    tenantId: string;
    runId: string;
    spriteId: string;
    adapter: string;
    workspacePath: string;
    retentionHours: number;
  }): Promise<{ alive: boolean }> {
    const log = { tenant_id: input.tenantId, run_id: input.runId, sprite_id: input.spriteId, step: "human_wait" };
    const retainUntil = new Date(Date.now() + input.retentionHours * MILLISECONDS_PER_HOUR);
    if (!(await dependencies.runs.extendSandboxRetention(input.tenantId, input.runId, input.spriteId, retainUntil))) {
      dependencies.logger.info("the work sandbox was deleted during the wait for a human", log);
      return { alive: false };
    }
    const ref = { id: input.spriteId, adapter: input.adapter, workspacePath: input.workspacePath };
    for (let probe = 1; probe <= 2; probe += 1) {
      try {
        const result = await dependencies.sandbox.exec(ref, { file: "test", args: ["-d", input.workspacePath], cwd: "/", timeoutMs: 20_000 });
        if (result.exitCode === 0) return { alive: true };
      } catch (error) {
        dependencies.logger.warn("the work sandbox did not answer after the wait for a human", { ...log, probe, error: dependencies.redactor.redactText(String(error)) });
      }
    }
    return { alive: false };
  },

  /**
   * An explicit early teardown. This activity is reserved for a later phase that needs one, for
   * example an operator command. The normal terminal path never calls it. SDD section 51 keeps
   * the sandbox for the retention window, and `SpriteReaper` deletes it later.
   */
  async destroySandbox(input: {
    tenantId: string;
    runId: string;
    spriteId: string;
    adapter: string;
    workspacePath: string;
    reason: string;
  }): Promise<void> {
    await dependencies.sandbox.destroy({
      id: input.spriteId,
      adapter: input.adapter,
      workspacePath: input.workspacePath,
    });
    await dependencies.runs.clearSandbox(input.tenantId, input.runId);
    metrics.sandboxesDestroyed.inc({ adapter: input.adapter, reason: input.reason });
  },

  async reapExpiredSandboxes(): Promise<number> {
    return await dependencies.reaper.reap(new Date());
  },
});
