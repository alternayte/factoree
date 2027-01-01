import type { DerivedHostCoverage } from "~/domain/setup/derived-hosts.js";
import type { PrismaContextGatewayStore } from "~/persistence/prisma/context-gateway.prisma.js";
import type { HostCredentialAccess } from "~/domain/products/host-credentials.js";
import type { RegistryMappingSource } from "~/domain/products/registry-mappings.js";
import type { CredentialBindingStore } from "~/domain/runs/credential-egress.js";
import type { Logger } from "~/telemetry/logger.js";
import type { RunRepository } from "~/domain/runs/run-repository.js";
import type { RunSlots } from "~/domain/runs/run-slots.js";
import type { AgentSessionPort, WorkItemPort } from "~/domain/runs/ports.js";
import type { SandboxManager } from "~/domain/runs/sandbox-manager.js";
import type { SpriteReaper } from "~/domain/runs/sprite-reaper.js";
import type { Sandbox } from "~/domain/runs/sandbox.js";
import type { AgentRunnerRegistry } from "~/domain/runs/agent-runner.js";
import type { AgentExecutionRepository } from "~/domain/runs/agent-execution.js";
import type { AgentSessionStore } from "~/domain/runs/agent-session.js";
import type { RunStageStore } from "~/domain/runs/run-stage.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import type { ProductRegistry } from "~/domain/products/product-registry.js";
import type { RepositoryRegistry } from "~/domain/products/repository-registry.js";
import type { EvidenceStore } from "~/domain/evidence/evidence.js";
import type { Redactor } from "~/telemetry/redaction.js";
import type { RefinementEngine } from "~/domain/refinement/refinement-engine.js";
import type { ContextResolver } from "~/domain/context/context-resolver.js";
import type { ContextContractStore } from "~/domain/context/context-contract-store.js";
import type { ValidationContractStore, ValidationPlanStore } from "~/domain/validation/validation-contract-store.js";
import type { ContextDeliverySourceProvider, ContextSourceProvider } from "~/domain/context/context-source-provider.js";
import type { RepositoryReader } from "~/adapters/github/git-repository-reader.js";
import type { BrowserDriver } from "~/domain/validation/browser-driver.js";
import type { HttpValidationFetch } from "~/domain/validation/http-validation.js";
import type { ReadinessProbe } from "~/domain/runs/preview.js";
import type { EvidenceStorage } from "~/domain/evidence/evidence-storage.js";
import type { ValidationResultStore } from "~/domain/validation/validation-result-store.js";
import type { ReviewFindingStore } from "~/domain/review/review-finding-store.js";
import type { PullRequestPort } from "~/domain/publishing/pull-request.js";
import type { GitHubTokenProvider } from "~/domain/products/github-token-provider.js";
import type { WorkItemContentPort } from "~/domain/context/work-item-content.js";
import type { ContextSourceConfigurationStore } from "~/domain/context/context-source-configuration.js";
import { createWorkItemActivities } from "./work-item.activities.js";
import type { RepositoryDiscoveryClient, RepositoryFileReader } from "~/adapters/github/repository-discovery-client.js";
import type { WarmSnapshotStore } from "~/domain/runs/warm-snapshot.js";
import type { DiscoveryService } from "~/domain/products/discovery-service.js";
import { createRunActivities } from "./run.activities.js";
import type { SessionPulseReader } from "~/domain/runs/session-pulse.js";
import type { RunEventRecorder } from "~/domain/diagnostics/run-event.js";
import { createLinearActivities } from "./linear.activities.js";
import { createSandboxActivities, type ProviderFailover } from "./sandbox.activities.js";
import { createProviderSelectionActivities } from "./provider-selection.activities.js";
import type { SandboxProviderSelector } from "~/domain/runs/provider-selection.js";
import type { BuildAheadFailureStore } from "~/domain/runs/build-ahead.js";
import { createAgentActivities } from "./agent.activities.js";
import { createCostActivities } from "./cost.activities.js";
import { createVerificationActivities } from "./verification.activities.js";
import type { SandboxFaultSink } from "~/domain/runs/sandbox-fault.js";
import { createRefinementActivities } from "./refinement.activities.js";
import { createContextActivities } from "./context.activities.js";
import { createValidationActivities } from "./validation.activities.js";
import { createBaseRunActivities } from "./base-run.activities.js";
import { createOriginalTestsActivities } from "./original-tests.activities.js";
import type { BaseOutcomeStore } from "~/domain/validation/base-run.js";
import type { TestRemovalLookup } from "~/domain/validation/original-tests.js";

/** A worker with no base outcome store keeps no base outcome. */
const NO_BASE_OUTCOMES: BaseOutcomeStore = { save: () => Promise.resolve(), list: () => Promise.resolve([]) };

/** A worker with no plan store holds no passing plan, so its base run never runs a check. */
const NO_PLANS: ValidationPlanStore = {
  savePassingPlan: () => Promise.resolve(),
  passingPlan: () => Promise.resolve(null),
  adopt: () => Promise.resolve(null),
};
import { createEvidencePersistence, createProofPackActivities } from "./evidence.activities.js";
import { createReviewActivities } from "./review.activities.js";
import { createPublishingActivities, type CommitFormatSources } from "./publishing.activities.js";
import type { CommitTypeStore } from "~/domain/publishing/commit-type-store.js";
import { createDiscoveryActivities } from "./discovery.activities.js";
import { createBuildAheadActivities } from "./build-ahead.activities.js";
import { createSetupActivities } from "./setup.activities.js";
import { createRetroActivities, type RetroActivities, type RetroActivityDependencies } from "./retro.activities.js";
import { createSelfRetroActivities, type SelfRetroActivities, type SelfRetroActivityDependencies } from "./self-retro.activities.js";
import type { RunErrors } from "~/domain/error-watch/error-context-source.js";
import type { ProductionErrorIssues } from "~/domain/error-watch/issue-text.js";
import type { RunFindings } from "~/domain/qa-sweep/replay.js";
import { createBenchmarkActivities, type BenchmarkActivities, type BenchmarkActivityDependencies } from "./benchmark.activities.js";
import { createPrProofActivities, type PrProofActivities, type PrProofActivityDependencies } from "./pr-proof.activities.js";
import type { TrialSandboxes } from "~/domain/benchmark/trial-sandbox.js";
import { createQaSweepActivities, type QaSweepActivities, type QaSweepActivityDependencies } from "./qa-sweep.activities.js";
import { createErrorWatchActivities, type ErrorWatchActivities, type ErrorWatchActivityDependencies } from "./error-watch.activities.js";
import { createTestReviewActivities, type TestReviewActivities, type TestReviewActivityDependencies } from "./test-review.activities.js";
import { withHeartbeats } from "./heartbeat.js";
import { createHostCredentialTestActivities } from "./host-credential-test.activities.js";
import type { HostCredentialTestPassDependencies } from "~/domain/products/host-credential-health.js";
import { createAppTokenActivities, type AppTokenActivityDependencies } from "./app-token.activities.js";
import { createWebhookRedeliveryActivities, type WebhookRedeliveryActivityDependencies } from "./webhook-redelivery.activities.js";
import { createAppChangeActivities } from "./app-change.activities.js";
import type { AppChangeIssuePort, AppChangeIssueStore } from "~/domain/setup/app-change-issues.js";
import type { RepositorySetupMarks, RepositorySetupStore } from "~/domain/setup/repository-setup.js";
import type { RunSkillStore } from "~/domain/runs/run-skill.js";
import type { RunViewReader } from "~/domain/runs/run-view.js";
import { createRecoveryActivities, type RecoveryRunPorts } from "./recovery.activities.js";
import { createDraftActivities } from "./draft.activities.js";
import type { RunDraftStore } from "~/domain/runs/run-draft.js";
import { createIssueStatusActivities } from "./issue-status.activities.js";
import type { IssueStatusPort } from "~/domain/runs/issue-status.js";
import { createSaysoActivities } from "./sayso.activities.js";
import type { InstallSayso } from "~/domain/review/sayso.js";
import { createPullRequestActivities, type PullRequestActivityDependencies } from "./pull-request.activities.js";
import type { DeployPort } from "~/domain/pull-requests/deploys.js";
import type { ChangeSetStore, CommitStatusPort } from "~/domain/pull-requests/change-set-status.js";
import type { StateCheckPort } from "~/domain/pull-requests/state-check.js";
import type { PullRequestStore } from "~/domain/pull-requests/pull-request-store.js";
import type { PullRequestReviewPort } from "~/domain/pull-requests/pr-follow-up.js";
import type { AutoMergePort } from "~/domain/pull-requests/auto-merge.js";
import type { PullRequestCloseHandler } from "~/domain/runs/pull-request-close.js";
import {
  createSkillRegistryActivities,
  type OrganizationSkillsFactory,
  type SkillRegistryFactory,
} from "./skill-registry.activities.js";

/** A worker with no retro wiring, as in a test, fails a retro activity with a clear message. */
const noRetro = (): Promise<never> => Promise.reject(new Error("this worker holds no retro dependencies"));
const NO_RETRO_ACTIVITIES: RetroActivities = {
  prepareRetro: noRetro,
  skipRetroSession: noRetro,
  runRetroSession: noRetro,
  finishRetro: noRetro,
};

/** A worker with no self retro wiring, as in a test, fails a self retro activity with a clear message. */
const noSelfRetro = (): Promise<never> => Promise.reject(new Error("this worker holds no self retro dependencies"));
const NO_SELF_RETRO_ACTIVITIES: SelfRetroActivities = {
  prepareSelfRetro: noSelfRetro,
  runSelfRetroSession: noSelfRetro,
  checkSelfRetroPredictions: noSelfRetro,
  finishSelfRetro: noSelfRetro,
};

/** A worker with no wiring for a background workflow, as in a test, fails its activities with a clear message. */
const noErrorWatch = (): Promise<never> => Promise.reject(new Error("this worker holds no error watch dependencies"));
const NO_ERROR_WATCH_ACTIVITIES: ErrorWatchActivities = {
  syncErrorIssues: noErrorWatch,
  readErrorSources: noErrorWatch,
  matchErrorRepositories: noErrorWatch,
  measureErrorFixes: noErrorWatch,
  claimErrorInvestigation: () => Promise.resolve(null),
  prepareErrorInvestigation: noErrorWatch,
  investigateError: noErrorWatch,
  reproduceError: noErrorWatch,
  createErrorIssue: noErrorWatch,
  finishErrorInvestigation: noErrorWatch,
};

const noQaSweep = (): Promise<never> => Promise.reject(new Error("this worker holds no QA sweep dependencies"));
const NO_QA_SWEEP_ACTIVITIES: QaSweepActivities = {
  claimQaSweep: () => Promise.resolve(null),
  syncQaIssues: noQaSweep,
  prepareQaSweep: noQaSweep,
  nextQaWork: noQaSweep,
  startQaSessionAgain: noQaSweep,
  mapQaAreas: noQaSweep,
  exploreQaArea: noQaSweep,
  replayQaFinding: noQaSweep,
  failQaFinding: noQaSweep,
  recheckQaFinding: noQaSweep,
  endQaRecheck: noQaSweep,
  claimQaRefuter: noQaSweep,
  refuteQaFinding: noQaSweep,
  createQaIssue: noQaSweep,
  waitingQaIssues: () => Promise.resolve([]),
  failQaSession: noQaSweep,
  finishQaSweep: noQaSweep,
};

const noBenchmark = (): Promise<never> => Promise.reject(new Error("this worker holds no benchmark dependencies"));
const NO_BENCHMARK_ACTIVITIES: BenchmarkActivities = {
  listPastRuns: noBenchmark,
  checkPastRun: noBenchmark,
  readBenchmark: noBenchmark,
  refusePastRun: noBenchmark,
  startBenchmarkTrial: noBenchmark,
  openBenchmarkTrial: noBenchmark,
  finishBenchmarkTrial: noBenchmark,
  finishBenchmark: noBenchmark,
};

const noPrProof = (): Promise<never> => Promise.reject(new Error("this worker holds no PR proof dependencies"));
const NO_PR_PROOF_ACTIVITIES: PrProofActivities = {
  admitPrProof: noPrProof,
  planPrProof: noPrProof,
  cancelPrProof: noPrProof,
  startPrProof: noPrProof,
  openPrProof: noPrProof,
  freezePrProof: noPrProof,
  finishPrProof: noPrProof,
  failPrProof: noPrProof,
};

const noTestReview = (): Promise<never> => Promise.reject(new Error("this worker holds no test review dependencies"));
const NO_TEST_REVIEW_ACTIVITIES: TestReviewActivities = {
  claimTestReviews: () => Promise.resolve([]),
  prepareTestReview: noTestReview,
  proposeTestReport: noTestReview,
  measureTests: noTestReview,
  proposeTestChanges: noTestReview,
  pendingTestProposals: noTestReview,
  checkTestProposal: noTestReview,
  checkTestFaults: noTestReview,
  failTestProposal: noTestReview,
  finishTestReview: noTestReview,
};

export interface ActivityDependencies {
  /** docs/specs/test-review.md. The stores and ports of the test reviews. Absent in a test that runs none. */
  testReview?: TestReviewActivityDependencies | undefined;
  /** docs/specs/error-watch.md. Absent in a test that starts no error watch. */
  errorWatch?: ErrorWatchActivityDependencies | undefined;
  /** docs/specs/qa-sweep.md. Absent in a test that starts no QA sweep. */
  qaSweep?: QaSweepActivityDependencies | undefined;
  /** docs/specs/benchmark.md. Absent, this worker runs no benchmark. */
  benchmark?: BenchmarkActivityDependencies | undefined;
  /** docs/specs/pr-proof.md. Absent, this worker proves no pull request. */
  prProof?: PrProofActivityDependencies | undefined;
  /** docs/specs/benchmark.md. What a trial changes about its sandboxes, and the GitHub host that its agents do not reach. */
  trials?: TrialSandboxes | undefined;
  githubHost?: (() => Promise<string>) | undefined;
  /** docs/specs/qa-sweep.md. Finds the QA finding of a run. Absent, no run has one. */
  qaFindings?: RunFindings | undefined;
  /** docs/specs/error-watch.md. Finds the production error of a run and of an issue. Absent, no issue has one. */
  productionErrors?: (ProductionErrorIssues & Pick<RunErrors, "ofRun">) | undefined;
  /** docs/specs/webhook-recovery.md. The GitHub redelivery pass. Absent in a test that runs no pass. */
  /** Issue #273. The check of the Linear tokens. */
  appTokens?: AppTokenActivityDependencies | undefined;
  webhookRedelivery?: WebhookRedeliveryActivityDependencies | undefined;
  /** docs/specs/host-credential-health.md. The scheduled test of the host credentials. Absent in a test that runs no pass. */
  hostCredentialTests?: HostCredentialTestPassDependencies | undefined;
  /** docs/specs/retro-agent.md. The stores and ports of the retro activities. Absent in a test that runs no retro. */
  retro?: RetroActivityDependencies | undefined;
  /**
   * docs/specs/refiner-context-search.md. The context gateway store and the base URL at which a
   * sandbox reaches it (docs/specs/sandbox-url.md). Absent, a refiner session gets no gateway and no work sprite reaches the API.
   */
  contextGateway?: { sandboxUrl: string; store: Pick<PrismaContextGatewayStore, "open" | "end" | "recordHits" | "reads"> } | undefined;
  /** docs/specs/self-retro.md. The stores and ports of the self retro. Absent in a test that runs none. */
  selfRetro?: SelfRetroActivityDependencies | undefined;
  /** docs/specs/sandbox-memory-and-size.md. Starts the setup run after a sandbox fault of a run. */
  onSandboxFault?: SandboxFaultSink;
  /** docs/specs/drain-mode.md. True while drain mode is on. Absent means never. */
  drainModeOn?: () => Promise<boolean>;
  /**
   * docs/specs/cost-limits.md. The held line of a product whose monthly budget is spent, else null.
   * Absent means never spent.
   */
  budgetHeldLine?: (productId: string) => Promise<string | null>;
  /** docs/specs/host-credentials.md. The host credentials of each product. Absent means none. */
  hostCredentials?: {
    access: (tenantId: string, productId: string, checkoutRepositories: readonly string[]) => Promise<HostCredentialAccess>;
    hosts: (tenantId: string, productId: string) => Promise<string[]>;
    key: (tenantId: string, productId: string) => Promise<string[]>;
    bindings: CredentialBindingStore;
    /** docs/specs/private-stack-onboarding.md. What already covers a derived host. Absent means only the ecosystem list. */
    coverage?: (tenantId: string, productId: string) => Promise<DerivedHostCoverage>;
  };
  /** docs/specs/registry-mapping.md. The registry mappings of each product. Absent means none. */
  registryMappings?: RegistryMappingSource | undefined;
  runs: RunRepository;
  /** docs/specs/release-0-1-0.md, DI-15.13. The maxConcurrentRuns slots of each Product. */
  runSlots: RunSlots;
  products: ProductRegistry;
  repositories: RepositoryRegistry;
  agentSession: AgentSessionPort;
  workItems: WorkItemPort;
  sandboxManager: SandboxManager;
  sandbox: Sandbox;
  /**
   * docs/specs/sandbox-provider-spillover.md. Picks the sandbox provider of a run or a setup. A
   * worker without it runs every sandbox on the default provider.
   */
  providerSelector?: SandboxProviderSelector | undefined;
  failover?: ProviderFailover | undefined;
  /** The ids of the enabled sandbox providers whose adapter builds. A build-ahead builds on each. */
  sandboxProviderIds?: (() => Promise<string[]>) | undefined;
  buildAheadFailures?: BuildAheadFailureStore | undefined;
  /** The name of a sandbox provider, for the proof pack. */
  sandboxProviderName?: ((providerId: string) => Promise<string | null>) | undefined;
  runners: AgentRunnerRegistry;
  executions: AgentExecutionRepository;
  /** docs/specs/agent-session-usage-and-hangs.md. One row per agent session, with its usage. */
  sessions: AgentSessionStore;
  /** docs/specs/run-speed.md. One row per stage of a run. */
  stages?: RunStageStore | undefined;
  /** docs/specs/run-diagnostics.md. The writer of run events. */
  events?: RunEventRecorder | undefined;
  /** Issue 242. The session pulses, for the progress post of a long session. */
  pulses?: SessionPulseReader | undefined;
  secrets: SecretStore;
  evidence: EvidenceStore;
  redactor: Redactor;
  reaper: SpriteReaper;
  refinement: RefinementEngine;
  contextResolver: ContextResolver;
  contextContracts: ContextContractStore;
  contextSources: ContextSourceProvider;
  /** docs/specs/external-context-delivery.md. The configured sources the work sprite delivery reads. */
  contextDelivery?: ContextDeliverySourceProvider | undefined;
  validationContracts: ValidationContractStore;
  /** docs/specs/test-review.md, DI-21.568. Which runs make a removal that a test review found. */
  testRemovals: TestRemovalLookup;
  /** docs/specs/pr-review-merge-and-deploy.md, D1. The passing Validation Plans and the contract adoption. */
  validationPlans?: ValidationPlanStore | undefined;
  /** docs/specs/proof-without-a-page.md. The base outcome of each check. Absent keeps none. */
  baseOutcomes?: BaseOutcomeStore | undefined;
  repositoryReader: RepositoryReader;
  browser: BrowserDriver;
  httpValidationFetch: HttpValidationFetch;
  previewProbe: ReadinessProbe;
  evidenceStorage: EvidenceStorage;
  validationResults: ValidationResultStore;
  reviewFindings: ReviewFindingStore;
  /** SDD section 46 step 9. The credential of the Project builds the port for each Run. */
  pullRequests: (token: string) => PullRequestPort;
  gitAuthor: () => Promise<{ name: string; email: string }>;
  logger: Logger;
  /**
   * Mints every GitHub installation token Factoree needs: the read-only clone credential, the
   * discovery read, and the write credential of a publish. One provider, one credential path.
   */
  tokens: GitHubTokenProvider;
  /** The read side of repository discovery. `syncInstallationWorkflow` lists an installation's repositories through it. */
  discoveryClient: RepositoryDiscoveryClient;
  /** docs/specs/setup-speed-and-history.md. Reads the files a setup input key needs. */
  repositoryFiles?: RepositoryFileReader | undefined;
  /** docs/specs/setup-speed-and-history.md. The warm snapshots a setup session sandbox starts from. */
  warmSnapshots?: Pick<WarmSnapshotStore, "find"> | undefined;
  /** Turns one repository's `.factoree/config.yaml` declaration into rows. */
  discoveryService: DiscoveryService;
  /** docs/specs/run-speed.md. The clone URL base of the install, for a build-ahead. */
  repositoryBaseUrl: () => Promise<string>;
  /** docs/specs/skill-registry.md. The skills of each run, and the adapter of each skill source. */
  skills?: RunSkillStore | undefined;
  skillRegistries?: SkillRegistryFactory | undefined;
  organizationSkills?: OrganizationSkillsFactory | undefined;
  /** docs/specs/run-recovery.md. The facts of a failed run, for its failure post. */
  runViews?: RunViewReader | undefined;
  /** docs/specs/unattended-runs.md. The recovery run of a failed run. */
  recoveryRuns?: RecoveryRunPorts | undefined;
  /**
   * docs/specs/draft-of-failed-run.md. The facts and the record of a draft of a failed run. A
   * worker without it refuses every draft and offers none.
   */
  drafts?: RunDraftStore | undefined;
  /** docs/specs/repository-setup-and-services.md. The setup rows. */
  setups?: RepositorySetupStore | undefined;
  setupMarks?: RepositorySetupMarks | undefined;
  /** docs/specs/setup-app-change-issues.md. The app-change issues, the Linear port of a tenant, and a pull request state. */
  appChangeIssues?: AppChangeIssueStore | undefined;
  linearIssues?: ((tenantId: string) => Promise<AppChangeIssuePort>) | undefined;
  pullRequestState?: ((slug: string, number: number, githubInstallationId: string) => Promise<"open" | "merged" | "closed" | null>) | undefined;
  /**
   * docs/specs/work-item-images-and-links.md. The Linear and GitHub reads of the comments, the
   * images and the links of an issue, the hosts of the configured sources, and the vision check
   * of the role models. A worker without them reads only the description.
   */
  workItemContent?: WorkItemContentPort | undefined;
  contextConfigurations?: Pick<ContextSourceConfigurationStore, "list"> | undefined;
  vision?: ((tenantId: string, productId: string, imageCount: number) => Promise<string | null>) | undefined;
  /**
   * docs/specs/egress-honesty-and-issue-status.md. The Linear status port of a tenant. A worker
   * without it moves no issue status.
   */
  issueStatus?: ((tenantId: string) => Promise<IssueStatusPort>) | undefined;
  /**
   * docs/specs/pr-review-merge-and-deploy.md. The published pull requests, and the close that moves
   * the issue of the origin run. A worker without them records no pull request, so the run starts no
   * PR workflow.
   */
  publishedPullRequests?: PullRequestStore | undefined;
  pullRequestClose?: Pick<PullRequestCloseHandler, "closeOfRecord" | "afterFailedDeploy"> | undefined;
  /** docs/specs/pr-review-merge-and-deploy.md. The GitHub calls of the L4 merge. A worker without them turns on no auto-merge. */
  autoMerge?: AutoMergePort | undefined;
  /**
   * docs/specs/pr-review-merge-and-deploy.md, slice 3. The review reads and replies of the PR
   * follow-up runs. A worker without them starts no PR follow-up run.
   */
  pullRequestReviews?: PullRequestReviewPort | undefined;
  /** docs/specs/pr-feedback-loop.md. The slug of Factoree's own GitHub App, from the install settings. */
  factoreeAppSlug?: (() => Promise<string | null>) | undefined;
  /** docs/specs/sayso-early-review.md. The Sayso of the install, or null with no connection. Absent means none. */
  sayso?: (() => Promise<InstallSayso | null>) | undefined;
  /** docs/specs/self-retro.md, DI-21.434. Keeps the dropped review app findings. Absent in a test. */
  triageDrops?: PullRequestActivityDependencies["triageDrops"];
  /** docs/specs/pr-comments.md, DI-21.463. The decisions the PR workflow of another member of a change set holds. */
  heldDecisionsOf?: PullRequestActivityDependencies["heldDecisionsOf"];
  /** docs/specs/pr-review-merge-and-deploy.md, slice 5. The deploy reads. A worker without them reports no deploy. */
  deploys?: DeployPort | undefined;
  /** docs/specs/change-sets.md, slices 8 and 9. The pull requests of a change set. A worker without them knows no set. */
  changeSets?: ChangeSetStore | undefined;
  /** docs/specs/change-sets.md, slice 8. The `factoree/change-set` commit status. A worker without it sets none. */
  commitStatuses?: CommitStatusPort | undefined;
  /** docs/specs/pr-live-state.md. The `Factoree` state check of each pull request head. A worker without it writes none. */
  stateChecks?: StateCheckPort | undefined;
  /** The product page of the Factoree UI, which a missing-host post names. */
  productPageUrl?: ((productId: string) => string) | undefined;
  /** docs/specs/run-diagnostics.md. The Run page of a run, linked from its failure post. */
  runPageUrl?: ((runId: string) => string) | undefined;
  /** docs/specs/commit-format.md. Where the refinement keeps the frozen change type of a run. Absent keeps none. */
  commitTypes?: Pick<CommitTypeStore, "record"> | undefined;
  /** docs/specs/commit-format.md. What a commit subject reads. Absent keeps the default subject. */
  commitFormat?: CommitFormatSources | undefined;
  /**
   * docs/specs/pr-body-for-humans.md, DI-21.217. Reads and writes pull request bodies, with a token
   * per call. A worker without it leaves each pull request with its first body.
   */
  pullRequestBodies?: Pick<PullRequestPort, "body" | "updateBody"> | undefined;
}

/** A worker without the work item reads finds no comment, no image and no link. */
const NO_WORK_ITEM_CONTENT: WorkItemContentPort = {
  comments: () => Promise.resolve([]),
  downloadImage: () => Promise.reject(new Error("this worker holds no Linear image reader")),
  linearIssue: () => Promise.reject(new Error("this worker holds no Linear issue reader")),
  github: () => Promise.reject(new Error("this worker holds no GitHub link reader")),
};

const NO_APP_CHANGE_STORE: AppChangeIssueStore = {
  create: () => Promise.reject(new Error("this worker holds no app-change issue store")),
  listForRepository: () => Promise.reject(new Error("this worker holds no app-change issue store")),
  setOutcome: () => Promise.reject(new Error("this worker holds no app-change issue store")),
  latestRun: () => Promise.reject(new Error("this worker holds no app-change issue store")),
};

/** A worker built without the draft store knows no run, so it refuses every draft and offers none. */
const NO_DRAFT_STORE: RunDraftStore = {
  facts: () => Promise.resolve(null),
  subject: () => Promise.resolve(null),
  recordRequest: () => Promise.reject(new Error("this worker holds no draft store")),
  markPublished: () => Promise.reject(new Error("this worker holds no draft store")),
};

/** A worker built without the pull request store records no pull request and takes no event. */
const NO_PULL_REQUEST_STORE: PullRequestStore = {
  recordPublished: () => Promise.reject(new Error("this worker holds no pull request store")),
  find: () => Promise.reject(new Error("this worker holds no pull request store")),
  findByNumber: () => Promise.reject(new Error("this worker holds no pull request store")),
  findByCommit: () => Promise.reject(new Error("this worker holds no pull request store")),
  recordEvent: () => Promise.reject(new Error("this worker holds no pull request store")),
  markClosed: () => Promise.reject(new Error("this worker holds no pull request store")),
  steeringFacts: () => Promise.reject(new Error("this worker holds no pull request store")),
  setAutoMerge: () => Promise.reject(new Error("this worker holds no pull request store")),
  listAutoMergeUnavailable: () => Promise.reject(new Error("this worker holds no pull request store")),
  originFacts: () => Promise.reject(new Error("this worker holds no pull request store")),
  markReviewerHandled: () => Promise.reject(new Error("this worker holds no pull request store")),
  addAnsweredFingerprints: () => Promise.reject(new Error("this worker holds no pull request store")),
  addContestedFindings: () => Promise.reject(new Error("this worker holds no pull request store")),
  markReviewAppNotice: () => Promise.reject(new Error("this worker holds no pull request store")),
  countReviewerFollowUp: () => Promise.reject(new Error("this worker holds no pull request store")),
  markBringCurrentTried: () => Promise.reject(new Error("this worker holds no pull request store")),
  recordBaseFollowUp: () => Promise.reject(new Error("this worker holds no pull request store")),
  baseFollowUpOutcome: () => Promise.reject(new Error("this worker holds no pull request store")),
  markConflictNotice: () => Promise.reject(new Error("this worker holds no pull request store")),
  listOpenByBase: () => Promise.reject(new Error("this worker holds no pull request store")),
  listOpenByAgentSession: () => Promise.reject(new Error("this worker holds no pull request store")),
  listEvents: () => Promise.reject(new Error("this worker holds no pull request store")),
  listMergedForDeploy: () => Promise.reject(new Error("this worker holds no pull request store")),
  listDeploys: () => Promise.reject(new Error("this worker holds no pull request store")),
  recordDeploy: () => Promise.reject(new Error("this worker holds no pull request store")),
  setDeployIssueMove: () => Promise.reject(new Error("this worker holds no pull request store")),
  openDeployFailure: () => Promise.reject(new Error("this worker holds no pull request store")),
  markDeployFollowedUp: () => Promise.reject(new Error("this worker holds no pull request store")),
};

const NO_REVIEWS_REASON = "this worker holds no GitHub review port";

/** A worker built without the review port starts no PR follow-up run, and the PR workflow logs it. */
const NO_REVIEWS: PullRequestReviewPort = {
  review: () => Promise.reject(new Error(NO_REVIEWS_REASON)),
  canWrite: () => Promise.reject(new Error(NO_REVIEWS_REASON)),
  reply: () => Promise.reject(new Error(NO_REVIEWS_REASON)),
  comment: () => Promise.reject(new Error(NO_REVIEWS_REASON)),
  reviews: () => Promise.reject(new Error(NO_REVIEWS_REASON)),
  checksOnCommit: () => Promise.reject(new Error(NO_REVIEWS_REASON)),
  annotations: () => Promise.reject(new Error(NO_REVIEWS_REASON)),
  reviewThreads: () => Promise.reject(new Error(NO_REVIEWS_REASON)),
  jobLog: () => Promise.reject(new Error(NO_REVIEWS_REASON)),
  react: () => Promise.reject(new Error(NO_REVIEWS_REASON)),
  unreact: () => Promise.reject(new Error(NO_REVIEWS_REASON)),
  conversationComment: () => Promise.reject(new Error(NO_REVIEWS_REASON)),
  lineComment: () => Promise.reject(new Error(NO_REVIEWS_REASON)),
  lineComments: () => Promise.reject(new Error(NO_REVIEWS_REASON)),
  commentBodies: () => Promise.reject(new Error(NO_REVIEWS_REASON)),
  changedFiles: () => Promise.reject(new Error(NO_REVIEWS_REASON)),
};

const NO_AUTO_MERGE_REASON = "this worker holds no GitHub auto-merge port";

/** A worker built without the auto-merge port refuses the L4 merge, and the PR workflow logs it. */
const NO_AUTO_MERGE: AutoMergePort = {
  pullRequest: () => Promise.reject(new Error(NO_AUTO_MERGE_REASON)),
  gate: () => Promise.reject(new Error(NO_AUTO_MERGE_REASON)),
  reviews: () => Promise.reject(new Error(NO_AUTO_MERGE_REASON)),
  enable: () => Promise.reject(new Error(NO_AUTO_MERGE_REASON)),
  disable: () => Promise.reject(new Error(NO_AUTO_MERGE_REASON)),
  behindBy: () => Promise.reject(new Error(NO_AUTO_MERGE_REASON)),
  merge: () => Promise.reject(new Error(NO_AUTO_MERGE_REASON)),
};

const NO_DEPLOYS_REASON = "this worker holds no GitHub deployment port";

/** A worker built without the deployment port reports no deploy, and the PR workflow logs it. */
const NO_DEPLOYS: DeployPort = {
  contains: () => Promise.reject(new Error(NO_DEPLOYS_REASON)),
  previousSuccess: () => Promise.reject(new Error(NO_DEPLOYS_REASON)),
};

const NO_CHANGE_SETS_REASON = "this worker holds no change set store";

/** A worker built without the change set store refuses every set read. */
const NO_CHANGE_SETS: ChangeSetStore = {
  changeSetOfPullRequest: () => Promise.reject(new Error(NO_CHANGE_SETS_REASON)),
  changeSetOfRun: () => Promise.reject(new Error(NO_CHANGE_SETS_REASON)),
  markChangeSetStatus: () => Promise.reject(new Error(NO_CHANGE_SETS_REASON)),
  changeSetLock: () => Promise.reject(new Error(NO_CHANGE_SETS_REASON)),
  acquireChangeSetLock: () => Promise.reject(new Error(NO_CHANGE_SETS_REASON)),
  releaseChangeSetLock: () => Promise.reject(new Error(NO_CHANGE_SETS_REASON)),
  recordCheckedHead: () => Promise.reject(new Error(NO_CHANGE_SETS_REASON)),
  recordCheckFiles: () => Promise.reject(new Error(NO_CHANGE_SETS_REASON)),
};

/** A worker built without the commit status port sets no `factoree/change-set` status. */
const NO_COMMIT_STATUSES: CommitStatusPort = {
  setStatus: () => Promise.reject(new Error("this worker holds no GitHub commit status port")),
};

/** A worker built without the file reader refuses a setup, and runs every other activity. */
const NO_FILE_READER: RepositoryFileReader = {
  readFile: () => Promise.reject(new Error("this worker holds no repository file reader")),
  headSha: () => Promise.reject(new Error("this worker holds no repository file reader")),
};

/** A worker built without the setup store refuses a setup activity, and runs every other one. */
const NO_SETUP_STORE: RepositorySetupStore = {
  create: () => Promise.reject(new Error("this worker holds no setup store")),
  findById: () => Promise.reject(new Error("this worker holds no setup store")),
  latestByProduct: () => Promise.reject(new Error("this worker holds no setup store")),
  previousWithReport: () => Promise.reject(new Error("this worker holds no setup store")),
  unsettledPullRequests: () => Promise.reject(new Error("this worker holds no setup store")),
  latestEnded: () => Promise.reject(new Error("this worker holds no setup store")),
  listForRepository: () => Promise.reject(new Error("this worker holds no setup store")),
  update: () => Promise.reject(new Error("this worker holds no setup store")),
};

/**
 * GitHub issue 54. The long activities whose options set a heartbeat timeout. Each one heartbeats
 * every 30 seconds, so Temporal finds a dead worker in two minutes.
 *
 * GitHub issue 225. A workflow proxy with a heartbeat timeout serves `HeartbeatActivities` only, so
 * a workflow that calls an activity missing from this list through one fails the typecheck.
 */
export const HEARTBEAT_ACTIVITIES = [
  "resolveContext",
  "selectSandboxProvider",
  "prepareSandbox",
  "prepareCheckSandbox",
  "prepareTriageSandbox",
  "prepareBringCurrentSandbox",
  "deliverContextFiles",
  "verify",
  // docs/specs/proof-without-a-page.md. The base sprite, its checks and the coverage command run long.
  "prepareBaseSandbox",
  "runBaseChecks",
  "measureCoverage",
  "runOriginalTests",
  "runSetupSession",
  "proveAndPublishSetup",
  "runRetroSession",
  // docs/specs/error-watch.md. A tool read waits for its rate limit, and the rest run in a sandbox.
  "syncErrorIssues",
  "readErrorSources",
  "matchErrorRepositories",
  "measureErrorFixes",
  "prepareErrorInvestigation",
  "investigateError",
  "reproduceError",
  "runSelfRetroSession",
  // docs/specs/qa-sweep.md. Linear is read once per issue, and the rest run in a sandbox.
  "syncQaIssues",
  "prepareQaSweep",
  "mapQaAreas",
  "exploreQaArea",
  "replayQaFinding",
  "recheckQaFinding",
  "refuteQaFinding",
  // docs/specs/benchmark.md. A past run is read again from Linear, GitHub and the sources, and a sandbox is deleted.
  "listPastRuns",
  "checkPastRun",
  "startBenchmarkTrial",
  "openBenchmarkTrial",
  "finishBenchmarkTrial",
  "finishBenchmark",
  // docs/specs/pr-proof.md. A start waits for the lock of a sandbox provider, and an end deletes sandboxes.
  "startPrProof",
  "finishPrProof",
  "prepareProofSandbox",
  // docs/specs/test-review.md. Each one holds a sandbox, and the fault check runs for hours.
  "proposeTestReport",
  "measureTests",
  "proposeTestChanges",
  "checkTestProposal",
  "checkTestFaults",
  // SDD section 46. Publication clones, applies and pushes, under the heartbeat timeout of its proxy.
  "publish",
  "publishFollowUp",
  "preflightChangeSet",
  "rollbackChangeSet",
  "writeChangeSetBody",
] as const;

const createActivityTable = (dependencies: ActivityDependencies) => ({
  ...createRunActivities({
    events: dependencies.events,
    runs: dependencies.runs,
    slots: dependencies.runSlots,
    logger: dependencies.logger,
    agentSession: dependencies.agentSession,
    redactor: dependencies.redactor,
  }),
  ...createLinearActivities({ agentSession: dependencies.agentSession, workItems: dependencies.workItems, redactor: dependencies.redactor, pulses: dependencies.pulses }),
  ...createSandboxActivities({
    sandboxManager: dependencies.sandboxManager,
    sandbox: dependencies.sandbox,
    failover: dependencies.failover,
    runs: dependencies.runs,
    reaper: dependencies.reaper,
    secrets: dependencies.secrets,
    registryMappings: dependencies.registryMappings,
    redactor: dependencies.redactor,
    runners: dependencies.runners,
    logger: dependencies.logger,
    tokens: dependencies.tokens,
    stages: dependencies.stages,
    skills: dependencies.skills,
    registries: dependencies.skillRegistries,
    products: dependencies.products,
    repositories: dependencies.repositories,
    contextContracts: dependencies.contextContracts,
    contextDelivery: dependencies.contextDelivery,
    workItemContent: dependencies.workItemContent,
    evidence: dependencies.evidence,
    events: dependencies.events,
    trials: dependencies.trials,
    proofs: dependencies.prProof?.proofs,
    githubHost: dependencies.githubHost,
    ...(dependencies.contextGateway === undefined ? {} : { contextGatewayHost: new URL(dependencies.contextGateway.sandboxUrl).hostname }),
  }),
  ...createWorkItemActivities({
    content: dependencies.workItemContent ?? NO_WORK_ITEM_CONTENT,
    configurations: dependencies.contextConfigurations ?? { list: () => Promise.resolve([]) },
    sources: dependencies.contextDelivery ?? {
      configuredSourcesFor: () => Promise.reject(new Error("this worker holds no configured context source")),
    },
    githubWebUrl: dependencies.repositoryBaseUrl,
    evidence: dependencies.evidence,
    storage: dependencies.evidenceStorage,
    vision: dependencies.vision ?? (() => Promise.resolve(null)),
    logger: dependencies.logger,
    redactor: dependencies.redactor,
  }),
  ...createAgentActivities({
    events: dependencies.events,
    runners: dependencies.runners,
    sandbox: dependencies.sandbox,
    executions: dependencies.executions,
    sessions: dependencies.sessions,
    stages: dependencies.stages,
    secrets: dependencies.secrets,
    registryMappings: dependencies.registryMappings,
    redactor: dependencies.redactor,
    logger: dependencies.logger,
    evidence: dependencies.evidence,
    skills: dependencies.skills,
    registries: dependencies.skillRegistries,
  }),
  ...createRefinementActivities({
    events: dependencies.events,
    refinement: dependencies.refinement,
    productionErrors: dependencies.productionErrors,
    qaFindings: dependencies.qaFindings,
    logger: dependencies.logger,
    agent: {
      sandbox: dependencies.sandbox,
      runners: dependencies.runners,
      executions: dependencies.executions,
      sessions: dependencies.sessions,
      stages: dependencies.stages,
      secrets: dependencies.secrets,
      registryMappings: dependencies.registryMappings,
      redactor: dependencies.redactor,
    },
    ...(dependencies.contextGateway === undefined ? {} : { contextGateway: dependencies.contextGateway }),
    commitTypes: dependencies.commitTypes,
  }),
  ...createContextActivities({
    resolver: dependencies.contextResolver,
    contracts: dependencies.contextContracts,
    runs: dependencies.runs,
    logger: dependencies.logger,
    sources: dependencies.contextSources,
    repositoryReader: dependencies.repositoryReader,
    secrets: dependencies.secrets,
    tokens: dependencies.tokens,
    redactor: dependencies.redactor,
  }),
  ...createValidationActivities({
    events: dependencies.events,
    onSandboxFault: dependencies.onSandboxFault,
    contracts: dependencies.validationContracts,
    runs: dependencies.runs,
    logger: dependencies.logger,
    plans: dependencies.validationPlans,
    results: dependencies.validationResults,
    contextContracts: dependencies.contextContracts,
    userValidation: {
      sandbox: dependencies.sandbox,
      runners: dependencies.runners,
      executions: dependencies.executions,
      sessions: dependencies.sessions,
      stages: dependencies.stages,
      secrets: dependencies.secrets,
      registryMappings: dependencies.registryMappings,
      redactor: dependencies.redactor,
      browser: dependencies.browser,
      fetchImpl: dependencies.httpValidationFetch,
      probe: dependencies.previewProbe,
      evidencePersistence: createEvidencePersistence({
        evidence: dependencies.evidence,
        results: dependencies.validationResults,
        storage: dependencies.evidenceStorage,
        logger: dependencies.logger,
      }),
    },
  }),
  ...createBaseRunActivities({
    contracts: dependencies.validationContracts,
    plans: dependencies.validationPlans ?? NO_PLANS,
    baseOutcomes: dependencies.baseOutcomes ?? NO_BASE_OUTCOMES,
    runs: dependencies.runs,
    sandbox: dependencies.sandbox,
    browser: dependencies.browser,
    fetchImpl: dependencies.httpValidationFetch,
    probe: dependencies.previewProbe,
    redactor: dependencies.redactor,
    secrets: dependencies.secrets,
    registryMappings: dependencies.registryMappings,
    logger: dependencies.logger,
    stages: dependencies.stages,
    events: dependencies.events,
    runners: dependencies.runners,
    executions: dependencies.executions,
    sessions: dependencies.sessions,
    evidencePersistence: createEvidencePersistence({
      evidence: dependencies.evidence,
      results: dependencies.validationResults,
      storage: dependencies.evidenceStorage,
      logger: dependencies.logger,
    }),
  }),
  ...createOriginalTestsActivities({
    events: dependencies.events,
    onSandboxFault: dependencies.onSandboxFault,
    contracts: dependencies.validationContracts,
    testRemovals: dependencies.testRemovals,
    sandbox: dependencies.sandbox,
    redactor: dependencies.redactor,
    secrets: dependencies.secrets,
    registryMappings: dependencies.registryMappings,
    logger: dependencies.logger,
    stages: dependencies.stages,
  }),
  ...createReviewActivities({
    events: dependencies.events,
    sandbox: dependencies.sandbox,
    runners: dependencies.runners,
    executions: dependencies.executions,
    sessions: dependencies.sessions,
    stages: dependencies.stages,
    secrets: dependencies.secrets,
    registryMappings: dependencies.registryMappings,
    redactor: dependencies.redactor,
    contracts: dependencies.validationContracts,
    reviewFindings: dependencies.reviewFindings,
    logger: dependencies.logger,
  }),
  ...createPublishingActivities({
    sandbox: dependencies.sandbox,
    secrets: dependencies.secrets,
    registryMappings: dependencies.registryMappings,
    redactor: dependencies.redactor,
    runs: dependencies.runs,
    pullRequests: dependencies.pullRequests,
    gitAuthor: dependencies.gitAuthor,
    logger: dependencies.logger,
    tokens: dependencies.tokens,
    stages: dependencies.stages,
    events: dependencies.events,
    runPageUrl: dependencies.runPageUrl,
    commitFormat: dependencies.commitFormat,
  }),
  ...createProofPackActivities({
    runs: dependencies.runs,
    products: dependencies.products,
    repositories: dependencies.repositories,
    contextContracts: dependencies.contextContracts,
    validationContracts: dependencies.validationContracts,
    validationResults: dependencies.validationResults,
    baseOutcomes: dependencies.baseOutcomes ?? NO_BASE_OUTCOMES,
    evidence: dependencies.evidence,
    reviewFindings: dependencies.reviewFindings,
    agentSession: dependencies.agentSession,
    sessions: dependencies.sessions,
    storage: dependencies.evidenceStorage,
    secrets: dependencies.secrets,
    redactor: dependencies.redactor,
    logger: dependencies.logger,
    skills: dependencies.skills,
    sandboxProviderName: dependencies.sandboxProviderName,
    pullRequestBodies: dependencies.pullRequestBodies,
    runPageUrl: dependencies.runPageUrl,
    pullRequests: dependencies.publishedPullRequests,
  }),
  ...createIssueStatusActivities({
    runs: dependencies.runs,
    issues: dependencies.issueStatus ?? (() => Promise.reject(new Error("this worker holds no Linear issue status port"))),
    agentSession: dependencies.agentSession,
    logger: dependencies.logger,
  }),
  ...createDraftActivities({
    drafts: dependencies.drafts ?? NO_DRAFT_STORE,
    runs: dependencies.runs,
    agentSession: dependencies.agentSession,
    repositoryBaseUrl: dependencies.repositoryBaseUrl,
    redactor: dependencies.redactor,
    logger: dependencies.logger,
  }),
  // docs/specs/cost-limits.md. The check of the cost cap before each agent session, and the end at the cap.
  ...createCostActivities({
    sessions: dependencies.sessions,
    drafts: dependencies.drafts ?? NO_DRAFT_STORE,
    events: dependencies.events,
    logger: dependencies.logger,
  }),
  ...createRecoveryActivities({
    runPageUrl: dependencies.runPageUrl,
    runViews: dependencies.runViews,
    recoveryRuns: dependencies.recoveryRuns,
    redactor: dependencies.redactor,
    logger: dependencies.logger,
  }),
  ...createSkillRegistryActivities({
    sandbox: dependencies.sandbox,
    secrets: dependencies.secrets,
    redactor: dependencies.redactor,
    logger: dependencies.logger,
    skills: dependencies.skills,
    registries: dependencies.skillRegistries,
    organizationSkills: dependencies.organizationSkills,
  }),
  ...createVerificationActivities({
    events: dependencies.events,
    onSandboxFault: dependencies.onSandboxFault,
    sandbox: dependencies.sandbox,
    evidence: dependencies.evidence,
    secrets: dependencies.secrets,
    registryMappings: dependencies.registryMappings,
    redactor: dependencies.redactor,
    logger: dependencies.logger,
    stages: dependencies.stages,
  }),
  ...createDiscoveryActivities({
    discoveryClient: dependencies.discoveryClient,
    discoveryService: dependencies.discoveryService,
    logger: dependencies.logger,
  }),
  ...createSetupActivities({
    events: dependencies.events,
    setups: dependencies.setups ?? NO_SETUP_STORE,
    products: dependencies.products,
    sandbox: dependencies.sandbox,
    providerSelector: dependencies.providerSelector,
    runners: dependencies.runners,
    secrets: dependencies.secrets,
    registryMappings: dependencies.registryMappings,
    tokens: dependencies.tokens,
    discoveryClient: dependencies.discoveryClient,
    repositoryFiles: dependencies.repositoryFiles ?? NO_FILE_READER,
    warmSnapshots: dependencies.warmSnapshots,
    browser: dependencies.browser,
    previewProbe: dependencies.previewProbe,
    pullRequests: dependencies.pullRequests,
    gitAuthor: dependencies.gitAuthor,
    repositoryBaseUrl: dependencies.repositoryBaseUrl,
    redactor: dependencies.redactor,
    logger: dependencies.logger,
    appChangeIssues: dependencies.appChangeIssues,
    hostCredentials: dependencies.hostCredentials?.access,
    credentialBindings: dependencies.hostCredentials?.bindings,
    credentialHosts: dependencies.hostCredentials?.hosts,
    derivedHostCoverage: dependencies.hostCredentials?.coverage,
    repositories: dependencies.repositories,
    productPageUrl: dependencies.productPageUrl,
  }),
  ...createAppChangeActivities({
    setups: dependencies.setups ?? NO_SETUP_STORE,
    appChangeIssues: dependencies.appChangeIssues ?? NO_APP_CHANGE_STORE,
    products: dependencies.products,
    linearIssues: dependencies.linearIssues ?? (() => Promise.reject(new Error("this worker holds no Linear issue port"))),
    pullRequestState: dependencies.pullRequestState ?? (() => Promise.reject(new Error("this worker holds no pull request reader"))),
    logger: dependencies.logger,
  }),
  ...createProviderSelectionActivities({
    selector: dependencies.providerSelector,
    runs: dependencies.runs,
    products: dependencies.products,
    repositories: dependencies.repositories,
    discoveryClient: dependencies.discoveryClient,
    logger: dependencies.logger,
  }),
  ...createBuildAheadActivities({
    sandboxManager: dependencies.sandboxManager,
    providerIds: dependencies.sandboxProviderIds,
    failures: dependencies.buildAheadFailures,
    products: dependencies.products,
    repositories: dependencies.repositories,
    discoveryClient: dependencies.discoveryClient,
    secrets: dependencies.secrets,
    registryMappings: dependencies.registryMappings,
    tokens: dependencies.tokens,
    redactor: dependencies.redactor,
    repositoryBaseUrl: dependencies.repositoryBaseUrl,
    logger: dependencies.logger,
    setupMarks: dependencies.setupMarks,
    credentialKey: dependencies.hostCredentials?.key,
  }),
  ...createPullRequestActivities({
    pullRequests: dependencies.publishedPullRequests ?? NO_PULL_REQUEST_STORE,
    close: dependencies.pullRequestClose ?? {
      closeOfRecord: () => Promise.reject(new Error("this worker holds no pull request close handler")),
      afterFailedDeploy: () => Promise.reject(new Error("this worker holds no pull request close handler")),
    },
    logger: dependencies.logger,
    autoMerge: dependencies.autoMerge ?? NO_AUTO_MERGE,
    products: dependencies.products,
    agentSession: dependencies.agentSession,
    reviews: dependencies.pullRequestReviews ?? NO_REVIEWS,
    repositories: dependencies.repositories,
    workItems: dependencies.workItems,
    productionErrors: dependencies.productionErrors,
    repositoryBaseUrl: dependencies.repositoryBaseUrl,
    productPageUrl: dependencies.productPageUrl,
    deploys: dependencies.deploys ?? NO_DEPLOYS,
    changeSets: dependencies.changeSets ?? NO_CHANGE_SETS,
    commitStatuses: dependencies.commitStatuses ?? NO_COMMIT_STATUSES,
    ...(dependencies.factoreeAppSlug === undefined ? {} : { factoreeAppSlug: dependencies.factoreeAppSlug }),
    ...(dependencies.triageDrops === undefined ? {} : { triageDrops: dependencies.triageDrops }),
    ...(dependencies.heldDecisionsOf === undefined ? {} : { heldDecisionsOf: dependencies.heldDecisionsOf }),
    redactText: (text: string) => dependencies.redactor.redactText(text),
    stateChecks: dependencies.stateChecks,
    sayso: dependencies.sayso,
    runPageUrl: dependencies.runPageUrl,
    runIdOfWorkflow: (tenantId: string, workflowId: string) => dependencies.runs.findIdByWorkflowId(tenantId, workflowId),
    // docs/specs/pr-comments.md, DI-21.454. The run of a PR follow-up workflow, for its diagnosis.
    runOfWorkflow: async (tenantId: string, workflowId: string) => {
      const id = await dependencies.runs.findIdByWorkflowId(tenantId, workflowId);
      const run = id === null ? null : await dependencies.runs.findById(tenantId, id);
      return run === null ? null : { id: run.id, status: run.status, failureReason: run.failureReason, failureMessage: run.failureMessage ?? null };
    },
    events: dependencies.events,
  }),
  ...createSaysoActivities({
    sayso: dependencies.sayso ?? (() => Promise.resolve(null)),
    products: dependencies.products,
    sandbox: dependencies.sandbox,
    secrets: dependencies.secrets,
    redactor: dependencies.redactor,
    logger: dependencies.logger,
    events: dependencies.events,
    reviewFindings: dependencies.reviewFindings,
    pullRequests: dependencies.publishedPullRequests ?? NO_PULL_REQUEST_STORE,
    runPageUrl: dependencies.runPageUrl,
  }),
  ...(dependencies.retro === undefined ? NO_RETRO_ACTIVITIES : createRetroActivities(dependencies.retro)),
  ...(dependencies.errorWatch === undefined ? NO_ERROR_WATCH_ACTIVITIES : createErrorWatchActivities(dependencies.errorWatch)),
  ...(dependencies.qaSweep === undefined ? NO_QA_SWEEP_ACTIVITIES : createQaSweepActivities(dependencies.qaSweep)),
  ...(dependencies.prProof === undefined ? NO_PR_PROOF_ACTIVITIES : createPrProofActivities(dependencies.prProof)),
  ...(dependencies.benchmark === undefined ? NO_BENCHMARK_ACTIVITIES : createBenchmarkActivities(dependencies.benchmark)),
  ...(dependencies.testReview === undefined ? NO_TEST_REVIEW_ACTIVITIES : createTestReviewActivities(dependencies.testReview)),
  ...(dependencies.selfRetro === undefined ? NO_SELF_RETRO_ACTIVITIES : createSelfRetroActivities(dependencies.selfRetro)),
  ...(dependencies.appTokens === undefined
    ? { checkAppTokens: () => Promise.reject(new Error("this worker checks no Linear token")) }
    : createAppTokenActivities(dependencies.appTokens)),
  ...(dependencies.webhookRedelivery === undefined
    ? { redeliverGitHubWebhooks: () => Promise.reject(new Error("this worker runs no GitHub redelivery pass")) }
    : createWebhookRedeliveryActivities(dependencies.webhookRedelivery)),
  ...(dependencies.hostCredentialTests === undefined
    ? { testHostCredentials: () => Promise.reject(new Error("this worker tests no host credential")) }
    : createHostCredentialTestActivities(dependencies.hostCredentialTests)),
  /**
   * docs/specs/drain-mode.md. A PR workflow waits before it starts a run while drain mode is on: the
   * answer is true. docs/specs/cost-limits.md: it also waits while the product of the run spent its
   * monthly budget, and then the answer carries the held line. A history recorded before the
   * budget holds a boolean, and the PR workflow reads both.
   */
  async isDrainModeOn(input?: { productId: string }): Promise<boolean | { line: string }> {
    if ((await dependencies.drainModeOn?.()) ?? false) return true;
    if (input === undefined || dependencies.budgetHeldLine === undefined) return false;
    const line = await dependencies.budgetHeldLine(input.productId);
    return line === null ? false : { line };
  },
});

export const createActivities = (dependencies: ActivityDependencies) => withHeartbeats(createActivityTable(dependencies), HEARTBEAT_ACTIVITIES);

export type Activities = ReturnType<typeof createActivities>;

/** GitHub issue 225. The activities a workflow proxy with a heartbeat timeout may call. */
export type HeartbeatActivities = Pick<Activities, (typeof HEARTBEAT_ACTIVITIES)[number]>;
