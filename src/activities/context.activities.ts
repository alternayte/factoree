import { createHash } from "node:crypto";
import type { ContextGatewayHit, SelectedGatewayContext } from "~/domain/context/context-gateway.js";
import type { Logger } from "~/telemetry/logger.js";
import { metrics } from "~/telemetry/metrics.js";
import type { RecordedDecision } from "~/domain/refinement/refinement-engine.js";
import type { ContextResolver } from "~/domain/context/context-resolver.js";
import type { ContextContractStore } from "~/domain/context/context-contract-store.js";
import type { RepositoryRef } from "~/domain/context/context-source.js";
import type { ContextSourceProvider } from "~/domain/context/context-source-provider.js";
import { readRepositoryContextConfiguration } from "~/domain/context/repository-context-configuration.js";
import type { AuthorityDomain } from "~/domain/context/authority.js";
import { conflictQuestion, pairKey, type ConflictReport } from "~/domain/context/conflicts.js";
import { requiredContextLines } from "~/domain/context/context-contract.js";
import { deliverableItems } from "~/domain/context/context-delivery.js";
import type { HiddenText } from "~/domain/context/hidden-text.js";
import {
  hiddenContentLines,
  unreadContentLines,
  type LinkNotRead,
  type SkippedImage,
  type WorkItemImage,
  type WorkItemLink,
} from "~/domain/context/work-item-content.js";
import type { RunRepository } from "~/domain/runs/run-repository.js";
import type { RepositoryReader } from "~/adapters/github/git-repository-reader.js";
import { readCredential } from "~/activities/repository-credential.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import type { GitHubTokenProvider } from "~/domain/products/github-token-provider.js";
import type { Redactor } from "~/telemetry/redaction.js";
import { FACTOREE_CONFIG_PATH, parseFactoreeConfig } from "~/domain/products/factoree-config.js";
import { repositorySlugOfUrl } from "~/domain/products/repository-url.js";
import { asRunConfigurationErrorIfDeterministic } from "~/domain/runs/github-app-auth-fault.js";

export interface ResolveContextActivityInput {
  runId: string;
  tenantId: string;
  productId: string;
  goal: string;
  acceptanceCriteria: string[];
  primaryRepository: RepositoryRef;
  referenceRepositories: RepositoryRef[];
  /**
   * docs/specs/change-sets.md. The other targets of a change set, each with the installation that
   * grants it. Absent for a run with one target.
   */
  targetRepositories?: Array<RepositoryRef & { githubInstallationId: string }>;
  /**
   * docs/specs/change-sets.md, DI-21.143. The hash of the frozen contract this resolution replaces,
   * after the refiner added a target. Absent for the first resolution of a Run.
   */
  supersedes?: string;
  workItemReferences: string[];
  decisions: RecordedDecision[];
  /**
   * docs/specs/context-authority-and-cited-conflicts.md. The conflicts the refiner reported. Absent
   * for the resolution before the refiner, and in an older history.
   */
  conflictReports?: ConflictReport[];
  /**
   * docs/specs/refiner-context-search.md. The documents the refiner selected and the context gateway
   * read. Absent before the refiner, and in an older history.
   */
  selectedContext?: SelectedGatewayContext[];
  /** docs/specs/sandbox-url.md. True when the refiner could not reach the context gateway. */
  freezeSuggestions?: boolean;
  /** The GitHub App installation that grants the primary repository. Empty when it holds none. */
  githubInstallationId: string;
  /** docs/specs/hidden-ticket-text.md. What Factoree removed from the ticket. Absent when nothing, and in an older history. */
  hiddenText?: HiddenText[];
  /**
   * docs/specs/work-item-images-and-links.md. What Factoree read of the issue besides its
   * description. Absent in an older history and when the read failed.
   */
  workItemContent?: {
    comments: string | null;
    images: WorkItemImage[];
    links: WorkItemLink[];
    skippedImages: SkippedImage[];
    linksNotRead: LinkNotRead[];
  };
}

export interface ResolveContextActivityOutput {
  sha256: string;
  document: string;
  /** SDD section 21. Only a required item enters the initial role context. */
  requiredContext: string[];
  /**
   * docs/specs/external-context-delivery.md. The refs the work sprite delivery fetches, in
   * contract order. The contract store keeps no order. Absent in an older history.
   */
  deliveryRefs?: string[];
  primary: { slug: string; sha: string };
  references: Array<{ slug: string; sha: string }>;
  /** docs/specs/change-sets.md. The pinned SHA of each other target. Absent for one target. */
  targets?: Array<{ slug: string; sha: string }>;
  /** SDD section 23. A non-null value means implementation must not start. */
  unresolvedConflict: {
    id: string;
    subject: string;
    /** SDD section 22. The authority domain of the pair. The answer settles this domain only. */
    domain: AuthorityDomain;
    question: string;
  } | null;
  conflictCount: number;
  /** The line Factoree posts to Linear. It is the Phase 4 exit condition in one sentence. */
  summary: string;
  /**
   * docs/specs/refiner-context-search.md. The upfront hits of the configured sources, for the refiner
   * prompt, and whether a configured source can search. Absent in an older history.
   */
  suggestions?: ContextGatewayHit[];
  searchable?: boolean;
}

export interface ContextActivityDependencies {
  resolver: ContextResolver;
  contracts: ContextContractStore;
  runs: RunRepository;
  logger: Logger;
  sources: ContextSourceProvider;
  repositoryReader: RepositoryReader;
  secrets: SecretStore;
  /** Mints the read-only credential of the primary repository origin, scoped to `contents: read`. */
  tokens: GitHubTokenProvider;
  /** Every minted token reaches this before a git command spends it. SDD section 7. */
  redactor: Redactor;
}



/**
 * Specification section 8. The cached routing table can drift from the file at the commit a Run
 * actually builds from. This input names the repository, the base commit, and the routed
 * Product.
 */
export interface VerifyTargetIdentityActivityInput {
  runId: string;
  tenantId: string;
  productId: string;
  /** The Product slug delegation routed this Run to. */
  productSlug: string;
  repositoryUrl: string;
  baseSha: string;
  /** The GitHub App installation that grants the target repository. Empty when it holds none. */
  githubInstallationId: string;
}

export interface VerifyTargetIdentityActivityOutput {
  /** The SHA-256 of the file content, or null when the target carries no config file. */
  configSha: string | null;
  /** True when the file agrees with routing, or carries no claim to check. */
  matched: boolean;
  /** The Product slug the file declares, or null when it carries no file. */
  declaredProduct: string | null;
}

/** A human reads the summary in Linear, so the noun agrees with the count. */
const count = (total: number, singular: string, plural: string): string =>
  `${total} ${total === 1 ? singular : plural}`;

/** SDD section 63 names this file. */
export const createContextActivities = (dependencies: ContextActivityDependencies) => ({
  async resolveContext(input: ResolveContextActivityInput): Promise<ResolveContextActivityOutput> {
    const started = Date.now();
    const labels = { tenant_id: input.tenantId, product_id: input.productId };

    // SDD section 30. Discovery reads the repository on the worker, before a sandbox exists, so a
    // private repository needs the read-only credential here as well as in the checkout. The
    // installation id names the source of the credential, and a Project can move a repository
    // between two installations between two Runs, so this activity reads the id fresh every time.
    const targetRepositories = input.targetRepositories ?? [];
    const credential = readCredential(
      input.primaryRepository.url,
      input.githubInstallationId,
      dependencies,
      Object.fromEntries(targetRepositories.map((repository) => [repository.slug.toLowerCase(), repository.githubInstallationId])),
    );

    // SDD section 15 and DI-5.2. The `context` block governs discovery, and
    // discovery runs before the sandbox exists, so the file is read at the pinned primary SHA.
    //
    // Discovery reads the repository through `credential`, so a rejected mint of that credential
    // surfaces from one of these calls, not from the mint call itself. A deterministic rejection
    // must map to the identical `RunConfigurationError` every other mint site produces, so this
    // block converts it here.
    let resolved;
    try {
      resolved = await dependencies.repositoryReader.withCredential(
        credential,
        async () => {
          const contextConfiguration = await readRepositoryContextConfiguration(
            dependencies.repositoryReader,
            input.primaryRepository.url,
            input.primaryRepository.ref,
          );
          const sources = await dependencies.sources.sourcesFor({
            tenantId: input.tenantId,
            productId: input.productId,
            contextConfiguration,
          });
          const resolved = await dependencies.resolver.resolve({
            runId: input.runId,
            goal: input.goal,
            acceptanceCriteria: input.acceptanceCriteria,
            primaryRepository: input.primaryRepository,
            referenceRepositories: input.referenceRepositories,
            ...(targetRepositories.length === 0
              ? {}
              : { targetRepositories: targetRepositories.map((repository) => ({ slug: repository.slug, url: repository.url, ref: repository.ref })) }),
            workItemReferences: input.workItemReferences,
            decisions: input.decisions,
            sources,
            contextConfiguration,
            ...(input.conflictReports === undefined ? {} : { conflictReports: input.conflictReports }),
            ...(input.selectedContext === undefined ? {} : { selectedContext: input.selectedContext }),
            ...(input.freezeSuggestions === true ? { freezeSuggestions: true } : {}),
            ...(input.workItemContent === undefined
              ? {}
              : {
                  workItemContent: {
                    comments: input.workItemContent.comments,
                    images: input.workItemContent.images,
                    links: input.workItemContent.links,
                  },
                }),
          });
          return resolved;
        },
      );
    } catch (error) {
      throw asRunConfigurationErrorIfDeterministic(dependencies.redactor, error);
    }

    for (const dropped of resolved.droppedReports) {
      dependencies.logger.warn("Factoree dropped a conflict the refiner reported", {
        tenant_id: input.tenantId,
        product_id: input.productId,
        run_id: input.runId,
        step: "resolve_context",
        subject: dependencies.redactor.redactText(dropped.report.subject),
        items: dependencies.redactor.redactText(`${dropped.report.left.item} | ${dropped.report.right.item}`),
        reason: dropped.reason,
      });
    }

    // SDD section 21 freezes the Context Contract. SDD section 23 forbids a start of
    // implementation while a conflict is unresolved. A contract that still holds an unresolved
    // conflict is therefore not the contract of this Run, so Factoree does not freeze it. Only
    // the resolution a human settled reaches the store, and it reaches the store one time. The
    // store is idempotent, so an activity retry returns the frozen contract.
    // A retry finds the contract already frozen. The activity reads it first, so it can tell a
    // first freeze from a repeat and count each conflict one time only.
    const existing =
      resolved.unresolvedConflict === null
        ? await dependencies.contracts.findByRun(input.tenantId, input.runId)
        : null;

    // DI-21.143. A resolution that supersedes the frozen contract adds a new revision. The store
    // keeps it idempotent: a retry finds the revision the first attempt wrote.
    const stored =
      resolved.unresolvedConflict === null
        ? input.supersedes === undefined
          ? (existing ??
            (await dependencies.contracts.save({
              tenantId: input.tenantId,
              runId: input.runId,
              contract: resolved.contract,
              sha256: resolved.sha256,
              document: resolved.document,
            })))
          : await dependencies.contracts.save({
              tenantId: input.tenantId,
              runId: input.runId,
              contract: resolved.contract,
              sha256: resolved.sha256,
              document: resolved.document,
              supersedes: input.supersedes,
            })
        : null;

    const froze = stored !== null && (existing === null || existing.sha256 !== stored.sha256);

    if (stored !== null) {
      await dependencies.runs.setContextContractVersion(input.tenantId, input.runId, stored.sha256);
    }

    // A Temporal workflow must stay deterministic, so the metric belongs here.
    metrics.contextResolutionDuration.observe(labels, (Date.now() - started) / 1000);
    // A conflict counts once it reaches a frozen contract, so a retry cannot inflate the counter.
    // SDD section 62 names the metric for a conflict recorded on a Context Contract, and an
    // unfrozen resolution records none.
    if (froze) {
      for (const conflict of resolved.contract.conflicts) {
        metrics.contextConflicts.inc({ ...labels, resolution: conflict.resolution });
      }
    }

    dependencies.logger.info("context resolved", {
      tenant_id: input.tenantId,
      product_id: input.productId,
      run_id: input.runId,
      step: "resolve_context",
      context_contract_version: stored?.sha256 ?? null,
      frozen: stored !== null,
    });

    const repositories = [
      resolved.pinned.primary.slug,
      ...resolved.pinned.targets.map((repository) => repository.slug),
      ...resolved.pinned.references.map((repository) => repository.slug),
    ].join(", ");

    // The stored contract wins, so a retry after a successful write reports the frozen values.
    const sha256 = stored?.sha256 ?? resolved.sha256;
    const document = stored?.document ?? resolved.document;

    // docs/specs/proof-pack-and-visual-evidence.md. One short sentence a human reads. The hashes
    // live in the Proof Pack document.
    const conflicts = resolved.contract.conflicts.length;
    const summary =
      stored === null
        ? `Factoree read ${count(resolved.contract.items.length, "context item", "context items")} from ${repositories}, ` +
          "and did not freeze the context, because one conflict is unresolved."
        : `Factoree read ${count(resolved.contract.items.length, "context item", "context items")} from ${repositories}` +
          (conflicts === 0 ? "." : `, and recorded ${count(conflicts, "conflict", "conflicts")}.`);
    // docs/specs/work-item-images-and-links.md. The post lists each image Factoree skipped and
    // each link it did not read, so the human sees what the run missed.
    const unread =
      input.workItemContent === undefined
        ? []
        : unreadContentLines(input.workItemContent.skippedImages, input.workItemContent.linksNotRead);

    return {
      sha256,
      document,
      requiredContext: requiredContextLines(resolved.contract),
      deliveryRefs: deliverableItems(resolved.contract.items).map((item) => item.reference.ref),
      suggestions: resolved.suggestions.map((hit) => ({ ...hit, title: dependencies.redactor.redactText(hit.title), reason: dependencies.redactor.redactText(hit.reason) })),
      searchable: resolved.searchable,
      primary: resolved.pinned.primary,
      references: resolved.pinned.references,
      ...(resolved.pinned.targets.length === 0 ? {} : { targets: resolved.pinned.targets }),
      unresolvedConflict:
        resolved.unresolvedConflict === null
          ? null
          : {
              id: resolved.unresolvedConflict.id,
              // docs/specs/context-authority-and-cited-conflicts.md. The answer is keyed by the pair,
              // so the workflow records the pair as the subject the answer settles.
              subject:
                resolved.unresolvedConflict.refs === undefined
                  ? resolved.unresolvedConflict.subject
                  : pairKey(...resolved.unresolvedConflict.refs),
              domain: resolved.unresolvedConflict.authorityDomain,
              question: dependencies.redactor.redactText(conflictQuestion(resolved.unresolvedConflict)),
            },
      conflictCount: resolved.contract.conflicts.length,
      summary: dependencies.redactor.redactText([summary, ...unread, ...hiddenContentLines(input.hiddenText ?? [])].join("\n")),
    };
  },

  /**
   * Specification section 8. Reads `.factoree/config.yaml` from the target repository, at the
   * Run's base commit. It records the file's SHA-256 on the Run. It reports whether the
   * identity block agrees with the Product routing used.
   */
  async verifyTargetIdentity(
    input: VerifyTargetIdentityActivityInput,
  ): Promise<VerifyTargetIdentityActivityOutput> {
    // The read spends `credential`, so a rejected mint surfaces from this call. It must map to the
    // identical `RunConfigurationError` every other mint site produces.
    const credential = readCredential(input.repositoryUrl, input.githubInstallationId, dependencies);
    let text: string | null;
    try {
      text = await dependencies.repositoryReader.withCredential(credential, () =>
        dependencies.repositoryReader.readBlob(input.repositoryUrl, input.baseSha, FACTOREE_CONFIG_PATH),
      );
    } catch (error) {
      throw asRunConfigurationErrorIfDeterministic(dependencies.redactor, error);
    }

    // A repository that carries no file, or an unparsable file, makes no claim about its
    // Product. Section 15 already enforces the file's validity elsewhere, so this check only
    // compares a claim it can read.
    if (text === null) {
      return { configSha: null, matched: true, declaredProduct: null };
    }

    const configSha = createHash("sha256").update(text, "utf8").digest("hex");
    await dependencies.runs.setConfigSha(input.tenantId, input.runId, repositorySlugOfUrl(input.repositoryUrl), configSha);

    let declaredProduct: string | null;
    try {
      declaredProduct = parseFactoreeConfig(text).identity.product;
    } catch {
      return { configSha, matched: true, declaredProduct: null };
    }

    dependencies.logger.info("target identity checked", {
      tenant_id: input.tenantId,
      run_id: input.runId,
      step: "verify_target_identity",
      matched: declaredProduct === input.productSlug,
    });

    return { configSha, matched: declaredProduct === input.productSlug, declaredProduct };
  },
});
