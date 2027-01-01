import { derivedHostCoverageOf } from "~/domain/setup/derived-hosts.js";
import {
  registerRepositorySetupRoutes,
  type BuildAheadFailureView,
  type RepositorySetupRouteDependencies,
} from "./admin/repository-setup.routes.js";
import { repositoryNamesOf } from "~/activities/repository-credential.js";
import { PrismaRepositorySetupStore } from "~/persistence/prisma/repository-setup.prisma.js";
import { PrismaAppChangeIssueStore } from "~/persistence/prisma/app-change-issue.prisma.js";
import { toMembership } from "~/domain/products/membership.js";
import Fastify, { type FastifyInstance } from "fastify";
import type { BuildAheadTrigger } from "~/domain/runs/build-ahead.js";
import { masterKeysOf, type Env } from "~/config/env.js";
import type { Logger } from "~/telemetry/logger.js";
import type { FactoreePrismaClient } from "~/persistence/prisma/client.js";
import type { TenantRegistry } from "~/domain/products/tenant-registry.js";
import type { ProductRegistry } from "~/domain/products/product-registry.js";
import type { RepositoryRegistry } from "~/domain/products/repository-registry.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import type { InstallSettingsStore } from "~/domain/settings/install-settings.js";
import type { LinearTeamLookup } from "~/adapters/linear/team-lookup.js";
import type { RunRepository } from "~/domain/runs/run-repository.js";
import type { DelegationService } from "~/domain/runs/delegation-service.js";
import type { DiscoveryService } from "~/domain/products/discovery-service.js";
import { verifyGitHubSignature } from "~/adapters/github/webhook-verifier.js";
import { registerHealthRoutes, registerMetricsRoute } from "./health.routes.js";
import { HttpSaysoClient } from "~/adapters/sayso/sayso-client.js";
import { saysoConnectionOf } from "~/domain/settings/install-settings.js";
import { registerProductRoutes, type ProductRouteDependencies } from "./admin/products.routes.js";
import { registerHostCredentialRoutes } from "./admin/host-credentials.routes.js";
import { registerRegistryMappingRoutes } from "./admin/registry-mappings.routes.js";
import { PrismaRegistryMappingStore } from "~/persistence/prisma/registry-mapping.prisma.js";
import { checkRegistryLogin } from "~/adapters/registry/registry-login-check.js";
import { testHeaderCredential } from "~/adapters/registry/host-credential-tester.js";
import { registerHostCredentialHealthRoutes } from "./admin/host-credential-health.routes.js";
import { PrismaHostCredentialStore } from "~/persistence/prisma/host-credential.prisma.js";
import { registerRunRoutes } from "./admin/runs.routes.js";
import { registerRunTranscriptRoutes } from "./admin/run-transcripts.routes.js";
import { registerFloorRoutes } from "./admin/floor.routes.js";
import { registerResultRoutes } from "./admin/results.routes.js";
import { PrismaFloorReader } from "~/persistence/prisma/floor.prisma.js";
import { registerTemporalUi } from "./admin/temporal-ui.routes.js";
import { PrismaRunViewReader } from "~/persistence/prisma/run-view.prisma.js";
import { PrismaResultsStore } from "~/persistence/prisma/results.prisma.js";
import { PrismaRunEventStore } from "~/persistence/prisma/run-event.prisma.js";
import { registerProductSessionRoutes } from "./admin/product-sessions.routes.js";
import { registerCostLimitRoutes } from "./admin/cost-limits.routes.js";
import { PrismaProductSpend } from "~/persistence/prisma/product-spend.prisma.js";
import { PrismaCostOverview } from "~/persistence/prisma/cost-overview.prisma.js";
import { PrismaAgentSessionStore } from "~/persistence/prisma/agent-session.prisma.js";
import { registerInstallationRoutes } from "./admin/installations.routes.js";
import { registerContextSourceRoutes, type GitHubRepositoryContextDependencies } from "./admin/context-sources.routes.js";
import { registerSettingsRoutes } from "./admin/settings.routes.js";
import { registerRetroRoutes, type RetroRouteDependencies } from "./admin/retro.routes.js";
import { registerTestReviewRoutes } from "./admin/test-review.routes.js";
import { registerErrorWatchRoutes } from "./admin/error-watch.routes.js";
import { registerErrorAlertRoutes } from "./error-alert.routes.js";
import { openErrorTool } from "~/adapters/error-tools/index.js";
import { PrismaBenchmarkStore } from "~/persistence/prisma/benchmark.prisma.js";
import { PrismaPrProofStore } from "~/persistence/prisma/pr-proof.prisma.js";
import type { SendPrProofEvent } from "~/temporal/pr-proof-starter.js";
import type { BenchmarkStarter } from "~/temporal/benchmark-starter.js";
import { registerPrProofRoutes } from "./admin/pr-proof.routes.js";
import { registerBenchmarkRoutes } from "./admin/benchmark.routes.js";
import { PrismaQaSweepStore } from "~/persistence/prisma/qa-sweep.prisma.js";
import type { QaSweepScheduler } from "~/temporal/qa-sweep-schedule.js";
import { registerQaRoutes, type QaRouteDependencies } from "./admin/qa.routes.js";
import { PrismaErrorWatchStore } from "~/persistence/prisma/error-watch.prisma.js";
import type { ErrorWatchScheduler } from "~/temporal/error-watch-schedule.js";
import { PrismaTestReviewStore } from "~/persistence/prisma/test-review.prisma.js";
import { registerSelfRetroRoutes } from "./admin/self-retro.routes.js";
import { PrismaSelfRetroSettingsStore, PrismaSelfRetroStore } from "~/persistence/prisma/self-retro.prisma.js";
import type { SelfRetroScheduler } from "~/temporal/self-retro-schedule.js";
import { buildInfo } from "~/config/build-info.js";
import { PrismaRetroGatewayStore, PrismaRetroSettingsStore, PrismaRetroStore, PrismaSignalSourceStore, PrismaTranscriptStore } from "~/persistence/prisma/retro.prisma.js";
import { RetroGateway } from "~/domain/retro/retro-gateway.js";
import { registerRetroGatewayRoutes } from "./retro-gateway.routes.js";
import { registerContextGatewayRoutes } from "./context-gateway.routes.js";
import { ContextGateway } from "~/domain/context/context-gateway.js";
import { ContextSourceRegistry } from "~/domain/context/context-source-registry.js";
import type { ContextDeliverySourceProvider } from "~/domain/context/context-source-provider.js";
import { PrismaContextGatewayStore } from "~/persistence/prisma/context-gateway.prisma.js";
import { registerArtifactRoutes } from "./artifacts.routes.js";
import { PrismaStoredArtifactStore } from "~/persistence/prisma/stored-artifact.prisma.js";
import { S3ObjectStore } from "~/adapters/s3/s3-object-store.js";
import { completeBucket, effectiveBucket } from "~/domain/retro/transcript.js";
import { ExaSearch } from "~/adapters/exa/exa-search.js";
import { effectiveExaKey } from "~/domain/settings/install-settings.js";
import { registerProjectSecrets } from "~/domain/products/redaction-loader.js";
import { Redactor } from "~/telemetry/redaction.js";
import { registerSandboxProviderRoutes } from "./admin/sandbox-providers.routes.js";
import { registerDrainRoutes, type DrainRouteDependencies } from "./admin/drain.routes.js";
import { PrismaSandboxProviderStore } from "~/persistence/prisma/sandbox-provider.prisma.js";
import type { SandboxProviderStore } from "~/domain/settings/sandbox-providers.js";
import { registerModelCatalogRoutes } from "./admin/model-catalog.routes.js";
import type { ModelCatalogService } from "~/domain/products/model-catalog-service.js";
import { registerLinearWebhookRoutes } from "./webhooks/linear.routes.js";
import { registerWebhookHealthRoutes } from "./admin/webhook-health.routes.js";
import { PrismaWebhookHealthStore } from "~/persistence/prisma/webhook-health.prisma.js";
import { WebhookDeliveryRecorder } from "~/domain/webhooks/webhook-recorder.js";
import { registerGitHubWebhookRoutes, type GitHubWebhookDependencies } from "./webhooks/github.routes.js";
import { PrismaContextSourceConfigurationStore } from "~/persistence/prisma/context-source-configuration.prisma.js";
import { registerAdminGuard, resolvePrincipal } from "./auth/admin-guard.js";
import { registerAuthRoutes } from "./auth/auth.routes.js";
import type { AuthHandle } from "./auth/auth.js";
import { registerSetupRoutes, type SetupRouteDependencies } from "./setup/setup.routes.js";
import { registerOpenApi } from "./openapi.js";
import { registerUi } from "./ui.js";

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
}

export interface ServerDependencies {
  env: Pick<Env, "FACTOREE_PUBLIC_URL" | "FACTOREE_MASTER_KEY" | "FACTOREE_UNSAFE_LOCAL_SANDBOX"> &
    Partial<Pick<Env, "FACTOREE_MASTER_KEY_PREVIOUS" | "FACTOREE_SANDBOX_URL">> &
    Partial<
      Pick<
        Env,
        | "FACTOREE_SELF_RETRO_CREDENTIAL"
        | "FACTOREE_SELF_RETRO_CREDENTIAL_NAME"
        | "FACTOREE_S3_ENDPOINT"
        | "FACTOREE_S3_BUCKET"
        | "FACTOREE_S3_REGION"
        | "FACTOREE_S3_ACCESS_KEY"
        | "FACTOREE_S3_SECRET_KEY"
        | "FACTOREE_EVIDENCE_STORAGE"
        | "FACTOREE_TRANSCRIPT_S3_ENDPOINT"
        | "FACTOREE_TRANSCRIPT_S3_BUCKET"
        | "FACTOREE_TRANSCRIPT_S3_REGION"
        | "FACTOREE_TRANSCRIPT_S3_ACCESS_KEY"
        | "FACTOREE_TRANSCRIPT_S3_SECRET_KEY"
        | "FACTOREE_WEB_SEARCH_EXA_API_KEY"
      >
    >;
  /** The release version, for the OpenAPI document. */
  version: string;
  logger: Logger;
  prisma: FactoreePrismaClient;
  settings: InstallSettingsStore;
  /** docs/specs/sandbox-provider-spillover.md. Absent means the store on `prisma`. */
  sandboxProviders?: SandboxProviderStore;
  auth: AuthHandle;
  tenants: TenantRegistry;
  products: ProductRegistry;
  repositories: RepositoryRegistry;
  linearTeams: LinearTeamLookup;
  secrets: SecretStore;
  runs: RunRepository;
  delegation: DelegationService;
  /** Registers a repository and its Product from a `.factoree/config.yaml` declaration. */
  discovery: DiscoveryService;
  /**
   * Starts the sync of one GitHub App installation, keyed on the installation id so a repeated
   * `installation` event joins the run already in flight rather than start a second one.
   */
  startInstallationSync: (input: { tenantId: string; githubInstallationId: string }) => Promise<void>;
  /** docs/specs/run-speed.md. Requests a build-ahead when a bootstrap key changes. */
  buildAhead?: BuildAheadTrigger;
  /** docs/specs/setup-app-change-issues.md. Checks the setups of a repository after a push. */
  setupAfterPush?: (input: { tenantId: string; repositoryFullName: string }) => Promise<void>;
  /**
   * docs/specs/repository-setup-and-services.md. Lists the repositories one installation grants,
   * and starts one setup workflow. Absent in a server that starts no workflow, such as the
   * OpenAPI build, which still documents the routes.
   */
  repositorySetup?: Pick<RepositorySetupRouteDependencies, "listInstallationRepositories" | "startSetup" | "derivedHosts">;
  /** docs/specs/run-visibility.md. The Temporal UI inside the stack, or absent for none. */
  temporalUiUrl?: string | undefined;
  /** The Temporal namespace of the install. Absent means `default`. */
  temporalNamespace?: string;
  /** docs/specs/model-picker.md. The models.dev catalog. Absent in the OpenAPI build. */
  modelCatalog?: ModelCatalogService;
  /** docs/specs/skill-registry.md. The save-time check of a Product skill registry. */
  checkSkillRegistry?: ProductRouteDependencies["checkSkillRegistry"];
  /** docs/specs/proof-pack-and-visual-evidence.md. Records a pull request preview. */
  recordPullRequestPreview: GitHubWebhookDependencies["recordPullRequestPreview"];
  /** docs/specs/egress-honesty-and-issue-status.md. A pull request of a run merged or closed. */
  pullRequestClosed?: GitHubWebhookDependencies["pullRequestClosed"];
  /** docs/specs/pr-review-merge-and-deploy.md. Routes each event of a recorded pull request to its PR workflow. */
  pullRequestEvents?: GitHubWebhookDependencies["pullRequestEvents"];
  /** GitHub issue 144. Records the pull request of a failed-run draft from its first event. */
  recordDraftPullRequest?: GitHubWebhookDependencies["recordDraftPullRequest"];
  /** docs/specs/pr-review-merge-and-deploy.md. Reads what one GitHub App installation granted. */
  readGitHubAccess?: ProductRouteDependencies["readGitHubAccess"];
  /** docs/specs/github-repository-context-source.md. Reads a second repository through the GitHub App. */
  githubRepositoryContext?: GitHubRepositoryContextDependencies;
  /**
   * docs/specs/refiner-context-search.md. The configured context sources of a product, which the
   * context gateway searches and reads. Absent, the gateway answers every search with no source.
   */
  contextSources?: ContextDeliverySourceProvider;
  /** docs/specs/pr-review-merge-and-deploy.md, D5. The L4 pull requests whose gate failed. */
  pullRequestRecords?: ProductRouteDependencies["pullRequests"];
  /** The GitHub and Linear calls of setup. */
  setup: Pick<SetupRouteDependencies, "github" | "linear">;
  /** docs/specs/drain-mode.md. Absent in a server that starts no workflow, such as the OpenAPI build. */
  drain?: DrainRouteDependencies;
  /** The built UI. Absent, or a directory without index.html, serves no UI. */
  uiRoot?: string;
  /**
   * docs/specs/retro-agent.md. The retro schedule, the Linear issues of findings and the MCP client
   * of a signal source test. Absent in a server that starts no workflow, such as the OpenAPI build.
   */
  retro?: Pick<RetroRouteDependencies, "scheduler" | "linearIssues" | "mcpTools" | "redactor">;
  /** docs/specs/test-review.md. Starts the workflow of a test review. Absent in a server that starts no workflow. */
  startTestReview?: (reviewId: string) => Promise<void>;
  /** docs/specs/error-watch.md. The schedule of the checks. Absent in a server that starts no workflow. */
  errorWatch?: { scheduler: ErrorWatchScheduler };
  /** docs/specs/pr-proof.md. Reaches the workflow of the proofs of one pull request. Absent in a server that starts no workflow. */
  sendPrProofEvent?: SendPrProofEvent;
  /** docs/specs/benchmark.md. The workflows of the benchmarks. Absent in a server that starts no workflow. */
  benchmark?: BenchmarkStarter;
  /** docs/specs/qa-sweep.md. The schedule of the sweeps, and the upload of a screenshot to Linear. Absent in a server that starts no workflow. */
  qaSweep?: { scheduler: QaSweepScheduler; uploadFile: QaRouteDependencies["uploadFile"] };
  /** docs/specs/self-retro.md. The self retro schedule. Absent in a server that starts no workflow. */
  selfRetro?: { scheduler: SelfRetroScheduler };
}

/** A server with no workflow client documents the drain routes and turns nothing on. */
const NO_DRAIN: DrainRouteDependencies = {
  drainMode: {
    state: () => Promise.resolve(null),
    turnOn: () => Promise.reject(new Error("this server holds no drain mode")),
    turnOff: () => Promise.reject(new Error("this server holds no drain mode")),
  },
  openRuns: () => Promise.resolve([]),
  heldCount: () => Promise.resolve(0),
};

export const buildServer = (dependencies: ServerDependencies): FastifyInstance => {
  const app = Fastify({ logger: false, bodyLimit: 5 * 1024 * 1024 });
  const publicUrl = dependencies.env.FACTOREE_PUBLIC_URL;
  const masterKey = dependencies.env.FACTOREE_MASTER_KEY;
  // docs/specs/operations-and-key-rotation.md. Reads try the current key, then the old key.
  const masterKeys = masterKeysOf({ FACTOREE_MASTER_KEY: masterKey, FACTOREE_MASTER_KEY_PREVIOUS: dependencies.env.FACTOREE_MASTER_KEY_PREVIOUS });
  const localSandboxAllowed = dependencies.env.FACTOREE_UNSAFE_LOCAL_SANDBOX === "1";
  const sandboxProviders = dependencies.sandboxProviders ?? new PrismaSandboxProviderStore(dependencies.prisma, masterKeys);
  // docs/specs/webhook-recovery.md. Webhook health reads what the webhook routes write.
  const webhookHealthStore = new PrismaWebhookHealthStore(dependencies.prisma);
  const webhookHealth = new WebhookDeliveryRecorder({ store: webhookHealthStore, logger: dependencies.logger });

  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (request, body, done) => {
    const buffer = body as Buffer;
    request.rawBody = buffer;
    try {
      done(null, buffer.length === 0 ? {} : (JSON.parse(buffer.toString("utf8")) as unknown));
    } catch (error) {
      done(error as Error, undefined);
    }
  });

  // Swagger loads first, so it sees every route the plugin below declares.
  registerOpenApi(app, dependencies.version);
  if (dependencies.uiRoot !== undefined) registerUi(app, dependencies.uiRoot);

  void app.register((root) => {
    root.get("/api/openapi.json", () => app.swagger());
    registerHealthRoutes(root, dependencies.prisma);

    // docs/specs/release-0-1-0.md. Both webhook secrets come from the install settings, read for
    // each delivery, so a secret changed in the UI applies to the next delivery.
    registerLinearWebhookRoutes(root, {
      secret: async () => (await dependencies.settings.read()).linear.webhookSecret,
      delegation: dependencies.delegation,
      logger: dependencies.logger,
      webhookHealth,
    });
    registerGitHubWebhookRoutes(root, {
      discovery: dependencies.discovery,
      tenants: dependencies.tenants,
      verifySignature: async (raw, signature) => {
        const secret = (await dependencies.settings.read()).github.webhookSecret;
        return secret !== null && verifyGitHubSignature({ rawBody: raw, signature, secret }).ok;
      },
      startInstallationSync: dependencies.startInstallationSync,
      recordPullRequestPreview: dependencies.recordPullRequestPreview,
      logger: dependencies.logger,
      ...(dependencies.buildAhead === undefined ? {} : { buildAhead: dependencies.buildAhead }),
      ...(dependencies.setupAfterPush === undefined ? {} : { setupAfterPush: dependencies.setupAfterPush }),
      ...(dependencies.pullRequestClosed === undefined ? {} : { pullRequestClosed: dependencies.pullRequestClosed }),
      ...(dependencies.pullRequestEvents === undefined ? {} : { pullRequestEvents: dependencies.pullRequestEvents }),
      ...(dependencies.recordDraftPullRequest === undefined ? {} : { recordDraftPullRequest: dependencies.recordDraftPullRequest }),
      factoreeAppSlug: async () => (await dependencies.settings.read()).github.appSlug,
      ...(dependencies.sendPrProofEvent === undefined
        ? {}
        : { prProof: { modeOf: (tenantId: string, fullName: string) => new PrismaPrProofStore(dependencies.prisma).modeOf(tenantId, fullName), send: dependencies.sendPrProofEvent } }),
      webhookHealth,
    });

    // docs/specs/error-watch.md. The alert URL of an error source, reached with the token in its path.
    registerErrorAlertRoutes(root, { errors: new PrismaErrorWatchStore(dependencies.prisma), scheduler: dependencies.errorWatch?.scheduler ?? null, logger: dependencies.logger });

    registerAuthRoutes(root, { auth: dependencies.auth, publicUrl });

    // docs/specs/s3-object-store.md. The stable links of object store evidence.
    const objectStore = async () => {
      const bucket = completeBucket(effectiveBucket((await dependencies.settings.read()).objectStore, dependencies.env));
      return bucket === null ? null : new S3ObjectStore(bucket);
    };
    registerArtifactRoutes(root, {
      artifacts: new PrismaStoredArtifactStore(dependencies.prisma),
      objectStore,
      principal: (request) =>
        resolvePrincipal({ auth: dependencies.auth, prisma: dependencies.prisma, settings: dependencies.settings, logger: dependencies.logger }, request),
      masterKeys,
    });

    // docs/specs/retro-web-research.md. The retro gateway, reached from a retro sandbox with a session token.
    const exaKey = async (): Promise<string | null> => effectiveExaKey((await dependencies.settings.read()).webSearch, dependencies.env.FACTOREE_WEB_SEARCH_EXA_API_KEY);
    const retroStore = new PrismaRetroStore(dependencies.prisma);
    registerRetroGatewayRoutes(
      root,
      new RetroGateway({
        store: new PrismaRetroGatewayStore(dependencies.prisma),
        retros: retroStore,
        signalSources: new PrismaSignalSourceStore(dependencies.prisma),
        secrets: dependencies.secrets,
        mcpTools:
          dependencies.retro?.mcpTools ??
          (() => ({ callTool: () => Promise.reject(new Error("this server calls no MCP server")) })),
        webSearch: async () => {
          const key = await exaKey();
          return key === null ? null : new ExaSearch(key);
        },
        redactorFor: async (tenantId, productId, extra) => {
          const redactor = new Redactor(extra);
          await registerProjectSecrets(redactor, dependencies.secrets, tenantId, productId);
          const key = await exaKey();
          if (key !== null) redactor.addSecret(key);
          return redactor;
        },
        logger: dependencies.logger,
      }),
    );
    // docs/specs/refiner-context-search.md. The context gateway, reached from a work sprite with a refiner session token.
    const contextSources = dependencies.contextSources;
    registerContextGatewayRoutes(
      root,
      new ContextGateway({
        store: new PrismaContextGatewayStore(dependencies.prisma),
        sourcesFor: (tenantId, productId) =>
          contextSources === undefined
            ? Promise.resolve({ sources: new ContextSourceRegistry(), kinds: new Map() })
            : contextSources.configuredSourcesFor(tenantId, productId),
        redact: async (tenantId, productId, text) => {
          const redactor = new Redactor([]);
          await registerProjectSecrets(redactor, dependencies.secrets, tenantId, productId);
          return redactor.redactText(text);
        },
        logger: dependencies.logger,
      }),
    );
    registerSetupRoutes(root, {
      prisma: dependencies.prisma,
      settings: dependencies.settings,
      tenants: dependencies.tenants,
      products: dependencies.products,
      secrets: dependencies.secrets,
      linearTeams: dependencies.linearTeams,
      publicUrl,
      masterKey,
      localSandboxAllowed,
      sandboxProviders,
      buildAhead: dependencies.buildAhead,
      logger: dependencies.logger,
      startInstallationSync: dependencies.startInstallationSync,
      ...dependencies.setup,
    });

    registerTemporalUi(root, {
      auth: dependencies.auth,
      prisma: dependencies.prisma,
      settings: dependencies.settings,
      logger: dependencies.logger,
      upstream: dependencies.temporalUiUrl ?? null,
    });

    void root.register((admin) => {
      registerAdminGuard(admin, {
        auth: dependencies.auth,
        prisma: dependencies.prisma,
        settings: dependencies.settings,
        logger: dependencies.logger,
      });
      registerProductRoutes(admin, {
        products: dependencies.products,
        repositories: dependencies.repositories,
        tenants: dependencies.tenants,
        secrets: dependencies.secrets,
        linearTeams: dependencies.linearTeams,
        runs: dependencies.runs,
        ...(dependencies.buildAhead === undefined ? {} : { buildAhead: dependencies.buildAhead }),
        ...(dependencies.checkSkillRegistry === undefined ? {} : { checkSkillRegistry: dependencies.checkSkillRegistry }),
        ...(dependencies.modelCatalog === undefined ? {} : { modelCatalog: dependencies.modelCatalog }),
        ...(dependencies.readGitHubAccess === undefined ? {} : { readGitHubAccess: dependencies.readGitHubAccess }),
        sayso: async () => {
          const connection = saysoConnectionOf((await dependencies.settings.read()).sayso);
          return connection === null ? null : new HttpSaysoClient(connection);
        },
        ...(dependencies.pullRequestRecords === undefined ? {} : { pullRequests: dependencies.pullRequestRecords }),
        sandboxProviders,
      });
      // docs/specs/host-credentials.md.
      registerHostCredentialRoutes(admin, {
        products: dependencies.products,
        tenants: dependencies.tenants,
        secrets: dependencies.secrets,
        credentials: new PrismaHostCredentialStore(dependencies.prisma),
        checkRegistryLogin: (host, username, secret) => checkRegistryLogin(host, username, secret),
        testHeaderCredential: (credential, secret) => testHeaderCredential(credential, secret),
        installations: async (tenantId) =>
          (await dependencies.prisma.gitHubInstallation.findMany({ where: { tenantId } })).map((row) => row.githubInstallationId),
        listInstallationRepositories:
          dependencies.repositorySetup?.listInstallationRepositories ?? (() => Promise.reject(new Error("this server lists no repository"))),
        buildAhead: dependencies.buildAhead,
      });
      // docs/specs/registry-mapping.md.
      registerRegistryMappingRoutes(admin, {
        products: dependencies.products,
        tenants: dependencies.tenants,
        mappings: new PrismaRegistryMappingStore(dependencies.prisma),
      });
      registerModelCatalogRoutes(admin, { modelCatalog: dependencies.modelCatalog });
      const sessions = new PrismaAgentSessionStore(dependencies.prisma);
      // docs/specs/run-diagnostics.md.
      const runEvents = new PrismaRunEventStore(dependencies.prisma);
      // docs/specs/factory-floor.md.
      registerFloorRoutes(admin, { tenants: dependencies.tenants, floor: new PrismaFloorReader(dependencies.prisma) });
      // docs/specs/results-page.md.
      const results = new PrismaResultsStore(dependencies.prisma);
      registerResultRoutes(admin, { tenants: dependencies.tenants, products: dependencies.products, results });
      registerRunRoutes(admin, {
        tenants: dependencies.tenants,
        results,
        products: dependencies.products,
        runViews: new PrismaRunViewReader(dependencies.prisma),
        events: runEvents,
        artifacts: new PrismaStoredArtifactStore(dependencies.prisma),
        contextGateway: new PrismaContextGatewayStore(dependencies.prisma),
        // Issue #45. A Factoree UI stop takes the stop path of a Linear stop.
        stopRun: (input) => dependencies.delegation.stopRun(input),
        // docs/specs/draft-of-failed-run.md. A Factoree UI draft takes the path of a Linear reply.
        requestDraft: (input) => dependencies.delegation.requestDraft(input),
        userName: async (userId) => {
          const user = await dependencies.prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
          return user === null ? null : user.name.trim() || user.email;
        },
      });
      // docs/specs/read-transcripts.md. The worker writes the kept transcripts, and the API reads them.
      registerRunTranscriptRoutes(admin, {
        tenants: dependencies.tenants,
        products: dependencies.products,
        runViews: new PrismaRunViewReader(dependencies.prisma),
        transcripts: new PrismaTranscriptStore(dependencies.prisma, objectStore),
        redactorFor: async (tenantId, productId) => {
          const redactor = new Redactor([]);
          await registerProjectSecrets(redactor, dependencies.secrets, tenantId, productId);
          return redactor;
        },
        logger: dependencies.logger,
      });
      registerProductSessionRoutes(admin, {
        products: dependencies.products,
        tenants: dependencies.tenants,
        sessions,
      });
      // docs/specs/cost-limits.md. The month's spend, where the cap holds per role, and the budget warnings.
      registerCostLimitRoutes(admin, {
        products: dependencies.products,
        tenants: dependencies.tenants,
        spend: new PrismaProductSpend(dependencies.prisma),
        overview: new PrismaCostOverview(dependencies.prisma),
      });
      registerInstallationRoutes(admin, {
        tenants: dependencies.tenants,
        startInstallationSync: dependencies.startInstallationSync,
        ...(dependencies.readGitHubAccess === undefined ? {} : { readInstallation: dependencies.readGitHubAccess }),
      });
      const prisma = dependencies.prisma;
      registerRepositorySetupRoutes(admin, {
        products: dependencies.products,
        tenants: dependencies.tenants,
        setups: new PrismaRepositorySetupStore(prisma),
        events: runEvents,
        appChangeIssues: new PrismaAppChangeIssueStore(prisma),
        registeredRepositories: async (tenantId) =>
          (await prisma.repository.findMany({ where: { tenantId } })).map((row) => ({
            ...row,
            linearProjects: row.linearProjects,
            requestedSecretNames: row.requestedSecretNames,
            membership: toMembership(row.membership),
          })),
        repositories: dependencies.repositories,
        ...(dependencies.buildAhead === undefined ? {} : { buildAhead: dependencies.buildAhead }),
        userName: async (userId) => {
          const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
          return user === null ? null : user.name.trim() || user.email;
        },
        installations: async (tenantId) =>
          (await prisma.gitHubInstallation.findMany({ where: { tenantId } })).map((row) => row.githubInstallationId),
        listInstallationRepositories:
          dependencies.repositorySetup?.listInstallationRepositories ?? (() => Promise.reject(new Error("this server lists no repository"))),
        startSetup: dependencies.repositorySetup?.startSetup ?? (() => Promise.reject(new Error("this server starts no workflow"))),
        derivedHosts: dependencies.repositorySetup?.derivedHosts,
        derivedHostCoverage: async (tenantId, productId) => {
          const product = await prisma.product.findUnique({ where: { id: productId }, select: { allowedDomains: true } });
          const registered = await prisma.repository.findMany({ where: { tenantId, productId, absentSince: null, membership: "accepted" }, select: { fullName: true } });
          return derivedHostCoverageOf(
            product?.allowedDomains ?? [],
            await new PrismaHostCredentialStore(prisma).list(tenantId, productId),
            registered.map((row) => row.fullName),
            await new PrismaRegistryMappingStore(prisma).list(tenantId, productId),
          );
        },
        buildAheadFailures: async (tenantId) => {
          const names = new Map((await sandboxProviders.list()).map((provider) => [provider.id, provider.name]));
          const byRepository = new Map<string, BuildAheadFailureView[]>();
          for (const row of await prisma.buildAheadFailure.findMany({ where: { tenantId }, orderBy: { failedAt: "desc" } })) {
            const fullName = repositoryNamesOf([row.repositoryUrl])?.[0];
            if (fullName === undefined) continue;
            const entries = byRepository.get(fullName) ?? [];
            entries.push({ provider: names.get(row.providerId) ?? row.providerId, reason: row.reason, failedAt: row.failedAt.toISOString() });
            byRepository.set(fullName, entries);
          }
          return byRepository;
        },
      });
      registerContextSourceRoutes(admin, {
        products: dependencies.products,
        tenants: dependencies.tenants,
        contextSources: new PrismaContextSourceConfigurationStore(dependencies.prisma),
        repositories: dependencies.repositories,
        secrets: dependencies.secrets,
        ...(dependencies.githubRepositoryContext === undefined ? {} : { githubRepository: dependencies.githubRepositoryContext }),
      });
      registerSandboxProviderRoutes(admin, {
        providers: sandboxProviders,
        settings: dependencies.settings,
        localSandboxAllowed,
        ...(dependencies.buildAhead === undefined ? {} : { buildAhead: dependencies.buildAhead }),
      });
      registerSettingsRoutes(admin, {
        prisma: dependencies.prisma,
        settings: dependencies.settings,
        tenants: dependencies.tenants,
        auth: dependencies.auth,
        publicUrl,
        sandboxUrl: dependencies.env.FACTOREE_SANDBOX_URL,
        masterKey,
        localSandboxAllowed,
        temporalNamespace: dependencies.temporalNamespace ?? "default",
        listLinearTeams: dependencies.setup.linear.listTeams,
        ...(dependencies.buildAhead === undefined ? {} : { buildAhead: dependencies.buildAhead }),
        ...(dependencies.readGitHubAccess === undefined ? {} : { readGitHubAccess: dependencies.readGitHubAccess }),
        objectStoreEnv: {
          FACTOREE_S3_ENDPOINT: dependencies.env.FACTOREE_S3_ENDPOINT,
          FACTOREE_S3_BUCKET: dependencies.env.FACTOREE_S3_BUCKET,
          FACTOREE_S3_REGION: dependencies.env.FACTOREE_S3_REGION,
          FACTOREE_S3_ACCESS_KEY: dependencies.env.FACTOREE_S3_ACCESS_KEY,
          FACTOREE_S3_SECRET_KEY: dependencies.env.FACTOREE_S3_SECRET_KEY,
          FACTOREE_EVIDENCE_STORAGE: dependencies.env.FACTOREE_EVIDENCE_STORAGE,
          FACTOREE_TRANSCRIPT_S3_ENDPOINT: dependencies.env.FACTOREE_TRANSCRIPT_S3_ENDPOINT,
          FACTOREE_TRANSCRIPT_S3_BUCKET: dependencies.env.FACTOREE_TRANSCRIPT_S3_BUCKET,
          FACTOREE_TRANSCRIPT_S3_REGION: dependencies.env.FACTOREE_TRANSCRIPT_S3_REGION,
          FACTOREE_TRANSCRIPT_S3_ACCESS_KEY: dependencies.env.FACTOREE_TRANSCRIPT_S3_ACCESS_KEY,
          FACTOREE_TRANSCRIPT_S3_SECRET_KEY: dependencies.env.FACTOREE_TRANSCRIPT_S3_SECRET_KEY,
          FACTOREE_WEB_SEARCH_EXA_API_KEY: dependencies.env.FACTOREE_WEB_SEARCH_EXA_API_KEY,
        },
      });
      // docs/specs/retro-agent.md.
      registerRetroRoutes(admin, {
        tenants: dependencies.tenants,
        products: dependencies.products,
        secrets: dependencies.secrets,
        retroSettings: new PrismaRetroSettingsStore(dependencies.prisma),
        retros: new PrismaRetroStore(dependencies.prisma),
        signalSources: new PrismaSignalSourceStore(dependencies.prisma),
        webResults: new PrismaRetroGatewayStore(dependencies.prisma),
        scheduler: dependencies.retro?.scheduler ?? null,
        linearIssues: dependencies.retro?.linearIssues ?? (() => Promise.reject(new Error("this server creates no Linear issue"))),
        mcpTools:
          dependencies.retro?.mcpTools ??
          (() => ({ callTool: () => Promise.reject(new Error("this server calls no MCP server")) })),
        redactor: dependencies.retro?.redactor ?? { redactText: (text) => text },
        publicUrl,
        userName: async (userId) => {
          const user = await dependencies.prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
          return user === null ? null : user.name.trim() || user.email;
        },
        logger: dependencies.logger,
      });
      // docs/specs/test-review.md.
      registerTestReviewRoutes(admin, {
        tenants: dependencies.tenants,
        products: dependencies.products,
        repositories: dependencies.repositories,
        reviews: new PrismaTestReviewStore(dependencies.prisma),
        startReview: dependencies.startTestReview ?? null,
        userName: async (userId) => {
          const user = await dependencies.prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
          return user === null ? null : user.name.trim() || user.email;
        },
        logger: dependencies.logger,
      });
      // docs/specs/error-watch.md.
      registerErrorWatchRoutes(admin, {
        tenants: dependencies.tenants,
        products: dependencies.products,
        repositories: dependencies.repositories,
        secrets: dependencies.secrets,
        errors: new PrismaErrorWatchStore(dependencies.prisma),
        openTool: openErrorTool,
        scheduler: dependencies.errorWatch?.scheduler ?? null,
        linearIssues: dependencies.retro?.linearIssues ?? (() => Promise.reject(new Error("this server creates no Linear issue"))),
        publicUrl,
        userName: async (userId) => {
          const user = await dependencies.prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
          return user === null ? null : user.name.trim() || user.email;
        },
        logger: dependencies.logger,
      });
      // docs/specs/pr-proof.md.
      registerPrProofRoutes(admin, { tenants: dependencies.tenants, products: dependencies.products, proofs: new PrismaPrProofStore(dependencies.prisma) });
      // docs/specs/benchmark.md.
      registerBenchmarkRoutes(admin, {
        tenants: dependencies.tenants,
        products: dependencies.products,
        repositories: dependencies.repositories,
        sandboxProviders,
        benchmarks: new PrismaBenchmarkStore(dependencies.prisma),
        starter: dependencies.benchmark ?? null,
        userName: async (userId) => {
          const user = await dependencies.prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
          return user === null ? null : user.name.trim() || user.email;
        },
        logger: dependencies.logger,
      });
      // docs/specs/qa-sweep.md.
      registerQaRoutes(admin, {
        tenants: dependencies.tenants,
        products: dependencies.products,
        repositories: dependencies.repositories,
        sweeps: new PrismaQaSweepStore(dependencies.prisma),
        scheduler: dependencies.qaSweep?.scheduler ?? null,
        linearIssues: dependencies.retro?.linearIssues ?? (() => Promise.reject(new Error("this server creates no Linear issue"))),
        uploadFile: dependencies.qaSweep?.uploadFile ?? (() => Promise.reject(new Error("this server uploads no file"))),
        publicUrl,
        userName: async (userId) => {
          const user = await dependencies.prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
          return user === null ? null : user.name.trim() || user.email;
        },
        logger: dependencies.logger,
      });
      // docs/specs/self-retro.md.
      registerSelfRetroRoutes(admin, {
        prisma: dependencies.prisma,
        tenants: dependencies.tenants,
        settings: new PrismaSelfRetroSettingsStore(dependencies.prisma, masterKeys),
        selfRetros: new PrismaSelfRetroStore(dependencies.prisma),
        scheduler: dependencies.selfRetro?.scheduler ?? null,
        linearIssues: dependencies.retro?.linearIssues ?? (() => Promise.reject(new Error("this server creates no Linear issue"))),
        credentialEnv: { value: dependencies.env.FACTOREE_SELF_RETRO_CREDENTIAL, name: dependencies.env.FACTOREE_SELF_RETRO_CREDENTIAL_NAME },
        build: buildInfo,
        redactor: dependencies.retro?.redactor ?? { redactText: (text) => text },
        publicUrl,
        userName: async (userId) => {
          const user = await dependencies.prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
          return user === null ? null : user.name.trim() || user.email;
        },
        logger: dependencies.logger,
      });
      registerDrainRoutes(admin, dependencies.drain ?? NO_DRAIN);
      registerWebhookHealthRoutes(admin, { store: webhookHealthStore });
      registerHostCredentialHealthRoutes(admin, { store: new PrismaHostCredentialStore(dependencies.prisma) });
      registerMetricsRoute(admin);
    });
  });

  return app;
};
