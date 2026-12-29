import { mergeRepositoryNames, productInstallationRepositories } from "~/activities/repository-credential.js";
import type { RepositoryFileReader } from "~/adapters/github/repository-discovery-client.js";
import { buildActionPolicy } from "~/domain/policy/action-policy.js";
import { CLAUDE_CREDENTIAL_NAMES, claudeApiHostOf, hasClaudeCredential } from "~/domain/products/agent-settings.js";
import { parseFactoreeConfig } from "~/domain/products/factoree-config.js";
import type { GitHubTokenProvider } from "~/domain/products/github-token-provider.js";
import { isMember } from "~/domain/products/membership.js";
import type { ProductRecord, ProductRegistry } from "~/domain/products/product-registry.js";
import { registerProjectSecrets } from "~/domain/products/redaction-loader.js";
import type { RegistryMappingReader } from "~/domain/products/registry-mappings.js";
import type { RepositoryRecord, RepositoryRegistry } from "~/domain/products/repository-registry.js";
import { buildRepositoryUrl } from "~/domain/products/repository-url.js";
import { loadRunnerEnvironment } from "~/domain/products/runner-credentials.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import { applyPatch, PatchError } from "~/domain/publishing/patch.js";
import { trustedGit } from "~/domain/publishing/trusted-git.js";
import { resolveRetroRole } from "~/domain/retro/retro-settings.js";
import type { AgentRunnerRegistry, AgentRunResult } from "~/domain/runs/agent-runner.js";
import { projectDefaultsOf } from "~/domain/runs/build-ahead.js";
import { budgetSpent, formatUsd } from "~/domain/runs/cost-limits.js";
import { mappedConfigOf } from "~/domain/runs/mapped-config.js";
import type { MonthlyBudget } from "~/domain/runs/monthly-budget.js";
import { toProjectRuntimeConfig } from "~/domain/runs/project-runtime-config.js";
import type { SandboxProviderSelector } from "~/domain/runs/provider-selection.js";
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";
import type { PreparedSandbox, SandboxManager } from "~/domain/runs/sandbox-manager.js";
import { SandboxSlotUnavailableError } from "~/domain/runs/sandbox-slot-error.js";
import type { Sandbox } from "~/domain/runs/sandbox.js";
import { DEFAULT_WORKSPACE_PATH } from "~/domain/runs/sprite-reaper.js";
import { shortFailure } from "~/domain/setup/setup-report.js";
import { isProductFile, lostLinesOf, productCoverageOf, runsNoProductCode, unmatchedLine, type ProductCoverage } from "~/domain/test-review/covered-lines.js";
import { checkFaults, tooManyFilesLine } from "~/domain/test-review/fault-check.js";
import { baselineTestsOf, cannotSaveEnough, differenceOf, MEASURED_RUNS, savesEnough, testCountsOf, testTimesOf, totalOf } from "~/domain/test-review/measurement.js";
import { changedFilesProblem, MAX_PATCH_BYTES, MAX_PROPOSALS, proposalsFileSchema, readProposal, reportCommandOf } from "~/domain/test-review/proposal.js";
import { faultCheckLine, formatSeconds, testFindingText } from "~/domain/test-review/proposal-text.js";
import { CandidateTests, outcomeWords, repositoryFilesOf, runCoverage, runTests, runTestsWithCoverage, SandboxTakenError, type TestRun, type TestSandbox } from "~/domain/test-review/sandbox-tests.js";
import {
  BUILD_COMMAND,
  emptyFaultCheck,
  TEST_COMMAND,
  TEST_REVIEW_DURATION_MS,
  TEST_REVIEW_INTERVAL_MS,
  testReviewSandboxRunId,
  type NewTestProposal,
  type RemovalInspection,
  type ReportCommand,
  type TestReviewMeasurement,
  type TestReviewProposal,
  type TestReviewRecord,
} from "~/domain/test-review/test-review.js";
import type { PrismaRetroSettingsStore } from "~/persistence/prisma/retro.prisma.js";
import { slowRepositoriesOf, type PrismaTestReviewStore } from "~/persistence/prisma/test-review.prisma.js";
import { renderTestProposalPrompt, renderTestReportPrompt, TEST_REVIEW_PROMPT_VERSION } from "~/prompts/test-review.js";
import type { Logger } from "~/telemetry/logger.js";
import type { Redactor } from "~/telemetry/redaction.js";

export interface TestReviewActivityDependencies {
  reviews: PrismaTestReviewStore;
  retroSettings: Pick<PrismaRetroSettingsStore, "read">;
  products: Pick<ProductRegistry, "findById">;
  repositories: Pick<RepositoryRegistry, "findByFullName" | "listByProduct">;
  repositoryFiles: RepositoryFileReader;
  repositoryBaseUrl: () => Promise<string>;
  tokens: GitHubTokenProvider;
  secrets: SecretStore;
  registryMappings?: RegistryMappingReader | undefined;
  sandboxManager: Pick<SandboxManager, "prepare">;
  sandbox: Sandbox;
  providerSelector?: SandboxProviderSelector | undefined;
  runners: AgentRunnerRegistry;
  budget?: Pick<MonthlyBudget, "current"> | undefined;
  redactor: Redactor;
  logger: Logger;
  clock?: () => Date;
}

export type PreparedTestReview = { kind: "run"; deadlineAt: string; hasReportCommand: boolean } | { kind: "ended"; reason: string };

/** What the workflow does next with one proposal. `faults` can run beside other fault checks. */
export type TestProposalStep = "again" | "faults" | "done";

/** Null when the session gave its data. `taken` when a run took its sandbox. */
export type SessionEnd = { ended: string } | "taken" | null;

const CONFIG = ".factoree/config.yaml";
const SESSION_TIMEOUT_MS = 45 * 60_000;
/** Below this a session cannot start: the CLI refuses a smaller spend limit. */
const MIN_SESSION_USD = 0.05;
/** A hung session with less time left than this gets no second one. */
const HANG_RETRY_MIN_MS = 5 * 60_000;

/** The review cannot go on, for a reason that a person must read. */
class ReviewEndedError extends Error {}
/** A run took the sandbox after the agent started, so the session is gone and cost money. */
class SessionTakenError extends Error {}
/** Factoree refuses the proposal. The tests stay as they are. */
class ProposalDroppedError extends Error {}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const some = (names: readonly string[]): string => names.slice(0, 5).map((name) => `\`${name}\``).join(", ") + (names.length > 5 ? ` and ${String(names.length - 5)} more` : "");

const failedTestsOf = (run: TestRun): string => {
  const failed = run.report?.tests.filter((test) => test.status === "failed").map((test) => test.id) ?? [];
  return failed.length > 0 ? `these tests failed: ${some(failed)}` : `the command ${outcomeWords(run)}`;
};

export const createTestReviewActivities = (dependencies: TestReviewActivityDependencies) => {
  const { reviews, redactor, logger } = dependencies;
  const now = dependencies.clock ?? (() => new Date());

  const load = async (reviewId: string): Promise<{ review: TestReviewRecord; product: ProductRecord; repository: RepositoryRecord; url: string }> => {
    const review = await reviews.find(reviewId);
    if (review === null) throw new Error(`the test review ${reviewId} does not exist`);
    const product = await dependencies.products.findById(review.tenantId, review.productId);
    const repository = await dependencies.repositories.findByFullName(review.tenantId, review.repositoryFullName);
    if (product === null || repository === null || repository.productId !== review.productId || !isMember(repository)) {
      throw new ReviewEndedError(`${review.repositoryFullName} is no longer a repository of the product.`);
    }
    return { review, product, repository, url: buildRepositoryUrl(await dependencies.repositoryBaseUrl(), repository.fullName) };
  };

  const testSecretsOf = async (tenantId: string, productId: string): Promise<Record<string, string>> => {
    const environment: Record<string, string> = {};
    for (const descriptor of await dependencies.secrets.list(tenantId, productId)) {
      if (descriptor.kind !== "test" || !descriptor.injectIntoImplementer) continue;
      const value = await dependencies.secrets.get(tenantId, productId, descriptor.name);
      if (value !== null) environment[descriptor.name] = value;
    }
    return environment;
  };

  const destroyAll = async (sandboxes: ReadonlyArray<{ adapter: string; sandboxId: string }>): Promise<void> => {
    for (const { adapter, sandboxId } of sandboxes) {
      await dependencies.sandbox.destroy({ id: sandboxId, adapter, workspacePath: DEFAULT_WORKSPACE_PATH }).catch((error: unknown) => {
        // The lease keeps the mark of the failed delete, and the reaper tries again.
        logger.warn("a sandbox of a test review was not deleted", { sprite_id: sandboxId, adapter, error: messageOf(error) });
      });
    }
  };

  /**
   * DI-21.551, DI-21.555. Runs `work` in a fresh sandbox at the commit of the review: the preparation
   * of a check sprite, so the patch lands before the bootstrap and no warm snapshot is saved. A
   * sandbox whose slot a run took ends as an unavailable slot, and the workflow asks again.
   */
  const inSandbox = async <T>(
    context: Awaited<ReturnType<typeof load>>,
    part: string,
    options: { patch?: { text: string; kind: NewTestProposal["kind"]; changed?: (files: string[]) => void }; agentHosts?: string[] },
    work: (target: TestSandbox, prepared: PreparedSandbox) => Promise<T>,
  ): Promise<T> => {
    const { review, product, repository, url } = context;
    const { tenantId, productId } = review;
    if (review.baseSha === null) throw new Error(`the test review ${review.id} holds no commit`);
    const baseSha = review.baseSha;
    const runId = testReviewSandboxRunId(review.id, part);
    // A worker that stopped in the last attempt left its sandbox.
    await destroyAll(await reviews.sandboxesOf(runId));
    await registerProjectSecrets(redactor, dependencies.secrets, tenantId, productId, logger);
    const mappings = (await dependencies.registryMappings?.list(tenantId, productId)) ?? [];
    const environment = await loadRunnerEnvironment(dependencies.secrets, tenantId, productId, mappings);
    let credential: string | null = null;
    if (repository.githubInstallationId !== "") {
      const own = await productInstallationRepositories(dependencies.repositories, tenantId, productId, repository.githubInstallationId);
      credential = await dependencies.tokens.tokenForInstallation(repository.githubInstallationId, { contents: "read" }, mergeRepositoryNames([url], own));
      redactor.addSecret(credential);
    }
    let dropped: ProposalDroppedError | null = null;
    let prepared: PreparedSandbox;
    const evictions = await reviews.evictionsOf(review.id);
    try {
      prepared = await dependencies.sandboxManager.prepare(
        {
          runId,
          tenantId,
          productId,
          primary: { url, ref: baseSha },
          references: [],
          defaults: projectDefaultsOf(product),
          environment,
          registryMappings: mappings,
          ...(credential === null ? {} : { repositoryCredential: credential }),
          ...(options.agentHosts === undefined ? {} : { agentHosts: options.agentHosts }),
          ...(review.sandboxProviderId === null ? {} : { provider: review.sandboxProviderId }),
        },
        async (ref, path) => {
          if (options.patch === undefined) return;
          try {
            await applyPatch({ sandbox: dependencies.sandbox, redactor }, { ref, primaryPath: path, baseSha, patchBase64: Buffer.from(options.patch.text, "utf8").toString("base64") });
          } catch (error) {
            if (error instanceof PatchError) dropped = new ProposalDroppedError(`The patch does not apply to ${baseSha.slice(0, 7)}: ${error.message.slice(0, 300)}`);
            throw error;
          }
          // Factoree reads the changed files from git, never from the agent.
          const changed = await trustedGit(dependencies.sandbox, ref, ["-C", path, "diff", "--cached", "--no-renames", "--name-only", "-z", baseSha]);
          if (changed.exitCode !== 0) throw new Error(`git diff failed in the test review sandbox: ${redactor.redactText(changed.stderr).slice(0, 300)}`);
          const files = changed.stdout.split("\0").filter((file) => file !== "");
          options.patch.changed?.(files);
          const problem = changedFilesProblem(options.patch.kind, files);
          if (problem !== null) throw (dropped = new ProposalDroppedError(problem));
        },
      );
    } catch (error) {
      // DI-21.566. The failed preparation deleted its sandbox and the lease, so only the count tells
      // that a run took it first. Each fault after that says nothing about the repository or the patch.
      if ((await reviews.evictionsOf(review.id)) !== evictions) throw new SandboxSlotUnavailableError("a run took the sandbox slot of the test review while it started");
      if (dropped !== null) throw dropped as ProposalDroppedError;
      // The bootstrap of the unchanged commit passed for the baseline, so the patch broke it. No command
      // exits with -1: the provider gives it when the sandbox went away, so the activity tries again.
      if (error instanceof RunConfigurationError && !error.message.includes("failed with exit code -1")) {
        const reason = shortFailure(redactor.redactText(error.message));
        throw options.patch === undefined ? new ReviewEndedError(`The repository did not start in a sandbox: ${reason}`) : new ProposalDroppedError(`The repository did not start with the patch: ${reason}`);
      }
      throw error;
    }
    const target: TestSandbox = {
      sandbox: dependencies.sandbox,
      ref: prepared.ref,
      path: prepared.checkout.primary.path,
      environment: await testSecretsOf(tenantId, productId),
      redactor,
      stillHeld: () => reviews.holdsSandbox(prepared.ref.adapter, prepared.ref.id),
    };
    try {
      return await work(target, prepared);
    } catch (error) {
      if (error instanceof ReviewEndedError || error instanceof ProposalDroppedError) throw error;
      if (error instanceof SandboxTakenError || !(await target.stillHeld())) throw new SandboxSlotUnavailableError("a run took the sandbox slot of the test review");
      throw error;
    } finally {
      await destroyAll([{ adapter: prepared.ref.adapter, sandboxId: prepared.ref.id }]);
    }
  };

  /** One agent session of the review. It returns the files of its output folder as data. */
  const runSession = async <T>(
    context: Awaited<ReturnType<typeof load>>,
    part: string,
    render: (fields: { repository: string; repositoryPath: string; outputDirectory: string; verifyCommands: Array<{ name: string; run: string }> }, prepared: PreparedSandbox) => string,
    read: (file: (name: string, maxBytes: number) => Promise<string | null>, ended: string) => Promise<T>,
  ): Promise<T> => {
    const { review, product } = context;
    const settings = await dependencies.retroSettings.read(review.tenantId);
    const role = resolveRetroRole(settings, product);
    const runnerEnvironment = await loadRunnerEnvironment(dependencies.secrets, review.tenantId, review.productId);
    if (role.runner === "claude" && !hasClaudeCredential(runnerEnvironment)) {
      throw new ReviewEndedError(`The retro settings run the review on Claude Code, and the product holds no Anthropic credential. Add ${CLAUDE_CREDENTIAL_NAMES.join(" or ")} as a runner credential on the product page.`);
    }
    const leftUsd = settings.costCapUsd - (review.costUsd ?? 0);
    if (leftUsd < MIN_SESSION_USD) throw new ReviewEndedError(`The review spent ${formatUsd(review.costUsd ?? 0)} USD of the ${formatUsd(settings.costCapUsd)} USD cost cap of the retro settings.`);
    await reviews.update(review.id, { promptVersion: TEST_REVIEW_PROMPT_VERSION, runner: role.runner, model: role.model, effort: role.effort });
    const claudeHost = role.runner === "claude" ? claudeApiHostOf(runnerEnvironment) : null;
    let started = false;
    const answer = inSandbox(context, part, { agentHosts: claudeHost === null ? [] : [claudeHost] }, async (target, prepared) => {
      const { ref } = target;
      const output = `${ref.workspacePath}/test-review`;
      await dependencies.sandbox.exec(ref, { file: "mkdir", args: ["-p", output], cwd: "/" });
      started = true;
      const deadline = Math.min(Date.now() + SESSION_TIMEOUT_MS, review.deadlineAt?.getTime() ?? Number.POSITIVE_INFINITY);
      const prompt = render({ repository: review.repositoryFullName, repositoryPath: target.path, outputDirectory: output, verifyCommands: prepared.verifyCommands.map(({ name, run }) => ({ name, run })) }, prepared);
      const startSession = async (maxBudgetUsd: number): Promise<AgentRunResult> => {
        const session = await dependencies.runners.get(role.runner).run({
          maxBudgetUsd,
          runId: testReviewSandboxRunId(review.id, part),
          tenantId: review.tenantId,
          role: "retro",
          sandbox: dependencies.sandbox,
          ref,
          workingDirectory: target.path,
          repositoryPath: target.path,
          prompt,
          promptVersion: TEST_REVIEW_PROMPT_VERSION,
          environment: {},
          actionPolicy: buildActionPolicy({ role: "retro" }),
          deadline,
        });
        if (session.usage?.costUsd != null) await reviews.addCost(review.id, session.usage.costUsd);
        if (!(await target.stillHeld())) throw new SandboxTakenError();
        return session;
      };
      // The tracked files as the agent got them, with the registry mappings. Empty when they equal HEAD.
      const before = (await trustedGit(dependencies.sandbox, ref, ["-C", target.path, "-c", "user.name=factoree", "-c", "user.email=factoree@localhost", "stash", "create"])).stdout.trim() || "HEAD";
      let result = await startSession(leftUsd);
      // docs/specs/agent-session-usage-and-hangs.md. A hung session gets one fresh session more, with
      // the time and the budget that are left, and no file of the first one.
      const budgetUsd = leftUsd - (result.usage?.costUsd ?? 0);
      if (result.outcome === "hung" && deadline - Date.now() >= HANG_RETRY_MIN_MS && budgetUsd >= MIN_SESSION_USD) {
        logger.warn("the test review session hung, so Factoree starts it once more", { review_id: review.id });
        await trustedGit(dependencies.sandbox, ref, ["-C", target.path, "checkout", "-f", before, "--", "."]);
        await dependencies.sandbox.exec(ref, { file: "/bin/sh", args: ["-c", 'rm -rf -- "$0" && mkdir -p -- "$0"', output], cwd: "/" });
        result = await startSession(budgetUsd);
      }
      const file = async (name: string, maxBytes: number): Promise<string | null> => {
        const answer = await dependencies.sandbox.exec(ref, { file: "head", args: ["-c", String(maxBytes + 1), "--", `${output}/${name}`], cwd: "/", isolated: true });
        return answer.exitCode === 0 ? answer.stdout : null;
      };
      return read(file, result.completed || result.summary.trim() === "" ? "" : ` The session ended as ${result.outcome}: ${redactor.redactText(result.summary.trim()).slice(0, 500)}`);
    });
    return answer.catch((error: unknown) => {
      throw started && error instanceof SandboxSlotUnavailableError ? new SessionTakenError(error.message) : error;
    });
  };

  const measurementOf = (review: TestReviewRecord): TestReviewMeasurement => {
    if (review.measurement === null) throw new Error(`the test review ${review.id} holds no measurement`);
    return review.measurement;
  };

  /** The commands of the repository at the commit of the review. */
  const configOf = async (context: Awaited<ReturnType<typeof load>>, baseSha: string) => {
    const { review, product, repository } = context;
    const text = await dependencies.repositoryFiles.readFile(repository.fullName, CONFIG, baseSha, repository.githubInstallationId);
    if (text === null) throw new ReviewEndedError(`${repository.fullName} holds no ${CONFIG}. Run its setup first.`);
    let config;
    try {
      config = parseFactoreeConfig(text);
    } catch (error) {
      throw new ReviewEndedError(`${CONFIG} is not valid: ${messageOf(error).slice(0, 500)}`);
    }
    return mappedConfigOf(toProjectRuntimeConfig(config, projectDefaultsOf(product)), (await dependencies.registryMappings?.list(review.tenantId, review.productId)) ?? []);
  };

  /** One run of the whole suite with the patch, and what it shows. It adds the time to the evidence. */
  const measureWithPatch = async (context: Awaited<ReturnType<typeof load>>, proposal: TestReviewProposal): Promise<void> => {
    const measurement = measurementOf(context.review);
    const { evidence } = proposal;
    const number = (evidence.afterMs?.length ?? 0) + 1;
    const changed = (files: string[]): void => void (evidence.changedFiles = files);
    const run = await inSandbox(context, proposal.id, { patch: { text: proposal.patch, kind: proposal.kind, changed } }, async (target, prepared) => {
      if (prepared.warmSnapshotId !== measurement.startedFrom) {
        throw new ProposalDroppedError("The warm snapshot of the repository changed during the review, so the times do not compare. Start a new test review.");
      }
      return runTests(target, measurement.command.run, measurement.command.report);
    });
    const at = `Run ${String(number)} of ${String(MEASURED_RUNS)} with the patch`;
    if (!run.passed) throw new ProposalDroppedError(`${at} failed: ${failedTestsOf(run)}.`);
    if (run.report === null) throw new ProposalDroppedError(`${at} passed, but ${run.reportProblem ?? "Factoree read no test report"}.`);
    const counts = testCountsOf(run.report);
    const before = baselineTestsOf(measurement.counts);
    const difference = differenceOf(before, counts);
    if (difference.added.length > 0) throw new ProposalDroppedError(`${at} ran tests that did not run before: ${some(difference.added)}.`);
    if (proposal.kind === "speed_up") {
      if (difference.missing.length > 0) throw new ProposalDroppedError(`${at} did not run these tests: ${some(difference.missing)}. A speed-up runs the same tests.`);
      if (before.changing.length > 0 && !measurement.counts.some((entry) => totalOf(entry) === totalOf(counts))) {
        throw new ProposalDroppedError(`${at} ran ${String(totalOf(counts))} tests, and ${String(totalOf(measurement.counts[0]!))} ran before. A speed-up runs the same tests.`);
      }
    } else {
      if (difference.missing.length === 0) throw new ProposalDroppedError("The patch removes no test.");
      if (evidence.removedTests !== undefined && evidence.removedTests.join("\n") !== difference.missing.join("\n")) {
        throw new ProposalDroppedError(`${at} removed other tests than the run before it, so the tests do not run the same way each time.`);
      }
      evidence.removedTests = difference.missing;
    }
    evidence.testsAfter = totalOf(counts);
    evidence.afterMs = [...(evidence.afterMs ?? []), run.wallMs];
    await reviews.saveEvidence(proposal.id, evidence);
  };

  /** docs/specs/test-review.md, "Fault check". What the candidate tests cover, and how to run them. */
  const inspectRemoval = async (context: Awaited<ReturnType<typeof load>>, proposal: TestReviewProposal): Promise<void> => {
    const measurement = measurementOf(context.review);
    const { report } = measurement.command;
    const removed = proposal.evidence.removedTests ?? [];
    const candidates = new Set(removed);
    const { commands } = proposal;
    if (commands === null || commands.candidates === null) {
      throw new ProposalDroppedError("The agent named no command that runs only these tests, so Factoree cannot see which code they cover. The tests stay.");
    }
    const named = commands.candidates;
    const inspection = await inSandbox(context, proposal.id, {}, async (target, prepared): Promise<RemovalInspection> => {
      const files = await repositoryFilesOf(target);
      const config = prepared.runtime.coverage ?? null;
      const notCompared = (problem: string): string => `Coverage was not compared: ${problem}.`;
      let all: ProductCoverage | null = null;
      let problem: string | null = config === null ? "the repository names no coverage command" : null;
      if (config !== null) {
        const answer = await runCoverage(target, config);
        if ("problem" in answer) problem = answer.problem;
        else {
          all = productCoverageOf(answer.report, files);
          problem = unmatchedLine(all);
        }
      }

      const alone = await runTestsWithCoverage(target, named.run, { tests: report, coverage: named.coverageReport });
      if (!alone.passed || alone.report === null) {
        throw new ProposalDroppedError(`The command for only these tests ${alone.passed ? `passed, but ${alone.reportProblem ?? "Factoree read no test report"}` : outcomeWords(alone)}, so Factoree cannot see which code they cover. The tests stay.`);
      }
      const ran = Object.keys(testCountsOf(alone.report));
      const others = ran.filter((id) => !candidates.has(id));
      const absent = [...candidates].filter((id) => !ran.includes(id));
      if (others.length > 0 || absent.length > 0) {
        throw new ProposalDroppedError(`The command for only these tests ${others.length > 0 ? `also ran ${some(others)}` : `did not run ${some(absent)}`}, so Factoree cannot see which code they cover. The tests stay.`);
      }
      const own = alone.coverage === null ? null : productCoverageOf(alone.coverage, files);
      // A covered file that has no name could hold the code that only these tests protect.
      if (own !== null && own.ambiguous.length > 0) throw new ProposalDroppedError(`The command for only these tests covers code that Factoree cannot name: ${unmatchedLine(own)!}. The tests stay.`);

      let command = measurement.command.run;
      let narrowed = false;
      if (commands.narrow !== null) {
        const narrow = await runTests(target, commands.narrow, report);
        const listed = narrow.report === null ? {} : testCountsOf(narrow.report);
        if (narrow.passed && [...candidates].every((id) => (listed[id] ?? 0) > 0)) {
          command = commands.narrow;
          narrowed = true;
        }
      }

      if (all !== null && config !== null) {
        await (await CandidateTests.open(target, proposal.patch)).set(false);
        const answer = await runCoverage(target, config);
        if ("problem" in answer) problem = `without the tests, ${answer.problem}`;
        else {
          const without = productCoverageOf(answer.report, files);
          problem ??= unmatchedLine(without);
          const lost = lostLinesOf(all, without);
          if (lost.length > 0) throw new ProposalDroppedError(`Without these tests, ${String(lost.length)} ${lost.length === 1 ? "line" : "lines"} of the product code lose their coverage, such as ${some(lost)}. The tests stay.`);
        }
      }
      // DI-21.565. A file that is a test only by its name goes with the tests when coverage was compared
      // and counts no line of it. Else it can be product code.
      const doubtful = (proposal.evidence.changedFiles ?? []).filter((file) => isProductFile(file) && (problem !== null || all?.files.includes(file) === true));
      if (doubtful.length > 0) {
        throw new ProposalDroppedError(`The patch changes ${some(doubtful)}, which only the name shows to be a test, and ${problem ?? "the coverage report counts its lines"}. So it can be product code. The tests stay.`);
      }
      const shared = { coverageNotCompared: problem === null ? null : notCompared(problem), command, narrowed };
      if (own !== null && alone.coverage !== null && runsNoProductCode({ report: alone.coverage, coverage: own, command: named.run }, all)) {
        return { ...shared, covered: {}, files: [], noProductCode: true };
      }
      const faulty = (covered: RemovalInspection["covered"], names: string[]): RemovalInspection => {
        const refused = tooManyFilesLine(names);
        if (refused !== null) throw new ProposalDroppedError(refused);
        return { ...shared, covered, files: names, noProductCode: false };
      };
      if (own !== null && Object.keys(own.covered).length > 0) return faulty(own.covered, Object.keys(own.covered).sort());
      // DI-21.557. With no coverage of the candidates, the agent names the files, and only a fault that
      // the candidates catch too counts, so a wrong name proves nothing.
      const known = new Set(files);
      const sourceFiles = commands.sourceFiles.filter((file) => known.has(file) && isProductFile(file));
      if (sourceFiles.length === 0) throw new ProposalDroppedError("No coverage report shows which code these tests cover, and the agent named no product file of the repository. The tests stay.");
      return faulty(null, sourceFiles);
    });
    await reviews.saveEvidence(proposal.id, { ...proposal.evidence, inspection });
  };

  const stand = async (review: TestReviewRecord, proposalId: string): Promise<TestProposalStep> => {
    const proposal = await reviews.proposal(proposalId);
    if (proposal === null) throw new Error(`the proposal ${proposalId} does not exist`);
    await reviews.stand(review, proposal.id, testFindingText(proposal, measurementOf(review)));
    return "done";
  };

  const notEnough = (measurement: TestReviewMeasurement, afterMs: readonly number[]): ProposalDroppedError =>
    new ProposalDroppedError(`The median time does not fall by 10%. Before: ${measurement.beforeMs.map(formatSeconds).join(", ")}. After: ${afterMs.map(formatSeconds).join(", ")}.`);

  const pendingProposal = async (reviewId: string, proposalId: string) => {
    const context = await load(reviewId);
    const proposal = await reviews.proposal(proposalId);
    if (proposal === null) throw new Error(`the proposal ${proposalId} does not exist`);
    return { context, proposal, open: context.review.status === "running" && proposal.status === "pending" };
  };

  /** Drops the proposal for a reason a person can read. Any other error goes to the workflow. */
  const dropping = async <T>(proposalId: string, work: () => Promise<T>): Promise<T | "done"> => {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof ProposalDroppedError)) throw error;
      await reviews.drop(proposalId, redactor.redactText(error.message));
      return "done";
    }
  };

  /** A session that a run ended, so the workflow bounds how often it starts again. */
  const taking = async <T>(work: () => Promise<T>): Promise<T | "taken"> => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof SessionTakenError) return "taken";
      throw error;
    }
  };

  /** The reason of a review that cannot go on, or what `work` answers. */
  const ending = async <T>(work: () => Promise<T>): Promise<T | { ended: string }> => {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof ReviewEndedError)) throw error;
      return { ended: redactor.redactText(error.message) };
    }
  };

  return {
    /**
     * docs/specs/test-review.md, "Start". Opens a review for each repository of the products of a retro
     * whose `test` command is slow. The workflow starts one workflow for each.
     */
    async claimTestReviews(input: { tenantId: string; retroId: string; productIds: string[] }): Promise<string[]> {
      const started: string[] = [];
      const at = now();
      const claim = async (productId: string): Promise<void> => {
        const product = await dependencies.products.findById(input.tenantId, productId);
        if (product === null || product.status !== "active" || !product.automaticTestReviews) return;
        const slow = slowRepositoriesOf(await reviews.testCommandTimes(productId, new Date(at.getTime() - TEST_REVIEW_INTERVAL_MS)));
        if (slow.length === 0) return;
        const month = await dependencies.budget?.current(productId);
        if (month !== undefined && month.budgetUsd !== null && budgetSpent(month.budgetUsd, month.spentUsd)) {
          logger.info("the product spent its monthly budget, so the retro starts no test review", { tenant_id: input.tenantId, product_id: productId });
          return;
        }
        const members = new Set((await dependencies.repositories.listByProduct(productId)).filter((row) => row.tenantId === input.tenantId && row.absentSince === null && isMember(row)).map((row) => row.fullName));
        for (const repositoryFullName of slow.filter((name) => members.has(name))) {
          const answer = await reviews.start({ tenantId: input.tenantId, productId, repositoryFullName, trigger: "retro", retroId: input.retroId, startedBy: null, now: at });
          if (answer.kind === "started") started.push(answer.review.id);
        }
      };
      for (const productId of input.productIds) {
        // One product's fault never keeps the claimed reviews of the others from their workflow.
        await claim(productId).catch((error: unknown) => {
          logger.warn("the retro claimed no further test review of a product", { tenant_id: input.tenantId, product_id: productId, error: messageOf(error) });
        });
      }
      return started;
    },

    /** Pins the commit and the sandbox provider, and starts the 4 hours. */
    async prepareTestReview(input: { reviewId: string }): Promise<PreparedTestReview> {
      const answer = await ending(async (): Promise<PreparedTestReview> => {
        const context = await load(input.reviewId);
        const { review, product, repository, url } = context;
        if (review.status !== "running") return { kind: "ended", reason: review.reason ?? "The review ended." };
        const month = await dependencies.budget?.current(review.productId);
        if (month !== undefined && month.budgetUsd !== null && budgetSpent(month.budgetUsd, month.spentUsd)) {
          return { kind: "ended", reason: `The product spent its monthly budget of ${formatUsd(month.budgetUsd)} USD.` };
        }
        const deadlineAt = review.deadlineAt ?? new Date(now().getTime() + TEST_REVIEW_DURATION_MS);
        const baseSha = review.baseSha ?? (await dependencies.repositoryFiles.headSha(repository.fullName, repository.defaultBranch, repository.githubInstallationId));
        const { runtime, verifyCommands } = await configOf(context, baseSha);
        // DI-21.555. One provider for the whole review: a time on another host does not compare.
        const sandboxProviderId =
          review.sandboxProviderId ??
          (dependencies.providerSelector === undefined
            ? null
            : await dependencies.providerSelector.selectForSetup({
                runId: testReviewSandboxRunId(review.id, "prepare"),
                tenantId: review.tenantId,
                allowedProviderIds: product.sandboxProviderIds,
                repositoryUrl: url,
                needsDocker: runtime.docker === true,
                minimum: repository.sandboxMinimum ?? null,
              }));
        const test = verifyCommands.find((command) => command.name === TEST_COMMAND)?.run ?? null;
        const run = runtime.testReport?.run ?? test;
        const command: ReportCommand | null = runtime.testReport == null || run === null ? null : { run, report: runtime.testReport.report, source: "config" };
        await reviews.update(review.id, {
          deadlineAt,
          baseSha,
          sandboxProviderId,
          ...(command === null || review.measurement !== null ? {} : { measurement: { command, beforeMs: [], counts: [], format: null, times: null, startedFrom: null } }),
        });
        return { kind: "run", deadlineAt: deadlineAt.toISOString(), hasReportCommand: command !== null || review.measurement !== null };
      });
      return "ended" in answer ? { kind: "ended", reason: answer.ended } : answer;
    },

    /** docs/specs/test-review.md, "Measurement". The agent names a command that writes a test report. */
    async proposeTestReport(input: { reviewId: string }): Promise<SessionEnd> {
      return taking(() => ending(async () => {
        const context = await load(input.reviewId);
        if (context.review.measurement !== null) return null;
        const command = await runSession(context, "report", renderTestReportPrompt, async (file, ended) => {
          const text = await file("report.json", 16 * 1024);
          if (text === null) throw new ReviewEndedError(`${CONFIG} names no \`verify.testReport\`, and the agent named no command that writes one.${ended}`);
          let raw: unknown;
          try {
            raw = JSON.parse(text);
          } catch {
            throw new ReviewEndedError("The agent named the test report command in a file that is not JSON.");
          }
          const parsed = reportCommandOf(raw);
          if ("problem" in parsed) throw new ReviewEndedError(`The agent named a test report command that Factoree refuses: ${parsed.problem}.`);
          return parsed;
        });
        await reviews.update(context.review.id, { measurement: { command, beforeMs: [], counts: [], format: null, times: null, startedFrom: null } });
        return null;
      }));
    },

    /** One of the 3 runs before any change. */
    async measureTests(input: { reviewId: string }): Promise<"again" | "done" | { ended: string }> {
      return ending(async () => {
        const context = await load(input.reviewId);
        const measurement = measurementOf(context.review);
        if (measurement.beforeMs.length >= MEASURED_RUNS) return "done" as const;
        const number = measurement.beforeMs.length + 1;
        const { run, startedFrom } = await inSandbox(context, "baseline", {}, async (target, prepared) => ({
          run: await runTests(target, measurement.command.run, measurement.command.report),
          startedFrom: prepared.warmSnapshotId,
        }));
        const at = `Run ${String(number)} of ${String(MEASURED_RUNS)} with no change`;
        if (!run.passed) throw new ReviewEndedError(`${at} failed, so Factoree cannot compare a change: ${failedTestsOf(run)}.${run.log === null ? "" : `\n\n${run.log.slice(-1_500)}`}`);
        if (run.report === null) throw new ReviewEndedError(`\`${measurement.command.run}\` passed, but ${run.reportProblem ?? "Factoree read no test report"}.`);
        if (run.report.tests.length === 0) throw new ReviewEndedError(`The test report at ${measurement.command.report} names no test.`);
        // A new warm snapshot during the baseline changes the start, so the times before it do not compare.
        const same = measurement.beforeMs.length === 0 || measurement.startedFrom === startedFrom;
        const next: TestReviewMeasurement = {
          ...measurement,
          beforeMs: [...(same ? measurement.beforeMs : []), run.wallMs],
          counts: [...(same ? measurement.counts : []), testCountsOf(run.report)],
          format: run.report.format,
          times: testTimesOf(run.report, run.wallMs),
          startedFrom,
        };
        await reviews.update(context.review.id, { measurement: next });
        return next.beforeMs.length >= MEASURED_RUNS ? ("done" as const) : ("again" as const);
      });
    },

    /** docs/specs/test-review.md, "Proposals". The agent returns patches with reasons, as data. */
    async proposeTestChanges(input: { reviewId: string }): Promise<SessionEnd> {
      return taking(() => ending(async () => {
        const context = await load(input.reviewId);
        const { review } = context;
        if ((await reviews.proposals(review.id)).length > 0) return null;
        const measurement = measurementOf(review);
        const proposals = await runSession(
          context,
          "proposals",
          (fields, prepared) => renderTestProposalPrompt({ ...fields, measurement, coverage: prepared.runtime.coverage ?? null }),
          async (file, ended) => {
            const text = await file("proposals.json", 1024 * 1024);
            if (text === null) throw new ReviewEndedError(`The agent wrote no proposals.${ended}`);
            let raw: unknown[];
            try {
              raw = proposalsFileSchema.parse(JSON.parse(text)).proposals;
            } catch (error) {
              throw new ReviewEndedError(`The agent wrote a proposals.json that is not valid: ${messageOf(error).slice(0, 300)}`);
            }
            const kept: NewTestProposal[] = [];
            for (const entry of raw.slice(0, MAX_PROPOSALS)) {
              const answer = readProposal(entry);
              if ("problem" in answer) {
                kept.push({ kind: "speed_up", title: redactor.redactText(answer.title), reason: "", patch: "", commands: null, dropReason: `The proposal does not match its schema. ${answer.problem}.` });
                continue;
              }
              const { proposal, patchFile } = answer;
              const patch = await file(patchFile, MAX_PATCH_BYTES);
              const problem =
                patch === null || patch.trim() === ""
                  ? `The agent wrote no patch at ${patchFile}.`
                  : Buffer.byteLength(patch, "utf8") > MAX_PATCH_BYTES
                    ? `The patch is larger than ${String(MAX_PATCH_BYTES / 1024)} KB.`
                    : redactor.redactText(patch) !== patch
                      ? "The patch holds a secret of the product."
                      : null;
              kept.push({
                ...proposal,
                title: redactor.redactText(proposal.title),
                reason: redactor.redactText(proposal.reason),
                patch: problem === null ? patch! : "",
                dropReason: problem,
              });
            }
            return kept;
          },
        );
        await reviews.addProposals(review.id, proposals);
        return null;
      }));
    },

    /** The proposals that Factoree still checks: the speed-ups first, each kind in the order of the agent. */
    async pendingTestProposals(input: { reviewId: string }): Promise<string[]> {
      const pending = (await reviews.proposals(input.reviewId)).filter((proposal) => proposal.status === "pending");
      return [...pending.filter((proposal) => proposal.kind === "speed_up"), ...pending.filter((proposal) => proposal.kind === "removal")].map((proposal) => proposal.id);
    },

    /** One sandbox of the check of one proposal: a measured run, or the inspection of a removal. */
    async checkTestProposal(input: { reviewId: string; proposalId: string }): Promise<TestProposalStep> {
      const { context, proposal, open } = await pendingProposal(input.reviewId, input.proposalId);
      if (!open) return "done";
      return dropping(proposal.id, async (): Promise<TestProposalStep> => {
        const { evidence } = proposal;
        const { review } = context;
        const measurement = measurementOf(review);
        if (evidence.afterMs === undefined) {
          await measureWithPatch(context, proposal);
          return "again";
        }
        if (proposal.kind === "removal" && evidence.inspection === undefined) {
          await inspectRemoval(context, proposal);
          return "again";
        }
        // docs/specs/test-review.md. A test that runs no product code protects nothing.
        if (evidence.inspection?.noProductCode === true) return stand(review, proposal.id);
        if (cannotSaveEnough(measurement.beforeMs, evidence.afterMs)) throw notEnough(measurement, evidence.afterMs);
        if (evidence.afterMs.length < MEASURED_RUNS) {
          await measureWithPatch(context, proposal);
          return "again";
        }
        if (!savesEnough(measurement.beforeMs, evidence.afterMs)) throw notEnough(measurement, evidence.afterMs);
        return proposal.kind === "speed_up" ? stand(review, proposal.id) : "faults";
      });
    },

    /** docs/specs/test-review.md, "Fault check". One sandbox for the whole check, or for what is left of it. */
    async checkTestFaults(input: { reviewId: string; proposalId: string }): Promise<void> {
      const { context, proposal, open } = await pendingProposal(input.reviewId, input.proposalId);
      const inspection = proposal.evidence.inspection;
      if (!open || inspection === undefined || proposal.commands?.candidates == null) return;
      const { review } = context;
      const { candidates } = proposal.commands;
      const measurement = measurementOf(review);
      await dropping(proposal.id, async () => {
        const state = proposal.evidence.faults ?? emptyFaultCheck();
        const before = baselineTestsOf(measurement.counts).fixed;
        const removed = new Map<string, number>();
        for (const id of proposal.evidence.removedTests ?? []) removed.set(id, (removed.get(id) ?? 0) + 1);
        const verdict = await inSandbox(context, proposal.id, {}, (target, prepared) =>
          checkFaults({
            target,
            patch: proposal.patch,
            removedIds: [...removed].filter(([id, count]) => count >= (before[id] ?? 0)).map(([id]) => id),
            covered: inspection.covered,
            files: inspection.files,
            command: inspection.command,
            report: measurement.command.report,
            build: prepared.verifyCommands.find((command) => command.name === BUILD_COMMAND)?.run ?? null,
            candidateCommand: candidates.run,
            state,
            save: (faults) => reviews.saveEvidence(proposal.id, { ...proposal.evidence, faults }),
          }),
        );
        if (!verdict.stands) throw new ProposalDroppedError(verdict.reason);
        await stand(review, proposal.id);
      });
    },

    /** An error that is no result of the tests. The other proposals go on. */
    async failTestProposal(input: { proposalId: string; reason: string }): Promise<void> {
      await reviews.drop(input.proposalId, `Factoree could not finish the check: ${redactor.redactText(input.reason).slice(0, 1_000)}`, "not_checked");
    },

    /** Ends the review and deletes every sandbox that it still holds. */
    async finishTestReview(input: { reviewId: string; status: "succeeded" | "failed"; reason: string | null }): Promise<void> {
      await reviews.finish(input.reviewId, input.status, input.reason === null ? null : redactor.redactText(input.reason).slice(0, 4_000), ({ evidence }) =>
        evidence.faults === undefined ? "The review ended before Factoree checked this proposal." : `The review ended first. ${faultCheckLine(evidence.faults)}. The tests stay.`,
      );
      await destroyAll(await reviews.allSandboxesOf(input.reviewId));
    },
  };
};

export type TestReviewActivities = ReturnType<typeof createTestReviewActivities>;
