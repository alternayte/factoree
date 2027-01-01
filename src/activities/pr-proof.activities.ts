import { createHash } from "node:crypto";
import { buildInfo } from "~/config/build-info.js";
import { visibleIssueText } from "~/domain/context/hidden-text.js";
import type { EvidenceStore } from "~/domain/evidence/evidence.js";
import { evidenceLinksOf } from "~/domain/evidence/proof-pack.js";
import { metadataNumber, proofPackAssertions } from "~/domain/evidence/proof-pack-assertions.js";
import { linkedIssue } from "~/domain/pr-proof/linked-issue.js";
import type { ProofGitHubPort, ProofPullRequest, ReadWorkspaceIssue, TrackedIssue } from "~/domain/pr-proof/ports.js";
import { BUDGET_REASON, PR_PROOF_STARTS, TAKEN_REASON, type FrozenRemarks, type PrProofConclusion, type PrProofTrigger, type ProofIssue } from "~/domain/pr-proof/pr-proof.js";
import { NO_REQUIREMENTS, NO_REQUIREMENTS_TITLE, proofCheck, proofComment, type PrProofView } from "~/domain/pr-proof/proof-comment.js";
import { conclusionOf, criteriaWithoutCheck, criterionOf, type CriterionResult, type PrProofReport } from "~/domain/pr-proof/proof-result.js";
import { repeatSteps } from "~/domain/pr-proof/repeat-steps.js";
import type { ProductRegistry } from "~/domain/products/product-registry.js";
import { registerProjectSecrets } from "~/domain/products/redaction-loader.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import type { RepositoryRegistry } from "~/domain/products/repository-registry.js";
import { buildRepositoryUrl } from "~/domain/products/repository-url.js";
import { agentRunProductInput } from "~/domain/runs/agent-run-product.js";
import type { BackgroundLeases } from "~/domain/runs/background-sandbox.js";
import type { DrainMode } from "~/domain/runs/drain-mode.js";
import type { MonthlyBudget } from "~/domain/runs/monthly-budget.js";
import type { SandboxProviderSelector } from "~/domain/runs/provider-selection.js";
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";
import type { RunRepository } from "~/domain/runs/run-repository.js";
import { isTerminalRunStatus } from "~/domain/runs/run-status.js";
import { SandboxSlotUnavailableError } from "~/domain/runs/sandbox-slot-error.js";
import type { Sandbox } from "~/domain/runs/sandbox.js";
import { latestBaseOutcomes, type BaseOutcomeStore } from "~/domain/validation/base-run.js";
import type { ValidationContractStore, ValidationPlanStore } from "~/domain/validation/validation-contract-store.js";
import type { ValidationPlan } from "~/domain/validation/validation-plan.js";
import type { AssertionResult } from "~/domain/validation/validation-result.js";
import type { ValidationResultStore } from "~/domain/validation/validation-result-store.js";
import type { PrismaPrProofStore, PrProofRecord, PrProofRepository } from "~/persistence/prisma/pr-proof.prisma.js";
import type { Logger } from "~/telemetry/logger.js";
import type { Redactor } from "~/telemetry/redaction.js";
import type { AgentRunWorkflowInput } from "~/workflows/agent-run/types.js";
import { holdProvider, type ProviderSelectionActivityDependencies } from "./provider-selection.activities.js";
import { destroySandboxes } from "./source-session.js";

/** docs/specs/pr-proof.md. The plan, the start and the end of each PR proof. */
export interface PrProofActivityDependencies {
  proofs: PrismaPrProofStore;
  github: ProofGitHubPort;
  workspaceIssue: ReadWorkspaceIssue;
  appSlug: () => Promise<string | null>;
  products: Pick<ProductRegistry, "findById">;
  repositories: Pick<RepositoryRegistry, "findByFullName" | "listByProduct">;
  repositoryBaseUrl: () => Promise<string>;
  /** The page of a repository's proofs, which the check links, or null without a public URL. */
  pageUrl: (productId: string, repositoryId: string) => string | null;
  discoveryClient: ProviderSelectionActivityDependencies["discoveryClient"];
  runs: RunRepository;
  validationContracts: ValidationContractStore & ValidationPlanStore;
  validationResults: ValidationResultStore;
  evidence: EvidenceStore;
  baseOutcomes: BaseOutcomeStore;
  /** Absent in a worker with one bare sandbox, which then holds no slot. */
  selector?: SandboxProviderSelector | undefined;
  leases: BackgroundLeases;
  sandbox: Sandbox;
  budget?: Pick<MonthlyBudget, "heldLineOf"> | undefined;
  drainMode?: Pick<DrainMode, "isOn"> | undefined;
  /** The secrets of the product, which no check and no comment may show. */
  secrets: SecretStore;
  redactor: Redactor;
  logger: Logger;
}

export interface ProofRequest {
  repositoryId: string;
  number: number;
  trigger: PrProofTrigger;
  askedBy: string | null;
}

/** The workflow chooses the id of a proof, so a retry finds the row that the first call wrote. */
export type PlanProofInput = ProofRequest & {
  proofId: string;
  /** The proof that the workflow works on. An open row that no workflow works on blocks no new proof. */
  liveProofId: string | null;
};

export type PlannedProof =
  /** Nothing changes: this head needs no proof, or has one. */
  | { kind: "skip" }
  /** The check says why there is no proof. An open proof of the pull request ended. */
  | { kind: "ended" }
  | { kind: "start"; proofId: string };

export type StartedProof = { kind: "started" } | { kind: "wait" } | { kind: "end" };

/** What one start of a proof works on. */
export interface ProofBrief {
  input: AgentRunWorkflowInput;
  repository: { id: string; fullName: string; githubInstallationId: string };
  mergeBaseSha: string;
  headSha: string;
  /** The criteria of an earlier proof of the same issue. `contractRunId` is null when no check can prove one. */
  frozen: { remarks: FrozenRemarks; contractRunId: string | null } | null;
}

/** What the workflow of one start found. */
export interface ProofFacts {
  results: Array<{ assertionId: string; result: AssertionResult; reason: string }>;
  testFiles: string[];
  weakened: Array<{ files: string[]; reason: string }>;
}

const NO_SETUP = "The merge base of this pull request holds no `.factoree/config.yaml`. Merge the Factoree setup of this repository, then bring the branch up to date.";
const FORK = "This pull request comes from a fork. Factoree does not run the code of a fork.";

const identityOf = (issue: ProofIssue): string => `${issue.tracker}:${issue.reference.toLowerCase()}:${issue.sha256}`;
const planOf = (stored: unknown): ValidationPlan | null =>
  typeof stored === "object" && stored !== null && Array.isArray((stored as { entries?: unknown }).entries) ? (stored as ValidationPlan) : null;

export const createPrProofActivities = (dependencies: PrProofActivityDependencies) => {
  const { proofs, github, redactor, logger } = dependencies;
  const redact = (text: string): string => redactor.redactText(text).slice(0, 2_000);
  const loadSecrets = ({ tenantId, productId }: { tenantId: string; productId: string }): Promise<number> => registerProjectSecrets(redactor, dependencies.secrets, tenantId, productId, logger);
  const mention = async (): Promise<string> => `@${(await dependencies.appSlug()) ?? "factoree"}`;

  const repositoryOf = async (id: string): Promise<PrProofRepository> => {
    const repository = await proofs.repository(id);
    if (repository === null) throw new Error(`no repository ${id} exists`);
    return repository;
  };

  /** Writes the check of the head, and the one comment of the pull request. */
  const write = async (repository: PrProofRepository, proof: { id: string; number: number; headSha: string; commentId: string | null }, view: PrProofView, comments: boolean): Promise<void> => {
    const tag = await mention();
    // Every field is redacted where it is read. A test path and a link are not, so the whole text is too.
    const checkView = proofCheck(view, tag);
    const check = await github.writeCheck({
      slug: repository.fullName,
      headSha: proof.headSha,
      installationId: repository.githubInstallationId,
      view: { ...checkView, title: redactor.redactText(checkView.title), summary: redactor.redactText(checkView.summary) },
      detailsUrl: dependencies.pageUrl(repository.productId, repository.id),
    });
    if (check.kind === "refused") logger.warn("GitHub refused the check of a PR proof", { tenant_id: repository.tenantId, product_id: repository.productId, proof_id: proof.id, error: check.message });
    if (!comments) return;
    const commentId = await github.writeComment({
      slug: repository.fullName,
      number: proof.number,
      commentId: proof.commentId,
      body: redactor.redactText(proofComment(view, tag)),
      installationId: repository.githubInstallationId,
    });
    if (commentId !== proof.commentId) await proofs.setComment(proof.id, commentId);
  };

  /** The issue as Factoree can read it, with its identity. */
  const readIssue = async (repository: PrProofRepository, pullRequest: ProofPullRequest): Promise<{ facts: ProofIssue } | null> => {
    const link = linkedIssue({ title: pullRequest.title, branch: pullRequest.branch, description: pullRequest.description, repository: repository.fullName }, { teamKeys: [repository.teamKey], repositories: (await ownRepositories(repository)).map(({ fullName }) => fullName) });
    if (link === null) return null;
    const issue = await trackedIssue(repository, link.tracker === "workspace" ? link.reference : `${link.repository}#${String(link.number)}`, link.tracker);
    if (issue === null) return null;
    const text = visibleIssueText(issue.title, issue.description);
    return {
      facts: {
        tracker: link.tracker,
        reference: issue.reference,
        url: issue.url,
        title: redact(text.title),
        author: issue.author,
        editedAt: issue.editedAt,
        sha256: createHash("sha256").update(`${text.title}\n\n${text.description}`, "utf8").digest("hex"),
        whole: link.whole,
      },
    };
  };

  const ownRepositories = async (repository: PrProofRepository) => (await dependencies.repositories.listByProduct(repository.productId)).filter(({ membership, absentSince }) => membership === "accepted" && absentSince === null);

  /** Only an issue of the product counts, because its text goes to everyone who can read the pull request. */
  const trackedIssue = async (repository: PrProofRepository, reference: string, tracker: ProofIssue["tracker"]): Promise<TrackedIssue | null> => {
    if (tracker === "workspace") return dependencies.workspaceIssue(repository.tenantId, reference);
    const [slug = "", number = ""] = reference.split("#");
    const owner = (await ownRepositories(repository)).find((candidate) => candidate.fullName.toLowerCase() === slug.toLowerCase());
    return owner === undefined ? null : github.issue(owner.fullName, Number(number), owner.githubInstallationId);
  };

  /**
   * Writes the end of a proof. True when GitHub must show it: now, or because an earlier call wrote the
   * same end and then did not reach GitHub.
   */
  const finish = async (proof: PrProofRecord, end: { conclusion: PrProofConclusion; result: string; report: PrProofReport | null }): Promise<boolean> => {
    if (await proofs.finish(proof.id, end)) return true;
    const newest = await proofs.newest(proof.repositoryId, proof.number);
    return newest?.id === proof.id && newest.status === "finished" && newest.conclusion === end.conclusion && newest.result === end.result;
  };

  /** Shows a planned proof on GitHub: it starts, or the check says why it does not. */
  const announce = async (repository: PrProofRepository, proof: Pick<PrProofRecord, "id" | "number" | "headSha" | "commentId" | "issue" | "trigger" | "status" | "result">): Promise<PlannedProof> => {
    const { id, headSha, issue, trigger } = proof;
    if (proof.status === "waiting" && issue !== null) {
      await write(repository, proof, { kind: "running", headSha, issue, trigger }, true);
      return { kind: "start", proofId: id };
    }
    const reason = proof.result === null || proof.result === NO_REQUIREMENTS_TITLE ? NO_REQUIREMENTS : proof.result;
    // An automatic proof with no issue leaves a check only. A comment on each such pull request tells nobody anything.
    await write(repository, proof, { kind: "not_proven", headSha, issue, reason }, trigger === "asked" || proof.commentId !== null || issue !== null);
    return { kind: "ended" };
  };

  /** Shows on GitHub that a proof stopped. A newer proof owns the comment, and the check of its own head. */
  const showStopped = async (proof: PrProofRecord): Promise<void> => {
    const newest = await proofs.newest(proof.repositoryId, proof.number);
    const own = newest === null || newest.id === proof.id;
    if (!own && newest.headSha === proof.headSha) return;
    await write(await repositoryOf(proof.repositoryId), proof, { kind: "stopped", headSha: proof.headSha, reason: proof.result ?? "" }, own);
  };

  /** Ends a proof with no result. */
  const endWithout = async (proof: PrProofRecord, reason: string): Promise<void> => {
    await loadSecrets(proof);
    const text = redact(reason);
    if (!(await finish(proof, { conclusion: "neutral", result: text, report: null }))) return;
    await write(await repositoryOf(proof.repositoryId), proof, { kind: "not_proven", headSha: proof.headSha, issue: proof.issue, reason: text }, true);
  };

  const reportOf = async (proof: PrProofRecord, runId: string, remarks: FrozenRemarks, facts: ProofFacts): Promise<PrProofReport> => {
    const { tenantId } = proof;
    const contract = await dependencies.validationContracts.findByRun(tenantId, runId);
    const evidence = await dependencies.evidence.listForRun(tenantId, runId);
    const plan = contract === null ? null : planOf(await dependencies.validationContracts.passingPlan(tenantId, runId));
    const assertions =
      contract === null
        ? []
        : proofPackAssertions({
            assertions: contract.assertions,
            results: await dependencies.validationResults.listForRun(tenantId, runId),
            evidence,
            bases: latestBaseOutcomes(await dependencies.baseOutcomes.list(tenantId, runId)),
            attempt: null,
          });
    const whole = proof.issue?.whole ?? true;
    const shown: FrozenRemarks = {
      unclear: remarks.unclear.map(({ question, quote }) => ({ question: redact(question), quote: redact(quote) })),
      forYourEye: remarks.forYourEye.map((item) => ({ ...item, statement: redact(item.statement), route: redact(item.route) })),
      // The refiner lists a criterion for the eye of a person among the unchecked ones too.
      unchecked: remarks.unchecked.filter((statement) => !remarks.forYourEye.some((item) => item.statement === statement)).map(redact),
      notes: remarks.notes.map(redact),
    };
    const checked = assertions.map((assertion): CriterionResult => {
      // The store keeps the first result of a check. The workflow also knows the result of a rewritten one.
      const result = facts.results.find((candidate) => candidate.assertionId === assertion.id);
      const entry = plan?.entries.find((candidate) => candidate.assertionId === assertion.id);
      return criterionOf(
        {
          statement: redact(assertion.statement),
          onBase: assertion.onBase,
          base: assertion.base === undefined ? undefined : { outcome: assertion.base.outcome, reason: redact(assertion.base.reason) },
          change: { result: result?.result ?? assertion.result, reason: redact(result?.reason ?? assertion.reason) },
          steps: entry === undefined ? [] : repeatSteps(entry).map(redact),
          evidence: evidenceLinksOf(assertion),
        },
        whole,
      );
    });
    const pictures = new Map<string, string>();
    for (const row of evidence) {
      const id = row.metadata["forYourEye"];
      if (row.validationAssertionId !== null || typeof id !== "string" || row.metadata["captured"] !== true || metadataNumber(row.metadata, "attempt") !== 1) continue;
      if (row.storageRef !== null && /^https?:/.test(row.storageRef)) pictures.set(id, row.storageRef);
    }
    return {
      criteria: [...checked, ...criteriaWithoutCheck(shown, pictures)],
      testFiles: { files: facts.testFiles, weakened: facts.weakened.map((item) => ({ files: item.files, reason: redact(item.reason) })) },
      notes: shown.notes,
    };
  };

  return {
    /** True when the author of a comment can write to the repository and the setting permits a proof. */
    async admitPrProof(input: { repositoryId: string; login: string }): Promise<boolean> {
      const repository = await proofs.repository(input.repositoryId);
      if (repository === null || !repository.ready || repository.mode === "off") return false;
      return github.canWrite(repository.fullName, input.login, repository.githubInstallationId);
    },

    /** Reads the pull request and its issue now, and decides what its head needs. */
    async planPrProof(request: PlanProofInput): Promise<PlannedProof> {
      const repository = await proofs.repository(request.repositoryId);
      if (repository === null) return { kind: "skip" };
      const planned = await proofs.proof(request.proofId);
      if (planned !== null) return announce(repository, planned);
      if (!repository.ready || repository.mode === "off") return { kind: "skip" };
      await loadSecrets(repository);
      const automatic = request.trigger === "automatic";
      if (automatic && repository.mode !== "automatic") return { kind: "skip" };
      const pullRequest = await github.pullRequest(repository.fullName, request.number, repository.githubInstallationId);
      if (!pullRequest.open || (automatic && (pullRequest.draft || pullRequest.fork))) return { kind: "skip" };

      const earlier = await proofs.ofPullRequest(repository.id, request.number);
      const commentId = earlier.find((proof) => proof.commentId !== null)?.commentId ?? null;
      const read = pullRequest.fork ? null : await readIssue(repository, pullRequest);
      const issue = read?.facts ?? null;
      const newest = earlier[0];
      // The same head with the same issue has its answer, or gets it. A person can ask again after the end.
      const same =
        newest !== undefined &&
        newest.headSha === pullRequest.headSha &&
        (issue === null ? newest.issue === null : newest.issue !== null && identityOf(newest.issue) === identityOf(issue) && newest.issue.whole === issue.whole);
      if (same && (newest.id === request.liveProofId || (automatic && newest.status === "finished"))) return { kind: "skip" };

      let mergeBaseSha: string | null = null;
      let refusal: string | null = null;
      if (pullRequest.fork) refusal = FORK;
      else if (issue === null) refusal = NO_REQUIREMENTS;
      else {
        mergeBaseSha = await github.mergeBase(repository.fullName, pullRequest.baseBranch, pullRequest.headSha, repository.githubInstallationId);
        if ((await dependencies.discoveryClient.readConfig(repository.fullName, mergeBaseSha, repository.githubInstallationId)) === null) refusal = NO_SETUP;
      }
      // An open proof of an old head can have no workflow that ends it. The new row ends it, so its check says so first.
      for (const old of earlier) {
        if ((old.status === "waiting" || old.status === "running") && old.headSha !== pullRequest.headSha) await write(repository, old, { kind: "stopped", headSha: old.headSha, reason: "A newer proof of this pull request started." }, false);
      }
      const proof = {
        id: request.proofId,
        tenantId: repository.tenantId,
        productId: repository.productId,
        repositoryId: repository.id,
        number: request.number,
        title: redact(pullRequest.title),
        url: pullRequest.url,
        headSha: pullRequest.headSha,
        mergeBaseSha,
        trigger: request.trigger,
        askedBy: request.askedBy,
        issue,
        issueEdited: issue !== null && earlier.some((candidate) => candidate.remarks !== null && candidate.issue?.reference === issue.reference) && !earlier.some((candidate) => candidate.remarks !== null && candidate.issue !== null && identityOf(candidate.issue) === identityOf(issue)),
        commentId,
      };
      if (refusal !== null || issue === null) {
        const result = refusal === null || refusal === NO_REQUIREMENTS ? NO_REQUIREMENTS_TITLE : refusal;
        await proofs.create({ ...proof, ended: { conclusion: "neutral", result } });
        return announce(repository, { ...proof, status: "finished", result });
      }
      await proofs.create(proof);
      logger.info("a PR proof was planned", { tenant_id: proof.tenantId, product_id: proof.productId, proof_id: proof.id, pull_request: proof.url, step: "pr_proof" });
      return announce(repository, { ...proof, status: "waiting", result: null });
    },

    /** Ends the open proof of a pull request, because its head is old or it closed. */
    async cancelPrProof(input: { repositoryId: string; number: number; reason: string }): Promise<void> {
      let proof = await proofs.cancelLive(input.repositoryId, input.number, input.reason);
      if (proof === null) {
        // An earlier call can have ended the proof and then not reached GitHub.
        const newest = await proofs.newest(input.repositoryId, input.number);
        if (newest?.status !== "cancelled" || newest.result !== input.reason) return;
        proof = newest;
      }
      await showStopped({ ...proof, result: input.reason });
    },

    /**
     * Starts the proof under the run id that the workflow chose, so a retry finds what the first call did.
     * It takes no run slot, and it starts only where a full run still has room beside it.
     */
    async startPrProof(input: { proofId: string; runId: string }): Promise<StartedProof> {
      const { proofId, runId } = input;
      if (!(await proofs.isStarted(runId))) {
        /** An earlier call of this activity can hold the slots and then stop, so no answer without a run leaves them. */
        const withoutRun = async (answer: StartedProof): Promise<StartedProof> => {
          await dependencies.selector?.release(runId);
          return answer;
        };
        const proof = await proofs.proof(proofId);
        // An earlier call of this activity can have ended the proof and then not reached GitHub.
        if (proof?.status === "finished" && proof.report === null && proof.result !== null) await endWithout(proof, proof.result);
        if (proof === null || (proof.status !== "waiting" && proof.status !== "running")) return withoutRun({ kind: "end" });
        if (((await dependencies.budget?.heldLineOf(proof.productId)) ?? null) !== null) {
          await endWithout(proof, BUDGET_REASON);
          return withoutRun({ kind: "end" });
        }
        if ((await dependencies.drainMode?.isOn()) === true) return withoutRun({ kind: "wait" });
        let providerId: string | null = null;
        if (dependencies.selector !== undefined) {
          const repository = await repositoryOf(proof.repositoryId);
          try {
            providerId = await holdProvider(
              { ...dependencies, selector: dependencies.selector },
              { runId, tenantId: proof.tenantId, productId: proof.productId, repositoryUrl: buildRepositoryUrl(await dependencies.repositoryBaseUrl(), repository.fullName) },
            );
          } catch (error) {
            if (error instanceof SandboxSlotUnavailableError) return { kind: "wait" };
            if (!(error instanceof RunConfigurationError)) throw error;
            await endWithout(proof, error.message);
            return { kind: "end" };
          }
        }
        const started = await proofs.startRun({ proofId, runId, sandboxProviderId: providerId, build: { version: buildInfo.version, commit: buildInfo.commit } });
        if (!started) return withoutRun({ kind: "end" });
        logger.info("a PR proof started", { tenant_id: proof.tenantId, product_id: proof.productId, run_id: runId, proof_id: proofId, provider: providerId, step: "pr_proof" });
      }
      // A run can take the slots in the moment before the run of the proof exists. The proof then starts again.
      if (dependencies.selector !== undefined && !(await dependencies.selector.holds(runId))) await proofs.markTaken(runId);
      return { kind: "started" };
    },

    /** The input of one start. Null when the issue is not the one that the proof was planned for. */
    async openPrProof(input: { runId: string }): Promise<ProofBrief | null> {
      const proof = await proofs.proofOfRun(input.runId);
      if (proof === null || proof.issue === null || proof.mergeBaseSha === null) throw new Error(`the run ${input.runId} is no PR proof with an issue`);
      const { issue, mergeBaseSha } = proof;
      const repository = await repositoryOf(proof.repositoryId);
      const tracked = await trackedIssue(repository, issue.reference, issue.tracker);
      const product = await dependencies.products.findById(proof.tenantId, proof.productId);
      if (tracked === null || product === null) return null;
      const text = visibleIssueText(tracked.title, tracked.description);
      if (createHash("sha256").update(`${text.title}\n\n${text.description}`, "utf8").digest("hex") !== issue.sha256) return null;
      const earlier = (await proofs.ofPullRequest(proof.repositoryId, proof.number)).find((candidate) => candidate.remarks !== null && candidate.issue !== null && identityOf(candidate.issue) === identityOf(issue));
      const repositories = await dependencies.repositories.listByProduct(proof.productId);
      return {
        input: {
          tenantId: proof.tenantId,
          workspaceId: "",
          productId: proof.productId,
          linearIssueId: null,
          agentSessionId: input.runId,
          autonomyLevel: "L3",
          maxRunMinutes: product.maxRunMinutes,
          workItem: { issueId: null, title: text.title, description: text.description, url: tracked.url, labels: [] },
          // A proof writes no code, so it takes and proposes no skill.
          product: {
            ...agentRunProductInput({ product, defaultAutonomy: product.defaultAutonomy, repositories, repositoryBaseUrl: await dependencies.repositoryBaseUrl(), productPageUrl: null }),
            skillRegistry: null,
            organizationSkillsRepository: null,
            baseRun: true,
          },
        },
        repository: { id: repository.id, fullName: repository.fullName, githubInstallationId: repository.githubInstallationId },
        mergeBaseSha,
        headSha: proof.headSha,
        frozen: earlier === undefined || earlier.remarks === null ? null : { remarks: earlier.remarks, contractRunId: earlier.contractRunId },
      };
    },

    /** The criteria froze. Each later proof of the same issue takes them. */
    async freezePrProof(input: { runId: string; remarks: FrozenRemarks; contractRunId: string | null }): Promise<void> {
      const proof = await proofs.proofOfRun(input.runId);
      if (proof === null) throw new Error(`the run ${input.runId} is no PR proof`);
      await proofs.freeze(proof.id, input.remarks, input.contractRunId);
    },

    /**
     * Ends one start: its sandboxes go, and the proof gets its result. True when the proof starts again,
     * because a run took its sandbox.
     */
    async finishPrProof(input: { runId: string; facts: ProofFacts | null; fault: string | null }): Promise<{ again: boolean }> {
      const { runId } = input;
      const before = await proofs.endOf(runId);
      const { proof } = before;
      await loadSecrets(proof);
      if (!isTerminalRunStatus(before.status)) {
        await dependencies.runs.updateStatus(runId, "FAILED", { failureReason: "INTERNAL_ERROR", failureCategory: "INTERNAL", failureMessage: redact(input.fault === null ? "The proof ended without a result." : `The proof ended without a result: ${input.fault}`), completedAt: new Date() });
      }
      const live = await dependencies.leases.sandboxesOf(runId);
      await destroySandboxes({ sandbox: dependencies.sandbox, logger }, live);
      // A worker with one bare sandbox writes no lease.
      if (before.sandbox !== null && !live.some((lease) => lease.sandboxId === before.sandbox?.id)) await destroySandboxes({ sandbox: dependencies.sandbox, logger }, [{ adapter: before.sandbox.adapter, sandboxId: before.sandbox.id }]);
      await dependencies.runs.clearSandbox(proof.tenantId, runId);
      await proofs.dropPatch(runId);

      const end = await proofs.endOf(runId);
      logger.info("a start of a PR proof ended", { run_id: runId, proof_id: proof.id, status: end.status, taken: end.taken, step: "pr_proof" });
      // A run can take the sandbox of the old code after the new code passed. That start says nothing either.
      if (end.taken && end.starts < PR_PROOF_STARTS && (end.proof.status === "waiting" || end.proof.status === "running")) {
        await proofs.waitAgain(proof.id);
        return { again: true };
      }
      // The step that stopped the proof can have failed to reach GitHub.
      if (end.proof.status === "cancelled") {
        await showStopped(end.proof);
        return { again: false };
      }
      if (input.facts === null || end.status !== "READY_FOR_HUMAN") {
        await endWithout(proof, end.taken ? TAKEN_REASON : (end.failureMessage ?? "The proof stopped without a result."));
        return { again: false };
      }
      const { issue, mergeBaseSha, remarks } = proof;
      if (issue === null || mergeBaseSha === null || remarks === null) throw new Error(`the proof ${proof.id} ended without its frozen criteria`);
      const repository = await repositoryOf(proof.repositoryId);
      const report = await reportOf(proof, runId, remarks, input.facts);
      const { conclusion, title } = conclusionOf(report.criteria, repository.failsCheck);
      // A new push ended the proof in between. Its check says so, and this result is old.
      if (!(await finish(proof, { conclusion, result: title, report }))) return { again: false };
      await write(repository, proof, { kind: "finished", headSha: proof.headSha, mergeBaseSha, issue, issueEdited: proof.issueEdited, conclusion, title, report }, true);
      return { again: false };
    },

    /** The workflow of a proof failed outside its run, so nothing else writes its end. */
    async failPrProof(input: { proofId: string; reason: string }): Promise<void> {
      const proof = await proofs.proof(input.proofId);
      if (proof !== null) await endWithout(proof, input.reason);
    },
  };
};
export type PrProofActivities = ReturnType<typeof createPrProofActivities>;
