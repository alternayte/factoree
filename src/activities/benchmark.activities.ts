import { createHash } from "node:crypto";
import type { GitRepositoryReader } from "~/adapters/github/git-repository-reader.js";
import { buildInfo } from "~/config/build-info.js";
import { BUDGET_REASON, TAKEN_REASON, TRIAL_STARTS, trialResult, type BenchmarkConfiguration, type BenchmarkStatus, type PastRunCheck } from "~/domain/benchmark/benchmark.js";
import { changedInput, storedContextOf, ticketTextOf, type StoredContext } from "~/domain/benchmark/past-run.js";
import { CONTEXT_CONTRACT_VERSION, contextItemLine } from "~/domain/context/context-contract.js";
import type { ContextContractStore, StoredContextContract } from "~/domain/context/context-contract-store.js";
import { deliverableItems } from "~/domain/context/context-delivery.js";
import { visibleIssueText } from "~/domain/context/hidden-text.js";
import { renderComments } from "~/domain/context/work-item-content.js";
import { issueTaskText, type ProductionErrorIssues } from "~/domain/error-watch/issue-text.js";
import type { OpenSpecChange } from "~/domain/openspec/spec-change.js";
import type { GitHubTokenProvider } from "~/domain/products/github-token-provider.js";
import { isMember } from "~/domain/products/membership.js";
import type { ProductRecord, ProductRegistry } from "~/domain/products/product-registry.js";
import type { RepositoryRecord, RepositoryRegistry } from "~/domain/products/repository-registry.js";
import { buildRepositoryUrl } from "~/domain/products/repository-url.js";
import { parseWorkItem } from "~/domain/refinement/work-item.js";
import { agentRunProductInput } from "~/domain/runs/agent-run-product.js";
import type { BackgroundLeases } from "~/domain/runs/background-sandbox.js";
import type { DrainMode } from "~/domain/runs/drain-mode.js";
import type { FactoreeDecision } from "~/domain/runs/factoree-decision.js";
import type { MonthlyBudget } from "~/domain/runs/monthly-budget.js";
import type { SandboxProviderSelector } from "~/domain/runs/provider-selection.js";
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";
import type { RunRepository } from "~/domain/runs/run-repository.js";
import { isTerminalRunStatus } from "~/domain/runs/run-status.js";
import { SandboxSlotUnavailableError } from "~/domain/runs/sandbox-slot-error.js";
import type { Sandbox } from "~/domain/runs/sandbox.js";
import type { ValidationPlanStore } from "~/domain/validation/validation-contract-store.js";
import type { PastRunFacts, PrismaBenchmarkStore } from "~/persistence/prisma/benchmark.prisma.js";
import type { Logger } from "~/telemetry/logger.js";
import type { Redactor } from "~/telemetry/redaction.js";
import type { AgentRunWorkflowInput } from "~/workflows/agent-run/types.js";
import { holdProvider, type ProviderSelectionActivityDependencies } from "./provider-selection.activities.js";
import { readCredential } from "./repository-credential.js";
import type { PrepareSandboxActivityInput } from "./sandbox.activities.js";
import { destroySandboxes } from "./source-session.js";
import { imagesOf, readTicketContent, type WorkItemActivityDependencies } from "./work-item.activities.js";

/** docs/specs/benchmark.md. The check of the past runs, and the start and the end of each trial. */
export interface BenchmarkActivityDependencies {
  benchmarks: PrismaBenchmarkStore;
  products: Pick<ProductRegistry, "findById">;
  repositories: Pick<RepositoryRegistry, "findByFullName" | "listByProduct">;
  repositoryReader: Pick<GitRepositoryReader, "withCredential" | "commitOf">;
  repositoryBaseUrl: () => Promise<string>;
  tokens: GitHubTokenProvider;
  runs: RunRepository;
  contextContracts: ContextContractStore;
  validationContracts: Pick<ValidationPlanStore, "adopt">;
  ticket: Pick<WorkItemActivityDependencies, "content" | "configurations" | "sources" | "githubWebUrl">;
  productionErrors?: ProductionErrorIssues | undefined;
  /** Why the model of a configuration cannot take the images of a ticket, or null when it can. */
  visionFailure: (configuration: BenchmarkConfiguration, imageCount: number) => Promise<string | null>;
  /** Absent in a worker with one bare sandbox, which then holds no slot. */
  selector?: SandboxProviderSelector | undefined;
  discoveryClient: ProviderSelectionActivityDependencies["discoveryClient"];
  leases: BackgroundLeases;
  sandbox: Sandbox;
  budget?: Pick<MonthlyBudget, "heldLineOf"> | undefined;
  drainMode?: Pick<DrainMode, "isOn"> | undefined;
  redactor: Redactor;
  logger: Logger;
}

/** What a trial starts from. Everything in it comes from the past run, except the settings of the product. */
export interface TrialBrief {
  kind: "ready";
  input: AgentRunWorkflowInput;
  prepare: PrepareSandboxActivityInput;
  base: { id: string; fullName: string; githubInstallationId: string; slug: string; sha: string };
  goal: string;
  constraints: string[];
  contextDocument: string;
  requiredContext: string[];
  validationDocument: string;
  openSpec: OpenSpecChange[];
  decisions: FactoreeDecision[];
  /** The host of the install's GitHub, which the implementer does not reach by design. */
  githubHost: string;
}

export type StartedTrial = { kind: "started" } | { kind: "wait" } | { kind: "none" } | { kind: "end"; reason: string };

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

interface Inspected {
  facts: PastRunFacts;
  product: ProductRecord;
  repository: RepositoryRecord;
  repositories: RepositoryRecord[];
  repositoryBaseUrl: string;
  contract: StoredContextContract;
  stored: StoredContext;
  text: { title: string; description: string };
  ticket: Awaited<ReturnType<typeof readTicketContent>>;
}

export const createBenchmarkActivities = (dependencies: BenchmarkActivityDependencies) => {
  const { benchmarks, repositoryReader, redactor, logger } = dependencies;
  const redact = (text: string): string => redactor.redactText(text).slice(0, 2_000);

  /** Reads the whole input of a past run again, or says why the run cannot take part. */
  const inspect = async (tenantId: string, runId: string): Promise<Inspected | { refusal: string }> => {
    const facts = await benchmarks.pastRun(tenantId, runId);
    if ("refusal" in facts) return facts;
    const product = await dependencies.products.findById(tenantId, facts.productId);
    const repositories = await dependencies.repositories.listByProduct(facts.productId);
    const repository = repositories.find((candidate) => candidate.fullName.toLowerCase() === facts.repositoryFullName.toLowerCase());
    if (product === null || repository === undefined || !isMember(repository)) return { refusal: `${facts.repositoryFullName} is no longer a repository of the product.` };
    if (facts.organizationSkillsSha !== null && product.organizationSkillsRepository === null) return { refusal: "The product no longer names the organization skills repository of the run." };
    if (facts.skillResolutionId !== null && product.skillRegistry === null) return { refusal: "The product no longer names the skill registry of the run." };

    const contract = await dependencies.contextContracts.findByRun(tenantId, runId);
    if (contract === null) return { refusal: "The run stored no context contract." };
    const stored = storedContextOf(contract);

    const repositoryBaseUrl = await dependencies.repositoryBaseUrl();
    const primaryUrl = buildRepositoryUrl(repositoryBaseUrl, repository.fullName);
    const commits = [
      { repository: repository.fullName, sha: facts.baseSha },
      ...stored.references,
      ...(facts.organizationSkillsSha === null ? [] : [{ repository: product.organizationSkillsRepository!, sha: facts.organizationSkillsSha }]),
    ];
    // The sandbox clones each of these repositories with the credential of the first one.
    const missing = await repositoryReader.withCredential(readCredential(primaryUrl, repository.githubInstallationId, { tokens: dependencies.tokens, redactor }), async () => {
      for (const { repository: name, sha } of commits) {
        if ((await repositoryReader.commitOf(buildRepositoryUrl(repositoryBaseUrl, name), sha)) === null) return `${name} no longer holds the commit ${sha.slice(0, 7)} of the run.`;
      }
      return null;
    });
    if (missing !== null) return { refusal: missing };

    const issue = ticketTextOf((await dependencies.ticket.content.linearIssue(tenantId, facts.linearIssueId)).content);
    const text = visibleIssueText(issue.title, await issueTaskText(dependencies.productionErrors, tenantId, facts.linearIssueId, issue.description));
    const ticket = await readTicketContent(dependencies.ticket, {
      tenantId,
      productId: facts.productId,
      issueId: facts.linearIssueId,
      description: text.description,
      delegatedAt: facts.readUntil,
      repositories: repositories.filter(isMember).map(({ fullName, githubInstallationId }) => ({ fullName, githubInstallationId })),
    });
    const { sources, kinds } = await dependencies.ticket.sources.configuredSourcesFor(tenantId, facts.productId);
    const changed = await changedInput(
      stored,
      facts.workItemSha256,
      { title: text.title, description: text.description, comments: renderComments(ticket.comments), images: ticket.collected.images, links: ticket.followed.links },
      kinds,
      async (item) => {
        try {
          const document = await sources.get(item.reference.sourceId).fetch(item.reference);
          return kinds.get(item.reference.sourceId) === "llms_txt" ? document.sourceVersion : sha256(document.content);
        } catch {
          return null;
        }
      },
    );
    return changed === null ? { facts, product, repository, repositories, repositoryBaseUrl, contract, stored, text, ticket } : { refusal: changed };
  };

  return {
    /** The past runs of the last 60 days. The database alone already refuses some of them. */
    async listPastRuns(input: { tenantId: string; productId: string }): Promise<{ refused: PastRunCheck[]; open: string[] }> {
      const candidates = await benchmarks.candidates(input.tenantId, input.productId, new Date());
      return {
        refused: candidates.flatMap((run) => (run.refusal === null ? [] : [{ runId: run.runId, qualifies: false as const, reason: run.refusal }])),
        open: candidates.flatMap((run) => (run.refusal === null ? [run.runId] : [])),
      };
    },

    async checkPastRun(input: { tenantId: string; runId: string }): Promise<PastRunCheck> {
      const { tenantId, runId } = input;
      const inspected = await inspect(tenantId, runId);
      return "refusal" in inspected ? { runId, qualifies: false, reason: redact(inspected.refusal) } : { runId, qualifies: true, messagesRecorded: inspected.facts.messagesRecorded };
    },

    /** The past runs of a benchmark that starts, or null when it ended already. */
    async readBenchmark(input: { benchmarkId: string }): Promise<{ tenantId: string; productId: string; pastRuns: Array<{ id: string; runId: string }> } | null> {
      const benchmark = await benchmarks.benchmark(input.benchmarkId);
      if (benchmark === null || benchmark.status !== "running") return null;
      return { tenantId: benchmark.tenantId, productId: benchmark.productId, pastRuns: await benchmarks.pastRunsOf(benchmark.id) };
    },

    async refusePastRun(input: { pastRunId: string; reason: string }): Promise<void> {
      await benchmarks.refusePastRun(input.pastRunId, input.reason);
    },

    /**
     * Starts the next trial under the run id that the workflow chose, so a retry finds what the first call
     * did. A trial takes no run slot. It starts only where a full run still has room beside it.
     */
    async startBenchmarkTrial(input: { benchmarkId: string; runId: string }): Promise<StartedTrial> {
      const { benchmarkId, runId } = input;
      if (!(await benchmarks.isStarted(runId))) {
        /** An earlier call of this activity can hold the slots and then stop, so no answer without a trial leaves them. */
        const withoutTrial = async (answer: StartedTrial): Promise<StartedTrial> => {
          await dependencies.selector?.release(runId);
          return answer;
        };
        const next = await benchmarks.nextTrial(benchmarkId);
        if (next.kind !== "trial") return withoutTrial(next);
        if (((await dependencies.budget?.heldLineOf(next.productId)) ?? null) !== null) return withoutTrial({ kind: "end", reason: BUDGET_REASON });
        if ((await dependencies.drainMode?.isOn()) === true) return withoutTrial({ kind: "wait" });
        let providerId: string | null = null;
        if (dependencies.selector !== undefined) {
          try {
            providerId = await holdProvider(
              { ...dependencies, selector: dependencies.selector },
              { runId, tenantId: next.tenantId, productId: next.productId, repositoryUrl: buildRepositoryUrl(await dependencies.repositoryBaseUrl(), next.repositoryFullName) },
            );
          } catch (error) {
            if (error instanceof SandboxSlotUnavailableError) return { kind: "wait" };
            if (error instanceof RunConfigurationError) return { kind: "end", reason: redact(error.message) };
            throw error;
          }
        }
        const started = await benchmarks.startTrial({ benchmarkId, trialId: next.trialId, runId, sandboxProviderId: providerId, build: { version: buildInfo.version, commit: buildInfo.commit } });
        if (!started) return withoutTrial({ kind: "wait" });
        logger.info("a trial of a benchmark started", { tenant_id: next.tenantId, product_id: next.productId, run_id: runId, benchmark_id: benchmarkId, provider: providerId, step: "benchmark" });
      }
      // A run can take the slots in the moment before the run of the trial exists. The trial then starts again.
      if (dependencies.selector !== undefined && !(await dependencies.selector.holds(runId))) await benchmarks.markTaken(runId);
      return { kind: "started" };
    },

    /** Reads the input of the past run a last time and gives the trial its contracts, or says why it cannot start. */
    async openBenchmarkTrial(input: { runId: string }): Promise<TrialBrief | { kind: "refused"; tenantId: string; reason: string }> {
      const { runId } = input;
      const trial = await benchmarks.trialOfRun(runId);
      if (trial === null) throw new Error(`the run ${runId} is no trial`);
      const { tenantId, sourceRunId, configuration } = trial;
      const inspected = await inspect(tenantId, sourceRunId);
      if ("refusal" in inspected) return { kind: "refused", tenantId, reason: redact(`The past run does not qualify any more. ${inspected.refusal}`) };
      const { facts, product, repository, repositories, repositoryBaseUrl, contract, stored, text, ticket } = inspected;
      const images = imagesOf(ticket.collected.images);
      const blind = images.length === 0 ? null : await dependencies.visionFailure(configuration, images.length);
      if (blind !== null) return { kind: "refused", tenantId, reason: redact(blind) };

      await dependencies.contextContracts.save({
        tenantId,
        runId,
        contract: {
          version: CONTEXT_CONTRACT_VERSION,
          runId: sourceRunId,
          goal: stored.goal,
          primaryRepository: { repo: repository.fullName, sha: facts.baseSha },
          referenceRepositories: stored.references.map((reference) => ({ repo: reference.repository, sha: reference.sha, reason: "The past run read it." })),
          items: stored.items,
          conflicts: contract.conflicts,
        },
        sha256: contract.sha256,
        document: contract.document,
      });
      await dependencies.runs.setContextContractVersion(tenantId, runId, contract.sha256);
      const adopted = await dependencies.validationContracts.adopt(tenantId, sourceRunId, runId);
      if (adopted === null || !adopted.hasPlan) return { kind: "refused", tenantId, reason: "The run stored no passing checks." };
      await dependencies.runs.setValidationContractVersion(tenantId, runId, adopted.contract.sha256);

      const url = (name: string): string => buildRepositoryUrl(repositoryBaseUrl, name);
      const settings = agentRunProductInput({ product, defaultAutonomy: product.defaultAutonomy, repositories, repositoryBaseUrl, productPageUrl: null });
      const goal = adopted.contract.goal;
      return {
        kind: "ready",
        input: {
          tenantId,
          workspaceId: "",
          productId: product.id,
          linearIssueId: null,
          agentSessionId: runId,
          autonomyLevel: "L3",
          maxRunMinutes: product.maxRunMinutes,
          workItem: { issueId: null, title: text.title, description: text.description, url: null, labels: [] },
          // A trial proposes no skill and reports none, so its run names no source of skills. The
          // preparation below still delivers the skills of the past run.
          product: { ...settings, skillRegistry: null, organizationSkillsRepository: null, baseRun: false },
        },
        prepare: {
          runId,
          tenantId,
          productId: product.id,
          primary: { url: url(repository.fullName), ref: facts.baseSha, singleCommit: true },
          references: stored.references.map((reference) => ({ url: url(reference.repository), ref: reference.sha, singleCommit: true })),
          defaults: { stagingRead: settings.stagingRead, spriteRetentionHours: settings.spriteRetentionHours, allowedDomains: settings.allowedDomains },
          environment: {},
          organizationSkills: facts.organizationSkillsSha === null ? null : { url: url(product.organizationSkillsRepository!), ref: facts.organizationSkillsSha, singleCommit: true },
          githubInstallationId: repository.githubInstallationId,
          skillRegistry: facts.skillResolutionId === null ? null : product.skillRegistry,
          contextRefs: deliverableItems(stored.items).map((item) => item.reference.ref),
          workItemImages: images,
          workItemComments: renderComments(ticket.comments),
          workItemLinks: ticket.followed.links,
        },
        base: { id: repository.id, fullName: repository.fullName, githubInstallationId: repository.githubInstallationId, slug: repository.fullName, sha: facts.baseSha },
        goal,
        constraints: parseWorkItem({ issueId: null, title: text.title, description: text.description, url: null, labels: [] }).constraints,
        contextDocument: contract.document,
        requiredContext: stored.items.filter((item) => item.classification === "required").map(contextItemLine),
        validationDocument: adopted.contract.document,
        openSpec: adopted.contract.openSpec ?? [],
        decisions: facts.decisions,
        githubHost: new URL(repositoryBaseUrl).hostname,
      };
    },

    /** Ends one start of a trial: its sandboxes go, and the trial gets its result or opens again. */
    async finishBenchmarkTrial(input: { runId: string; fault: string | null }): Promise<void> {
      const { runId } = input;
      const before = await benchmarks.endOf(runId);
      if (!isTerminalRunStatus(before.end.status)) {
        await dependencies.runs.updateStatus(runId, "FAILED", { failureReason: "INTERNAL_ERROR", failureCategory: "INTERNAL", failureMessage: redact(input.fault === null ? "The trial ended without a result." : `The trial ended without a result: ${input.fault}`), completedAt: new Date() });
      }
      const { taken, starts, end, sandbox, trialId, tenantId, benchmarkStopped } = await benchmarks.endOf(runId);
      const live = await dependencies.leases.sandboxesOf(runId);
      await destroySandboxes({ sandbox: dependencies.sandbox, logger }, live);
      // A worker with one bare sandbox writes no lease.
      if (sandbox !== null && !live.some((lease) => lease.sandboxId === sandbox.id)) await destroySandboxes({ sandbox: dependencies.sandbox, logger }, [{ adapter: sandbox.adapter, sandboxId: sandbox.id }]);
      await dependencies.runs.clearSandbox(tenantId, runId);
      // The end of a stopped benchmark names who stopped it, on every trial with no result. A trial that was
      // stopped alone, in Temporal, gets its result here, so the benchmark does not wait for it.
      if (end.failureReason === "STOPPED_BY_HUMAN" && !taken && benchmarkStopped) return;
      const again = taken && end.status !== "READY_FOR_HUMAN";
      const result = !again ? trialResult(end) : starts < TRIAL_STARTS ? { status: "open" as const, reason: null } : { status: "not_run" as const, reason: TAKEN_REASON };
      await benchmarks.settle(trialId, runId, { status: result.status, reason: result.reason === null ? null : redact(result.reason) });
      logger.info("a trial of a benchmark ended", { run_id: runId, trial_id: trialId, result: result.status, step: "benchmark" });
    },

    /** Ends the benchmark: no trial and no sandbox of it stays, and the reaper deletes its snapshots. */
    async finishBenchmark(input: { benchmarkId: string; status: Exclude<BenchmarkStatus, "running">; reason: string | null }): Promise<void> {
      const { benchmarkId } = input;
      const { runIds } = await benchmarks.finish(benchmarkId, input.status, input.reason === null ? null : redact(input.reason), new Date());
      for (const runId of runIds) await destroySandboxes({ sandbox: dependencies.sandbox, logger }, await dependencies.leases.sandboxesOf(runId));
      logger.info("a benchmark ended", { benchmark_id: benchmarkId, status: input.status, step: "benchmark" });
    },
  };
};
export type BenchmarkActivities = ReturnType<typeof createBenchmarkActivities>;
