import { mergeRepositoryNames, productInstallationRepositories } from "~/activities/repository-credential.js";
import { destroySandboxes } from "~/activities/source-session.js";
import type { GitHubTokenProvider } from "~/domain/products/github-token-provider.js";
import type { ProductRecord } from "~/domain/products/product-registry.js";
import { goEnvironmentOf, type RegistryMapping, type RegistryMappingReader } from "~/domain/products/registry-mappings.js";
import type { RepositoryRecord, RepositoryRegistry } from "~/domain/products/repository-registry.js";
import { buildRepositoryUrl } from "~/domain/products/repository-url.js";
import { projectDefaultsOf } from "~/domain/runs/build-ahead.js";
import type { BackgroundLeases } from "~/domain/runs/background-sandbox.js";
import type { ReadinessProbe } from "~/domain/runs/preview.js";
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";
import type { SandboxProviderSelector } from "~/domain/runs/provider-selection.js";
import { SandboxFaultError } from "~/domain/runs/sandbox-fault.js";
import type { PreparedSandbox, SandboxManager } from "~/domain/runs/sandbox-manager.js";
import { SandboxSlotUnavailableError } from "~/domain/runs/sandbox-slot-error.js";
import type { Sandbox } from "~/domain/runs/sandbox.js";
import { shortFailure } from "~/domain/setup/setup-report.js";
import type { BrowserDriver } from "~/domain/validation/browser-driver.js";
import type { HttpValidationFetch } from "~/domain/validation/http-validation.js";
import { runUserValidation } from "~/domain/validation/user-validator.js";
import type { ValidationContract } from "~/domain/validation/validation-contract.js";
import type { AssertionOutcome } from "~/domain/validation/validation-result.js";
import type { Logger } from "~/telemetry/logger.js";
import type { Redactor } from "~/telemetry/redaction.js";

export interface FreshSandboxDependencies {
  leases: BackgroundLeases;
  repositories: Pick<RepositoryRegistry, "listByProduct">;
  repositoryBaseUrl: () => Promise<string>;
  tokens: GitHubTokenProvider;
  registryMappings?: RegistryMappingReader | undefined;
  sandboxManager: Pick<SandboxManager, "prepare">;
  sandbox: Sandbox;
  providerSelector?: SandboxProviderSelector | undefined;
  redactor: Redactor;
  logger: Logger;
}

export interface FreshCheckDependencies extends FreshSandboxDependencies {
  browser: BrowserDriver;
  fetchImpl: HttpValidationFetch;
  probe: ReadinessProbe;
}

export interface FreshSandboxInput {
  runId: string;
  product: ProductRecord;
  repository: RepositoryRecord;
  sha: string;
  /** A new file that the check runs, or null. */
  testFile: { path: string; content: string } | null;
  /** The test secrets of the services and the preview. */
  environment: Record<string, string>;
  /** The model host of a session in the sandbox. */
  agentHosts?: string[];
  browserTools?: boolean;
  /** What the sandbox belongs to, for a message, such as `the error investigation`. */
  owner: string;
  /** True once a run took a sandbox of the owner. */
  taken: () => Promise<boolean>;
}

const FREE_PATH =
  'test ! -e "$1" && test ! -L "$1" && mkdir -p -- "$(dirname -- "$1")" && case "$(cd -- "$(dirname -- "$1")" && pwd -P)/" in "$(cd -- "$0" && pwd -P)"/*) exit 0;; *) exit 1;; esac';

/** Prepares a new check sprite of a repository at one commit, or says why the repository did not start. */
export const prepareFreshSandbox = async (dependencies: FreshSandboxDependencies, input: FreshSandboxInput): Promise<{ prepared: PreparedSandbox; mappings: readonly RegistryMapping[] } | { blocked: string }> => {
  const { redactor, sandbox } = dependencies;
  const { product, repository, runId, testFile } = input;
  const { tenantId, id: productId } = product;
  await destroySandboxes(dependencies, await dependencies.leases.sandboxesOf(runId));
  const url = buildRepositoryUrl(await dependencies.repositoryBaseUrl(), repository.fullName);
  const mappings = (await dependencies.registryMappings?.list(tenantId, productId)) ?? [];
  let credential: string | null = null;
  if (repository.githubInstallationId !== "") {
    const own = await productInstallationRepositories(dependencies.repositories, tenantId, productId, repository.githubInstallationId);
    credential = await dependencies.tokens.tokenForInstallation(repository.githubInstallationId, { contents: "read" }, mergeRepositoryNames([url], own));
    redactor.addSecret(credential);
  }
  // docs/specs/sandbox-provider-spillover.md. The code of a product stays on the providers it allows.
  const provider = await dependencies.providerSelector?.selectForSetup({
    runId,
    tenantId,
    allowedProviderIds: product.sandboxProviderIds,
    repositoryUrl: url,
    needsDocker: true,
    minimum: repository.sandboxMinimum ?? null,
  });
  let refused: string | null = null;
  try {
    const prepared = await dependencies.sandboxManager.prepare(
      {
        runId,
        tenantId,
        productId,
        primary: { url, ref: input.sha },
        references: [],
        defaults: projectDefaultsOf(product),
        environment: { ...input.environment, ...goEnvironmentOf(mappings, input.environment) },
        registryMappings: mappings,
        ...(provider === undefined ? {} : { provider }),
        ...(input.agentHosts === undefined ? {} : { agentHosts: input.agentHosts }),
        ...(input.browserTools === true ? { browserTools: true } : {}),
        ...(credential === null ? {} : { repositoryCredential: credential }),
      },
      async (ref, path) => {
        if (testFile === null) return;
        const target = `${path}/${testFile.path}`;
        // The test file is new. A link in the repository must not lead the write to another place.
        const free = await sandbox.exec(ref, { file: "sh", args: ["-c", FREE_PATH, path, target], cwd: "/" });
        if (free.exitCode !== 0) {
          refused = `The test file ${testFile.path} of the reproduction is not a new file of the repository.`;
          throw new RunConfigurationError(refused);
        }
        await sandbox.writeFile(ref, target, testFile.content);
      },
    );
    return { prepared, mappings };
  } catch (failure) {
    if (failure instanceof SandboxSlotUnavailableError) throw failure;
    if (await input.taken()) throw new SandboxSlotUnavailableError(`a run took the sandbox slot of ${input.owner} while it started`);
    if (refused !== null) return { blocked: refused };
    if (failure instanceof RunConfigurationError && !failure.message.includes("failed with exit code -1")) {
      return { blocked: shortFailure(redactor.redactText(`The repository did not start in a sandbox: ${failure.message}`)) };
    }
    throw failure;
  }
};

/** Runs a contract with one assertion in a new check sprite, and deletes the sprite. */
export const runFreshCheck = async (
  dependencies: FreshCheckDependencies,
  input: FreshSandboxInput & { contract: ValidationContract; planText: string; timeoutMs: number; recordVideo?: boolean },
): Promise<{ outcome: AssertionOutcome } | { blocked: string }> => {
  const { redactor } = dependencies;
  const ready = await prepareFreshSandbox(dependencies, input);
  if ("blocked" in ready) return ready;
  const { prepared, mappings } = ready;
  const { ref } = prepared;
  const lost = (): SandboxSlotUnavailableError => new SandboxSlotUnavailableError(`a run took the sandbox slot of ${input.owner}`);
  try {
    const { outcomes } = await runUserValidation(
      {
        sandbox: dependencies.sandbox,
        browser: dependencies.browser,
        fetchImpl: dependencies.fetchImpl,
        probe: dependencies.probe,
        redactor,
        logger: dependencies.logger,
        registryMappings: mappings,
      },
      {
        runId: input.runId,
        tenantId: input.product.tenantId,
        ref,
        primaryPath: prepared.checkout.primary.path,
        contract: input.contract,
        preview: prepared.preview,
        planText: input.planText,
        environment: input.environment,
        timeoutMs: input.timeoutMs,
        ...(input.recordVideo === undefined ? {} : { recordVideo: input.recordVideo }),
        accounts: prepared.runtime.accounts ?? [],
        probes: prepared.runtime.probes ?? [],
        ...(prepared.runtime.browserLimits === undefined ? {} : { browserLimits: prepared.runtime.browserLimits }),
      },
    );
    if (!(await dependencies.leases.holdsSandbox(ref.adapter, ref.id))) throw lost();
    const only = outcomes[0];
    return only === undefined ? { blocked: "The reproduction gave no result." } : { outcome: only };
  } catch (failure) {
    if (failure instanceof SandboxSlotUnavailableError) throw failure;
    if (!(await dependencies.leases.holdsSandbox(ref.adapter, ref.id))) throw lost();
    if (failure instanceof SandboxFaultError) return { blocked: redactor.redactText(`The sandbox stopped: ${failure.message}`).slice(0, 1_000) };
    throw failure;
  } finally {
    await destroySandboxes(dependencies, [{ adapter: ref.adapter, sandboxId: ref.id }]);
  }
};
