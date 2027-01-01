import { PrismaSessionPulseStore } from "~/persistence/prisma/session-pulse.prisma.js";
import { readTextWithCap } from "~/adapters/http/capped-response-body.js";
import { createHostCredentialWiring, rebindGitHubTokens } from "./host-credential-wiring.js";
import { hostCredentialTester } from "~/adapters/registry/host-credential-tester.js";
import { ensureHostCredentialTestSchedule } from "~/temporal/host-credential-test-schedule.js";
import { PrismaRegistryMappingStore } from "~/persistence/prisma/registry-mapping.prisma.js";
import { PrismaCredentialBindingStore } from "~/persistence/prisma/sandbox-lease.prisma.js";
import { GITHUB_REBIND_INTERVAL_MS } from "~/domain/products/host-credentials.js";
import { PrismaRepositorySetupStore } from "~/persistence/prisma/repository-setup.prisma.js";
import { PrismaAppChangeIssueStore } from "~/persistence/prisma/app-change-issue.prisma.js";
import { openErrorTool } from "~/adapters/error-tools/index.js";
import { ProductionErrorContextSource } from "~/domain/error-watch/error-context-source.js";
import { parseErrorSandboxRunId } from "~/domain/error-watch/error-watch.js";
import { DelegationService } from "~/domain/runs/delegation-service.js";
import { LinearEvidenceStorage } from "~/adapters/linear/linear-evidence-storage.js";
import { parseQaSandboxRunId } from "~/domain/qa-sweep/qa-sweep.js";
import { isBenchmarkRunId } from "~/domain/benchmark/benchmark.js";
import type { TrialSandboxes } from "~/domain/benchmark/trial-sandbox.js";
import { GitHubPrProof } from "~/adapters/github/github-pr-proof.js";
import { isBackgroundRunId } from "~/domain/runs/background-run.js";
import { PrismaPrProofStore } from "~/persistence/prisma/pr-proof.prisma.js";
import { PrismaBenchmarkStore } from "~/persistence/prisma/benchmark.prisma.js";
import { PrismaQaSweepStore } from "~/persistence/prisma/qa-sweep.prisma.js";
import { createQaSweepScheduler } from "~/temporal/qa-sweep-schedule.js";
import { PrismaErrorWatchStore } from "~/persistence/prisma/error-watch.prisma.js";
import { createErrorWatchScheduler } from "~/temporal/error-watch-schedule.js";
import { createLinearIssues, type LinearIssueCreator } from "~/adapters/linear/linear-issues.js";
import { createLinearIssueStatus } from "~/adapters/linear/linear-issue-status.js";
import type { IssueStatusPort } from "~/domain/runs/issue-status.js";
import { PrismaRunSkillStore } from "~/persistence/prisma/run-skill.prisma.js";
import { PrismaRunViewReader } from "~/persistence/prisma/run-view.prisma.js";
import { PrismaRunDraftStore } from "~/persistence/prisma/run-draft.prisma.js";
import { SkaelRegistry } from "~/adapters/skael/skael-registry.js";
import { OrganizationSkillsRegistry } from "~/adapters/github/organization-skills-registry.js";
import { GitHubSkillProposals } from "~/adapters/github/github-skill-proposals.js";
import { Context } from "@temporalio/activity";
import { Worker } from "@temporalio/worker";
import { loadEnv, masterKeysOf, sandboxUrlOf } from "~/config/env.js";
import { createLogger } from "~/telemetry/logger.js";
import { metrics, registry, setActiveRunsSource } from "~/telemetry/metrics.js";
import { createWorkerHealth } from "~/telemetry/worker-health.js";
import { Redactor } from "~/telemetry/redaction.js";
import { createPrismaClient } from "~/persistence/prisma/client.js";
import { PrismaRunRepository } from "~/persistence/prisma/run-repository.prisma.js";
import {
  PrismaSecretStore,
  PrismaTenantRegistry,
  PrismaProductRegistry,
  PrismaRepositoryRegistry,
} from "~/persistence/prisma/product-registry.prisma.js";
import { PrismaAgentExecutionRepository } from "~/persistence/prisma/agent-execution.prisma.js";
import { PrismaAgentSessionStore } from "~/persistence/prisma/agent-session.prisma.js";
import { PrismaRunStageStore } from "~/persistence/prisma/run-stage.prisma.js";
import { PrismaRunEventStore } from "~/persistence/prisma/run-event.prisma.js";
import { PrismaEvidenceStore } from "~/persistence/prisma/evidence.prisma.js";
import { PrismaValidationResultStore } from "~/persistence/prisma/validation-result.prisma.js";
import { PrismaBaseOutcomeStore } from "~/persistence/prisma/base-outcome.prisma.js";
import { PrismaReviewFindingStore } from "~/persistence/prisma/review-finding.prisma.js";
import { PlaywrightBrowserDriver } from "~/adapters/browser/playwright/playwright-browser-driver.js";
import { createEvidenceStorage } from "~/adapters/evidence/evidence-storage-factory.js";
import { createLinearFileUploadApi } from "~/adapters/linear/linear-evidence-storage.js";
import type { HttpValidationFetch } from "~/domain/validation/http-validation.js";
import type { ReadinessProbe } from "~/domain/runs/preview.js";
import { KILN_RUNNER_BIN, templateServes } from "~/adapters/sandbox/kiln/kiln-sandbox.js";
import { kilnSandboxSize } from "~/domain/settings/install-settings.js";
import { SettingsSandbox } from "~/adapters/sandbox/settings-sandbox.js";
import { PrismaBackgroundLeases, PrismaSandboxLeaseStore } from "~/persistence/prisma/sandbox-lease.prisma.js";
import { PrismaSandboxProviderStore } from "~/persistence/prisma/sandbox-provider.prisma.js";
import { PrismaBuildAheadFailureStore } from "~/persistence/prisma/build-ahead-failure.prisma.js";
import { SandboxProviderSelector } from "~/domain/runs/provider-selection.js";
import { sandboxMinimumOfRepositories } from "~/domain/runs/sandbox-minimum.js";
import { PrismaRunSlots } from "~/persistence/prisma/run-slots.prisma.js";
import { PrismaInstallSettingsStore } from "~/persistence/prisma/install-settings.prisma.js";
import type { AgentSessionSettings, SessionSettingsSubject } from "~/adapters/runners/cli-agent-runner.js";
import { PrismaWarmSnapshotStore } from "~/persistence/prisma/warm-snapshot.prisma.js";
import { buildAgentRunnerRegistry } from "~/adapters/runners/registry.js";
import { SandboxManager } from "~/domain/runs/sandbox-manager.js";
import { SpriteReaper } from "~/domain/runs/sprite-reaper.js";
import { createLinearAgentClient } from "~/adapters/linear/linear-agent-client.js";
import { GitRepositoryReader } from "~/adapters/github/git-repository-reader.js";
import { GitHubPullRequests } from "~/adapters/github/github-pull-requests.js";
import { GitHubAutoMerge } from "~/adapters/github/github-auto-merge.js";
import { PrismaCommitTypeStore } from "~/persistence/prisma/commit-type.prisma.js";
import { GitHubDeployments } from "~/adapters/github/github-deployments.js";
import { GitHubPullRequestReviews } from "~/adapters/github/github-pull-request-reviews.js";
import { GitHubAppTokenProvider } from "~/adapters/github/app-token-provider.js";
import { RefinementEngine } from "~/domain/refinement/refinement-engine.js";
import { ContextResolver } from "~/domain/context/context-resolver.js";
import { LinearContextSource } from "~/domain/context/linear-source.js";
import { RepositoryContextSource } from "~/domain/context/repository-source.js";
import { McpJsonRpcClient } from "~/adapters/mcp/mcp-json-rpc-client.js";
import { GitHubRepositoryInstallations } from "~/adapters/github/repository-installation.js";
import { ConfiguredContextSourceProvider } from "~/domain/context/context-source-provider.js";
import { contextSourceFactories } from "./context-source-factories.js";
import { PrismaContextGatewayStore } from "~/persistence/prisma/context-gateway.prisma.js";
import type { ContextSourceSecretReader } from "~/domain/context/context-source-provider.js";
import { PrismaContextContractStore } from "~/persistence/prisma/context-contract.prisma.js";
import { PrismaValidationContractStore } from "~/persistence/prisma/validation-contract.prisma.js";
import { PrismaContextSourceConfigurationStore } from "~/persistence/prisma/context-source-configuration.prisma.js";
import { createActivities } from "~/activities/index.js";
import { createDraftActivities } from "~/activities/draft.activities.js";
import { createRecoveryActivities } from "~/activities/recovery.activities.js";
import { createBuildAheadRequester, createHeldDecisionsReader, createRepositorySetupStarter, createTemporalClient, createTemporalWorkflowStarter, createWorkerConnection } from "~/temporal/connection.js";
import { createSetupAfterFault } from "~/domain/setup/setup-after-fault.js";
import { BuildAheadTrigger, setBuildAheadRequest } from "~/domain/runs/build-ahead.js";
import { parseWorkflowId } from "~/temporal/workflow-id.js";
import type { AgentSessionPort, WorkItemPort } from "~/domain/runs/ports.js";
import { LinearTokenProvider } from "~/domain/products/linear-token-provider.js";
import { githubApiBaseUrl, githubAppCredentials, githubBaseUrl, linearOAuthFromSettings, saysoFromSettings } from "./install-wiring.js";
import { createRunWaits } from "./blocker-wait-wiring.js";
import { createRecoverySweepPass } from "./recovery-sweep-wiring.js";
import { PullRequestCloseHandler } from "~/domain/runs/pull-request-close.js";
import { PrismaWebhookLog } from "~/persistence/prisma/webhook-log.prisma.js";
import { PrismaPullRequestStore } from "~/persistence/prisma/pull-request-store.prisma.js";
import { GitHubCommitStatuses } from "~/adapters/github/github-commit-statuses.js";
import { GitHubStateCheck } from "~/adapters/github/github-state-check.js";
import { GitHubRepositoryDiscoveryClient } from "~/adapters/github/repository-discovery-client.js";
import { TenantScopedLinearTeamLookup } from "~/adapters/linear/team-lookup-by-tenant.js";
import { DiscoveryService } from "~/domain/products/discovery-service.js";
import { buildInfo } from "~/config/build-info.js";
import { checkOpenRunsReplay } from "~/temporal/upgrade-check.js";
import { isAgentRunnerName, resolveRole } from "~/domain/products/agent-settings.js";
import { ModelCatalogService } from "~/domain/products/model-catalog-service.js";
import { opencodeModelsFileOf, opencodeProviderConfigOf } from "~/domain/products/model-catalog.js";
import { PrismaModelCatalogStore } from "~/persistence/prisma/model-catalog.prisma.js";
import { renderVisionFailure, roleModelsOf, visionGaps } from "~/domain/products/model-vision.js";
import type { WorkItemContentPort } from "~/domain/context/work-item-content.js";
import { createLinearWorkItemReader } from "~/adapters/linear/linear-work-item-content.js";
import { GitHubWorkItemLinks } from "~/adapters/github/github-work-item-links.js";
import { createModelsDevSource } from "~/adapters/models-dev/models-dev-source.js";
import { PrismaRetroGatewayStore, PrismaRetroSettingsStore, PrismaRetroStore, PrismaSignalSourceStore, PrismaTranscriptStore } from "~/persistence/prisma/retro.prisma.js";
import { effectiveEvidenceStore, effectiveExaKey } from "~/domain/settings/install-settings.js";
import { PrismaStoredArtifactStore } from "~/persistence/prisma/stored-artifact.prisma.js";
import { S3EvidenceStorage } from "~/adapters/evidence/s3-evidence-storage.js";
import { PrismaTestReviewStore } from "~/persistence/prisma/test-review.prisma.js";
import { parseTestReviewSandboxRunId } from "~/domain/test-review/test-review.js";
import { parseRetroSessionRunId, resolveRetroRole } from "~/domain/retro/retro-settings.js";
import { completeBucket, effectiveBucket } from "~/domain/retro/transcript.js";
import { S3ObjectStore, type ObjectStore } from "~/adapters/s3/s3-object-store.js";
import type { TranscriptSink } from "~/adapters/runners/cli-agent-runner.js";
import { createRetroScheduler } from "~/temporal/retro-schedule.js";
import { createSelfRetroScheduler } from "~/temporal/self-retro-schedule.js";
import { PrismaSelfRetroSettingsStore, PrismaSelfRetroStore, PrismaTriageDropStore } from "~/persistence/prisma/self-retro.prisma.js";
import { parseSelfRetroSessionRunId, SELF_RETRO_DEFAULT_RUNNER } from "~/domain/self-retro/self-retro-settings.js";
import { readFile } from "node:fs/promises";
import { createRereadWakeSender, ensureGitHubRedeliverySchedule } from "~/temporal/github-redelivery-schedule.js";
import { ensureAppTokenSchedule } from "~/temporal/app-token-schedule.js";
import { linearAcceptsToken, listLinearPeople } from "~/adapters/linear/linear-app-flows.js";
import { PrismaRereadWakeStore } from "~/persistence/prisma/reread-wake.prisma.js";
import { PrismaWebhookHealthStore } from "~/persistence/prisma/webhook-health.prisma.js";
import { GitHubAppWebhookDeliveries } from "~/adapters/github/app-webhook-deliveries.js";

// docs/specs/release-0-1-0.md. `factoree --version` answers before the environment loads, so it
// works with no configuration.
if (process.argv.includes("--version")) {
  process.stdout.write(`factoree ${buildInfo.version} (commit ${buildInfo.commit}, built ${buildInfo.buildDate})\n`);
  process.exit(0);
}

const env = loadEnv();
// docs/specs/operations-and-key-rotation.md. The current key, then the old key during a rotation.
const masterKeys = masterKeysOf(env);
// docs/specs/release-0-1-0.md. The master key is the one secret of the environment. Every
// credential the install settings decrypt joins the redactor when it is read.
const redactor = new Redactor([...masterKeys]);
const logger = createLogger({ level: env.FACTOREE_LOG_LEVEL, redactor });
const prisma = createPrismaClient(env.FACTOREE_DATABASE_URL);
const settings = new PrismaInstallSettingsStore(prisma, masterKeys, (value) => redactor.addSecret(value));
const tenants = new PrismaTenantRegistry(prisma, masterKeys);
const products = new PrismaProductRegistry(prisma);
const repositories = new PrismaRepositoryRegistry(prisma);

// A Linear access token lives for twenty-four hours. The provider refreshes it before it expires
// and writes the new pair back, so a worker that runs for weeks needs no daily hand-over. Without
// the client credentials it can only report the expiry, so the operator learns what to configure.
const linearTokens = new LinearTokenProvider({
  tenants,
  oauth: linearOAuthFromSettings(settings),
  logger,
});
const runs = new PrismaRunRepository(prisma);

// SDD section 31 and docs/specs/release-0-1-0.md. The install settings name the provider. The
// adapter reads them before each new sandbox, so a provider change needs no restart. The local
// adapter cannot enforce an egress policy, so SandboxManager accepts it only under the opt in of
// FACTOREE_UNSAFE_LOCAL_SANDBOX, which the settings check as well.
const localSandboxAllowed = env.FACTOREE_UNSAFE_LOCAL_SANDBOX === "1";
// DI-15.14. Every create takes a slot of the maxLive of its provider, across all workers.
// docs/specs/sandbox-provider-spillover.md. The install lists several providers. A run is pinned to
// one, and holds its slots there from start to end.
const sandboxProviders = new PrismaSandboxProviderStore(prisma, masterKeys, (value) => redactor.addSecret(value));
const leases = new PrismaSandboxLeaseStore(prisma);
const buildAheadFailures = new PrismaBuildAheadFailureStore(prisma);
const sandbox = new SettingsSandbox({
  settings: async () => ({ ...(await settings.read()).sandbox, providers: await sandboxProviders.list() }),
  allowLocal: localSandboxAllowed,
  localRoot: env.FACTOREE_SANDBOX_LOCAL_ROOT,
  leases,
  logger,
  onEvicted: (victim) => metrics.sandboxesDestroyed.inc({ adapter: victim.adapter, reason: "LIMIT" }),
  // The worker shutdown aborts it too, after its grace time.
  stopSignal: () => {
    try {
      return Context.current().cancellationSignal;
    } catch {
      return undefined;
    }
  },
});
const providerSelector = new SandboxProviderSelector({
  refresh: () => sandbox.refresh(),
  providers: () => sandbox.providerSettings(),
  capabilities: (providerId) => sandbox.adapterOf(providerId)?.capabilities ?? null,
  usage: () => leases.usage(),
  hold: (providerId, runId, count, minimum) => sandbox.hold(providerId, runId, count, minimum),
  releaseHolds: (runId) => leases.releaseHolds(runId),
  heldProviderOf: (runId) => leases.heldProviderOf(runId),
  waitingProviderOf: (runId) => leases.waitingProviderOf(runId),
  failedBuildAheads: (tenantId, repositoryUrl) => buildAheadFailures.failedProviders(tenantId, repositoryUrl),
});
/** The enabled providers whose adapter builds. A build-ahead builds a warm snapshot on each. */
const usableProviderIds = async (): Promise<string[]> => {
  await sandbox.refresh();
  return sandbox
    .providerSettings()
    .filter((provider) => provider.enabled && sandbox.adapterOf(provider.id) !== null)
    .map((provider) => provider.id);
};
try {
  await sandbox.refresh();
} catch (error) {
  // A worker may start before setup stores a provider. The first Run reads the settings again.
  logger.warn("the sandbox provider is not configured yet", { step: "boot", error: String(error) });
}

const warmSnapshots = new PrismaWarmSnapshotStore(prisma);
// docs/specs/run-speed.md. One row per stage of each run.
const stages = new PrismaRunStageStore(prisma);
// docs/specs/run-diagnostics.md. The faults and the Factoree decisions of each run and setup run.
const events = { store: new PrismaRunEventStore(prisma), redactor, logger };
// docs/specs/host-credentials.md. The secrets and the token provider are built further down, and
// a credential is read only when a sandbox is prepared.
const hostCredentials = createHostCredentialWiring({ prisma, secrets: () => secrets, tokens: () => githubTokens });
const credentialBindings = new PrismaCredentialBindingStore(prisma);
// docs/specs/sandbox-memory-and-size.md. A sandbox fault of a run starts a setup run of the
// repository. The Temporal client is built further down, before the first run prepares a sandbox.
const onSandboxFault = createSetupAfterFault({
  setups: new PrismaRepositorySetupStore(prisma),
  repository: async (tenantId, fullName) => {
    const row = await repositories.findByFullName(tenantId, fullName);
    return row === null ? null : { productId: row.productId, githubInstallationId: row.githubInstallationId };
  },
  primaryRepositoryOf: async (runId) =>
    (await prisma.runTarget.findFirst({ where: { runId }, orderBy: { createdAt: "asc" }, select: { repository: { select: { fullName: true } } } }))?.repository
      .fullName ?? null,
  startSetup: (input) => createRepositorySetupStarter(blockerClient, env.FACTOREE_TEMPORAL_TASK_QUEUE)(input),
  logger,
});
// docs/specs/registry-mapping.md. The registry mappings of each product.
const registryMappings = new PrismaRegistryMappingStore(prisma).forSandboxes();
const sandboxManager = new SandboxManager({
  sandbox,
  registryMappings,
  // docs/specs/sandbox-memory-and-size.md. The size each sandbox of a repository needs.
  sandboxMinimum: (tenantId, repositoryUrls) => sandboxMinimumOfRepositories(repositories, tenantId, repositoryUrls),
  logger,
  warmSnapshots,
  stages,
  events,
  hostCredentials: hostCredentials.access,
  credentialBindings,
  // docs/specs/proof-pack-and-visual-evidence.md. The install script was proven on the Sprite image.
  // The sandbox name is the provider id, so the type of the provider decides.
  installBrowserTools: (sandboxName) =>
    (sandbox.providerSettings().find((provider) => provider.id === sandboxName)?.type ?? sandboxName) === "fly-sprites",
  ...(localSandboxAllowed ? { allowUnenforcedNetwork: true } : {}),
  // docs/specs/change-sets.md, DI-21.136. A change set with no set snapshot asks for its build-ahead.
  // The client exists before the first run prepares a sandbox.
  requestSetBuildAhead: (request) => createBuildAheadRequester(blockerClient, env.FACTOREE_TEMPORAL_TASK_QUEUE)(setBuildAheadRequest(request)),
  // docs/specs/change-sets.md, DI-21.148. The build-ahead of a set starts each wired group once.
  // The probe is defined below, and the manager reads it only when a sandbox is prepared.
  previewProbe: (url) => previewProbe(url),
  redactor,
  onSandboxFault,
});

// docs/specs/claude-code-runner.md. The Product of the Run holds the runner, the model and the
// effort of each role, and the silence limit. The worker reads them when a session starts, so a
// change applies to the next session with no restart. A session on a runner other than the one
// its role resolves to, from a run that started before a change, runs at the CLI defaults: a
// model of one runner means nothing to the other.
const modelCatalog = new ModelCatalogService({ store: new PrismaModelCatalogStore(prisma), source: createModelsDevSource(), logger });

// docs/specs/retro-agent.md. The retro settings, retros, signal sources and kept transcripts. The
// transcript bucket is read for each write, so a change in Settings applies to the next one.
const retroSettingsStore = new PrismaRetroSettingsStore(prisma);
const retroStore = new PrismaRetroStore(prisma);
// docs/specs/self-retro.md. The install-level self retro: its settings, its retros and findings.
const selfRetroSettingsStore = new PrismaSelfRetroSettingsStore(prisma, masterKeys, (value) => redactor.addSecret(value));
const selfRetroStore = new PrismaSelfRetroStore(prisma);
const objectStore = async (): Promise<ObjectStore | null> => {
  const bucket = completeBucket(effectiveBucket((await settings.read()).objectStore, env));
  return bucket === null ? null : new S3ObjectStore(bucket);
};
// docs/specs/benchmark.md.
const benchmarkStore = new PrismaBenchmarkStore(prisma);
const transcriptStore = new PrismaTranscriptStore(prisma, objectStore);
// SDD section 61. Only a run of a product that keeps transcripts stores one. A setup or a retro
// session has no run row, and its owner holds a colon.
const transcriptSink: TranscriptSink = {
  keep: async ({ tenantId, owner, role, invocation, text }) => {
    if (owner.includes(":") && !isBackgroundRunId(owner)) return;
    const run = await prisma.run.findUnique({ where: { id: owner }, select: { productId: true, product: { select: { keepTranscripts: true } } } });
    if (run === null || !run.product.keepTranscripts) return;
    await transcriptStore
      .keep({ tenantId, productId: run.productId, runId: owner, role, text, idempotencyKey: `${owner}:${role}:${invocation}` })
      .catch((error: unknown) => logger.warn("the transcript was not kept", { run_id: owner, role, error: String(error) }));
  },
};

/** docs/specs/self-retro.md. The silence limit of the self retro session, the product default. */
const SELF_RETRO_SILENCE_MS = 10 * 60_000;

const sessionSettings = async (input: SessionSettingsSubject, runner: string): Promise<AgentSessionSettings> => {
  // docs/specs/repository-setup-and-services.md. A setup session belongs to a setup row, not a run.
  // docs/specs/retro-agent.md. A retro session belongs to a retro and a product, and the tenant's
  // retro settings pick its runner, model and effort.
  // docs/specs/self-retro.md. The self retro session belongs to no product: the install settings
  // pick its runner, model and effort.
  if (parseSelfRetroSessionRunId(input.runId) !== null) {
    const self = await selfRetroSettingsStore.read();
    const matches = (self.runner ?? SELF_RETRO_DEFAULT_RUNNER) === runner;
    const customImage = (await sandbox.forRef(input.ref)).capabilities.supportsCustomImage;
    const model = matches ? self.model : null;
    const effort = matches ? self.effort : null;
    const catalog = runner === "opencode" && model !== null ? await modelCatalog.current() : null;
    return {
      model,
      effort,
      silenceLimitMs: SELF_RETRO_SILENCE_MS,
      executable: customImage && isAgentRunnerName(runner) ? `${KILN_RUNNER_BIN}/${runner}` : null,
      modelsFile: catalog === null || model === null ? null : opencodeModelsFileOf(catalog.raw, model, effort),
      providerConfig: catalog === null || model === null ? null : opencodeProviderConfigOf(catalog.raw, model),
    };
  }
  const retroSession = parseRetroSessionRunId(input.runId);
  // docs/specs/test-review.md. A session of a test review runs under its sandbox id, with the retro settings.
  const testReview = parseTestReviewSandboxRunId(input.runId);
  // docs/specs/error-watch.md. An investigator session runs under the sandbox id of its investigation.
  const investigation = parseErrorSandboxRunId(input.runId);
  // docs/specs/qa-sweep.md. A session of a QA sweep runs under its own id, and its row holds its settings.
  const qaSessionId = parseQaSandboxRunId(input.runId)?.part ?? null;
  const qaSession = qaSessionId === null ? null : await prisma.qaSession.findUniqueOrThrow({ where: { id: qaSessionId } });
  const product =
    qaSession !== null
      ? await prisma.product.findUniqueOrThrow({ where: { id: qaSession.productId } })
      : investigation !== null
      ? (await prisma.errorInvestigation.findUniqueOrThrow({ where: { id: investigation.investigationId }, include: { product: true } })).product
      : testReview !== null
      ? (await prisma.testReview.findUniqueOrThrow({ where: { id: testReview.reviewId }, include: { product: true } })).product
      : retroSession !== null
      ? await prisma.product.findUniqueOrThrow({ where: { id: retroSession.productId } })
      : input.runId.startsWith("setup:")
        ? (await prisma.repositorySetup.findUniqueOrThrow({ where: { id: input.runId.slice("setup:".length) }, include: { product: true } })).product
        : (await prisma.run.findUniqueOrThrow({ where: { id: input.runId }, include: { product: true } })).product;
  const record = await products.findById(product.tenantId, product.id);
  // docs/specs/benchmark.md. The configuration of a trial names its implementer, and none of its sessions searches the web.
  const trial = isBenchmarkRunId(input.runId) ? await benchmarkStore.trialOfRun(input.runId) : null;
  const resolved =
    record === null
      ? null
      : qaSession !== null
        ? { runner: qaSession.runner, model: qaSession.model, effort: qaSession.effort }
      : trial !== null && input.role === "implementer"
        ? trial.configuration
      : input.role === "retro"
        ? resolveRetroRole((await retroSettingsStore.read(product.tenantId)), record)
        : resolveRole(record, input.role);
  const matches = resolved !== null && resolved.runner === runner;
  // B-2. On the sandbox image the runner calls the root-owned CLI, never one the bootstrap installed.
  const customImage = (await sandbox.forRef(input.ref)).capabilities.supportsCustomImage;
  const model = matches ? resolved.model : null;
  const effort = matches ? resolved.effort : null;
  // docs/specs/model-picker.md. An opencode session reads its model from the catalog the picker offered.
  const catalog = runner === "opencode" && model !== null ? await modelCatalog.current() : null;
  return {
    model,
    effort,
    silenceLimitMs: product.silenceMinutes * 60_000,
    executable: customImage && isAgentRunnerName(runner) ? `${KILN_RUNNER_BIN}/${runner}` : null,
    modelsFile: catalog === null || model === null ? null : opencodeModelsFileOf(catalog.raw, model, effort),
    providerConfig: catalog === null || model === null ? null : opencodeProviderConfigOf(catalog.raw, model),
    ...(trial === null ? {} : { noWeb: true }),
  };
};

// SDD section 33 names two required adapters. docs/specs/claude-code-runner.md: the Product
// selects one of them for each role.
// docs/specs/factory-floor.md. Each running session writes a pulse for the factory floor.
const pulses = new PrismaSessionPulseStore(prisma);
const runners = buildAgentRunnerRegistry(redactor, {}, { settingsFor: sessionSettings, pulses, transcripts: transcriptSink });
const reaper = new SpriteReaper({
  // docs/specs/sandbox-provider-spillover.md. The view of the provider each ref names.
  sandboxes: (providerId) => sandbox.forProvider(providerId),
  runs,
  onDestroyed: (entry) => metrics.sandboxesDestroyed.inc({ adapter: entry.adapter, reason: "RETENTION" }),
  retiredSnapshots: warmSnapshots,
  retryFailedDestroys: () => sandbox.retryFailedDestroys(),
});

// The Linear access token belongs to the workspace of the Run. The session id carries the
// workspace prefix in the workflow id, so the activity resolves the client for each call.
const agentSession: AgentSessionPort = {
  acknowledge: (sessionId, message) => call(sessionId, (client) => client.acknowledge(sessionId, message)),
  progress: (sessionId, message) => call(sessionId, (client) => client.progress(sessionId, message)),
  elicit: (sessionId, question, options) => call(sessionId, (client) => client.elicit(sessionId, question, options)),
  respond: (sessionId, body) => call(sessionId, (client) => client.respond(sessionId, body)),
  fail: (sessionId, message) => call(sessionId, (client) => client.fail(sessionId, message)),
  addLink: (sessionId, label, url) => call(sessionId, (client) => client.addLink(sessionId, label, url)),
  url: (sessionId) => call(sessionId, (client) => client.url(sessionId)),
};

// SDD section 28. The session identifier resolves the workspace client, in the same way it
// already does for `AgentSessionPort` above, and the issue identifier names the Work Item.
const workItems: WorkItemPort = {
  facts: (sessionId, issueId) => call(sessionId, (client) => client.facts(issueId)),
};

async function call<T>(
  sessionId: string,
  body: (client: ReturnType<typeof createLinearAgentClient>) => Promise<T>,
): Promise<T> {
  // docs/specs/run-recovery.md. A follow-up run shares the session, and every run of it shares
  // the workspace, so any run of the session names the workspace.
  const run = await prisma.run.findFirst({
    where: { linearAgentSessionId: sessionId },
    select: { temporalWorkflowId: true },
  });
  if (!run) throw new Error(`no workspace for agent session ${sessionId}`);
  const { workspaceId } = parseWorkflowId(run.temporalWorkflowId);
  return await withLinearToken(workspaceId, (token) => body(createLinearAgentClient(token)));
}

/**
 * Runs one Linear call with a valid access token, and retries it once with a fresh token when
 * Linear rejects the one it received.
 *
 * A Linear access token lives for twenty-four hours, and it can be revoked before that. The
 * provider refreshes an expiring token on its own, so this retry covers the second case only:
 * a token that was still inside its window and stopped working.
 */
async function withLinearToken<T>(workspaceId: string, body: (token: string) => Promise<T>): Promise<T> {
  const token = await linearTokens.tokenFor(workspaceId);
  try {
    return await body(token);
  } catch (error) {
    if (!isLinearAuthenticationError(error)) throw error;
    logger.warn("Linear rejected the access token, refreshing it", {
      step: "linear_token",
      linear_workspace_id: workspaceId,
    });
    return await body(await linearTokens.tokenFor(workspaceId, { force: true }));
  }
}

/** Recognizes the answer Linear gives for a token it does not accept. */
function isLinearAuthenticationError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /authentication required|not authenticated|AUTHENTICATION_ERROR|\b401\b/i.test(message);
}

// SDD section 18. The reader clones each repository into a temporary mirror, so the worker owns
// its lifetime and removes the mirrors at shutdown.
const repositoryReader = new GitRepositoryReader();
const secrets = new PrismaSecretStore(prisma, masterKeys);

// Ruling 1 and ruling 2. One credential path to GitHub: every GitHub adapter mints its token
// through this one provider, and every mint carries only the scope its one operation needs.
const githubTokens = new GitHubAppTokenProvider({ credentials: githubAppCredentials(settings) });

// Specification section 10. `syncInstallationWorkflow` reads an installation's repositories,
// and one repository's `.factoree/config.yaml`, through this client.
const discoveryClient = new GitHubRepositoryDiscoveryClient({
  apiBaseUrl: githubApiBaseUrl(settings),
  tokens: githubTokens,
});

// Resolves the Linear team a repository declaration names. Reuses the same tenant-scoped
// pattern the Products administration route already wires in `src/bin/api.ts`.
const discoveryLinearTeams = new TenantScopedLinearTeamLookup(
  { linearWorkspaceIdFor: async (tenantId) => (await prisma.tenant.findUnique({ where: { id: tenantId } }))?.linearWorkspaceId ?? null },
  linearTokens,
);

const discoveryService = new DiscoveryService(discoveryClient, products, repositories, discoveryLinearTeams, logger, new PrismaRepositorySetupStore(prisma));

// DI-5.1. `ConfiguredContextSourceProvider` wants a narrow secret-read port, and
// the real `SecretStore` answers it directly through `get`, which already takes a tenant and a
// Product.
const contextSecrets: ContextSourceSecretReader = {
  read: (tenantId, productId, name) => secrets.get(tenantId, productId, name),
};

// docs/specs/github-repository-context-source.md. The installation of a second repository must
// belong to the tenant of the run.
const githubRepositoryAccess = new GitHubRepositoryInstallations({
  credentials: githubAppCredentials(settings),
  tokens: githubTokens,
  webBaseUrl: githubBaseUrl(settings),
  tenantInstallations: async (tenantId) =>
    (await prisma.gitHubInstallation.findMany({ where: { tenantId }, select: { githubInstallationId: true } })).map(
      (row) => row.githubInstallationId,
    ),
});

const errorWatchStore = new PrismaErrorWatchStore(prisma);
const qaSweepStore = new PrismaQaSweepStore(prisma);
const backgroundLeases = new PrismaBackgroundLeases(prisma);
// DI-5.1. The Backstage and MCP sources are built per Run from the Product configuration.
const contextConfigurations = new PrismaContextSourceConfigurationStore(prisma);
const contextSources = new ConfiguredContextSourceProvider({
  configurations: contextConfigurations,
  secrets: contextSecrets,
  fixedSources: () => [new LinearContextSource(), new RepositoryContextSource({ reader: repositoryReader })],
  factories: contextSourceFactories({ repositoryReader, githubRepositoryAccess }),
  productionError: () => new ProductionErrorContextSource(errorWatchStore),
});

// docs/specs/work-item-images-and-links.md. The comments, the images and the linked issues are read
// with the Linear token of the tenant's workspace, and a GitHub link with a read-only App token of
// the one repository. Neither token reaches a sandbox.
const linearWorkspaceOf = async (tenantId: string): Promise<string> => {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { linearWorkspaceId: true } });
  if (!tenant) throw new Error(`no tenant ${tenantId} for the work item read`);
  return tenant.linearWorkspaceId;
};
const githubWorkItemLinks = new GitHubWorkItemLinks({ apiBaseUrl: githubApiBaseUrl(settings), tokens: githubTokens });
const workItemContent: WorkItemContentPort = {
  comments: async (tenantId, issueId) =>
    await withLinearToken(await linearWorkspaceOf(tenantId), (token) => createLinearWorkItemReader(token).comments(issueId)),
  downloadImage: async (tenantId, url, maxBytes) =>
    await withLinearToken(await linearWorkspaceOf(tenantId), (token) => createLinearWorkItemReader(token).downloadImage(url, maxBytes)),
  linearIssue: async (tenantId, identifier) =>
    await withLinearToken(await linearWorkspaceOf(tenantId), (token) => createLinearWorkItemReader(token).issue(identifier)),
  github: (target) => githubWorkItemLinks.read(target),
};

// docs/specs/egress-honesty-and-issue-status.md. The issue status moves act as the Factoree app of
// the tenant's workspace, and each call retries once with a fresh token.
const issueStatusFor = async (tenantId: string): Promise<IssueStatusPort> => {
  const workspaceId = await linearWorkspaceOf(tenantId);
  return {
    read: (issueId) => withLinearToken(workspaceId, (token) => createLinearIssueStatus(token).read(issueId)),
    move: (issueId, stateId) => withLinearToken(workspaceId, (token) => createLinearIssueStatus(token).move(issueId, stateId)),
    attachPullRequest: (issueId, pullRequest) =>
      withLinearToken(workspaceId, (token) => createLinearIssueStatus(token).attachPullRequest(issueId, pullRequest)),
  };
};

// docs/specs/work-item-images-and-links.md. The input types of each role model, from the stored
// models.dev catalog. A product the worker cannot read is not checked here: preparation fails it.
const vision = async (tenantId: string, productId: string, imageCount: number): Promise<string | null> => {
  const record = await products.findById(tenantId, productId);
  if (record === null) return null;
  const raw = (await modelCatalog.current())?.raw ?? null;
  const gaps = visionGaps(raw, roleModelsOf(record));
  return gaps.length === 0 ? null : renderVisionFailure(raw, gaps, imageCount);
};

// SDD section 39. A readiness probe and a validation fetch, both built on the platform `fetch`.
// A caught network error reports no answer rather than throwing, so the caller can keep polling
// or record it as a failed request instead of crashing the activity.
const previewProbe: ReadinessProbe = async (url) => {
  try {
    // A request that hangs must count as no answer, so the readiness deadline still ends the poll.
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    // GitHub issue 81. A preview failure quotes the start of a refused answer, such as the Vite
    // 403 page that names the blocked host. A ready answer needs no body.
    if (response.status >= 200 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      return { status: response.status };
    }
    const body = await readTextWithCap(response, 16 * 1024).catch(() => null);
    return body === null ? { status: response.status } : { status: response.status, body };
  } catch {
    return null;
  }
};

// SDD section 39 and `FACTOREE_EVIDENCE_STORAGE`. The Linear access token belongs to one workspace, so
// the port resolves it for the tenant of each artifact. The tenant row carries the workspace
// identifier.
const linearFileUploadApiForTenant = async (tenantId: string) => {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { linearWorkspaceId: true },
  });
  if (!tenant) throw new Error(`no tenant ${tenantId} for the evidence upload`);
  return createLinearFileUploadApi(await linearTokens.tokenFor(tenant.linearWorkspaceId));
};

// docs/specs/s3-object-store.md. The evidence store is read for each upload; the env var wins.
const storedArtifacts = new PrismaStoredArtifactStore(prisma);
const evidenceStorage = createEvidenceStorage({
  store: async () => effectiveEvidenceStore((await settings.read()).evidenceStorage, env.FACTOREE_EVIDENCE_STORAGE),
  localRoot: env.FACTOREE_EVIDENCE_LOCAL_ROOT,
  linearApiForTenant: linearFileUploadApiForTenant,
  s3: new S3EvidenceStorage({ objectStore, artifacts: storedArtifacts, publicUrl: env.FACTOREE_PUBLIC_URL }),
});

const httpValidationFetch: HttpValidationFetch = async (url, init) => {
  const response = await fetch(url, {
    method: init.method,
    headers: init.headers,
    body: init.body,
  });
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  return { status: response.status, headers, body: await response.text() };
};

// docs/specs/blocked-by-wait.md. The sweep below and the merge of a pull request both release waiting runs.
const blockerClient = await createTemporalClient(env);
const { blockerWait, drainMode, monthlyBudget, recoveryRuns, recoverySweep } = createRunWaits({
  prisma,
  linearToken: (workspaceId) => linearTokens.tokenFor(workspaceId),
  client: blockerClient,
  taskQueue: env.FACTOREE_TEMPORAL_TASK_QUEUE,
  logger,
});

// docs/specs/pr-review-merge-and-deploy.md, D3. The PR workflow closes a recorded pull request here,
// with the same issue move as the webhook path of DI-21.51.
const pullRequestClose = new PullRequestCloseHandler({
  webhookLog: new PrismaWebhookLog(prisma),
  runs,
  issues: issueStatusFor,
  respond: (_tenantId, sessionId, body) => agentSession.respond(sessionId, body),
  logger,
  blockers: {
    // The activity answers at once. The sweep logs its own failure, and the next tick retries.
    sweepSoon: (tenantId) => {
      void blockerWait
        .sweep(tenantId)
        .then(({ released }) => {
          if (released > 0) logger.info("blocked runs released after a merge", { tenant_id: tenantId, count: released, step: "blockers" });
        })
        .catch((error: unknown) => {
          logger.error("the blocker sweep after a merge failed", { tenant_id: tenantId, error: String(error), step: "blockers" });
        });
    },
    pullRequestClosedUnmerged: (tenantId, issueId, pullRequest) => blockerWait.pullRequestClosedUnmerged(tenantId, issueId, pullRequest),
  },
});

// docs/specs/error-watch.md. The worker starts the one follow-up run of an error that its fix did not
// stop, through the same holds as a delegation.
const errorFollowUps = new DelegationService({
  tenants,
  products,
  repositories,
  webhookLog: new PrismaWebhookLog(prisma),
  starter: createTemporalWorkflowStarter(blockerClient, env.FACTOREE_TEMPORAL_TASK_QUEUE),
  refusalNotifier: {
    postFailure: (_workspaceId, sessionId, message) => agentSession.fail(sessionId, message),
    postResponse: (_workspaceId, sessionId, message) => agentSession.respond(sessionId, message),
  },
  sessionRuns: runs,
  runViews: new PrismaRunViewReader(prisma),
  logger,
  repositoryBaseUrl: githubBaseUrl(settings),
  productPageUrl: (productId) => `${env.FACTOREE_PUBLIC_URL.replace(/\/+$/, "")}/products/${productId}`,
  drainMode,
  monthlyBudget,
  productionErrors: errorWatchStore,
});

const linearIssuesOf = async (tenantId: string): Promise<LinearIssueCreator> => createLinearIssues(await linearTokens.tokenFor(await linearWorkspaceOf(tenantId)));

const validationContracts = new PrismaValidationContractStore(prisma, logger);
const benchmarkTrials: TrialSandboxes = {
  trialOfRun: (runId) => benchmarkStore.trialOfRun(runId),
  isTaken: (runId) => benchmarkStore.isTaken(runId),
  snapshotsOf: (pastRunId) => benchmarkStore.snapshotsOf(pastRunId, warmSnapshots),
};
const prProofs = new PrismaPrProofStore(prisma);
const testReviews = new PrismaTestReviewStore(prisma);
// docs/specs/pr-review-merge-and-deploy.md and docs/specs/change-sets.md. One store holds the pull
// request records and the change sets they form.
const pullRequestRecords = new PrismaPullRequestStore(prisma);
// docs/specs/worker-health-and-metrics.md. The health check calls Temporal through this connection.
const workerConnection = await createWorkerConnection(env);
// docs/specs/pr-review-merge-and-deploy.md. The L4 merge mints a token per call for one repository.
// docs/specs/commit-format.md also reads whether a repository allows squash merges through it.
const autoMerge = new GitHubAutoMerge({ apiBaseUrl: githubApiBaseUrl(settings), tokens: githubTokens });
const commitTypes = new PrismaCommitTypeStore(prisma);

const worker = await Worker.create({
  connection: workerConnection,
  namespace: env.FACTOREE_TEMPORAL_NAMESPACE,
  taskQueue: env.FACTOREE_TEMPORAL_TASK_QUEUE,
  // A second workflow, `syncInstallationWorkflow`, joined `agentRunWorkflow` on this taskQueue.
  // The worker bundles one file per `workflowsPath`, so the barrel re-exports both.
  workflowsPath: new URL("../workflows/index.js", import.meta.url).pathname,
  // GitHub issue 13. The default grace time is 0, so a shutdown cancelled every activity at once,
  // a one-minute database write included. 8 seconds lets a short activity end, and stays below
  // the 10-second stop timeout of Docker and the 30 seconds of a Kubernetes pod.
  // docs/specs/agent-reattach.md. An agent activity does not wait to drain: at the shutdown it
  // leaves its process running, and the next attempt, on any worker, reattaches.
  shutdownGraceTime: "8 seconds",
  // docs/specs/agent-reattach.md, DI-21.263. An agent activity heartbeats the process of each step
  // right after its start. The default throttle holds a heartbeat back for up to 60 seconds, and a
  // worker crash in that window leaves the server with the step before. One second keeps the
  // reattach facts on the server within a second of each start.
  maxHeartbeatThrottleInterval: "1 second",
  activities: createActivities({
    // docs/specs/webhook-recovery.md. The pass does nothing while the install settings hold no GitHub App.
    appTokens: { states: tenants, tokens: linearTokens, accepts: linearAcceptsToken, people: listLinearPeople, logger },
    webhookRedelivery: {
      store: new PrismaWebhookHealthStore(prisma),
      deliveries: async () => {
        const { github } = await settings.read();
        if (github.appId === null || github.privateKey === null) return null;
        return new GitHubAppWebhookDeliveries({ appId: github.appId, privateKey: github.privateKey, apiBaseUrl: github.apiBaseUrl });
      },
      logger,
      rereadWake: { store: new PrismaRereadWakeStore(prisma), signal: createRereadWakeSender(blockerClient) },
    },
    hostCredentialTests: { store: hostCredentials.store, secrets, tester: hostCredentialTester, logger },
    onSandboxFault,
    drainModeOn: () => drainMode.isOn(),
    budgetHeldLine: (productId) => monthlyBudget.heldLineOf(productId),
    hostCredentials: { access: hostCredentials.access, hosts: hostCredentials.hosts, key: hostCredentials.key, bindings: credentialBindings, coverage: hostCredentials.coverage },
    registryMappings,
    runs,
    runSlots: new PrismaRunSlots(prisma),
    products,
    repositories,
    agentSession,
    pulses,
    workItems,
    sandboxManager,
    sandbox,
    providerSelector,
    failover: {
      markDown: (providerId, until, reason) => sandboxProviders.markDown(providerId, until, reason),
      releaseHolds: (runId) => leases.releaseHolds(runId),
    },
    sandboxProviderIds: usableProviderIds,
    buildAheadFailures,
    sandboxProviderName: async (providerId) => (await sandboxProviders.find(providerId))?.name ?? null,
    // docs/specs/self-retro.md. The install-level self retro.
    selfRetro: {
      settings: selfRetroSettingsStore,
      selfRetros: selfRetroStore,
      transcripts: transcriptStore,
      sandbox,
      providerSelector,
      runners,
      redactor,
      logger,
      credentialEnv: { value: env.FACTOREE_SELF_RETRO_CREDENTIAL, name: env.FACTOREE_SELF_RETRO_CREDENTIAL_NAME },
      readFile: (path) => readFile(path),
    },
    productionErrors: errorWatchStore,
    // docs/specs/error-watch.md.
    errorWatch: {
      errors: errorWatchStore,
      leases: backgroundLeases,
      openTool: openErrorTool,
      products,
      repositories,
      repositoryReader,
      repositoryBaseUrl: githubBaseUrl(settings),
      tokens: githubTokens,
      secrets,
      registryMappings,
      sandboxManager,
      sandbox,
      providerSelector,
      runners,
      modelCatalog,
      browser: new PlaywrightBrowserDriver(),
      fetchImpl: httpValidationFetch,
      probe: previewProbe,
      budget: monthlyBudget,
      drainMode,
      issueStatus: issueStatusFor,
      linearIssues: linearIssuesOf,
      startFollowUp: async ({ tenantId, linearIssueId, agentSessionId, runId, key, reply, teamId }) => {
        const facts = await workItems.facts(agentSessionId, linearIssueId);
        const outcome = await errorFollowUps.startErrorFollowUp({
          tenantId,
          workspaceId: await linearWorkspaceOf(tenantId),
          agentSessionId,
          issue: { id: linearIssueId, title: facts.title ?? "", description: facts.description ?? "", url: facts.url ?? null, teamId },
          runId,
          key,
          reply,
        });
        if (outcome.kind === "started" || outcome.kind === "held_for_update" || outcome.kind === "held_for_budget") return outcome.workflowId;
        // The refusal is on the agent session already, with what an operator must repair.
        logger.warn("the follow-up run of a production error was refused", { tenant_id: tenantId, run_id: runId, outcome: outcome.kind, step: "error_watch" });
        return null;
      },
      redactor,
      logger,
    },
    qaFindings: qaSweepStore,
    // docs/specs/qa-sweep.md.
    qaSweep: {
      sweeps: qaSweepStore,
      leases: backgroundLeases,
      products,
      repositories,
      repositoryReader,
      repositoryBaseUrl: githubBaseUrl(settings),
      tokens: githubTokens,
      secrets,
      registryMappings,
      sandboxManager,
      sandbox,
      providerSelector,
      runners,
      modelCatalog,
      browser: new PlaywrightBrowserDriver(),
      fetchImpl: httpValidationFetch,
      probe: previewProbe,
      budget: monthlyBudget,
      drainMode,
      issueStatus: issueStatusFor,
      issueText: async (tenantId, identifier) => {
        try {
          return (await createLinearWorkItemReader(await linearTokens.tokenFor(await linearWorkspaceOf(tenantId))).issue(identifier)).content;
        } catch (error) {
          logger.info("an explorer cited an issue that did not read", { tenant_id: tenantId, error: redactor.redactText(String(error)), step: "qa_sweep" });
          return null;
        }
      },
      linearIssues: linearIssuesOf,
      uploadFile: async (tenantId, file) => (await new LinearEvidenceStorage(await linearFileUploadApiForTenant(tenantId)).put({ ...file, tenantId, runId: "qa-sweep", kind: file.contentType.startsWith("video/") ? "video" : "screenshot" })).storageRef,
      publicUrl: env.FACTOREE_PUBLIC_URL,
      redactor,
      logger,
    },
    trials: benchmarkTrials,
    githubHost: async () => new URL(await githubBaseUrl(settings)()).hostname,
    // docs/specs/benchmark.md.
    benchmark: {
      benchmarks: benchmarkStore,
      products,
      repositories,
      repositoryReader,
      repositoryBaseUrl: githubBaseUrl(settings),
      tokens: githubTokens,
      runs,
      contextContracts: new PrismaContextContractStore(prisma),
      validationContracts,
      ticket: { content: workItemContent, configurations: contextConfigurations, sources: contextSources, githubWebUrl: githubBaseUrl(settings) },
      productionErrors: errorWatchStore,
      visionFailure: async (configuration, imageCount) => {
        const raw = (await modelCatalog.current())?.raw ?? null;
        const gaps = visionGaps(raw, [{ role: "implementer", runner: configuration.runner, model: configuration.model }]);
        return gaps.length === 0 ? null : renderVisionFailure(raw, gaps, imageCount);
      },
      selector: providerSelector,
      discoveryClient,
      leases: backgroundLeases,
      sandbox,
      budget: monthlyBudget,
      drainMode,
      redactor,
      logger,
    },
    // docs/specs/pr-proof.md.
    prProof: {
      proofs: prProofs,
      github: new GitHubPrProof({ apiBaseUrl: githubApiBaseUrl(settings), tokens: githubTokens, appSlug: async () => (await settings.read()).github.appSlug }),
      workspaceIssue: async (tenantId, reference) => await withLinearToken(await linearWorkspaceOf(tenantId), (token) => createLinearWorkItemReader(token).tracked(reference)),
      appSlug: async () => (await settings.read()).github.appSlug,
      products,
      repositories,
      repositoryBaseUrl: githubBaseUrl(settings),
      pageUrl: (productId, repositoryId) => `${env.FACTOREE_PUBLIC_URL.replace(/\/+$/, "")}/products/${productId}/proofs?repository=${repositoryId}`,
      discoveryClient,
      runs,
      validationContracts,
      validationResults: new PrismaValidationResultStore(prisma),
      evidence: new PrismaEvidenceStore(prisma),
      baseOutcomes: new PrismaBaseOutcomeStore(prisma),
      selector: providerSelector,
      leases: backgroundLeases,
      sandbox,
      budget: monthlyBudget,
      drainMode,
      secrets,
      redactor,
      logger,
    },
    // docs/specs/test-review.md.
    testReview: {
      reviews: testReviews,
      retroSettings: retroSettingsStore,
      products,
      repositories,
      repositoryFiles: discoveryClient,
      repositoryBaseUrl: githubBaseUrl(settings),
      tokens: githubTokens,
      secrets,
      registryMappings,
      sandboxManager,
      sandbox,
      providerSelector,
      runners,
      budget: monthlyBudget,
      redactor,
      logger,
    },
    // docs/specs/retro-agent.md.
    retro: {
      retroSettings: retroSettingsStore,
      retros: retroStore,
      signalSources: new PrismaSignalSourceStore(prisma),
      errorSources: errorWatchStore,
      transcripts: transcriptStore,
      products,
      repositories,
      secrets,
      sandbox,
      providerSelector,
      runners,
      mcpTools: (endpoint, headers) => new McpJsonRpcClient({ endpoint, token: null, headers, fetch }),
      redactor,
      logger,
      // docs/specs/cost-limits.md. A scheduled retro skips a product that spent its monthly budget.
      budget: monthlyBudget,
      // docs/specs/retro-web-research.md, docs/specs/sandbox-url.md. A sandbox reaches the gateway at the sandbox URL.
      gateway: {
        store: new PrismaRetroGatewayStore(prisma),
        sandboxUrl: sandboxUrlOf(env),
        webSearchReady: async () => effectiveExaKey((await settings.read()).webSearch, env.FACTOREE_WEB_SEARCH_EXA_API_KEY) !== null,
      },
    },
    // docs/specs/refiner-context-search.md, docs/specs/sandbox-url.md. A sandbox reaches the context gateway at the sandbox URL.
    contextGateway: { sandboxUrl: sandboxUrlOf(env), store: new PrismaContextGatewayStore(prisma) },
    runners,
    executions: new PrismaAgentExecutionRepository(prisma),
    sessions: new PrismaAgentSessionStore(prisma),
    stages,
    events,
    secrets,
    evidence: new PrismaEvidenceStore(prisma),
    redactor,
    reaper,
    refinement: new RefinementEngine(),
    contextResolver: new ContextResolver(),
    contextContracts: new PrismaContextContractStore(prisma),
    contextSources,
    contextDelivery: contextSources,
    workItemContent,
    contextConfigurations,
    vision,
    issueStatus: issueStatusFor,
    publishedPullRequests: pullRequestRecords,
    pullRequestClose,
    autoMerge,
    // docs/specs/commit-format.md. The frozen change type of each run, and what a commit subject reads.
    commitTypes,
    commitFormat: {
      readConfig: (fullName: string, ref: string, installationId: string) => discoveryClient.readConfig(fullName, ref, installationId),
      types: commitTypes,
      allowsSquash: (fullName: string, installationId: string) => autoMerge.allowsSquash(fullName, installationId),
    },
    // docs/specs/pr-review-merge-and-deploy.md, slice 3. The review reads and replies of the PR follow-up runs.
    pullRequestReviews: new GitHubPullRequestReviews({ apiBaseUrl: githubApiBaseUrl(settings), tokens: githubTokens }),
    // docs/specs/pr-comments.md, DI-21.463. A set plan reads the decisions each member's PR workflow holds.
    heldDecisionsOf: createHeldDecisionsReader(blockerClient),
    factoreeAppSlug: async () => (await settings.read()).github.appSlug,
    // docs/specs/sayso-early-review.md. A connection set in Install settings counts from the next call.
    sayso: saysoFromSettings(settings),
    // docs/specs/self-retro.md, DI-21.434. The self retro reads the findings the triage dropped.
    triageDrops: new PrismaTriageDropStore(prisma),
    // Slice 5. The deploy report reads compares and deployments, and writes nothing on GitHub.
    deploys: new GitHubDeployments({ apiBaseUrl: githubApiBaseUrl(settings), tokens: githubTokens }),
    // docs/specs/change-sets.md, slices 8 and 9. The pull requests of a set, and the factoree/change-set status.
    changeSets: pullRequestRecords,
    commitStatuses: new GitHubCommitStatuses({ apiBaseUrl: githubApiBaseUrl(settings), tokens: githubTokens }),
    // docs/specs/pr-live-state.md. The `Factoree` check run of each pull request head.
    stateChecks: new GitHubStateCheck({
      apiBaseUrl: githubApiBaseUrl(settings),
      tokens: githubTokens,
      appSlug: async () => (await settings.read()).github.appSlug,
    }),
    productPageUrl: (productId: string) => `${env.FACTOREE_PUBLIC_URL.replace(/\/+$/, "")}/products/${productId}`,
    runPageUrl: (runId: string) => `${env.FACTOREE_PUBLIC_URL.replace(/\/+$/, "")}/runs/${runId}`,
    // docs/specs/pr-body-for-humans.md, DI-21.217. The proof pack step writes each pull request body.
    pullRequestBodies: new GitHubPullRequests({ apiBaseUrl: githubApiBaseUrl(settings), tokens: githubTokens }),
    validationContracts,
    testRemovals: testReviews,
    // docs/specs/pr-review-merge-and-deploy.md, D1. The same store holds the passing plans.
    validationPlans: validationContracts,
    repositoryReader,
    browser: new PlaywrightBrowserDriver(),
    httpValidationFetch,
    previewProbe,
    evidenceStorage,
    validationResults: new PrismaValidationResultStore(prisma),
    baseOutcomes: new PrismaBaseOutcomeStore(prisma),
    reviewFindings: new PrismaReviewFindingStore(prisma),
    // The publish activity mints one write-scoped token per Run. It passes the token here. The
    // pull request port then spends the exact same credential the trusted checkout pushes with.
    // A fixed-token provider wraps it at no extra cost: no second mint, no second scope.
    pullRequests: (token: string) =>
      new GitHubPullRequests({
        apiBaseUrl: githubApiBaseUrl(settings),
        tokens: { tokenForInstallation: () => Promise.resolve(token) },
      }),
    gitAuthor: async () => (await settings.read()).gitAuthor,
    logger,
    tokens: githubTokens,
    discoveryClient,
    repositoryFiles: discoveryClient,
    warmSnapshots,
    discoveryService,
    repositoryBaseUrl: githubBaseUrl(settings),
    // docs/specs/skill-registry.md. Skael is the one registry kind. The organization skills
    // repository takes a skill proposal as a pull request.
    skills: new PrismaRunSkillStore(prisma),
    runViews: new PrismaRunViewReader(prisma),
    // docs/specs/unattended-runs.md. The end of a failed run plans its recovery run and starts it when it is due.
    recoveryRuns: {
      store: recoveryRuns,
      release: async (runId) => void (await recoverySweep.release(runId)),
      stop: async ({ tenantId, runId, workflowId, request }) => {
        if (await blockerWait.stop(tenantId, runId, request)) return;
        await createTemporalWorkflowStarter(blockerClient, env.FACTOREE_TEMPORAL_TASK_QUEUE).signalStop(workflowId, request);
      },
    },
    // docs/specs/draft-of-failed-run.md. The facts and the record of a draft of a failed run.
    drafts: new PrismaRunDraftStore(prisma),
    setups: new PrismaRepositorySetupStore(prisma),
    // docs/specs/setup-app-change-issues.md. The issues act as the Factoree app of the tenant's
    // workspace. The state read mints a pull-request token of the one repository.
    appChangeIssues: new PrismaAppChangeIssueStore(prisma),
    linearIssues: async (tenantId: string) => {
      const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { linearWorkspaceId: true } });
      if (!tenant) throw new Error(`no tenant ${tenantId} for the app-change issue`);
      return createLinearIssues(await linearTokens.tokenFor(tenant.linearWorkspaceId));
    },
    pullRequestState: (slug: string, number: number, githubInstallationId: string) =>
      new GitHubPullRequests({ apiBaseUrl: githubApiBaseUrl(settings), tokens: githubTokens }).stateByNumber(slug, number, githubInstallationId),
    setupMarks: repositories,
    skillRegistries: (registry, key) => new SkaelRegistry({ url: registry.url, key, set: registry.set }),
    organizationSkills: ({ slug, repository, githubInstallationId }) =>
      new OrganizationSkillsRegistry({
        slug,
        repository,
        githubInstallationId,
        proposals: new GitHubSkillProposals({ apiBaseUrl: githubApiBaseUrl(settings), tokens: githubTokens }),
        runPageUrl: (runId: string) => `${env.FACTOREE_PUBLIC_URL.replace(/\/+$/, "")}/runs/${runId}`,
      }),
  }),
});

// docs/specs/worker-health-and-metrics.md. The process that records the run metrics serves them,
// with /healthz and /readyz, on its own port. It listens before the boot checks, so the startup
// probe sees 503 rather than a refused connection while the worker is not yet polling (DI-21.247).
setActiveRunsSource(
  () => runs.activeRunCounts(),
  (error) => logger.warn("factoree_active_runs could not read the run table", { step: "health", error: String(error) }),
);
const health = createWorkerHealth({
  workerState: () => worker.getState(),
  checkTemporal: (deadline) => workerConnection.withDeadline(deadline, () => workerConnection.workflowService.getSystemInfo({})),
  checkDatabase: () => prisma.$queryRaw`SELECT 1`,
  registry,
  logger,
});
await health.start(env.FACTOREE_WORKER_PORT);

// SDD section 51. The reaper deletes each sandbox after its retention window ends.
const REAP_INTERVAL_MS = 15 * 60_000;
// One pass at a time. A slow provider must not start a second pass over the same batch.
let reaping = false;
const reapTimer = setInterval(() => {
  if (reaping) {
    logger.warn("the previous sandbox reaper pass still runs", { step: "retention" });
    return;
  }
  reaping = true;
  void reaper
    .reap(new Date())
    .then((count) => {
      if (count > 0) logger.info("sandboxes reaped", { count, step: "retention" });
    })
    .catch((error: unknown) => {
      logger.error("the sandbox reaper failed", { error: String(error) });
    })
    .finally(() => {
      reaping = false;
    });
}, REAP_INTERVAL_MS);
reapTimer.unref();

// docs/specs/retro-agent.md, SDD section 51. Kept transcripts and signal results stay for the
// product's retro data retention. One pass an hour, one at a time.
const RETRO_RETENTION_INTERVAL_MS = 60 * 60_000;
let retroCleaning = false;
const retroRetentionTimer = setInterval(() => {
  if (retroCleaning) return;
  retroCleaning = true;
  void objectStore()
    .then(async (bucket) => ({ ...(await retroStore.deleteExpired(new Date(), bucket)), evidence: await storedArtifacts.deleteExpired(new Date(), bucket), productionErrors: await errorWatchStore.deleteExpired(new Date()), qaImages: await qaSweepStore.deleteExpired(new Date()), trialPatches: await benchmarkStore.dropExpiredPatches(new Date()) }))
    .then((deleted) => {
      if (deleted.transcripts + deleted.signalResults + deleted.webResults + deleted.evidence + deleted.qaImages + deleted.trialPatches + deleted.productionErrors.details + deleted.productionErrors.counts > 0) logger.info("data past its retention deleted", { ...deleted, step: "retention" });
    })
    .catch((error: unknown) => logger.error("the retro data retention pass failed", { error: String(error), step: "retention" }))
    .finally(() => {
      retroCleaning = false;
    });
}, RETRO_RETENTION_INTERVAL_MS);
retroRetentionTimer.unref();

// docs/specs/host-credentials.md. A `github` installation token expires after 1 hour, so the
// worker binds a new one on each live sandbox that holds it. One pass at a time.
let rebinding = false;
const rebindTimer = setInterval(() => {
  if (rebinding) return;
  rebinding = true;
  void rebindGitHubTokens({ bindings: credentialBindings, access: hostCredentials.access, sandbox, logger })
    .then((count) => {
      if (count > 0) logger.info("github tokens bound again", { count, step: "host_credentials" });
    })
    .catch((error: unknown) => {
      logger.error("the github token rebind failed", { error: String(error), step: "host_credentials" });
    })
    .finally(() => {
      rebinding = false;
    });
}, GITHUB_REBIND_INTERVAL_MS);
rebindTimer.unref();

// docs/specs/blocked-by-wait.md. The sweep reads the blockers of every waiting run every minute, with
// one batched Linear query per tenant, and starts each run that no open blocker holds.
const BLOCKER_SWEEP_INTERVAL_MS = 60_000;
// One pass at a time, as the reaper does. A slow Linear answer must not start a second pass.
let sweeping = false;
const blockerTimer = setInterval(() => {
  if (sweeping) return;
  sweeping = true;
  void blockerWait
    .sweep()
    .then(async ({ released }) => {
      if (released > 0) logger.info("blocked runs released", { count: released, step: "blockers" });
      // docs/specs/drain-mode.md. Once drain mode is off, the held runs start, oldest first.
      const started = await drainMode.release();
      if (started > 0) logger.info("held runs started after the update", { count: started, step: "drain" });
    })
    .catch((error: unknown) => {
      logger.error("the blocker sweep failed", { error: String(error), step: "blockers" });
    })
    .finally(() => {
      sweeping = false;
    });
}, BLOCKER_SWEEP_INTERVAL_MS);
blockerTimer.unref();

// docs/specs/unattended-runs.md. The sweep starts each recovery run whose time came, and sends the
// failure post of a failed run whose recovery run cannot start, with the draft offer after it.
const RECOVERY_SWEEP_INTERVAL_MS = 60_000;
const failurePosts = createRecoveryActivities({
  runPageUrl: (runId: string) => `${env.FACTOREE_PUBLIC_URL.replace(/\/+$/, "")}/runs/${runId}`,
  runViews: new PrismaRunViewReader(prisma),
  redactor,
  logger,
});
const draftOffers = createDraftActivities({
  drafts: new PrismaRunDraftStore(prisma),
  runs,
  agentSession,
  repositoryBaseUrl: githubBaseUrl(settings),
  redactor,
  logger,
});
const recoverySweepPass = createRecoverySweepPass({
  sweep: recoverySweep,
  describeRunFailure: (failed) => failurePosts.describeRunFailure(failed),
  fail: (sessionId, message) => agentSession.fail(sessionId, message),
  offerDraft: (failed) => draftOffers.offerDraft(failed),
  logger,
});
let recovering = false;
const recoveryTimer = setInterval(() => {
  if (recovering) return;
  recovering = true;
  void recoverySweepPass().finally(() => {
    recovering = false;
  });
}, RECOVERY_SWEEP_INTERVAL_MS);
recoveryTimer.unref();

// docs/specs/run-speed.md. A release can change the default sandbox image, and the install settings
// can change while no worker runs. A warm snapshot of another template then serves no run, so the
// worker requests a build-ahead for every repository. The build-ahead workflow of a repository
// joins the request of a second worker.
try {
  // docs/specs/sandbox-provider-spillover.md. Each provider has its own template.
  let stale = false;
  for (const providerId of await usableProviderIds()) {
    const view = await sandbox.forProvider(providerId);
    const provider = sandbox.providerSettings().find((entry) => entry.id === providerId);
    if (view.warmSnapshots === undefined || view.image === undefined || provider === undefined) continue;
    // docs/specs/sandbox-memory-and-size.md. A repository with a `sandbox` minimum keeps a snapshot
    // of a larger template. Only a template of another image, or below the provider size, is stale.
    const image = view.image;
    const size = kilnSandboxSize(provider);
    if ((await warmSnapshots.templatesOf(providerId)).some((stored) => !templateServes(stored, image, size))) stale = true;
  }
  if (stale) {
    const temporal = await createTemporalClient(env);
    await new BuildAheadTrigger({
      request: createBuildAheadRequester(temporal, env.FACTOREE_TEMPORAL_TASK_QUEUE),
      products,
      repositories,
      snapshotKeys: (tenantId, repositoryUrl) => warmSnapshots.keysFor(tenantId, repositoryUrl),
      setSnapshots: () => warmSnapshots.listSets(),
      readConfig: (fullName, ref, installationId) => discoveryClient.readConfig(fullName, ref, installationId),
      listFiles: (fullName, ref, installationId) => discoveryClient.listFiles(fullName, ref, installationId),
      repositoryBaseUrl: githubBaseUrl(settings),
      credentialKey: hostCredentials.key,
      logger,
    }).afterTemplateChange();
    await temporal.connection.close();
  }
} catch (error) {
  // The sandbox provider is not configured yet, or the request failed. The next run still works.
  logger.warn("the worker did not check the warm snapshot templates", { step: "boot", error: String(error) });
}

// docs/specs/run-workflow-structure.md. An open run from a release this code cannot replay would
// fail its next workflow task. The worker refuses to poll, so the previous release keeps the run.
const replayCheck = await createTemporalClient(env);
try {
  const replay = await checkOpenRunsReplay({ client: replayCheck, prisma, publicUrl: env.FACTOREE_PUBLIC_URL });
  if (!replay.ok) {
    logger.error("open runs need an earlier release, so the worker does not start", {
      step: "boot",
      version: buildInfo.version,
      runs: replay.blocking.map((entry) => entry.run?.runId ?? entry.workflowId),
      report: replay.report,
    });
    process.exit(78);
  }
} finally {
  await replayCheck.connection.close();
}

// docs/specs/drain-mode.md. The upgrade check passed, so a worker of a newer release ends drain mode,
// and the held runs start on this release. A restart of the same release keeps drain mode on.
try {
  if (await drainMode.endIfNewer()) {
    const started = await drainMode.release();
    logger.info("drain mode ended by this release", { step: "drain", version: buildInfo.version, started });
  }
} catch (error) {
  // The next sweep starts the held runs once drain mode is off.
  logger.error("the worker did not end drain mode", { step: "drain", error: String(error) });
}

// docs/specs/retro-agent.md. The stored retro settings are the truth. A save that could not reach
// Temporal, or a schedule removed by hand, is put right here, so the schedule follows the settings.
try {
  const scheduler = createRetroScheduler(blockerClient, env.FACTOREE_TEMPORAL_TASK_QUEUE);
  for (const stored of await retroSettingsStore.listAll()) {
    await scheduler.reconcile(stored).catch((error: unknown) =>
      logger.warn("the retro schedule of a tenant was not reconciled", { step: "boot", tenant_id: stored.tenantId, error: String(error) }),
    );
  }
} catch (error) {
  logger.warn("the worker did not reconcile the retro schedules", { step: "boot", error: String(error) });
}

// docs/specs/error-watch.md. The stored error sources are the truth, and each schedule follows them.
try {
  const scheduler = createErrorWatchScheduler(blockerClient, env.FACTOREE_TEMPORAL_TASK_QUEUE);
  for (const { productId, watched } of await errorWatchStore.productsWithSources()) {
    await scheduler.reconcile(productId, watched).catch((error: unknown) =>
      logger.warn("the error watch schedule of a product was not reconciled", { step: "boot", product_id: productId, error: String(error) }),
    );
  }
} catch (error) {
  logger.warn("the worker did not reconcile the error watch schedules", { step: "boot", error: String(error) });
}

// docs/specs/qa-sweep.md. The stored settings are the truth, and each schedule follows them.
try {
  const scheduler = createQaSweepScheduler(blockerClient, env.FACTOREE_TEMPORAL_TASK_QUEUE);
  for (const stored of await qaSweepStore.allSettings()) {
    await scheduler.reconcile(stored).catch((error: unknown) =>
      logger.warn("the QA sweep schedule of a product was not reconciled", { step: "boot", product_id: stored.productId, error: String(error) }),
    );
  }
} catch (error) {
  logger.warn("the worker did not reconcile the QA sweep schedules", { step: "boot", error: String(error) });
}

// docs/specs/self-retro.md. The self retro schedule follows its stored settings, as the tenant retro's does.
try {
  await createSelfRetroScheduler(blockerClient, env.FACTOREE_TEMPORAL_TASK_QUEUE).reconcile(await selfRetroSettingsStore.read());
} catch (error) {
  logger.warn("the worker did not reconcile the self retro schedule", { step: "boot", error: String(error) });
}

// docs/specs/webhook-recovery.md. The GitHub redelivery schedule follows this release.
try {
  await ensureGitHubRedeliverySchedule(blockerClient, env.FACTOREE_TEMPORAL_TASK_QUEUE);
} catch (error) {
  logger.warn("the worker did not create or update the github-redelivery schedule", { step: "boot", error: String(error) });
}

// Issue #273. The check of the Linear tokens follows this release.
try {
  await ensureAppTokenSchedule(blockerClient, env.FACTOREE_TEMPORAL_TASK_QUEUE);
} catch (error) {
  logger.warn("the worker did not create or update the app-token-check schedule", { step: "boot", error: String(error) });
}

// docs/specs/host-credential-health.md. The host credential tests follow this release.
try {
  await ensureHostCredentialTestSchedule(blockerClient, env.FACTOREE_TEMPORAL_TASK_QUEUE);
} catch (error) {
  logger.warn("the worker did not create or update the host-credential-test schedule", { step: "boot", error: String(error) });
}

logger.info("worker started", {
  step: "boot",
  version: buildInfo.version,
  commit: buildInfo.commit,
  build_date: buildInfo.buildDate,
  sandbox_image_default: buildInfo.sandboxImageDefault ?? "none",
});
try {
  await worker.run();
} finally {
  await health.stop();
  clearInterval(reapTimer);
  clearInterval(retroRetentionTimer);
  clearInterval(blockerTimer);
  await blockerClient.connection.close();
  repositoryReader.close();
}
