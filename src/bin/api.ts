import { readDerivedHosts } from "~/domain/setup/derived-hosts.js";
import { GitRepositoryReader } from "~/adapters/github/git-repository-reader.js";
import { GitHubRepositoryInstallations } from "~/adapters/github/repository-installation.js";
import { ConfiguredContextSourceProvider } from "~/domain/context/context-source-provider.js";
import { PrismaContextSourceConfigurationStore } from "~/persistence/prisma/context-source-configuration.prisma.js";
import { contextSourceFactories } from "./context-source-factories.js";
import { credentialKeyOf } from "~/domain/products/host-credentials.js";
import { PrismaHostCredentialStore } from "~/persistence/prisma/host-credential.prisma.js";
import { PrismaRepositorySetupStore } from "~/persistence/prisma/repository-setup.prisma.js";
import { SkaelRegistry } from "~/adapters/skael/skael-registry.js";
import { PrismaRunStopLog } from "~/persistence/prisma/run-stop.prisma.js";
import { PrismaRunDraftStore } from "~/persistence/prisma/run-draft.prisma.js";
import { PrismaRunViewReader } from "~/persistence/prisma/run-view.prisma.js";
import { fileURLToPath } from "node:url";
import { loadEnv, masterKeysOf } from "~/config/env.js";
import { Redactor } from "~/telemetry/redaction.js";
import { createLogger } from "~/telemetry/logger.js";
import { createPrismaClient } from "~/persistence/prisma/client.js";
import { PrismaRunRepository } from "~/persistence/prisma/run-repository.prisma.js";
import { PrismaWebhookLog } from "~/persistence/prisma/webhook-log.prisma.js";
import { PrismaErrorWatchStore } from "~/persistence/prisma/error-watch.prisma.js";
import { createLinearFileUploadApi, LinearEvidenceStorage } from "~/adapters/linear/linear-evidence-storage.js";
import { createPrProofEventSender } from "~/temporal/pr-proof-starter.js";
import { createBenchmarkStarter } from "~/temporal/benchmark-starter.js";
import { createQaSweepScheduler } from "~/temporal/qa-sweep-schedule.js";
import { createErrorWatchScheduler } from "~/temporal/error-watch-schedule.js";
import {
  PrismaProductRegistry,
  PrismaRepositoryRegistry,
  PrismaSecretStore,
  PrismaTenantRegistry,
} from "~/persistence/prisma/product-registry.prisma.js";
import { DelegationService } from "~/domain/runs/delegation-service.js";
import {
  createBuildAheadRequester,
  createPullRequestEventSender,
  createEndedMentionStarter,
  createRepositorySetupStarter,
  createTestReviewStarter,
  createSetupAfterPushRequester,
  createSyncInstallationStarter,
  createTemporalClient,
  createTemporalWorkflowStarter,
} from "~/temporal/connection.js";
import { BuildAheadTrigger } from "~/domain/runs/build-ahead.js";
import { PrismaWarmSnapshotStore } from "~/persistence/prisma/warm-snapshot.prisma.js";
import { buildServer } from "~/http/server.js";
import { LinearTokenProvider } from "~/domain/products/linear-token-provider.js";
import { TenantScopedLinearTeamLookup } from "~/adapters/linear/team-lookup-by-tenant.js";
import { createLinearAgentClient } from "~/adapters/linear/linear-agent-client.js";
import { createLinearIssueStatus } from "~/adapters/linear/linear-issue-status.js";
import { PullRequestCloseHandler } from "~/domain/runs/pull-request-close.js";
import { PullRequestEventRouter } from "~/domain/pull-requests/pull-request-router.js";
import { PrismaPullRequestStore } from "~/persistence/prisma/pull-request-store.prisma.js";
import { createRunWaits } from "./blocker-wait-wiring.js";
import { openRunViews } from "~/temporal/upgrade-check.js";
import type { RefusalNotifier } from "~/domain/runs/delegation-service.js";
import { GitHubAppTokenProvider } from "~/adapters/github/app-token-provider.js";
import { GitHubRepositoryDiscoveryClient } from "~/adapters/github/repository-discovery-client.js";
import { DiscoveryService } from "~/domain/products/discovery-service.js";
import { PrismaInstallSettingsStore } from "~/persistence/prisma/install-settings.prisma.js";
import { AuthHandle } from "~/http/auth/auth.js";
import { issueSetupToken } from "~/http/setup/setup-token.js";
import {
  convertGitHubAppManifest,
  readGitHubAppInstallation,
} from "~/adapters/github/app-manifest.js";
import {
  exchangeLinearCode,
  listLinearTeams,
  readLinearOrganization,
} from "~/adapters/linear/linear-app-flows.js";
import { ModelCatalogService } from "~/domain/products/model-catalog-service.js";
import { createRetroScheduler } from "~/temporal/retro-schedule.js";
import { createSelfRetroScheduler } from "~/temporal/self-retro-schedule.js";
import { createLinearIssues } from "~/adapters/linear/linear-issues.js";
import { McpJsonRpcClient } from "~/adapters/mcp/mcp-json-rpc-client.js";
import { PrismaModelCatalogStore } from "~/persistence/prisma/model-catalog.prisma.js";
import { createModelsDevSource } from "~/adapters/models-dev/models-dev-source.js";
import {
  githubApiBaseUrl,
  githubAppCredentials,
  githubBaseUrl,
  linearOAuthFromSettings,
  releaseVersion,
} from "./install-wiring.js";

const env = loadEnv();
// docs/specs/operations-and-key-rotation.md. The current key, then the old key during a rotation.
const masterKeys = masterKeysOf(env);
// docs/specs/release-0-1-0.md. The credentials live in the database, so the master key is the one
// secret of the environment. A stored credential reaches the log only through a call that names
// it, and the logger redacts every value it is given here.
const redactor = new Redactor([...masterKeys]);
const logger = createLogger({ level: env.FACTOREE_LOG_LEVEL, redactor });
const prisma = createPrismaClient(env.FACTOREE_DATABASE_URL);
const settings = new PrismaInstallSettingsStore(prisma, masterKeys, (value) => redactor.addSecret(value));
const tenants = new PrismaTenantRegistry(prisma, masterKeys);
const products = new PrismaProductRegistry(prisma);
const repositories = new PrismaRepositoryRegistry(prisma);
const secrets = new PrismaSecretStore(prisma, masterKeys);
const runs = new PrismaRunRepository(prisma);
const client = await createTemporalClient(env);

// A Linear access token lives for twenty-four hours. The provider refreshes it before it
// expires, with the client credentials the install settings hold at that moment.
const linearTokens = new LinearTokenProvider({
  tenants,
  oauth: linearOAuthFromSettings(settings),
  logger,
});

// Specification section 9. A routing refusal must reach the human, not only Linear's delivery
// log. `DelegationService` posts the reason on the agent session that raised it. No Run row
// exists yet at that point, so the token resolves from the workspace id the webhook carried.
const refusalNotifier: RefusalNotifier = {
  postFailure: async (workspaceId, sessionId, message) => {
    const linearClient = createLinearAgentClient(await linearTokens.tokenFor(workspaceId));
    await linearClient.fail(sessionId, message);
  },
  // docs/specs/run-recovery.md. A plain answer to a reply that starts no follow-up run.
  postResponse: async (workspaceId, sessionId, message) => {
    const linearClient = createLinearAgentClient(await linearTokens.tokenFor(workspaceId));
    await linearClient.respond(sessionId, message);
  },
};

// docs/specs/blocked-by-wait.md, DI-21.89. The API holds a blocked delegation, stops or answers a
// waiting run, and sweeps the tenant at once when a Factoree pull request merges.
const { blockerWait, drainMode, monthlyBudget, recoveryRuns } = createRunWaits({
  prisma,
  linearToken: (workspaceId) => linearTokens.tokenFor(workspaceId),
  client,
  taskQueue: env.FACTOREE_TEMPORAL_TASK_QUEUE,
  logger,
});

const delegation = new DelegationService({
  tenants,
  products,
  repositories,
  webhookLog: new PrismaWebhookLog(prisma),
  starter: createTemporalWorkflowStarter(client, env.FACTOREE_TEMPORAL_TASK_QUEUE),
  refusalNotifier,
  // docs/specs/run-recovery.md. A reply after a failed run starts a follow-up run.
  sessionRuns: runs,
  runViews: new PrismaRunViewReader(prisma),
  logger,
  repositoryBaseUrl: githubBaseUrl(settings),
  productPageUrl: (productId) => `${env.FACTOREE_PUBLIC_URL.replace(/\/+$/, "")}/products/${productId}`,
  // Issue #45. Records who stopped a run and from where.
  stops: new PrismaRunStopLog(prisma),
  // docs/specs/draft-of-failed-run.md. The facts and the record of a draft of a failed run.
  drafts: new PrismaRunDraftStore(prisma),
  blockerWait,
  drainMode,
  // docs/specs/unattended-runs.md. A human reply cancels a pending recovery run.
  recoveryRuns,
  // docs/specs/cost-limits.md. While a product spent its monthly budget, a new run waits as a row.
  monthlyBudget,
  // docs/specs/pr-review-merge-and-deploy.md, slice 5. A reply after a failed deploy starts a follow-up run.
  deployFailures: new PrismaPullRequestStore(prisma),
  // docs/specs/error-watch.md. A run reads the text of a production error as data, never as its task.
  productionErrors: new PrismaErrorWatchStore(prisma),
  // docs/specs/pr-feedback-loop.md, DI-21.211. A reply while a pull request of the session is open goes to its PR workflow.
  pullRequestReplies: { byAgentSession: (tenantId, agentSessionId, event) => pullRequestEvents.byAgentSession(tenantId, agentSessionId, event) },
});

// The Products administration route resolves a team key by tenant. `TenantScopedLinearTeamLookup`
// reads the workspace id of that tenant, then asks `linearTokens` for its access token.
const linearTeams = new TenantScopedLinearTeamLookup(
  { linearWorkspaceIdFor: async (tenantId) => (await prisma.tenant.findUnique({ where: { id: tenantId } }))?.linearWorkspaceId ?? null },
  linearTokens,
);

// Ruling 1 and ruling 2. One credential path to GitHub: every GitHub adapter mints its token
// through this one provider, and every mint carries only the scope its one operation needs.
const githubTokens = new GitHubAppTokenProvider({ credentials: githubAppCredentials(settings) });

// The GitHub webhook route reads and writes the same `.factoree/config.yaml` declaration
// `syncInstallationWorkflow` reads, through the same `DiscoveryService`.
const discoveryClient = new GitHubRepositoryDiscoveryClient({
  apiBaseUrl: githubApiBaseUrl(settings),
  tokens: githubTokens,
});
const discovery = new DiscoveryService(discoveryClient, products, repositories, linearTeams, logger, new PrismaRepositorySetupStore(prisma));

const startInstallationSync = createSyncInstallationStarter(client, env.FACTOREE_TEMPORAL_TASK_QUEUE);
// docs/specs/run-speed.md. A changed bootstrap key requests a build-ahead of the warm snapshot.
const warmSnapshots = new PrismaWarmSnapshotStore(prisma);
const buildAhead = new BuildAheadTrigger({
  request: createBuildAheadRequester(client, env.FACTOREE_TEMPORAL_TASK_QUEUE),
  products,
  repositories,
  snapshotKeys: (tenantId, repositoryUrl) => warmSnapshots.keysFor(tenantId, repositoryUrl),
  // docs/specs/change-sets.md, DI-21.137. A stored set snapshot is kept current.
  setSnapshots: () => warmSnapshots.listSets(),
  readConfig: (fullName, ref, installationId) => discoveryClient.readConfig(fullName, ref, installationId),
  listFiles: (fullName, ref, installationId) => discoveryClient.listFiles(fullName, ref, installationId),
  repositoryBaseUrl: githubBaseUrl(settings),
  // docs/specs/host-credentials.md. The credential hosts are part of the bootstrap key.
  credentialKey: async (tenantId, productId) => credentialKeyOf(await new PrismaHostCredentialStore(prisma).list(tenantId, productId)),
  logger,
});

// docs/specs/proof-pack-and-visual-evidence.md. The Run is over when CI publishes the preview, so
// the link reaches the Linear session from here. The tenant row carries the workspace id.
const recordPullRequestPreview = async (input: {
  tenantId: string;
  repositoryFullName: string;
  commitSha: string;
  previewUrl: string;
}): Promise<boolean> => {
  const target = await runs.setPullRequestPreview(
    input.tenantId,
    input.repositoryFullName,
    input.commitSha,
    input.previewUrl,
  );
  if (target === null) return false;
  const tenant = await prisma.tenant.findUnique({ where: { id: input.tenantId } });
  if (tenant === null) return false;
  const linearClient = createLinearAgentClient(await linearTokens.tokenFor(tenant.linearWorkspaceId));
  await linearClient.addLink(target.linearAgentSessionId, "Preview", input.previewUrl);
  // The issue shows the first session link only, so the preview also gets one short message.
  if (target.changed) await linearClient.respond(target.linearAgentSessionId, `Preview: ${input.previewUrl}`);
  logger.info("pull request preview linked", { run_id: target.runId, step: "preview_link" });
  return true;
};

// docs/specs/egress-honesty-and-issue-status.md. A merged or closed pull request of a run moves its
// issue status. The tenant row carries the workspace id of the Linear token.
const linearTokenOfTenant = async (tenantId: string): Promise<string> => {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  if (tenant === null) throw new Error(`no tenant ${tenantId} for the issue status`);
  return await linearTokens.tokenFor(tenant.linearWorkspaceId);
};
const pullRequestClose = new PullRequestCloseHandler({
  webhookLog: new PrismaWebhookLog(prisma),
  runs,
  issues: async (tenantId) => createLinearIssueStatus(await linearTokenOfTenant(tenantId)),
  respond: async (tenantId, sessionId, body) => createLinearAgentClient(await linearTokenOfTenant(tenantId)).respond(sessionId, body),
  logger,
  blockers: {
    // The webhook answers GitHub at once. The sweep logs its own failure, and the next tick retries.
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

// docs/specs/pr-review-merge-and-deploy.md. Each event of a recorded pull request goes to its PR workflow.
const pullRequestRecords = new PrismaPullRequestStore(prisma);
const pullRequestEvents = new PullRequestEventRouter({
  pullRequests: pullRequestRecords,
  signal: createPullRequestEventSender(client, env.FACTOREE_TEMPORAL_TASK_QUEUE),
  logger,
  // docs/specs/pr-comments.md, DI-21.460. A mention on a merged or closed pull request.
  answerEndedMention: createEndedMentionStarter(client, env.FACTOREE_TEMPORAL_TASK_QUEUE),
});
const readAppCredentials = githubAppCredentials(settings);

const auth = new AuthHandle({ prisma, settings, publicUrl: env.FACTOREE_PUBLIC_URL, masterKey: env.FACTOREE_MASTER_KEY, logger });

const startRepositorySetup = createRepositorySetupStarter(client, env.FACTOREE_TEMPORAL_TASK_QUEUE);
// docs/specs/github-repository-context-source.md. A save and a test read the second repository
// through the GitHub App, with an installation of the same tenant only. The context gateway reads it
// the same way (docs/specs/refiner-context-search.md).
const githubRepositoryContext = {
  reader: new GitRepositoryReader(),
  access: new GitHubRepositoryInstallations({
    credentials: readAppCredentials,
    tokens: githubTokens,
    webBaseUrl: githubBaseUrl(settings),
    tenantInstallations: async (tenantId: string) =>
      (await prisma.gitHubInstallation.findMany({ where: { tenantId }, select: { githubInstallationId: true } })).map(
        (row) => row.githubInstallationId,
      ),
  }),
};

const app = buildServer({
  // docs/specs/drain-mode.md. The drain page lists the open runs that a breaking release waits for.
  drain: {
    drainMode,
    openRuns: () => openRunViews(client, prisma),
    heldCount: () => prisma.run.count({ where: { status: "WAITING_FOR_UPDATE" } }),
  },
  repositorySetup: {
    listInstallationRepositories: (installationId) => discoveryClient.listInstallationRepositories(installationId),
    startSetup: startRepositorySetup,
    // docs/specs/private-stack-onboarding.md. The derived hosts at the head of the default branch.
    derivedHosts: async (fullName, installationId, mappings) => {
      const repository = (await discoveryClient.listInstallationRepositories(installationId)).find((entry) => entry.fullName === fullName);
      if (repository === undefined) return [];
      const headSha = await discoveryClient.headSha(fullName, repository.defaultBranch, installationId);
      return readDerivedHosts(discoveryClient, fullName, headSha, installationId, mappings);
    },
  },
  env,
  version: releaseVersion(),
  logger,
  prisma,
  settings,
  auth,
  tenants,
  products,
  repositories,
  linearTeams,
  secrets,
  runs,
  delegation,
  discovery,
  startInstallationSync,
  buildAhead,
  setupAfterPush: createSetupAfterPushRequester(client, env.FACTOREE_TEMPORAL_TASK_QUEUE),
  temporalUiUrl: env.FACTOREE_TEMPORAL_UI_URL,
  temporalNamespace: env.FACTOREE_TEMPORAL_NAMESPACE,
  // docs/specs/skill-registry.md. Skael is the one registry kind.
  // docs/specs/model-picker.md. The product page picks models from the models.dev catalog.
  modelCatalog: new ModelCatalogService({ store: new PrismaModelCatalogStore(prisma), source: createModelsDevSource(), logger }),
  checkSkillRegistry: (registry, key) => new SkaelRegistry({ url: registry.url, key, set: registry.set }).check(),
  recordPullRequestPreview,
  pullRequestClosed: (input) => pullRequestClose.handle(input),
  pullRequestEvents,
  // GitHub issue 144, DI-21.242. A failed-run draft with no record is recorded by its first event.
  recordDraftPullRequest: async (tenantId, repositoryFullName, number) =>
    (await pullRequestRecords.recordDraftPullRequest(tenantId, repositoryFullName, number)) !== null,
  pullRequestRecords,
  readGitHubAccess: async (installationId) => readGitHubAppInstallation({ credentials: await readAppCredentials(), installationId }),
  githubRepositoryContext,
  // docs/specs/refiner-context-search.md. The context gateway reads the product's sources as the worker does.
  contextSources: new ConfiguredContextSourceProvider({
    configurations: new PrismaContextSourceConfigurationStore(prisma),
    secrets: { read: (tenantId, productId, name) => secrets.get(tenantId, productId, name) },
    fixedSources: () => [],
    factories: contextSourceFactories({ repositoryReader: githubRepositoryContext.reader, githubRepositoryAccess: githubRepositoryContext.access }),
  }),
  setup: {
    github: {
      convertManifest: (input) => convertGitHubAppManifest(input),
      readInstallation: (input) => readGitHubAppInstallation(input),
    },
    linear: {
      exchangeCode: (input) => exchangeLinearCode(input),
      readOrganization: (accessToken) => readLinearOrganization(accessToken),
      listTeams: async (linearWorkspaceId) => listLinearTeams(await linearTokens.tokenFor(linearWorkspaceId)),
    },
  },
  // docs/specs/retro-agent.md. The schedule follows each save of the retro settings. A finding's
  // issue acts as the Factoree app of the workspace, as an app-change issue does.
  retro: {
    scheduler: createRetroScheduler(client, env.FACTOREE_TEMPORAL_TASK_QUEUE),
    linearIssues: async (tenantId) => createLinearIssues(await linearTokenOfTenant(tenantId)),
    mcpTools: (endpoint, headers) => new McpJsonRpcClient({ endpoint, token: null, headers, fetch }),
    redactor,
  },
  // docs/specs/test-review.md. "Start test review" on a repository.
  startTestReview: createTestReviewStarter(client, env.FACTOREE_TEMPORAL_TASK_QUEUE),
  // docs/specs/error-watch.md. The schedule follows each save of an error source, and an alert starts a check early.
  errorWatch: { scheduler: createErrorWatchScheduler(client, env.FACTOREE_TEMPORAL_TASK_QUEUE) },
  // docs/specs/pr-proof.md.
  sendPrProofEvent: createPrProofEventSender(client, env.FACTOREE_TEMPORAL_TASK_QUEUE),
  // docs/specs/benchmark.md.
  benchmark: createBenchmarkStarter(client, env.FACTOREE_TEMPORAL_TASK_QUEUE),
  // docs/specs/qa-sweep.md. The schedule follows each save of the sweep settings.
  qaSweep: {
    scheduler: createQaSweepScheduler(client, env.FACTOREE_TEMPORAL_TASK_QUEUE),
    uploadFile: async (tenantId, file) =>
      (await new LinearEvidenceStorage(createLinearFileUploadApi(await linearTokenOfTenant(tenantId))).put({ ...file, tenantId, runId: "qa-sweep", kind: file.contentType.startsWith("video/") ? "video" : "screenshot" })).storageRef,
  },
  // docs/specs/self-retro.md. The self retro schedule follows each save of its settings.
  selfRetro: { scheduler: createSelfRetroScheduler(client, env.FACTOREE_TEMPORAL_TASK_QUEUE) },
  // dist/bin/api.js sits two levels below the repository root, beside ui/dist.
  uiRoot: fileURLToPath(new URL("../../ui/dist", import.meta.url)),
});
// docs/specs/release-0-1-0.md. Until setup ends, each start issues a new one-time setup token and
// names it once, in the log line below. Only its hash is stored.
const setupToken = await issueSetupToken(settings);
await app.listen({ port: env.FACTOREE_PORT, host: "0.0.0.0" });
logger.info("api started", { step: "boot", public_url: env.FACTOREE_PUBLIC_URL });
if (setupToken !== null) {
  logger.info(`setup is not complete. Open ${env.FACTOREE_PUBLIC_URL}/setup and enter the setup token ${setupToken}`, {
    step: "setup",
  });
}
