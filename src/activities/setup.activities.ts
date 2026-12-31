import { Context } from "@temporalio/activity";
import { openSpecFilesPromptOf, openSpecSetupContentOf, openSpecSetupFilesOf } from "~/domain/openspec/setup-openspec.js";
import { createHash } from "node:crypto";
import { installSystemPackages, SYSTEM_PACKAGE_HOSTS, sealSandbox } from "~/domain/runs/system-packages.js";
import { withTrailers } from "~/domain/publishing/commit-trailers.js";
import { choreSubjectOf } from "~/domain/publishing/commit-format.js";
import { parseDocument } from "yaml";
import type { RepositoryDiscoveryClient, RepositoryFileReader } from "~/adapters/github/repository-discovery-client.js";
import { parseFactoreeConfig, sandboxMinimumOf } from "~/domain/products/factoree-config.js";
import type { SandboxMinimum } from "~/domain/settings/install-settings.js";
import type { SandboxProviderSelector } from "~/domain/runs/provider-selection.js";
import type { ProductRegistry } from "~/domain/products/product-registry.js";
import type { RepositoryRegistry } from "~/domain/products/repository-registry.js";
import { registerProjectSecrets } from "~/domain/products/redaction-loader.js";
import { buildRepositoryUrl } from "~/domain/products/repository-url.js";
import { attachRunnerEnvironment, loadRunnerEnvironment } from "~/domain/products/runner-credentials.js";
import { CLAUDE_CREDENTIAL_NAMES, claudeApiHostOf, hasClaudeCredential, resolveRole } from "~/domain/products/agent-settings.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import type { GitHubTokenProvider } from "~/domain/products/github-token-provider.js";
import { buildActionPolicy } from "~/domain/policy/action-policy.js";
import { capturePatch, scanCapturedPatch } from "~/domain/publishing/patch.js";
import { loadKnownSecrets } from "~/domain/security/known-secrets.js";
import { describeHit, type KnownSecret, type SecretHit } from "~/domain/security/secret-scan.js";
import { recordSecretHits } from "./secret-hits.js";
import type { PullRequestPort } from "~/domain/publishing/pull-request.js";
import { publishToBranch } from "~/domain/publishing/trusted-checkout.js";
import type { AgentRunnerRegistry } from "~/domain/runs/agent-runner.js";
import { projectDefaultsOf } from "~/domain/runs/build-ahead.js";
import { checkoutPrimary, refreshPrimary, syncSubmodules, withoutUrlCredentials } from "~/domain/runs/checkout.js";
import { productInstallationRepositories } from "./repository-credential.js";
import { capInstructions, REPOSITORY_INSTRUCTION_FILES } from "~/domain/runs/repository-config-source.js";
import { SandboxSlotUnavailableError } from "~/domain/runs/sandbox-slot-error.js";
import type { WarmSnapshotStore } from "~/domain/runs/warm-snapshot.js";
import { PreviewStartError, startPreview, stopPreview, type PreviewHandle, type ReadinessProbe } from "~/domain/runs/preview.js";
import { bootstrapAllowListOf, toProjectRuntimeConfig } from "~/domain/runs/project-runtime-config.js";
import { allowListCovers, narrowAllowList, type Sandbox, type SandboxRef } from "~/domain/runs/sandbox.js";
import { BOOTSTRAP_TIMEOUT_MS, bootstrapScript } from "~/domain/runs/sandbox-manager.js";
import { dockerLogSize, dockerPullFailures, ensureDocker, listFakes, seedServices, startServices } from "~/domain/runs/services.js";
import { readSandboxFile, tooLargeLine } from "~/domain/runs/read-sandbox-file.js";
import { runVerification } from "~/domain/runs/verification.js";
import { alreadyRequested, pullRequestOf, type AppChangeIssueStore } from "~/domain/setup/app-change-issues.js";
import { ECOSYSTEM_HOSTS } from "~/domain/setup/ecosystem-hosts.js";
import {
  skipSourceOf,
  setupBranchName,
  setupSandboxRunId,
  type RepositorySetupStore,
  type RepositorySetupStatus,
  type SetupSessionUsage,
} from "~/domain/setup/repository-setup.js";
import {
  failureExcerpt,
  parseLeftOutStacks,
  parseProbeInputs,
  parseSetupSources,
  provenConfigOf,
  failPartsWithSecrets,
  renderSetupReport,
  withPreviewDependents,
  withSources,
  type SetupPartResult,
  type SetupReport,
} from "~/domain/setup/setup-report.js";
import type { BrowserDriver } from "~/domain/validation/browser-driver.js";
import { signInStepsOf } from "~/domain/validation/user-validator.js";
import { parseCoverageReport } from "~/domain/validation/coverage.js";
import { parseTestReport } from "~/domain/validation/test-report.js";
import { TEST_COMMAND } from "~/domain/test-review/test-review.js";
import { renderSetupConfigFixPrompt, renderSetupPrompt, SETUP_PROMPT_VERSION, type SetupPromptFields } from "~/prompts/setup.js";
import type { Logger } from "~/telemetry/logger.js";
import type { Redactor } from "~/telemetry/redaction.js";
import { commitTimestampOf } from "~/domain/publishing/commit-timestamp.js";
import { commandOutputOf } from "~/domain/runs/command-output.js";
import { credentialRefusalMessage, hostCredentialRefusalOf, refusalReasonOf, type HostCredentialRefusal } from "~/domain/products/host-credential-refusal.js";
import { NO_HOST_CREDENTIALS, type HostCredentialAccess } from "~/domain/products/host-credentials.js";
import { applyEgress, assertBindable, probeCredentialHosts, probeHosts, type CredentialBindingStore, type CredentialEgress } from "~/domain/runs/credential-egress.js";
import { recordRunEvent, type RunEventRecorder } from "~/domain/diagnostics/run-event.js";
import { higherPeak, killedOf, readSandboxFault, readSandboxPeak, reportSandboxFault, startResourceSampler, type SandboxPeak } from "~/domain/runs/sandbox-fault.js";
import { faultEgressFacts, withDeniedHosts } from "~/domain/diagnostics/egress-facts.js";
import { recordSessionFaults } from "./agent-session-recording.js";
import { isMember } from "~/domain/products/membership.js";
import { mappedConfigOf } from "~/domain/runs/mapped-config.js";
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";
import { forwardText, GoMappingConflictError, registryMappingLine, type RegistryMapping, type RegistryMappingReader } from "~/domain/products/registry-mappings.js";
import { readDerivedHosts, uncoveredDerivedHosts, type DerivedHostCoverage } from "~/domain/setup/derived-hosts.js";
import { applyRegistryMappings, RegistryMappingConflictError, rewriteRegistrySources, withPrivateSources } from "~/domain/publishing/registry-rewrite.js";

export interface SetupActivityDependencies {
  /** docs/specs/run-diagnostics.md. The writer of run events, absent in a test that records none. */
  events?: RunEventRecorder | undefined;
  setups: RepositorySetupStore;
  products: Pick<ProductRegistry, "findById">;
  sandbox: Sandbox;
  /**
   * docs/specs/sandbox-provider-spillover.md. Picks the provider of a setup by the rule of a run.
   * Absent means the default provider.
   */
  providerSelector?: SandboxProviderSelector | undefined;
  runners: AgentRunnerRegistry;
  secrets: SecretStore;
  tokens: GitHubTokenProvider;
  discoveryClient: Pick<RepositoryDiscoveryClient, "listInstallationRepositories">;
  /** docs/specs/setup-speed-and-history.md. Reads the head SHA and the files the setup input key needs. */
  repositoryFiles: RepositoryFileReader;
  /** docs/specs/setup-speed-and-history.md. The warm snapshots the session sandbox can start from. */
  warmSnapshots?: Pick<WarmSnapshotStore, "find"> | undefined;
  browser: BrowserDriver;
  previewProbe: ReadinessProbe;
  pullRequests: (token: string) => PullRequestPort;
  gitAuthor: () => Promise<{ name: string; email: string }>;
  repositoryBaseUrl: () => Promise<string>;
  redactor: Redactor;
  logger: Logger;
  /** docs/specs/setup-app-change-issues.md. The stored app-change issues, so the report names the ones already requested. */
  appChangeIssues?: Pick<AppChangeIssueStore, "listForRepository"> | undefined;
  /** docs/specs/host-credentials.md. The host credentials of a product, with their bindings. */
  hostCredentials?: ((tenantId: string, productId: string, checkoutRepositories: readonly string[]) => Promise<HostCredentialAccess>) | undefined;
  /** docs/specs/host-credentials.md. Where a sandbox with a `github` binding is recorded for its refresh. */
  credentialBindings?: CredentialBindingStore | undefined;
  /** docs/specs/host-credentials.md. The hosts the product's credentials reach, for the setup prompt. */
  credentialHosts?: ((tenantId: string, productId: string) => Promise<string[]>) | undefined;
  /** docs/specs/private-stack-onboarding.md. What already covers a derived host of the product. */
  derivedHostCoverage?: ((tenantId: string, productId: string) => Promise<DerivedHostCoverage>) | undefined;
  /**
   * docs/specs/change-sets.md, DI-21.145. The repositories of the product, so the setup agent can
   * name the one that serves a fake. Absent means the prompt names none.
   */
  repositories?: Pick<RepositoryRegistry, "listByProduct" | "findByFullName"> | undefined;
  /**
   * docs/specs/pr-live-state.md, DI-21.403. The product page of a product. The setup commit names the
   * setup history of its repository in its `Factoree-Run` trailer. Absent names none.
   */
  productPageUrl?: ((productId: string) => string) | undefined;
  /**
   * docs/specs/registry-mapping.md. The registry mappings of each product. The session and the proof
   * apply them as a run does, and the setup prompt and its input key hold them. Absent means none.
   */
  registryMappings?: RegistryMappingReader | undefined;
}

/** docs/specs/setup-speed-and-history.md. The prompt fields that hold no sandbox path. */
export type SetupPromptInputs = Omit<SetupPromptFields, "primaryRepositoryPath" | "appChangesPath" | "sourcesPath" | "leftOutPath" | "probeInputsPath">;

/** docs/specs/setup-speed-and-history.md. What a setup does after its inputs are read. */
export type PreparedSetup =
  | { kind: "run"; defaultBranch: string; headSha: string; prompt: SetupPromptInputs }
  | { kind: "skipped" }
  | { kind: "failed"; reason: string };

/**
 * docs/specs/setup-speed-and-history.md. The setup input key: the SHA-256 of the head SHA and the
 * rendered setup prompt, with fixed text where the sandbox paths go, and the product allow list, so
 * a setup after a denied host was allowed is not skipped.
 */
export const setupInputKeyOf = (headSha: string, prompt: SetupPromptInputs, allowedDomains: readonly string[] = []): string =>
  createHash("sha256")
    .update(JSON.stringify({ headSha, ...(allowedDomains.length === 0 ? {} : { allowedDomains: [...allowedDomains].sort() }), prompt: renderSetupPrompt({ ...prompt, primaryRepositoryPath: "<repository>", appChangesPath: "<app changes file>", sourcesPath: "<sources file>", leftOutPath: "<left-out file>", probeInputsPath: "<probe inputs file>" }) }))
    .digest("hex");

/** The agent session of one setup, and what it wrote. */
export type SetupSessionOutput =
  | {
      kind: "proposed";
      defaultBranch: string;
      baseSha: string;
      /** The `.factoree/**` patch the session wrote, with the allow list Factoree filled in. */
      patchBase64: string;
      proposal: string;
      observedHosts: string[];
      deniedHosts: string[];
      /** docs/specs/host-credentials.md. The credential and redirect hosts the session reached. */
      credentialHosts?: string[];
      egressRecorded: boolean;
      appChanges: string[];
      /** docs/specs/setup-speed-and-history.md. The session sandbox started from the warm snapshot. */
      warm: boolean;
      /** docs/specs/private-stack-onboarding.md. The source of each part, keyed `<kind>:<name>`. */
      sources?: Record<string, string>;
      /** GitHub issue 82. The stacks the agent found and did not propose, as failed `stack` parts. */
      leftOut?: SetupPartResult[];
      /** docs/specs/proof-without-a-page.md. The proof input of each probe, by probe name. Absent in an older session. */
      probeInputs?: Record<string, string>;
      /**
       * docs/specs/registry-mapping.md, DI-21.387. The mappings the setup froze before its session.
       * The proof uses them. Absent in a session of an older release.
       */
      registryMappings?: RegistryMapping[];
      /** docs/specs/openspec.md. The OpenSpec files Factoree adds to the pull request. Absent when it adds none. */
      openSpecPaths?: string[];
    }
  | { kind: "failed"; reason: string };

export interface SetupProofOutput {
  status: Extract<RepositorySetupStatus, "proposed" | "partial" | "failed" | "unchanged">;
  pullRequestUrl: string | null;
  failureMessage: string | null;
}

/** The longest a setup agent session may run. */
// setup@2 names this limit to the agent. Change both together.
const SETUP_SESSION_TIMEOUT_MS = 60 * 60_000;
/** The longest one proof command may run. */
const PROOF_COMMAND_TIMEOUT_MS = 30 * 60_000;
/** The time of the proof activity in its workflow, for a caller outside an activity. */
const PROOF_TIMEOUT_MS = 2 * 60 * 60_000;
/** What the proof keeps for the probes, the preview, the sign-ins and the pull request. */
const PROOF_REST_MS = 15 * 60_000;
/** A test report command with less time than this does not start. */
const TEST_REPORT_MIN_MS = 5 * 60_000;
/** GitHub issue 84. The least session time a retry after a hang needs to write a config. */
const SETUP_HANG_RETRY_MIN_MS = 10 * 60_000;
/** DI-21.742. The least session time that a correction of an invalid config needs. */
const SETUP_CONFIG_FIX_MIN_MS = 2 * 60_000;
/** docs/specs/proof-without-a-page.md. The longest one probe may run in the proof. */
const PROBE_PROOF_TIMEOUT_MS = 60_000;
const CONFIG = ".factoree/config.yaml";

const tail = (stdout: string, stderr: string): string => `${stdout}\n${stderr}`.trim().split("\n").slice(-30).join("\n").slice(-3000);

const hostsOf = (url: string): string[] => {
  try {
    return [new URL(url).hostname.toLowerCase()];
  } catch {
    return [];
  }
};

/** The bootstrap allow list of a config text, or none when it has no list or does not parse. */
const existingBootstrapHosts = (config: string | null): string[] => {
  if (config === null) return [];
  try {
    const hosts: unknown = (parseDocument(config).toJS() as { bootstrap?: { allowedDomains?: unknown } } | null)?.bootstrap?.allowedDomains;
    return Array.isArray(hosts) ? hosts.filter((host): host is string => typeof host === "string") : [];
  } catch {
    return [];
  }
};

/** Every path the worktree changed, from `git status`, so an ignored file is no escape. */
const changedPaths = async (sandbox: Sandbox, ref: SandboxRef, primaryPath: string): Promise<string[]> => {
  const status = await sandbox.exec(ref, {
    file: "git",
    args: ["-C", primaryPath, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=no", "--ignore-submodules=untracked"],
    cwd: "/",
  });
  const paths: string[] = [];
  const records = status.stdout.split("\0");
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]!;
    if (record.length < 4) continue;
    paths.push(record.slice(3));
    // A rename names its source in the next record.
    if (record[0] === "R" || record[0] === "C") index += 1;
  }
  return paths;
};

/** The whole time of the running activity. */
const proofTimeoutMs = (): number => {
  try {
    return Context.current().info.startToCloseTimeoutMs;
  } catch {
    return PROOF_TIMEOUT_MS;
  }
};

const readText = async (sandbox: Sandbox, ref: SandboxRef, path: string): Promise<string | null> => {
  const result = await sandbox.exec(ref, { file: "cat", args: [path], cwd: "/" });
  return result.exitCode === 0 ? result.stdout : null;
};

/** Why Factoree cannot read a proposed config, or null. Factoree writes the bootstrap allow list itself, so a missing one is no fault. */
const configProblem = (text: string): string | null => {
  try {
    const document = parseDocument(text);
    if (document.get("bootstrap") !== undefined) document.setIn(["bootstrap", "allowedDomains"], ["none.invalid"]);
    parseFactoreeConfig(document.toString());
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

/**
 * docs/specs/registry-mapping.md. Why a setup fails when a restore fails with registry mappings in
 * use: the reason names each mapping, and the part keeps its output tail.
 */
const withMappingsInUse = (reason: string, mappings: readonly RegistryMapping[]): string =>
  mappings.length === 0 ? reason : `${reason}, with the registry mappings ${mappings.map(registryMappingLine).join("; ")}`;

export const createSetupActivities = (dependencies: SetupActivityDependencies) => {
  const mappingsOf = async (tenantId: string, productId: string): Promise<RegistryMapping[]> =>
    (await dependencies.registryMappings?.list(tenantId, productId)) ?? [];

  const load = async (setupId: string) => {
    const setup = await dependencies.setups.findById(setupId);
    if (setup === null) throw new Error(`the setup ${setupId} does not exist`);
    const product = await dependencies.products.findById(setup.tenantId, setup.productId);
    if (product === null) throw new Error(`the product of the setup ${setupId} does not exist`);
    const url = buildRepositoryUrl(await dependencies.repositoryBaseUrl(), setup.repositoryFullName);
    return { setup, product, url };
  };

  /**
   * docs/specs/sandbox-provider-spillover.md. The sandbox provider of a setup: the rule of a run, with
   * no held slots. A setup prefers a provider with Docker, because its agent writes compose stacks.
   */
  const sandboxOf = async (
    setup: { id: string; tenantId: string },
    product: { sandboxProviderIds: string[] },
    url: string,
    /** docs/specs/sandbox-memory-and-size.md. The size the sandbox must have. */
    minimum: SandboxMinimum | null,
  ): Promise<Sandbox> => {
    if (dependencies.providerSelector === undefined || dependencies.sandbox.forProvider === undefined) return dependencies.sandbox;
    const providerId = await dependencies.providerSelector.selectForSetup({
      runId: setupSandboxRunId(setup.id),
      tenantId: setup.tenantId,
      allowedProviderIds: product.sandboxProviderIds,
      repositoryUrl: url,
      needsDocker: true,
      minimum,
    });
    return dependencies.sandbox.forProvider(providerId, minimum);
  };

  /** docs/specs/sandbox-memory-and-size.md. The `sandbox` minimum discovery stored for the repository. */
  const storedMinimumOf = async (setup: { tenantId: string; repositoryFullName: string }): Promise<SandboxMinimum | null> =>
    (await dependencies.repositories?.findByFullName(setup.tenantId, setup.repositoryFullName))?.sandboxMinimum ?? null;

  /**
   * docs/specs/host-credentials.md. The credentials of the product apply in every setup phase, as in
   * a run. A provider that cannot bind them fails the setup before it creates a sandbox.
   */
  const credentialEgressOf = async (sandbox: Sandbox, tenantId: string, productId: string, repository: string): Promise<CredentialEgress> => {
    // The setup repository may not be registered yet, and its checkout runs under the binding.
    const repositories = [repository];
    const access = dependencies.hostCredentials === undefined ? NO_HOST_CREDENTIALS : await dependencies.hostCredentials(tenantId, productId, repositories);
    assertBindable(sandbox, access);
    for (const binding of access.bindings) dependencies.redactor.addSecret(binding.value);
    return { tenantId, productId, access, store: dependencies.credentialBindings, repositories };
  };

  const createSandbox = async (
    sandbox: Sandbox,
    setupId: string,
    egress: CredentialEgress,
    allowedDomains: string[],
    /** docs/specs/registry-mapping.md, DI-21.387. The mappings the setup froze. */
    mappings: readonly RegistryMapping[],
    /** The proof seals in its install step, after the checkout of the base. */
    sealLater = false,
  ): Promise<SandboxRef> => {
    const ref = await sandbox.create({ runId: setupSandboxRunId(setupId), tenantId: egress.tenantId, productId: egress.productId });
    // docs/specs/system-packages.md, B-2. The setup agent and the repository commands of the proof
    // get no root package install. The proof installs the proposed packages before it seals.
    if (!sealLater) await sealSandbox(sandbox, ref);
    await attachRunnerEnvironment(dependencies.sandbox, ref, dependencies.secrets, egress.tenantId, egress.productId, mappings);
    await applyEgress(dependencies.sandbox, ref, allowedDomains, egress);
    await dependencies.sandbox.exec(ref, { file: "mkdir", args: ["-p", ref.workspacePath], cwd: "/" });
    await probeCredentialHosts(dependencies.sandbox, ref, egress.access);
    // docs/specs/sandbox-memory-and-size.md. The agent reads the peaks of its session, and the
    // report states the peaks of the proof.
    await startResourceSampler(dependencies.sandbox, ref);
    return ref;
  };

  /**
   * docs/specs/setup-speed-and-history.md. The session sandbox starts from the repository's warm
   * snapshot of the current template when one exists. A snapshot that does not restore leaves a
   * cold start. A full provider says nothing about the snapshot, so its error goes to the caller.
   */
  const startSessionSandbox = async (
    setup: { id: string; tenantId: string; productId: string; repositoryFullName: string },
    product: { sandboxProviderIds: string[] },
    url: string,
    allowedDomains: string[],
    mappings: readonly RegistryMapping[],
  ): Promise<{ ref: SandboxRef; warm: boolean; egress: CredentialEgress }> => {
    const sandbox = await sandboxOf(setup, product, url, await storedMinimumOf(setup));
    const egress = await credentialEgressOf(sandbox, setup.tenantId, setup.productId, setup.repositoryFullName);
    const provider = sandbox.warmSnapshots;
    const snapshot =
      provider === undefined || dependencies.warmSnapshots === undefined
        ? null
        : await dependencies.warmSnapshots.find({ tenantId: setup.tenantId, adapter: sandbox.name, repositoryUrl: url });
    if (provider !== undefined && snapshot !== null && snapshot.template === provider.template) {
      try {
        const ref = await provider.restore({ runId: setupSandboxRunId(setup.id), tenantId: setup.tenantId, productId: setup.productId }, snapshot.snapshotId);
        try {
          // A snapshot of an older image may hold no seal.
          await sealSandbox(sandbox, ref);
          await attachRunnerEnvironment(dependencies.sandbox, ref, dependencies.secrets, setup.tenantId, setup.productId, mappings);
          await applyEgress(dependencies.sandbox, ref, allowedDomains, egress);
          await probeCredentialHosts(dependencies.sandbox, ref, egress.access);
          await startResourceSampler(dependencies.sandbox, ref);
        } catch (error) {
          // The cold start below needs the slot this sandbox holds.
          await dependencies.sandbox.destroy(ref).catch(() => undefined);
          throw error;
        }
        return { ref, warm: true, egress };
      } catch (error) {
        if (error instanceof SandboxSlotUnavailableError) throw error;
        dependencies.logger.warn("the warm snapshot did not restore, so the setup sandbox starts cold", {
          setup_id: setup.id,
          snapshot_id: snapshot.snapshotId,
          detail: String(error).slice(0, 500),
        });
      }
    }
    return { ref: await createSandbox(sandbox, setup.id, egress, allowedDomains, mappings), warm: false, egress };
  };

  /**
   * GitHub issue 211, DI-21.489. A repository keeps one open setup pull request: the new one closes
   * each older one that Factoree still sees open, with a comment that links the new one, and deletes
   * its branch. A pull request that does not close, for example one a human merged a moment ago,
   * keeps its row for the reconcile after the next push.
   */
  const replaceOlderSetupPullRequests = async (
    port: PullRequestPort,
    setup: { id: string; tenantId: string; repositoryFullName: string; githubInstallationId: string },
    newUrl: string,
  ): Promise<void> => {
    for (const older of await dependencies.setups.unsettledPullRequests(setup.tenantId, setup.repositoryFullName)) {
      if (older.status === "closed" || older.id === setup.id || older.pullRequestUrl === null || older.pullRequestUrl === newUrl) continue;
      const pullRequest = pullRequestOf(older.pullRequestUrl);
      if (pullRequest === null) continue;
      try {
        await port.comment(pullRequest.slug, pullRequest.number, `Factoree replaced this setup pull request with ${newUrl}.`, older.githubInstallationId);
        await port.close(pullRequest.slug, pullRequest.number, older.githubInstallationId);
        await port.deleteBranch(pullRequest.slug, setupBranchName(older.id), older.githubInstallationId);
        await dependencies.setups.update(older.id, { status: "closed" });
      } catch (error) {
        dependencies.logger.warn("an older setup pull request did not close", { setup_id: setup.id, older_setup_id: older.id, error: String(error).slice(0, 500) });
      }
    }
  };

  /** The proof of one setup. proveAndPublishSetup times it. */
  const prove = async (input: { setupId: string; session: Extract<SetupSessionOutput, { kind: "proposed" }>; commitTimestamp?: string }): Promise<SetupProofOutput> => {
      const proofDeadline = Date.now() + proofTimeoutMs();
      const { setup, product, url } = await load(input.setupId);
      const session = input.session;
      let config;
      try {
        config = parseFactoreeConfig(session.proposal);
      } catch (error) {
        return { status: "failed", pullRequestUrl: null, failureMessage: `The proposed config is invalid: ${error instanceof Error ? error.message : String(error)}` };
      }
      // docs/specs/registry-mapping.md, DI-21.387. The mappings the setup froze before its session. A
      // session of an older release names none, and the proof reads the product's current list.
      const mappings = session.registryMappings ?? (await mappingsOf(setup.tenantId, setup.productId));
      // DI-21.385. The proposal names the private sources. Each command runs with the targets.
      const resolved = mappedConfigOf(toProjectRuntimeConfig(config, projectDefaultsOf(product)), mappings);
      const { runtime, verifyCommands, preview } = resolved;
      const patchDependencies = { sandbox: dependencies.sandbox, redactor: dependencies.redactor, registryMappings: mappings };
      let mappingRewrites: SetupReport["registryMappings"];
      const ownRepositories = await productInstallationRepositories(
        dependencies.repositories,
        setup.tenantId,
        setup.productId,
        setup.githubInstallationId,
      );
      const readToken = await dependencies.tokens.tokenForInstallation(
        setup.githubInstallationId,
        { contents: "read" },
        [...new Set([setup.repositoryFullName, ...ownRepositories])],
      );
      dependencies.redactor.addSecret(readToken);
      // docs/specs/secret-in-patch.md. The setup patch passes the scan of a run before its pull request.
      const known: KnownSecret[] = [
        ...(await loadKnownSecrets(dependencies, { tenantId: setup.tenantId, productId: setup.productId, githubInstallationIds: [setup.githubInstallationId] })),
        { name: "GitHub App token of this setup", value: readToken },
      ];
      let secretHits: SecretHit[] = [];
      const repositoryHosts = hostsOf(url);
      // docs/specs/sandbox-memory-and-size.md. The proof runs at the size the proposal asks for, so
      // the size it proves is the size the merge gives every later run.
      const proofSandbox = await sandboxOf(setup, product, url, sandboxMinimumOf(config));
      const egress = await credentialEgressOf(proofSandbox, setup.tenantId, setup.productId, setup.repositoryFullName);
      let ref = await createSandbox(proofSandbox, setup.id, egress, repositoryHosts, mappings, true);
      const parts: SetupPartResult[] = [];
      // docs/specs/run-diagnostics.md. The allow list of the phase a part ran in, for its host hints.
      let phaseAllowList: string[] = repositoryHosts;
      const failedParts: Array<{ part: SetupPartResult; allowList: string[]; log: string | undefined }> = [];
      let recordedFaults = 0;
      // docs/specs/sandbox-memory-and-size.md. The highest peaks of the proof sandboxes, and the
      // kernel kill lines already given to a part, so a later part gets only its own.
      let proofPeak: SandboxPeak | null = null;
      const seenKernelLines = new Set<string>();
      /** docs/specs/host-credential-health.md. The failed parts whose log shows a refused host credential. */
      const refusals = new Map<SetupPartResult, HostCredentialRefusal>();
      /** `log` is the full output of the part. Its tail can miss the line that names the refusal. */
      const record = (part: SetupPartResult, fullLog: string | undefined = part.logTail): void => {
        const log = part.passed || fullLog === undefined ? undefined : dependencies.redactor.redactText(withoutUrlCredentials(fullLog));
        const kept = { ...part, ...(part.logTail === undefined ? {} : { logTail: dependencies.redactor.redactText(withoutUrlCredentials(part.logTail)) }) };
        const refusal = log === undefined ? null : hostCredentialRefusalOf(log, egress.access.credentials);
        if (refusal !== null) {
          kept.reason = `${kept.reason ?? "it did not pass"}, and ${refusalReasonOf(refusal)}`;
          refusals.set(kept, refusal);
        }
        parts.push(kept);
        if (!kept.passed && kept.kind !== "account") failedParts.push({ part: kept, allowList: phaseAllowList, log });
      };
      /** docs/specs/private-stack-onboarding.md. The warm proof replaces the cold result of a part. */
      const replace = (part: SetupPartResult, log?: string): void => {
        const index = parts.findIndex((entry) => entry.kind === part.kind && entry.name === part.name);
        if (index >= 0) parts.splice(index, 1);
        record(part, log);
      };
      // The egress log goes with each sandbox, so its faults are written before it is destroyed.
      const recordProofFaults = async (): Promise<void> => {
        const peak = await readSandboxPeak(dependencies.sandbox, ref);
        if (peak !== null) proofPeak = higherPeak(proofPeak, peak);
        for (const { part, allowList, log } of failedParts.splice(0)) {
          const index = recordedFaults;
          recordedFaults += 1;
          // docs/specs/sandbox-memory-and-size.md. A part the kernel killed, or that hit a full
          // disk, names the sandbox fault in its reason. A setup starts no other setup run.
          const reading = await readSandboxFault(dependencies.sandbox, ref, { exitCode: null, stoppedByFactoree: false, output: part.logTail ?? "" });
          const fault = reading.fault === null ? null : { ...reading.fault, kernelLines: reading.fault.kernelLines.filter((line) => !seenKernelLines.has(line)) };
          if (fault !== null && (fault.kind === "sandbox_disk_full" || fault.kernelLines.length > 0)) {
            for (const line of fault.kernelLines) seenKernelLines.add(line);
            const message = await reportSandboxFault({
              recorder: dependencies.events,
              sink: undefined,
              tenantId: setup.tenantId,
              productId: setup.productId,
              repositoryFullName: setup.repositoryFullName,
              subject: { setupId: setup.id },
              stage: "setup_proof",
              attempt: 1,
              step: `setup_proof:${part.kind}`,
              checkName: `the setup proof of ${part.name}`,
              command: part.kind === "bootstrap" ? (runtime.bootstrapCommand ?? "") : part.name,
              exitCode: null,
              log: part.logTail ?? null,
              fault: fault.kind === "sandbox_out_of_memory" ? { ...fault, killed: killedOf(fault.kernelLines) } : fault,
              peak,
              idempotencyKey: `setup:${setup.id}:proof:${String(index)}`,
            });
            part.reason = `${part.reason ?? "it did not pass"}. ${message}`;
            // A sandbox fault goes first, as in a run.
            refusals.delete(part);
            continue;
          }
          const facts = await faultEgressFacts({ sandbox: dependencies.sandbox, ref, allowList }, part.logTail ?? null);
          await recordRunEvent(dependencies.events, {
            tenantId: setup.tenantId,
            subject: { setupId: setup.id },
            stage: "setup_proof",
            attempt: 1,
            role: null,
            kind: "command_failed",
            message: withDeniedHosts(`The setup proof of ${part.name} failed: ${part.reason ?? "it did not pass"}.`, facts),
            detail: {
              step: `setup_proof:${part.kind}`,
              command: part.kind === "bootstrap" ? (runtime.bootstrapCommand ?? "") : part.name,
              exitCode: null,
              durationMs: null,
              // The report holds an excerpt. The event holds the output, also of a part that a refusal failed.
              log: log ?? null,
              ...facts,
            },
            idempotencyKey: `setup:${setup.id}:proof:${String(index)}`,
          });
        }
      };
      const applyProposal = async (path: string): Promise<void> => {
        // DI-21.20. An empty patch means the agent kept the config on the default branch. Factoree
        // proves that config as it is, and git apply refuses an empty input.
        if (session.patchBase64 === "") return;
        const apply = await dependencies.sandbox.exec(ref, {
          file: "sh",
          args: ["-c", `printf '%s' "$FACTOREE_SETUP_PATCH" | base64 -d | git apply --index --whitespace=nowarn`],
          cwd: path,
          env: { FACTOREE_SETUP_PATCH: session.patchBase64 },
        });
        if (apply.exitCode !== 0) throw new Error(`the setup patch did not apply: ${tail(apply.stdout, apply.stderr)}`);
      };
      /**
       * docs/specs/private-stack-onboarding.md, GitHub issue 59. The bootstrap runs as a run runs it:
       * the same script, the same environment, the same phase egress and the same timeout.
       */
      const runBootstrap = async (path: string, afterRestore: boolean): Promise<{ part: SetupPartResult; log?: string }> => {
        if (runtime.bootstrapCommand === null) return { part: { kind: "bootstrap", name: "bootstrap", passed: true, reason: null } };
        const result = await dependencies.sandbox.exec(ref, { file: "sh", args: ["-c", bootstrapScript(runtime.bootstrapCommand)], cwd: path, timeoutMs: BOOTSTRAP_TIMEOUT_MS });
        if (!result.timedOut && result.exitCode === 0) return { part: { kind: "bootstrap", name: "bootstrap", passed: true, reason: null } };
        const failure = result.timedOut ? `ran longer than ${String(BOOTSTRAP_TIMEOUT_MS / 60_000)} minutes` : `exited with code ${String(result.exitCode)}`;
        const log = `${result.stdout}\n${result.stderr}`;
        return {
          part: {
            kind: "bootstrap",
            name: "bootstrap",
            passed: false,
            reason: withMappingsInUse(afterRestore ? `The bootstrap failed after a warm restore: it ${failure}` : `the bootstrap ${failure}`, mappings),
            logTail: failureExcerpt(log),
          },
          log,
        };
      };
      /**
       * docs/specs/system-packages.md, DI-21.482. The install step of a run: the proposed packages
       * install, and the sandbox seals, before any repository command. A warm restore is sealed
       * already and passes with no network. A failed install fails the bootstrap part.
       */
      const installPackages = async (afterRestore: boolean): Promise<boolean> => {
        const packages = runtime.systemPackages ?? [];
        if (packages.length > 0) await applyEgress(dependencies.sandbox, ref, [...repositoryHosts, ...SYSTEM_PACKAGE_HOSTS], egress);
        const outcome = await installSystemPackages(proofSandbox, ref, packages);
        if (packages.length > 0) await applyEgress(dependencies.sandbox, ref, repositoryHosts, egress);
        if (outcome.installed) return true;
        if (packages.length === 0) throw new Error(`${outcome.reason}: ${outcome.log.slice(0, 500)}`);
        const part: SetupPartResult = {
          kind: "bootstrap",
          name: "bootstrap",
          passed: false,
          reason: afterRestore ? `After a warm restore, ${outcome.reason}` : outcome.reason,
          ...(outcome.log === "" ? {} : { logTail: failureExcerpt(outcome.log) }),
        };
        if (afterRestore) replace(part);
        else record(part);
        return false;
      };
      /**
       * DI-21.487. A submodule that does not check out, such as one on a host outside the allow list,
       * fails the bootstrap part with the git output, so the report names the host. It does not end
       * the setup.
       */
      const syncProofSubmodules = async (checkout: { path: string; url: string }, afterRestore: boolean): Promise<boolean> => {
        try {
          await syncSubmodules(dependencies.sandbox, ref, checkout, readToken);
          return true;
        } catch (error) {
          const part: SetupPartResult = {
            kind: "bootstrap",
            name: "bootstrap",
            passed: false,
            reason: afterRestore ? "After a warm restore, the git submodules did not check out" : "the git submodules did not check out",
            logTail: failureExcerpt(error instanceof Error ? error.message : String(error)),
          };
          if (afterRestore) replace(part);
          else record(part);
          return false;
        }
      };
      /** docs/specs/proof-without-a-page.md. Runs one probe as a check sprite runs it, as `agent`, with its proof input. */
      const proveProbe = async (
        path: string,
        probe: { name: string; run: string },
        probeInput: string,
        /** The product test secrets a check gives the probe, so the proof runs it the same way. */
        environment: Record<string, string>,
      ): Promise<SetupPartResult> => {
        const withInput = `with the input \`${dependencies.redactor.redactText(probeInput)}\``;
        try {
          const result = await dependencies.sandbox.exec(ref, {
            file: "sh",
            args: ["-c", probe.run],
            cwd: path,
            env: { LANG: "C.UTF-8", ...environment, FACTOREE_PROBE_INPUT: probeInput },
            isolated: true,
            timeoutMs: PROBE_PROOF_TIMEOUT_MS,
          });
          const output = failureExcerpt(`${result.stdout}\n${result.stderr}`);
          if (result.timedOut) return { kind: "probe", name: probe.name, passed: false, reason: `it ran longer than ${String(PROBE_PROOF_TIMEOUT_MS / 1_000)} seconds ${withInput}`, logTail: output };
          if (result.exitCode !== 0) return { kind: "probe", name: probe.name, passed: false, reason: `it exited with code ${String(result.exitCode)} ${withInput}`, logTail: output };
          if (result.stdout.trim() === "") return { kind: "probe", name: probe.name, passed: false, reason: `it printed nothing ${withInput}`, logTail: output };
          return { kind: "probe", name: probe.name, passed: true, reason: null };
        } catch (error) {
          return { kind: "probe", name: probe.name, passed: false, reason: `it did not run ${withInput}`, logTail: String(error) };
        }
      };
      const bootstrapAllowList = [...new Set([...repositoryHosts, ...bootstrapAllowListOf(runtime)])];
      // docs/specs/private-stack-onboarding.md. The derived hosts that the bootstrap may reach
      // must resolve and connect, so a private feed fails here with a reason, not in the bootstrap.
      // DI-21.402. An entry that the mappings cover needs no connection to its host.
      const reachableDerivedHosts = [
        ...new Set(
          (setup.derivedHosts ?? [])
            .filter((entry) => entry.mapped !== true)
            .map((entry) => entry.host)
            .filter((host) => host !== "github.com" && !ECOSYSTEM_HOSTS.includes(host) && (allowListCovers(bootstrapAllowList, host) || egress.access.hosts.includes(host))),
        ),
      ].sort();
      let handle: PreviewHandle | null = null;
      let fakes: SetupReport["fakes"] = [];
      let finalPatch: { patchBase64: string; patchSha256: string; gitVersion: string; empty: boolean } | null = null;
      let snapshotId: string | null = null;
      let warmProof: SetupReport["warmProof"];
      let warmProofMs: number | null = null;
      try {
        let primary = await checkoutPrimary(dependencies.sandbox, ref, { url, ref: session.baseSha }, readToken);
        await applyProposal(primary.path);
        // docs/specs/registry-mapping.md. The proof restores through the mappings, as a run does. A
        // target prefix that the base holds fails the setup and names the file.
        try {
          const rewrites = await applyRegistryMappings(dependencies.sandbox, ref, primary.path, session.baseSha, mappings);
          mappingRewrites = mappings.map((mapping) => ({
            kind: mapping.kind,
            source: mapping.source,
            target: mapping.target,
            files: mapping.kind === "go" ? null : (rewrites.find((rewrite) => rewrite.mapping === mapping)?.files ?? 0),
          }));
        } catch (error) {
          // The finally below records the faults and destroys the sandbox.
          if (error instanceof RegistryMappingConflictError) return { status: "failed", pullRequestUrl: null, failureMessage: error.message };
          throw error;
        }

        const packagesInstalled = await installPackages(false);

        // Policy two: the bootstrap phase, with the repository hosts and the bootstrap allow list.
        phaseAllowList = [...bootstrapAllowList, ...egress.access.hosts];
        await applyEgress(dependencies.sandbox, ref, bootstrapAllowList, egress);
        await probeHosts(dependencies.sandbox, ref, reachableDerivedHosts, "derived host");
        const submodulesSynced = await syncProofSubmodules(primary, false);
        const services = runtime.services ?? null;
        let servicesPassed = true;
        if (runtime.docker === true) {
          try {
            await ensureDocker(dependencies.sandbox, ref);
            if (services !== null) await startServices(dependencies.sandbox, ref, primary.path, services);
          } catch (error) {
            servicesPassed = false;
            record({ kind: "services", name: "services", passed: false, reason: "the stack did not start", logTail: String(error) }, commandOutputOf(error));
          }
        }
        if (packagesInstalled && submodulesSynced) {
          const cold = await runBootstrap(primary.path, false);
          record(cold.part, cold.log);
        }
        const coldBootstrapPassed = parts.some((part) => part.kind === "bootstrap" && part.passed);
        if (coldBootstrapPassed && servicesPassed && services !== null) {
          try {
            await seedServices(dependencies.sandbox, ref, primary.path, services);
          } catch (error) {
            servicesPassed = false;
            record({ kind: "services", name: "services", passed: false, reason: "the seed failed", logTail: String(error) }, commandOutputOf(error));
          }
        }
        if (runtime.docker === true && servicesPassed) {
          record({ kind: "services", name: "services", passed: true, reason: null });
          if (services !== null) fakes = await listFakes(dependencies.sandbox, ref, primary.path, services).catch(() => []);
        }

        // docs/specs/private-stack-onboarding.md. The warm proof: the rest of the proof runs in a
        // sandbox restored from a snapshot of this one, as every work sprite starts.
        const snapshots = proofSandbox.warmSnapshots;
        if (coldBootstrapPassed && servicesPassed && snapshots === undefined) warmProof = "skipped";
        if (coldBootstrapPassed && servicesPassed && snapshots !== undefined) {
          const warmStarted = Date.now();
          if (runtime.warmCommand !== null && runtime.warmCommand !== undefined) {
            const warmCommand = await dependencies.sandbox.exec(ref, { file: "sh", args: ["-c", bootstrapScript(runtime.warmCommand)], cwd: primary.path, timeoutMs: BOOTSTRAP_TIMEOUT_MS });
            if (warmCommand.timedOut || warmCommand.exitCode !== 0) {
              dependencies.logger.warn("the warm command failed in the setup proof, so the snapshot holds a partial build cache", { setup_id: setup.id, exit_code: warmCommand.exitCode });
            }
          }
          snapshotId = await snapshots.take(ref);
          await recordProofFaults();
          await dependencies.sandbox.destroy(ref).catch(() => undefined);
          ref = await snapshots.restore({ runId: setupSandboxRunId(setup.id), tenantId: setup.tenantId, productId: setup.productId }, snapshotId);
          await attachRunnerEnvironment(dependencies.sandbox, ref, dependencies.secrets, setup.tenantId, setup.productId, mappings);
          phaseAllowList = repositoryHosts;
          await applyEgress(dependencies.sandbox, ref, repositoryHosts, egress);
          await probeCredentialHosts(dependencies.sandbox, ref, egress.access);
          await startResourceSampler(dependencies.sandbox, ref);
          primary = await refreshPrimary(dependencies.sandbox, ref, { url, ref: session.baseSha }, readToken);
          await applyProposal(primary.path);
          await rewriteRegistrySources(dependencies.sandbox, ref, primary.path, mappings, "forward");
          const warmPackagesInstalled = await installPackages(true);
          phaseAllowList = [...bootstrapAllowList, ...egress.access.hosts];
          await applyEgress(dependencies.sandbox, ref, bootstrapAllowList, egress);
          const warmSubmodulesSynced = await syncProofSubmodules(primary, true);
          let warmServicesPassed = true;
          if (runtime.docker === true) {
            try {
              await ensureDocker(dependencies.sandbox, ref);
              if (services !== null) await startServices(dependencies.sandbox, ref, primary.path, services);
            } catch (error) {
              warmServicesPassed = false;
              replace({ kind: "services", name: "services", passed: false, reason: "the stack did not start after a warm restore", logTail: String(error) }, commandOutputOf(error));
            }
          }
          const warmBootstrap = warmPackagesInstalled && warmSubmodulesSynced ? await runBootstrap(primary.path, true) : null;
          if (warmBootstrap !== null && !warmBootstrap.part.passed) replace(warmBootstrap.part, warmBootstrap.log);
          warmProof = warmBootstrap !== null && warmBootstrap.part.passed && warmServicesPassed ? "passed" : "failed";
          warmProofMs = Date.now() - warmStarted;
        }

        const bootstrapPassed = parts.some((part) => part.kind === "bootstrap" && part.passed);
        if (bootstrapPassed) {
          // Policy three: the agent phase, with the repository allow list alone.
          phaseAllowList = [...runtime.allowedDomains, ...egress.access.hosts];
          await applyEgress(dependencies.sandbox, ref, runtime.allowedDomains, egress);
          const environment: Record<string, string> = {};
          for (const descriptor of await dependencies.secrets.list(setup.tenantId, setup.productId)) {
            if (descriptor.kind !== "test" || !descriptor.injectIntoImplementer) continue;
            const value = await dependencies.secrets.get(setup.tenantId, setup.productId, descriptor.name);
            if (value !== null) environment[descriptor.name] = value;
          }
          const dockerLogStart = runtime.docker === true ? await dockerLogSize(dependencies.sandbox, ref).catch(() => 0) : 0;
          // docs/specs/test-review.md. A stale report of the repository must not pass for a new one.
          const testReport = config.verify.testReport;
          if (testReport !== undefined) {
            await dependencies.sandbox.exec(ref, { file: "rm", args: ["-f", "--", testReport.report], cwd: primary.path }).catch(() => undefined);
          }
          /** The full output of each failed command of the proof, by name. The verify log keeps its end only. */
          const outputs = new Map<string, string>();
          const onFailedOutput = (name: string, output: string): void => void outputs.set(name, output);
          const verification = await runVerification({
            onFailedOutput,
            sandbox: dependencies.sandbox,
            ref,
            workingDirectory: primary.path,
            commands: verifyCommands,
            environment,
            timeoutMs: PROOF_COMMAND_TIMEOUT_MS,
            redactor: dependencies.redactor,
          });
          // GitHub issue 86. The verify commands reach only the product allow list, so an image a
          // test starts and the bootstrap did not pull fails to pull. dockerd is the only record.
          const pullFailures =
            runtime.docker === true && verification.checks.some((check) => !check.passed)
              ? await dockerPullFailures(dependencies.sandbox, ref, dockerLogStart)
              : [];
          const pullNote =
            pullFailures.length === 0
              ? ""
              : "Docker could not pull an image while the verify commands ran. The verify commands reach only sandbox.allowedDomains, so the bootstrap must pull each image a test starts. The dockerd log:\n" +
                `${pullFailures.join("\n")}\n\n`;
          for (const check of verification.checks) {
            record(
              check.passed
                ? { kind: "verify", name: check.name, passed: true, reason: null }
                : {
                    kind: "verify",
                    name: check.name,
                    passed: false,
                    reason: `it exited with code ${check.exitCode}${pullNote === "" ? "" : ", and Docker could not pull an image"}`,
                    logTail: `${pullNote}${failureExcerpt(check.log ?? "")}`,
                  },
              check.passed ? undefined : `${pullNote}${outputs.get(check.name) ?? ""}`,
            );
          }
          // docs/specs/test-review.md, DI-21.561. The proof reads the test report before the coverage
          // command runs the tests again. With no `run`, the verify command `test` above wrote it.
          if (testReport !== undefined) {
            const fail = (reason: string, logTail?: string): SetupPartResult => ({ kind: "test-report", name: "test-report", passed: false, reason, ...(logTail === undefined ? {} : { logTail }) });
            let failure: SetupPartResult | null = null;
            const test = verification.checks.find((check) => check.name === TEST_COMMAND);
            // DI-21.561. The coverage command and the parts after it keep their time.
            const leftMs = proofDeadline - Date.now() - PROOF_REST_MS - (config.verify.coverage === undefined ? 0 : PROOF_COMMAND_TIMEOUT_MS);
            if (testReport.run === undefined) {
              if (test === undefined) failure = fail("it names no command, and no verify command is named `test`");
              else if (!test.passed) failure = fail("the verify command `test` that writes it failed");
            } else if (leftMs < Math.max(TEST_REPORT_MIN_MS, (test?.durationMs ?? 0) * 1.2)) {
              failure = fail("too little time of the proof was left to run its command, after the bootstrap and the verify commands");
            } else {
              const timeoutMs = Math.min(PROOF_COMMAND_TIMEOUT_MS, leftMs);
              outputs.delete("test-report");
              const run = await runVerification({
                onFailedOutput,
                sandbox: dependencies.sandbox,
                ref,
                workingDirectory: primary.path,
                commands: [{ name: "test-report", run: forwardText(testReport.run, mappings) }],
                environment,
                timeoutMs,
                redactor: dependencies.redactor,
              });
              const check = run.checks[0]!;
              if (!check.passed) {
                failure = fail(
                  `its command ${check.timedOut ? `ran longer than ${String(Math.round(timeoutMs / 60_000))} minutes` : `exited with code ${String(check.exitCode)}`}`,
                  failureExcerpt(check.log ?? ""),
                );
              }
            }
            if (failure === null) {
              const file = await readSandboxFile(dependencies.sandbox, ref, `${primary.path}/${testReport.report}`);
              const report = file.kind === "text" ? parseTestReport(file.text) : null;
              if (file.kind === "too_large") failure = fail(`the report ${tooLargeLine(testReport.report, file.bytes)}`);
              else if (file.kind === "missing") failure = fail(`the command wrote no report at ${testReport.report}`);
              else if (report === null) failure = fail(`test report format not supported: ${testReport.report} is not JUnit XML, TRX or \`go test -json\``);
              else if (report.tests.length === 0) failure = fail(`${testReport.report} names no test`);
            }
            // A verify command can have the same name, so only the failure of the report command has its output.
            record(failure ?? { kind: "test-report", name: "test-report", passed: true, reason: null }, failure?.logTail === undefined ? undefined : outputs.get("test-report"));
          }
          // docs/specs/proof-without-a-page.md. The coverage command must write a report in a
          // format Factoree reads. A stale report of the repository must not pass for a new one.
          const coverage = config.verify.coverage;
          if (coverage !== undefined) {
            await dependencies.sandbox.exec(ref, { file: "rm", args: ["-f", "--", coverage.report], cwd: primary.path }).catch(() => undefined);
            const run = await runVerification({
              onFailedOutput,
              sandbox: dependencies.sandbox,
              ref,
              workingDirectory: primary.path,
              commands: [{ name: "coverage", run: forwardText(coverage.run, mappings) }],
              environment,
              timeoutMs: PROOF_COMMAND_TIMEOUT_MS,
              redactor: dependencies.redactor,
            });
            const check = run.checks[0]!;
            const file = check.passed ? await readSandboxFile(dependencies.sandbox, ref, `${primary.path}/${coverage.report}`) : null;
            record(
              !check.passed
                ? {
                    kind: "coverage",
                    name: "coverage",
                    passed: false,
                    reason: `coverage did not run: ${check.timedOut ? `it ran longer than ${String(PROOF_COMMAND_TIMEOUT_MS / 60_000)} minutes` : `it exited with code ${String(check.exitCode)}`}`,
                    logTail: failureExcerpt(check.log ?? ""),
                  }
                : file?.kind !== "text"
                  ? {
                      kind: "coverage",
                      name: "coverage",
                      passed: false,
                      reason: file?.kind === "too_large" ? `the coverage report ${tooLargeLine(coverage.report, file.bytes)}` : `coverage did not run: it wrote no report at ${coverage.report}`,
                    }
                  : parseCoverageReport(file.text) === null
                    ? {
                        kind: "coverage",
                        name: "coverage",
                        passed: false,
                        reason: `coverage format not supported: ${coverage.report} is not lcov, Cobertura XML, a Go coverprofile or JaCoCo XML`,
                      }
                    : { kind: "coverage", name: "coverage", passed: true, reason: null },
              check.passed ? undefined : outputs.get("coverage"),
            );
          }
          // docs/specs/proof-without-a-page.md. Each probe runs once with the trivial input the
          // setup agent named for it, and must exit 0 and print output. Factoree holds no input per
          // technology, so a probe with no input is left out.
          const servicesFailed = parts.some((part) => part.kind === "services" && !part.passed);
          for (const probe of runtime.probes ?? []) {
            if (servicesFailed) {
              record({ kind: "probe", name: probe.name, passed: false, reason: "it needs the services, which failed" });
              continue;
            }
            const probeInput = session.probeInputs?.[probe.name];
            if (probeInput === undefined) {
              record({ kind: "probe", name: probe.name, passed: false, reason: "the setup agent named no proof input for it" });
              continue;
            }
            record(await proveProbe(primary.path, probe, probeInput, environment));
          }
          if (preview !== null && preview.enabled) {
            try {
              handle = await startPreview({
                sandbox: dependencies.sandbox,
                ref,
                workingDirectory: primary.path,
                preview,
                environment,
                probe: dependencies.previewProbe,
                redactor: dependencies.redactor,
              });
              record({ kind: "preview", name: "preview", passed: true, reason: null });
            } catch (error) {
              record({ kind: "preview", name: "preview", passed: false, reason: "the preview did not become ready", logTail: error instanceof PreviewStartError && error.log.length > 0 ? `${String(error)}\n\n${failureExcerpt(error.log)}` : String(error) }, error instanceof PreviewStartError && error.log.length > 0 ? `${String(error)}\n\n${error.log}` : undefined);
            }
          }
          for (const account of runtime.accounts ?? []) {
            if (handle === null) {
              record({ kind: "account", name: account.name, passed: false, reason: "it needs the preview, which failed" });
              continue;
            }
            // Issue #44, DI-21.69. The proof signs in as a run does, with the ready wait of the config.
            const signIn = await dependencies.browser.signIn({
              baseUrl: handle.baseUrl,
              steps: signInStepsOf(account),
              timeoutMs: 60_000,
              ...(preview?.readySelector === undefined ? {} : { readySelector: preview.readySelector }),
            });
            record(
              signIn.signedIn
                ? { kind: "account", name: account.name, passed: true, reason: null }
                : { kind: "account", name: account.name, passed: false, reason: `the sign-in failed at step ${signIn.failedStep}: ${signIn.reason}` },
            );
          }
        }

        const proven = provenConfigOf(session.proposal, withPreviewDependents(parts));
        if (proven !== null) {
          await dependencies.sandbox.writeFile(ref, `${primary.path}/${CONFIG}`, proven);
          // docs/specs/openspec.md. Factoree itself adds the OpenSpec files. No agent writes them.
          const openSpecPaths = new Set<string>();
          for (const path of session.openSpecPaths ?? []) {
            const content = openSpecSetupContentOf(path);
            if (content === null) continue;
            const directory = `${primary.path}/${path}`.split("/").slice(0, -1).join("/");
            await dependencies.sandbox.exec(ref, { file: "mkdir", args: ["-p", directory], cwd: "/" });
            await dependencies.sandbox.writeFile(ref, `${primary.path}/${path}`, content);
            openSpecPaths.add(path);
          }
          const patch = await capturePatch(patchDependencies, { ref, primaryPath: primary.path, baseSha: session.baseSha });
          const outside = patch.changedFiles.filter((path) => !path.startsWith(".factoree/") && !openSpecPaths.has(path));
          if (outside.length > 0) throw new Error(`the setup patch changes files outside .factoree/: ${outside.join(", ")}`);
          secretHits = await scanCapturedPatch(
            { sandbox: dependencies.sandbox, redactor: dependencies.redactor },
            { ref, primaryPath: primary.path, baseSha: session.baseSha },
            patch,
            known,
          );
          if (secretHits.length > 0) {
            // A hit fails the part that holds it, and the setup opens no pull request.
            const failed = failPartsWithSecrets(
              parts,
              secretHits.map((hit) => ({ file: hit.file, line: hit.line, description: dependencies.redactor.redactText(describeHit(hit)) })),
              proven,
            );
            parts.splice(0, parts.length, ...failed);
            await recordSecretHits(dependencies.events, {
              tenantId: setup.tenantId,
              subject: { setupId: setup.id },
              stage: "setup_proof",
              attempt: 1,
              where: "setup",
              hits: secretHits,
              idempotencyKey: `setup:${setup.id}:secret_in_patch`,
            });
          } else {
            finalPatch = { patchBase64: patch.patchBase64, patchSha256: patch.patchSha256, gitVersion: patch.gitVersion, empty: patch.changedFiles.length === 0 };
          }
        }
      } finally {
        if (handle !== null) await stopPreview(dependencies.sandbox, ref, handle).catch(() => undefined);
        await recordProofFaults();
        await dependencies.sandbox.destroy(ref).catch(() => undefined);
        // The warm proof snapshot serves no run: build-ahead takes the warm snapshot after the merge.
        if (snapshotId !== null && proofSandbox.warmSnapshots !== undefined) {
          const removed = await proofSandbox.warmSnapshots.remove(snapshotId).catch(() => false);
          if (!removed) dependencies.logger.warn("the warm proof snapshot was not removed", { setup_id: setup.id, snapshot_id: snapshotId });
        }
        await dependencies.setups.update(setup.id, { warmProofMs }).catch(() => undefined);
      }

      const finalParts = [...withSources(withPreviewDependents(parts), new Map(Object.entries(session.sources ?? {}))), ...(session.leftOut ?? [])];
      // docs/specs/private-stack-onboarding.md. The derived hosts that still need the operator.
      const coverage = (await dependencies.derivedHostCoverage?.(setup.tenantId, setup.productId)) ?? {
        allowedDomains: product.allowedDomains,
        credentialHosts: egress.access.hosts,
        githubRepositories: [],
      };
      // DI-21.393, DI-21.402. The report reads the coverage that prepareSetup stored with the list the
      // proof uses, not the product's current list.
      const derivedHosts = uncoveredDerivedHosts(setup.derivedHosts ?? [], coverage);
      // The closures above set the peak, so the compiler cannot narrow it here.
      const measured = proofPeak as SandboxPeak | null;
      const report: SetupReport = {
        parts: finalParts,
        observedHosts: session.observedHosts,
        deniedHosts: session.deniedHosts,
        ...(session.credentialHosts === undefined || session.credentialHosts.length === 0 ? {} : { credentialHosts: session.credentialHosts }),
        egressRecorded: session.egressRecorded,
        fakes,
        appChanges: session.appChanges,
        // docs/specs/claude-code-runner.md. The proven config drops an `agents` block, and the report says so.
        agentsBlockRemoved: config.agents !== undefined,
        alreadyRequested:
          session.appChanges.length === 0 || dependencies.appChangeIssues === undefined
            ? []
            : alreadyRequested(session.appChanges, await dependencies.appChangeIssues.listForRepository(setup.tenantId, setup.repositoryFullName)),
        ...(derivedHosts.length === 0 ? {} : { derivedHosts }),
        ...(mappingRewrites === undefined || mappingRewrites.length === 0 ? {} : { registryMappings: mappingRewrites }),
        ...(warmProof === undefined ? {} : { warmProof }),
        ...(config.commits === null ? {} : { commitFormat: { subject: config.commits.subject, source: session.sources?.["commits:commits"] ?? null } }),
        ...(measured === null
          ? {}
          : { resources: { peakMemoryMb: measured.memoryMb, peakDiskMb: measured.diskMb, memoryMb: measured.totalMemoryMb, diskMb: measured.totalDiskMb } }),
      };
      await dependencies.setups.update(setup.id, { report });
      if (finalPatch === null && secretHits.length > 0) {
        return {
          status: "failed",
          pullRequestUrl: null,
          failureMessage: `The setup patch holds a secret, so Factoree opened no pull request. ${secretHits.map(describeHit).join("; ")}.`,
        };
      }
      // docs/specs/host-credential-health.md, DI-21.583. A proof with a refused credential proves nothing about
      // its part, so no pull request leaves that part out of the config.
      const refused = parts.find((part) => refusals.has(part));
      const refusal = refused === undefined ? undefined : refusals.get(refused);
      if (refused !== undefined && refusal !== undefined) {
        const page = dependencies.productPageUrl?.(setup.productId);
        return {
          status: "failed",
          pullRequestUrl: null,
          failureMessage: `${credentialRefusalMessage(refusal, `the setup could not prove ${refused.name}`)}${page === undefined ? "" : ` Product page: ${page}`}`,
        };
      }
      if (finalPatch === null) {
        const bootstrap = finalParts.find((part) => part.kind === "bootstrap" && !part.passed);
        // docs/specs/registry-mapping.md. A restore that failed with mappings in use names them, and
        // the report holds its output tail.
        const failure = bootstrap !== undefined
          ? (warmProof === "failed" || mappings.length > 0) && bootstrap.reason !== null
            ? `${bootstrap.reason.charAt(0).toUpperCase()}${bootstrap.reason.slice(1)}, so Factoree could prove nothing.`
            : "The bootstrap failed, so Factoree could prove nothing."
          : "No verify command passed, so the config would be invalid.";
        return { status: "failed", pullRequestUrl: null, failureMessage: failure };
      }
      // DI-21.20. The proven config equals the default branch, so there is nothing to propose.
      if (finalPatch.empty) return { status: "unchanged", pullRequestUrl: null, failureMessage: null };

      const token = await dependencies.tokens.tokenForInstallation(setup.githubInstallationId, { contents: "write", pull_requests: "write" }, [setup.repositoryFullName]);
      dependencies.redactor.addSecret(token);
      const branch = setupBranchName(setup.id);
      // docs/specs/commit-format.md. The setup proposes the commit format, so its own commit already follows it.
      const setupTitle = choreSubjectOf(config.commits, "Factoree setup");
      const author = await dependencies.gitAuthor();
      await publishToBranch({
        cloneUrl: url,
        token,
        baseSha: session.baseSha,
        branch,
        baseBranch: session.defaultBranch,
        patchBase64: finalPatch.patchBase64,
        verifiedPatchSha256: finalPatch.patchSha256,
        verifiedGitVersion: finalPatch.gitVersion,
        // DI-21.403. A setup pull request is a first publication: its commit names the setup history, and no cause.
        commitMessage: withTrailers(`${setupTitle}\n\nSetup ID: ${setup.id}\nPatch SHA-256: ${finalPatch.patchSha256}\n`, {
          causes: [],
          runUrl:
            dependencies.productPageUrl === undefined
              ? null
              : `${dependencies.productPageUrl(setup.productId).replace(/\/+$/, "")}/setups?${new URLSearchParams({ repository: setup.repositoryFullName }).toString()}`,
        }),
        knownSecrets: [...known, { name: "GitHub App token of this setup", value: token }],
        commitTimestamp: commitTimestampOf(input.commitTimestamp),
        authorName: author.name,
        authorEmail: author.email,
      });
      const port = dependencies.pullRequests(token);
      const existing = await port.findByHead(setup.repositoryFullName, branch, setup.githubInstallationId);
      const pullRequest =
        existing ??
        (await port.create({
          slug: setup.repositoryFullName,
          headBranch: branch,
          baseBranch: session.defaultBranch,
          draft: false,
          title: setupTitle,
          body: renderSetupReport(report),
        }, setup.githubInstallationId));
      await replaceOlderSetupPullRequests(port, setup, pullRequest.url);
      const allPassed = finalParts.every((part) => part.passed);
      return { status: allPassed ? "proposed" : "partial", pullRequestUrl: pullRequest.url, failureMessage: null };
  };

  return {
    /**
     * docs/specs/setup-speed-and-history.md. Reads every input of the setup prompt through the
     * GitHub API and the database, stores the setup input key, and skips the session when the newest
     * ended setup of the repository is unchanged with the same key.
     */
    async prepareSetup(input: { setupId: string; temporalRunId: string }): Promise<PreparedSetup> {
      const { setup, product } = await load(input.setupId);
      await dependencies.setups.update(setup.id, { status: "running", temporalRunId: input.temporalRunId });
      const repositories = await dependencies.discoveryClient.listInstallationRepositories(setup.githubInstallationId);
      const defaultBranch = repositories.find((entry) => entry.fullName === setup.repositoryFullName)?.defaultBranch;
      if (defaultBranch === undefined) {
        return { kind: "failed", reason: `The GitHub App installation does not grant ${setup.repositoryFullName}.` };
      }
      const files = dependencies.repositoryFiles;
      const headSha = await files.headSha(setup.repositoryFullName, defaultBranch, setup.githubInstallationId);
      const existingConfig = await files.readFile(setup.repositoryFullName, CONFIG, headSha, setup.githubInstallationId);
      // docs/specs/private-stack-onboarding.md. The hosts the committed files name, before any sandbox.
      // DI-21.392. A list the save refuses fails the setup before any sandbox.
      let mappings: RegistryMapping[];
      try {
        mappings = await mappingsOf(setup.tenantId, setup.productId);
      } catch (error) {
        if (error instanceof RunConfigurationError) return { kind: "failed", reason: error.message };
        throw error;
      }
      // docs/specs/registry-mapping.md, DI-21.386, DI-21.402. An entry the mappings cover is no derived
      // host: no sandbox connects to its URLs. Another entry of the same host stays. The read decides
      // the coverage on every URL of the entry, before it cuts the list.
      const derivedHosts = (
        await readDerivedHosts(files, setup.repositoryFullName, headSha, setup.githubInstallationId, mappings).catch((error: unknown) => {
          dependencies.logger.warn("the derived hosts were not read", { setup_id: setup.id, error: String(error) });
          return [];
        })
      ).filter((entry) => entry.mapped !== true);
      await dependencies.setups.update(setup.id, { derivedHosts });
      let repositoryInstructions: SetupPromptInputs["repositoryInstructions"] = null;
      for (const file of REPOSITORY_INSTRUCTION_FILES) {
        const text = await files.readFile(setup.repositoryFullName, file, headSha, setup.githubInstallationId);
        if (text === null) continue;
        repositoryInstructions = { file, text: capInstructions(file, text) };
        break;
      }
      // DI-21.18. The parts the last setup could not prove, so the agent tries them again, and the
      // parts it proved, so a rerun leaves them alone.
      const previous = await dependencies.setups.previousWithReport(setup.productId, setup.repositoryFullName, setup.createdAt);
      const previousParts = previous?.report?.parts ?? [];
      // docs/specs/openspec.md. A setup replaces the open pull request of the setup before it, so an
      // open "Use OpenSpec" request carries over, and this setup records it for the next one.
      const openSpecRequested = setup.openSpec || (previous?.openSpec === true && (previous.status === "proposed" || previous.status === "partial"));
      if (openSpecRequested && !setup.openSpec) await dependencies.setups.update(setup.id, { openSpec: true });
      const openSpecFiles = await openSpecSetupFilesOf((path) => files.readFile(setup.repositoryFullName, path, headSha, setup.githubInstallationId), openSpecRequested);
      const testSecretNames = (await dependencies.secrets.list(setup.tenantId, setup.productId))
        .filter((secret) => secret.kind === "test")
        .map((secret) => secret.name)
        .sort();
      const requestedChanges =
        dependencies.appChangeIssues === undefined
          ? []
          : (await dependencies.appChangeIssues.listForRepository(setup.tenantId, setup.repositoryFullName))
              .filter((row) => row.outcome === null)
              .flatMap((row) => row.changes);
      // DI-21.145. The other present repositories of the product, so a fake can name the one that serves it.
      const productRepositories =
        dependencies.repositories === undefined
          ? []
          : (await dependencies.repositories.listByProduct(setup.productId))
              .filter((row) => row.tenantId === setup.tenantId && isMember(row) && row.fullName.toLowerCase() !== setup.repositoryFullName.toLowerCase())
              .map((row) => row.fullName)
              .sort();
      const prompt: SetupPromptInputs = {
        repository: setup.repositoryFullName,
        productRepositories,
        productSlug: product.slug,
        linearTeamKey: product.linearTeamKey,
        testSecretNames,
        ecosystemHosts: ECOSYSTEM_HOSTS,
        credentialHosts: (await dependencies.credentialHosts?.(setup.tenantId, setup.productId)) ?? [],
        // docs/specs/registry-mapping.md. The rendered prompt holds the mappings, so the setup input
        // key changes with them and a setup after a mapping change is not skipped.
        ...(mappings.length === 0 ? {} : { registryMappings: mappings }),
        existingConfig,
        previousNotProven: previousParts.filter((part) => !part.passed).map((part) => ({ kind: part.kind, name: part.name, reason: part.reason })),
        previousProven: previousParts.filter((part) => part.passed).map((part) => ({ kind: part.kind, name: part.name })),
        requestedChanges,
        repositoryInstructions,
        // docs/specs/sandbox-memory-and-size.md. A setup a sandbox fault started repairs that fault.
        sandboxFault: setup.sandboxFault,
        // docs/specs/openspec.md. The OpenSpec files Factoree adds. Their digest is in the prompt, so a
        // new shipped schema changes the setup input key.
        ...(openSpecFiles === null ? {} : { openSpecFiles: openSpecFilesPromptOf(openSpecFiles) }),
      };
      const inputKey = setupInputKeyOf(headSha, prompt, product.allowedDomains);
      await dependencies.setups.update(setup.id, { inputKey });

      const latest = await dependencies.setups.latestEnded(setup.productId, setup.repositoryFullName, setup.createdAt);
      const source = skipSourceOf(latest, inputKey);
      if (latest !== null && source !== null) {
        await dependencies.setups.update(setup.id, {
          status: "unchanged",
          skippedFromSetupId: source,
          ...(latest.report === null ? {} : { report: latest.report }),
          failureMessage: null,
          endedAt: new Date(),
        });
        dependencies.logger.info("the setup inputs did not change, so the setup skipped its session", { setup_id: setup.id, skipped_from: source, step: "setup_skip" });
        return { kind: "skipped" };
      }
      return { kind: "run", defaultBranch, headSha, prompt };
    },

    /**
     * docs/specs/repository-setup-and-services.md. The setup agent reads the repository and writes
     * `.factoree/`. The sandbox reaches the repository, the ecosystem host list and the product
     * allow list, which holds the model API. docs/specs/setup-speed-and-history.md: the sandbox
     * starts from the warm snapshot when one exists, and the prompt is the one the key holds.
     */
    async runSetupSession(input: { setupId: string; prepared: Extract<PreparedSetup, { kind: "run" }> }): Promise<SetupSessionOutput> {
      const { setup, product, url } = await load(input.setupId);
      const { defaultBranch, headSha, prompt } = input.prepared;
      await registerProjectSecrets(dependencies.redactor, dependencies.secrets, setup.tenantId, setup.productId, dependencies.logger);
      const ownRepositories = await productInstallationRepositories(
        dependencies.repositories,
        setup.tenantId,
        setup.productId,
        setup.githubInstallationId,
      );
      const token = await dependencies.tokens.tokenForInstallation(
        setup.githubInstallationId,
        { contents: "read" },
        [...new Set([setup.repositoryFullName, ...ownRepositories])],
      );
      dependencies.redactor.addSecret(token);

      // docs/specs/claude-code-runner.md. The Product selects the setup runner. A claude setup
      // needs an Anthropic credential, and its sandbox reaches the model host.
      const runnerName = resolveRole(product, "setup").runner;
      // docs/specs/registry-mapping.md, DI-21.387. The mappings the setup froze in its prompt.
      const mappings = prompt.registryMappings ?? [];
      let runnerEnvironment: Record<string, string>;
      try {
        runnerEnvironment = await loadRunnerEnvironment(dependencies.secrets, setup.tenantId, setup.productId, mappings);
      } catch (error) {
        // DI-21.391. A Go pattern wider than a mapped prefix fails the setup before any restore.
        if (error instanceof GoMappingConflictError) return { kind: "failed", reason: error.message };
        throw error;
      }
      if (runnerName === "claude" && !hasClaudeCredential(runnerEnvironment)) {
        return {
          kind: "failed",
          reason: `The Product runs the setup agent on Claude Code, and it holds no Anthropic credential. Add ${CLAUDE_CREDENTIAL_NAMES.join(" or ")} as a runner credential on the product page.`,
        };
      }
      const claudeHost = runnerName === "claude" ? claudeApiHostOf(runnerEnvironment) : null;
      const sessionHosts = [
        ...new Set([...hostsOf(url), ...ECOSYSTEM_HOSTS, ...product.allowedDomains, ...(claudeHost === null ? [] : [claudeHost])]),
      ];
      const { ref, warm, egress } = await startSessionSandbox(setup, product, url, sessionHosts, mappings);
      await dependencies.setups.update(setup.id, { warm });
      const started = Date.now();
      try {
        const primary = warm
          ? await refreshPrimary(dependencies.sandbox, ref, { url, ref: headSha }, token)
          : await checkoutPrimary(dependencies.sandbox, ref, { url, ref: headSha }, token);
        // docs/specs/registry-mapping.md, DI-21.384. The setup agent restores through the mappings, as
        // the proof and every run do.
        try {
          await applyRegistryMappings(dependencies.sandbox, ref, primary.path, primary.baseSha, mappings);
        } catch (error) {
          if (error instanceof RegistryMappingConflictError) return { kind: "failed", reason: error.message };
          throw error;
        }
        // DI-21.487. A submodule that does not check out leaves its folder empty. The agent still
        // runs: the derived hosts name the submodule host, and the agent proposes it.
        await syncSubmodules(dependencies.sandbox, ref, primary, token).catch((error: unknown) =>
          dependencies.logger.warn("the git submodules did not check out in the setup sandbox", { setup_id: setup.id, error: withoutUrlCredentials(String(error)).slice(0, 500) }),
        );
        // The agent may start the stack itself to try it. A provider without Docker runs none.
        // The capabilities of the provider that runs this sandbox, which the ref names.
        const owner = dependencies.sandbox.forProvider === undefined ? dependencies.sandbox : await dependencies.sandbox.forProvider(ref.adapter);
        if (owner.capabilities.supportsDocker) {
          await ensureDocker(dependencies.sandbox, ref).catch((error: unknown) =>
            dependencies.logger.warn("rootless Docker did not start in the setup sandbox", { setup_id: setup.id, error: String(error) }),
          );
        }
        const appChangesPath = `${ref.workspacePath}/setup-app-changes.txt`;
        const sourcesPath = `${ref.workspacePath}/setup-sources.txt`;
        const leftOutPath = `${ref.workspacePath}/setup-left-out.txt`;
        const probeInputsPath = `${ref.workspacePath}/setup-probe-inputs.txt`;
        const runner = dependencies.runners.get(runnerName);
        const startSession = (timeoutMs: number, text = renderSetupPrompt({ ...prompt, primaryRepositoryPath: primary.path, appChangesPath, sourcesPath, leftOutPath, probeInputsPath })) => runner.run({
          runId: setupSandboxRunId(setup.id),
          tenantId: setup.tenantId,
          role: "setup",
          sandbox: dependencies.sandbox,
          ref,
          workingDirectory: primary.path,
          repositoryPath: primary.path,
          prompt: text,
          promptVersion: SETUP_PROMPT_VERSION,
          environment: {},
          actionPolicy: buildActionPolicy({ role: "setup" }),
          deadline: Date.now() + timeoutMs,
        });
        const results: Array<Awaited<ReturnType<typeof startSession>>> = [];
        try {
          results.push(await startSession(SETUP_SESSION_TIMEOUT_MS));
          // GitHub issue 84, docs/specs/agent-session-usage-and-hangs.md. A hung session gets one
          // fresh session more, in the same sandbox, with the rest of the session budget.
          const left = SETUP_SESSION_TIMEOUT_MS - (Date.now() - started);
          if (results[0]?.outcome === "hung" && left >= SETUP_HANG_RETRY_MIN_MS) {
            dependencies.logger.warn("the setup agent session hung, so Factoree starts it once more", { setup_id: setup.id });
            results.push(await startSession(left));
          }
          // DI-21.742. The sandbox holds the work of the session, so the agent corrects its config here.
          const written = await readText(dependencies.sandbox, ref, `${primary.path}/${CONFIG}`);
          const problem = written === null || written.trim() === "" ? null : configProblem(written);
          const rest = SETUP_SESSION_TIMEOUT_MS - (Date.now() - started);
          if (problem !== null && rest >= SETUP_CONFIG_FIX_MIN_MS) {
            dependencies.logger.warn("the setup agent wrote an invalid config, so Factoree gives it back once", { setup_id: setup.id, problem: dependencies.redactor.redactText(problem).slice(0, 500) });
            results.push(await startSession(rest, renderSetupConfigFixPrompt({ configPath: CONFIG, problem })));
          }
        } catch (error) {
          // docs/specs/run-diagnostics.md. A runner that cannot start the session names why.
          const message = error instanceof Error ? error.message : String(error);
          await recordRunEvent(dependencies.events, {
            tenantId: setup.tenantId,
            subject: { setupId: setup.id },
            stage: "setup",
            attempt: 1,
            role: "setup",
            kind: "session_failed",
            message: `The setup agent session did not start: ${message}`,
            detail: { runner: runnerName, model: null, exitCode: null, summary: message, log: null, egress: "not_recorded", deniedHosts: [], hostHints: [] },
            idempotencyKey: `setup:${setup.id}:session:start`,
          });
          throw error;
        }
        const result = results.at(-1)!;
        /** The sum of one usage field over every session, or null when no session reports it. */
        const total = (field: (entry: (typeof results)[number]) => number | null | undefined): number | null => {
          const values = results.map(field).filter((value): value is number => value !== null && value !== undefined);
          return values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0);
        };
        const longest = (field: (entry: (typeof results)[number]) => number | null | undefined): number | null => {
          const values = results.map(field).filter((value): value is number => value !== null && value !== undefined);
          return values.length === 0 ? null : Math.max(...values);
        };
        const usage: SetupSessionUsage = {
          runner: runnerName,
          model: result.model ?? null,
          effort: result.effort ?? null,
          outcome: result.outcome,
          durationMs: Date.now() - started,
          tokens: total((entry) =>
            entry.usage === null ? null : (entry.usage.inputTokens ?? 0) + (entry.usage.outputTokens ?? 0) + (entry.usage.reasoningTokens ?? 0),
          ),
          costUsd: total((entry) => entry.usage?.costUsd),
          turns: total((entry) => entry.usage?.turns),
          longestTurnMs: longest((entry) => entry.usage?.longestTurnMs),
          modelMs: total((entry) => entry.usage?.modelMs),
          toolMs: total((entry) => entry.usage?.toolMs),
        };
        await dependencies.setups.update(setup.id, { sessionUsage: usage });
        await recordSessionFaults(
          dependencies.events,
          {
            tenantId: setup.tenantId,
            runId: setupSandboxRunId(setup.id),
            setupId: setup.id,
            role: "setup",
            attempt: 1,
            runner: runnerName,
            idempotencyKey: `setup:${setup.id}:session`,
            egress: { sandbox: dependencies.sandbox, ref, allowList: [...sessionHosts, ...egress.access.hosts] },
          },
          results,
        );

        const outside = (
          await withPrivateSources(dependencies.sandbox, ref, primary.path, mappings, () => changedPaths(dependencies.sandbox, ref, primary.path))
        ).filter((path) => !path.startsWith(".factoree/"));
        if (outside.length > 0) {
          return {
            kind: "failed",
            reason: `The setup agent changed files outside .factoree/, so Factoree refused the setup: ${outside.slice(0, 20).join(", ")}.`,
          };
        }
        const proposalText = await readText(dependencies.sandbox, ref, `${primary.path}/${CONFIG}`);
        if (proposalText === null) {
          // GitHub issue 37. A session that did not finish names its own error, redacted by the
          // runner, as a Run does. Without it the reason hides a model or a credential fault.
          if (!result.completed) {
            dependencies.logger.warn("the setup agent session did not finish", {
              setup_id: setup.id,
              outcome: result.outcome,
              exit_code: result.exitCode,
              summary: result.summary,
            });
          }
          const cause = result.completed || result.summary.trim() === "" ? "" : ` The agent session ${result.outcome === "hung" ? "hung" : "failed"}: ${result.summary.trim().slice(0, 1_000)}`;
          return { kind: "failed", reason: `The setup agent wrote no .factoree/config.yaml.${cause}` };
        }

        // The bootstrap allow list is what the sandbox reached inside the ecosystem host list. A
        // provider that records no egress gets the whole list.
        const log = dependencies.sandbox.egressLog === undefined ? null : await dependencies.sandbox.egressLog(ref);
        const reached = log === null ? [...ECOSYSTEM_HOSTS] : [...new Set(log.filter((record) => record.decision === "allowed").map((record) => record.host))];
        // docs/specs/setup-speed-and-history.md. A warm sandbox already holds the packages, so it
        // reaches fewer hosts than a cold bootstrap needs. The existing allow list stays.
        if (warm) reached.push(...existingBootstrapHosts(prompt.existingConfig));
        const bootstrapHosts = narrowAllowList(reached.length === 0 ? ["none.invalid"] : reached, [...ECOSYSTEM_HOSTS]).sort();
        // DI-21.20. A name with no dot is a local lookup, such as the sandbox's own hostname or a
        // compose service, never a host the allow list could name.
        const deniedHosts =
          log === null ? [] : [...new Set(log.filter((record) => record.decision === "denied" && record.host.includes(".")).map((record) => record.host))].sort();
        // docs/specs/host-credentials.md. Factoree adds the credential hosts in every phase, so they
        // stay out of the config, and the report lists the ones the session reached.
        const credentialHosts = new Set(egress.access.hosts);
        const credentialHostsReached = log === null ? [] : [...new Set(reached.filter((host) => credentialHosts.has(host)))].sort();
        const document = parseDocument(proposalText);
        if (document.get("bootstrap") !== undefined) document.setIn(["bootstrap", "allowedDomains"], bootstrapHosts);
        const proposal = document.toString();
        await dependencies.sandbox.writeFile(ref, `${primary.path}/${CONFIG}`, proposal);

        const appChanges = ((await readText(dependencies.sandbox, ref, appChangesPath)) ?? "")
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line !== "");
        const sources = Object.fromEntries(parseSetupSources(dependencies.redactor.redactText((await readText(dependencies.sandbox, ref, sourcesPath)) ?? "")));
        const leftOut = parseLeftOutStacks(dependencies.redactor.redactText(withoutUrlCredentials((await readText(dependencies.sandbox, ref, leftOutPath)) ?? "")));
        const probeInputs = Object.fromEntries(parseProbeInputs((await readText(dependencies.sandbox, ref, probeInputsPath)) ?? ""));
        const patch = await capturePatch(
          { sandbox: dependencies.sandbox, redactor: dependencies.redactor, registryMappings: mappings },
          { ref, primaryPath: primary.path, baseSha: primary.baseSha },
        );
        return {
          kind: "proposed",
          sources,
          defaultBranch,
          baseSha: primary.baseSha,
          patchBase64: patch.patchBase64,
          proposal,
          observedHosts: bootstrapHosts,
          deniedHosts,
          credentialHosts: credentialHostsReached,
          egressRecorded: log !== null,
          appChanges,
          warm,
          registryMappings: [...mappings],
          ...(leftOut.length === 0 ? {} : { leftOut }),
          ...(Object.keys(probeInputs).length === 0 ? {} : { probeInputs }),
          ...(prompt.openSpecFiles === undefined ? {} : { openSpecPaths: prompt.openSpecFiles.paths }),
        };
      } finally {
        await dependencies.sandbox.destroy(ref).catch(() => undefined);
      }
    },

    /**
     * docs/specs/repository-setup-and-services.md. Proves each part in a fresh sandbox with only
     * the proposed allow list, keeps the parts that passed, and opens the pull request.
     * docs/specs/setup-speed-and-history.md: the setup row records the proof time.
     */
    async proveAndPublishSetup(input: { setupId: string; session: Extract<SetupSessionOutput, { kind: "proposed" }>; commitTimestamp?: string }): Promise<SetupProofOutput> {
      const started = Date.now();
      try {
        return await prove(input);
      } finally {
        await dependencies.setups.update(input.setupId, { proofMs: Date.now() - started }).catch(() => undefined);
      }
    },

    /** Records how a setup ended. */
    async finishSetup(input: { setupId: string; status: RepositorySetupStatus; pullRequestUrl: string | null; failureMessage: string | null }): Promise<void> {
      await dependencies.setups.update(input.setupId, {
        status: input.status,
        pullRequestUrl: input.pullRequestUrl,
        failureMessage: input.failureMessage === null ? null : dependencies.redactor.redactText(input.failureMessage),
        endedAt: new Date(),
      });
    },
  };
};
