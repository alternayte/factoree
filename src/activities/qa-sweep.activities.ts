import { testSecretsOf } from "~/activities/base-run.activities.js";
import { prepareFreshSandbox, runFreshCheck } from "~/activities/fresh-check.js";
import { readCredential } from "~/activities/repository-credential.js";
import { destroySandboxes, MAX_ARCHIVE_BYTES, messageOf, runSourceSession, runWithHangRetry, sessionSetupOf, unfinishedNote, type SessionFile, type SessionSetup } from "~/activities/source-session.js";
import type { GitRepositoryReader } from "~/adapters/github/git-repository-reader.js";
import { holdsQuote } from "~/domain/context/quote.js";
import { removeHiddenText } from "~/domain/context/hidden-text.js";
import { FACTOREE_CONFIG_PATH, parseFactoreeConfig } from "~/domain/products/factoree-config.js";
import type { GitHubTokenProvider } from "~/domain/products/github-token-provider.js";
import { isMember } from "~/domain/products/membership.js";
import type { ModelCatalogService } from "~/domain/products/model-catalog-service.js";
import type { ProductRecord, ProductRegistry } from "~/domain/products/product-registry.js";
import { registerProjectSecrets } from "~/domain/products/redaction-loader.js";
import type { RegistryMappingReader } from "~/domain/products/registry-mappings.js";
import type { RepositoryRecord, RepositoryRegistry } from "~/domain/products/repository-registry.js";
import { buildRepositoryUrl } from "~/domain/products/repository-url.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import { createFindingIssue, type QaIssuePort } from "~/domain/qa-sweep/issue.js";
import { localStorageState } from "~/domain/qa-sweep/local-storage-state.js";
import {
  isAutomaticIssue,
  isDelegable,
  isRechecking,
  QA_SWEEP_LABEL,
  QA_SWEEP_RISK_CAP,
  qaSandboxPrefix,
  qaSandboxRunId,
  REPLAYS,
  SWEEP_DURATION_MS,
  type CitedLine,
  type ExpectationSource,
  type QaAreaRecord,
  type QaFindingRecord,
  type QaSessionRecord,
  type QaSweepRecord,
  type SweepTrigger,
  type SweptRepository,
} from "~/domain/qa-sweep/qa-sweep.js";
import { judgeRecheck, judgeReplays, lookSignature, replayOf, replayPlan, routeOfEntry, type ReplayRun } from "~/domain/qa-sweep/replay.js";
import { docPathsOf, isAreaChanged, MAX_FINDINGS, parseAreas, parseFinding, parseVerdict, withExistingPaths, type ClaimedSource, type ExplorerFinding } from "~/domain/qa-sweep/session-results.js";
import { DEFAULT_RISK_CAPS } from "~/domain/refinement/risk.js";
import type { AgentRunnerRegistry } from "~/domain/runs/agent-runner.js";
import type { BackgroundLeases } from "~/domain/runs/background-sandbox.js";
import type { DrainMode } from "~/domain/runs/drain-mode.js";
import type { IssueStatusPort } from "~/domain/runs/issue-status.js";
import type { MonthlyBudget } from "~/domain/runs/monthly-budget.js";
import { PreviewStartError, startPreview, stopPreview, type PreviewHandle, type ReadinessProbe } from "~/domain/runs/preview.js";
import type { PreviewConfig } from "~/domain/runs/project-runtime-config.js";
import type { SandboxProviderSelector } from "~/domain/runs/provider-selection.js";
import { SandboxFaultError } from "~/domain/runs/sandbox-fault.js";
import type { PreparedSandbox, SandboxManager } from "~/domain/runs/sandbox-manager.js";
import { SandboxSlotUnavailableError } from "~/domain/runs/sandbox-slot-error.js";
import type { Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";
import { hidesFile, sourceFoldersOf, sourceHidingSandbox } from "~/domain/runs/source-hiding-sandbox.js";
import type { BrowserDriver } from "~/domain/validation/browser-driver.js";
import type { HttpValidationFetch } from "~/domain/validation/http-validation.js";
import { signInStepsOf } from "~/domain/validation/user-validator.js";
import { parseValidationPlan, ValidationPlanInvalidError } from "~/domain/validation/validation-plan.js";
import type { FindingEvidence, NewFinding, PrismaQaSweepStore, WorkClaim } from "~/persistence/prisma/qa-sweep.prisma.js";
import { EXPLORER_PROMPT_VERSION, MAPPER_PROMPT_VERSION, REFUTER_PROMPT_VERSION, renderExplorerPrompt, renderMapperPrompt, renderRefuterPrompt } from "~/prompts/qa-sweep.js";
import type { Logger } from "~/telemetry/logger.js";
import type { Redactor } from "~/telemetry/redaction.js";

export interface QaSweepActivityDependencies {
  sweeps: PrismaQaSweepStore;
  leases: BackgroundLeases;
  products: Pick<ProductRegistry, "findById" | "updatePolicy">;
  repositories: Pick<RepositoryRegistry, "findByFullName" | "listByProduct">;
  repositoryReader: Pick<GitRepositoryReader, "withCredential" | "resolveRef" | "commitOf" | "changedPaths" | "paths" | "archive" | "readBlob">;
  repositoryBaseUrl: () => Promise<string>;
  tokens: GitHubTokenProvider;
  secrets: SecretStore;
  registryMappings?: RegistryMappingReader | undefined;
  sandboxManager: Pick<SandboxManager, "prepare">;
  sandbox: Sandbox;
  providerSelector?: SandboxProviderSelector | undefined;
  runners: AgentRunnerRegistry;
  modelCatalog: Pick<ModelCatalogService, "current">;
  browser: BrowserDriver;
  fetchImpl: HttpValidationFetch;
  probe: ReadinessProbe;
  budget?: Pick<MonthlyBudget, "heldLineOf" | "current"> | undefined;
  drainMode?: Pick<DrainMode, "isOn"> | undefined;
  issueStatus: (tenantId: string) => Promise<IssueStatusPort>;
  /** The text of a Linear issue by its identifier, or null when the workspace holds none. */
  issueText: (tenantId: string, identifier: string) => Promise<string | null>;
  linearIssues: (tenantId: string) => Promise<QaIssuePort>;
  uploadFile: (tenantId: string, file: { name: string; contentType: string; bytes: Uint8Array }) => Promise<string>;
  publicUrl: string;
  /** Hides the source from the explorer. A test on a computer with no Linux namespaces replaces it. */
  hideSource?: (sandbox: Sandbox, ref: SandboxRef, prepared: PreparedSandbox, sessionFolder: string) => Promise<Sandbox | null>;
  redactor: Redactor;
  logger: Logger;
  clock?: () => Date;
}

/** `taken`: a run took the sandbox of the session, so the session is gone. */
export type QaSessionEnd = "ended" | "taken";
export type ExplorerEnd = { findingIds: string[] } | "taken";

const SESSION_TIMEOUT_MS = 45 * 60_000;
const REPLAY_TIMEOUT_MS = 10 * 60_000;
const SIGN_IN_TIMEOUT_MS = 60_000;
const MAX_CITED_FILE_BYTES = 4 * 1024 * 1024;
const MAX_KNOWN_FINDINGS = 30;
const MAX_FINDING_BYTES = 60_000;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const DOCS_LIMIT = 200;
const NO_EVIDENCE: FindingEvidence = { image: null, video: null };

/** Copies the README files and the docs folder of the checkout $0 into $1. It prints the number of files. */
const COPY_DOCS = [
  'cd "$0" || exit 1',
  "find . \\( -name node_modules -o -name .git -o -name vendor \\) -prune -o -type f -size -400k " +
    "\\( -iname 'readme*' -o -path './docs/*' -o -path './doc/*' \\) \\( -iname '*.md' -o -iname '*.mdx' -o -iname '*.txt' -o -iname '*.rst' -o -iname '*.adoc' -o -iname 'readme' \\) -print" +
    ` | head -n ${String(DOCS_LIMIT)} | while IFS= read -r file; do mkdir -p "$1/$(dirname "$file")" && cp "$file" "$1/$file" && echo copied; done | wc -l`,
].join("; ");

/** The repository or the product changed so that a finding or a session cannot go on. */
class SubjectGoneError extends Error {}

/** Why an explorer cannot use the app of a repository. The sweep takes no other area of it. */
class AppUnavailableError extends Error {}

export const createQaSweepActivities = (dependencies: QaSweepActivityDependencies) => {
  const { sweeps, redactor, logger, sandbox, repositoryReader } = dependencies;
  const now = dependencies.clock ?? (() => new Date());

  const clean = (text: string, limit = 4_000): string => removeHiddenText("the finding", redactor.redactText(text)).text.slice(0, limit);

  /** Runs one read of a repository with its own read-only credential. */
  const reading = async <T>(repository: RepositoryRecord, work: (url: string) => Promise<T>): Promise<T> => {
    const url = buildRepositoryUrl(await dependencies.repositoryBaseUrl(), repository.fullName);
    return repositoryReader.withCredential(readCredential(url, repository.githubInstallationId, { tokens: dependencies.tokens, redactor }), () => work(url));
  };

  const subjectOf = async (subject: { tenantId: string; productId: string; repositoryFullName: string }): Promise<{ product: ProductRecord; repository: RepositoryRecord }> => {
    const product = await dependencies.products.findById(subject.tenantId, subject.productId);
    const repository = await dependencies.repositories.findByFullName(subject.tenantId, subject.repositoryFullName);
    if (product === null || repository === null || repository.productId !== subject.productId || !isMember(repository)) {
      throw new SubjectGoneError(`${subject.repositoryFullName} is no longer a repository of the product.`);
    }
    await registerProjectSecrets(redactor, dependencies.secrets, subject.tenantId, subject.productId, logger);
    return { product, repository };
  };

  const sweepOf = async (sweepId: string): Promise<QaSweepRecord> => {
    const sweep = await sweeps.sweep(sweepId);
    if (sweep === null) throw new Error(`the QA sweep ${sweepId} does not exist`);
    return sweep;
  };

  const monthLeftOf = async (productId: string): Promise<number> => {
    const month = (await dependencies.budget?.current(productId)) ?? null;
    return month === null || month.budgetUsd === null ? Number.MAX_SAFE_INTEGER : month.budgetUsd - month.spentUsd;
  };

  /** Runs the body of one session, and ends its row with what came of it. A slot that a run needs leaves the row open. */
  const inSession = async <T>(
    sessionId: string,
    work: (context: Awaited<ReturnType<PrismaQaSweepStore["session"]>> & { product: ProductRecord; repository: RepositoryRecord; begin: (setup: SessionSetup, promptVersion: string) => Promise<void> }) => Promise<{ value: T; reason: string | null } | { ended: string } | "taken">,
  ): Promise<{ value: T } | "ended" | "taken"> => {
    let started = false;
    const finish = (status: "finished" | "failed" | "taken", reason: string | null): Promise<void> =>
      sweeps.endSession(sessionId, { status, reason: reason === null ? null : redactor.redactText(reason), started }, now());
    const context = await sweeps.session(sessionId);
    try {
      const begin = async (setup: SessionSetup, promptVersion: string): Promise<void> => {
        await sweeps.sessionStarts(sessionId, { ...setup.role, promptVersion });
        started = true;
      };
      const end = await work({ ...context, ...(await subjectOf(context.session)), begin });
      if (end === "taken") {
        await finish("taken", "A run took the sandbox of the session.");
        return "taken";
      }
      if ("ended" in end) {
        await finish("failed", end.ended);
        return "ended";
      }
      await finish("finished", end.reason);
      return { value: end.value };
    } catch (failure) {
      // The workflow waits for the slot and calls again.
      if (failure instanceof SandboxSlotUnavailableError) throw failure;
      await finish("failed", messageOf(failure));
      if (failure instanceof AppUnavailableError) await sweeps.blockRepository(context.session.sweepId, context.session.repositoryFullName, redactor.redactText(failure.message).slice(0, 1_000));
      if (failure instanceof SubjectGoneError || failure instanceof AppUnavailableError) return "ended";
      throw failure;
    }
  };

  const deadlineOf = (sweep: QaSweepRecord): number => Math.min(Date.now() + SESSION_TIMEOUT_MS, sweep.startedAt.getTime() + SWEEP_DURATION_MS);

  /** True when a file of the area differs between two commits, or when Factoree cannot tell. */
  const changesSince = async (url: string, shas: readonly string[], head: string): Promise<(sourcePaths: readonly string[], since: string) => boolean> => {
    const changed = new Map<string, string[] | null>();
    for (const sha of new Set(shas)) changed.set(sha, sha === head ? [] : await repositoryReader.changedPaths(url, sha, head));
    return (sourcePaths, since) => {
      const files = changed.get(since);
      return files === undefined || files === null || isAreaChanged(sourcePaths, files);
    };
  };

  const headOf = (repository: RepositoryRecord): Promise<string> =>
    reading(repository, async (url) => {
      const head = await repositoryReader.commitOf(url, await repositoryReader.resolveRef(url, `refs/heads/${repository.defaultBranch}`));
      if (head === null) throw new Error(`Factoree could not read the branch ${repository.defaultBranch} of ${repository.fullName}.`);
      return head;
    });

  /** Why a sweep cannot cover a repository, or its commit. It marks the areas whose files changed. */
  const prepareRepository = async (repository: RepositoryRecord, areas: readonly QaAreaRecord[], excluded: readonly string[]): Promise<SweptRepository> => {
    const { fullName: repositoryFullName } = repository;
    if (excluded.includes(repositoryFullName)) return { repositoryFullName, sha: null, reason: "An operator left this repository out." };
    try {
      return await reading(repository, async (url) => {
        const sha = await repositoryReader.commitOf(url, await repositoryReader.resolveRef(url, `refs/heads/${repository.defaultBranch}`));
        if (sha === null) return { repositoryFullName, sha: null, reason: "The head of the default branch did not read." };
        const config = await repositoryReader.readBlob(url, sha, FACTOREE_CONFIG_PATH);
        if (config === null) return { repositoryFullName, sha, reason: `The default branch holds no ${FACTOREE_CONFIG_PATH}.` };
        const { preview } = parseFactoreeConfig(config);
        if (preview === undefined || preview === null || !preview.enabled) return { repositoryFullName, sha, reason: "The repository has no preview, so there is no running app to use." };
        const explored = areas.filter((area) => area.lastExploredSha !== null);
        const isChanged = await changesSince(url, explored.map((area) => area.lastExploredSha!), sha);
        const changed = explored.filter((area) => isChanged(area.sourcePaths, area.lastExploredSha!)).map((area) => area.id);
        await sweeps.setChanged(changed, explored.filter((area) => !changed.includes(area.id)).map((area) => area.id));
        return { repositoryFullName, sha, reason: null };
      });
    } catch (failure) {
      logger.warn("a repository of a QA sweep did not read", { repository: repositoryFullName, error: redactor.redactText(messageOf(failure)), step: "qa_sweep" });
      return { repositoryFullName, sha: null, reason: `Factoree could not read the repository: ${redactor.redactText(messageOf(failure)).slice(0, 500)}` };
    }
  };

  const hideSource =
    dependencies.hideSource ??
    (async (inner: Sandbox, ref: SandboxRef, prepared: PreparedSandbox, sessionFolder: string): Promise<Sandbox | null> => {
      const folders = await sourceFoldersOf(inner, ref, sessionFolder);
      return (await hidesFile(inner, ref, folders, `${prepared.checkout.primary.path}/${FACTOREE_CONFIG_PATH}`)) ? sourceHidingSandbox(inner, folders) : null;
    });

  /** The source of an expectation when Factoree reads the quote in it itself, else what is wrong with it. */
  const readSource = async (claimed: ClaimedSource, context: { product: ProductRecord; repository: RepositoryRecord; sha: string; docsDirectory: string }): Promise<ExpectationSource | { problem: string }> => {
    const { product, repository, sha } = context;
    const quote = clean(claimed.quote, 1_000);
    const noQuote = (name: string): { problem: string } => ({ problem: `cites ${name}, which does not hold the quote "${clean(claimed.quote, 200)}"` });
    if (claimed.kind === "goal") {
      if (product.productGoal === null) return { problem: "cites the product goal, and the product has none" };
      return holdsQuote(product.productGoal, claimed.quote) ? { kind: "goal", name: "product goal", quote } : noQuote("the product goal");
    }
    if (claimed.kind === "doc") {
      let found: string | null = null;
      for (const path of docPathsOf(claimed.path, context.docsDirectory)) {
        const text = await reading(repository, (url) => repositoryReader.readBlob(url, sha, path, MAX_CITED_FILE_BYTES));
        if (text !== null && holdsQuote(text, claimed.quote)) return { kind: "doc", name: path, quote };
        if (text !== null) found ??= path;
      }
      return found === null ? { problem: `cites ${clean(claimed.path, 300)}, which Factoree could not read in the repository` } : noQuote(found);
    }
    const text = await dependencies.issueText(product.tenantId, claimed.identifier);
    if (text === null) return { problem: `cites the issue ${claimed.identifier}, which Factoree could not read` };
    return holdsQuote(text, claimed.quote) ? { kind: "issue", name: claimed.identifier, quote } : noQuote(`the issue ${claimed.identifier}`);
  };

  /** One finding of an explorer as Factoree keeps it, or why it drops it. */
  const takeFinding = async (claimed: ExplorerFinding, image: Uint8Array | null, context: { product: ProductRecord; repository: RepositoryRecord; sha: string; accounts: readonly string[]; docsDirectory: string }): Promise<NewFinding | { dropped: string }> => {
    const text = { kind: claimed.kind, title: clean(claimed.title, 160), description: clean(claimed.description) };
    if (claimed.kind === "look") {
      if (image === null) return { dropped: `"${text.title}" is a look with no screenshot` };
      return { ...text, source: null, entry: null, replays: [], image, known: { result: "shown", signature: lookSignature(claimed.route, claimed.element) } };
    }
    const source = claimed.kind === "expectation" ? await readSource(claimed.source, context) : null;
    if (source !== null && "problem" in source) return { dropped: `"${text.title}" ${source.problem}` };
    // The entry names no assertion, no target and no rule of Factoree.
    const rest = Object.fromEntries(Object.entries(claimed.entry).filter(([field]) => !["assertionId", "target", "failOnFault"].includes(field)));
    const entry = redactor.redact(rest) as NonNullable<QaFindingRecord["entry"]>;
    const finding = { ...text, source, entry, image };
    try {
      const { contract, planText } = replayPlan({ kind: claimed.kind, entry, repositoryFullName: context.repository.fullName }, "qa-finding");
      parseValidationPlan(planText, contract, context.accounts);
    } catch (failure) {
      if (!(failure instanceof ValidationPlanInvalidError)) throw failure;
      const runs: ReplayRun[] = [{ result: "blocked", signatures: [], reason: `Factoree cannot run this reproduction: ${clean(failure.message, 1_000)}` }];
      return { ...finding, replays: runs, known: judgeReplays(entry, runs) };
    }
    return { ...finding, replays: [], known: null };
  };

  /** Reads what the explorer wrote. Each file is untrusted, so each read has a limit. */
  const readFindings = async (ref: SandboxRef, output: string, context: Parameters<typeof takeFinding>[2]): Promise<{ findings: NewFinding[]; dropped: string[] }> => {
    const shell = async (script: string, ...args: string[]): Promise<string> => (await sandbox.exec(ref, { file: "sh", args: ["-c", script, output, ...args], cwd: "/", isolated: true })).stdout;
    const names = (await shell('cd "$0" && ls -1 | grep -E "^finding-[0-9]+[.]json$" | sort -t- -k2 -n')).split("\n").filter((name) => name !== "");
    const findings: NewFinding[] = [];
    const dropped = names.length > MAX_FINDINGS ? [`${String(names.length - MAX_FINDINGS)} findings over the limit of ${String(MAX_FINDINGS)}`] : [];
    for (const name of names.slice(0, MAX_FINDINGS)) {
      const parsed = parseFinding(await shell(`test -f "$0/$1" && test ! -L "$0/$1" && head -c ${String(MAX_FINDING_BYTES)} -- "$0/$1"`, name));
      if ("problem" in parsed) {
        dropped.push(`${name}: ${parsed.problem}`);
        continue;
      }
      let image: Uint8Array | null = null;
      if (parsed.value.kind === "look") {
        const bytes = Buffer.from(await shell(`test -f "$0/$1" && test ! -L "$0/$1" && head -c ${String(MAX_IMAGE_BYTES + 1)} -- "$0/$1" | base64`, parsed.value.screenshot), "base64");
        const isPng = bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
        if (isPng && bytes.length <= MAX_IMAGE_BYTES) image = bytes;
      }
      const taken = await takeFinding(parsed.value, image, context);
      if ("dropped" in taken) dropped.push(taken.dropped);
      else findings.push(taken);
    }
    return { findings, dropped };
  };

  /** An agent claim is never evidence: Factoree reads each cited line itself, at the same commit. */
  const readCitations = async (repository: RepositoryRecord, sha: string, cited: ReadonlyArray<{ file: string; line: number }>): Promise<CitedLine[]> =>
    reading(repository, async (url) => {
      const checked: CitedLine[] = [];
      for (const { file, line } of cited) {
        const text = (await repositoryReader.readBlob(url, sha, file, MAX_CITED_FILE_BYTES))?.split("\n")[line - 1]?.trim();
        if (text !== undefined && text !== "") checked.push({ file, line, text: redactor.redactText(text).slice(0, 300) });
      }
      return checked;
    });

  const createIssue = async (finding: QaFindingRecord, product: ProductRecord, createdBy: string | null): Promise<void> => {
    const area = (await sweeps.areas(finding.tenantId, finding.productId, false)).find((candidate) => candidate.id === finding.areaId);
    await createFindingIssue(
      { findings: sweeps, linear: await dependencies.linearIssues(finding.tenantId), upload: dependencies.uploadFile, publicUrl: dependencies.publicUrl, logger, now: now() },
      { finding, areaName: area?.name ?? null, teamId: product.linearTeamId, createdBy },
    );
  };

  /** One run of the check of a finding at one commit, in its own new sandbox. */
  const repeat = async (
    finding: QaFindingRecord,
    input: { runId: string; sha: string; product: ProductRecord; repository: RepositoryRecord; owner: string; evictions: () => Promise<number> },
  ): Promise<{ run: ReplayRun; evidence: FindingEvidence }> => {
    const { runId, sha, product, repository, owner } = input;
    const { kind, entry } = finding;
    if (kind === "look" || entry === null) throw new Error(`the finding ${finding.id} has no check to repeat`);
    const evictions = await input.evictions();
    const ran = await runFreshCheck(dependencies, {
      runId,
      product,
      repository,
      sha,
      testFile: null,
      environment: await testSecretsOf(dependencies.secrets, product.tenantId, product.id),
      owner,
      taken: async () => (await input.evictions()) !== evictions,
      ...replayPlan(finding, runId),
      timeoutMs: REPLAY_TIMEOUT_MS,
      recordVideo: true,
    });
    const run: ReplayRun = "blocked" in ran ? { result: "blocked", signatures: [], reason: ran.blocked } : replayOf(kind, entry, ran.outcome);
    const shown = "outcome" in ran && run.result === "failed" ? ran.outcome.artifacts : [];
    return {
      run: { ...run, reason: clean(run.reason, 1_000) },
      evidence: {
        image: shown.findLast((artifact) => artifact.kind === "screenshot" && artifact.contentType === "image/png")?.bytes ?? null,
        video: shown.find((artifact) => artifact.kind === "video" && artifact.contentType === "video/webm")?.bytes ?? null,
      },
    };
  };

  const background = { leases: dependencies.leases, sandbox, providerSelector: dependencies.providerSelector, runners: dependencies.runners, modelCatalog: dependencies.modelCatalog, secrets: dependencies.secrets, redactor, logger };

  type Exploration = { value: string[]; reason: string | null } | { ended: string } | "taken";
  interface ExplorationContext {
    session: QaSessionRecord;
    sweep: QaSweepRecord;
    area: QaAreaRecord;
    product: ProductRecord;
    repository: RepositoryRecord;
    setup: SessionSetup;
    environment: Record<string, string>;
    begin: () => Promise<void>;
  }

  /** The part of an explorer session that needs the sandbox. */
  const explore = async (prepared: PreparedSandbox, context: ExplorationContext): Promise<Exploration> => {
    const { ref, preview } = prepared;
    if (preview === null || !preview.enabled) throw new AppUnavailableError("The repository has no preview, so there is no running app to use.");
    let handle;
    try {
      handle = await startPreview({ sandbox, ref, workingDirectory: prepared.checkout.primary.path, preview, environment: context.environment, probe: dependencies.probe, redactor });
    } catch (failure) {
      if (failure instanceof PreviewStartError) throw new AppUnavailableError(`The app did not start: ${failure.message}`);
      throw failure;
    }
    try {
      return await exploreApp(prepared, preview, handle, context);
    } finally {
      await stopPreview(sandbox, ref, handle).catch(() => undefined);
    }
  };

  const exploreApp = async (prepared: PreparedSandbox, preview: PreviewConfig, handle: PreviewHandle, context: ExplorationContext): Promise<Exploration> => {
    const { session, sweep, area, product, repository, setup } = context;
    const { ref } = prepared;
    const accounts = prepared.runtime.accounts ?? [];
    const folder = `${ref.workspacePath}/explorer`;
    const [docs, output, states] = [`${folder}/docs`, `${folder}/output`, `${folder}/accounts`];
    const run = async (what: string, script: string, ...args: string[]): Promise<string> => {
      const answer = await sandbox.exec(ref, { file: "sh", args: ["-c", script, ...args], cwd: "/", isolated: true });
      if (answer.exitCode !== 0) throw new Error(`${what}: ${redactor.redactText(answer.stderr).slice(0, 300)}`);
      return answer.stdout.trim();
    };
    await run("the folders of the explorer were not created", 'mkdir -p "$0" "$1" "$2"', docs, output, states);
    const copied = await run("the docs of the repository were not copied", COPY_DOCS, prepared.checkout.primary.path, docs);
    const local = new URL(handle.readyUrl);
    const baseUrl = `${local.protocol}//localhost:${String(handle.port)}`;
    const signedIn: Array<{ name: string; stateFile: string }> = [];
    for (const account of accounts) {
      const state = await dependencies.browser.signIn({ baseUrl: handle.baseUrl, steps: signInStepsOf(account), timeoutMs: SIGN_IN_TIMEOUT_MS, ...(preview.readySelector === undefined ? {} : { readySelector: preview.readySelector }) });
      // An account that cannot sign in would make each area look broken.
      if (!state.signedIn) throw new AppUnavailableError(`The sign-in of account "${account.name}" failed at step ${String(state.failedStep)}: ${state.reason}`);
      const stateFile = `${states}/${account.name}.json`;
      await sandbox.writeFile(ref, stateFile, localStorageState(state.storageState, handle.baseUrl, baseUrl));
      signedIn.push({ name: account.name, stateFile });
    }
    const view = await hideSource(sandbox, ref, prepared, folder);
    if (view === null) throw new AppUnavailableError("The sandbox provider cannot hide the source code from the explorer, so no explorer starts.");
    // The app runs with its test secrets already. The session gets the runner credential and none of them.
    sandbox.attachEnvironment(ref, setup.environment);
    const known = await sweeps.knownFindings(product.id, repository.fullName, MAX_KNOWN_FINDINGS);
    await context.begin();
    const result = await runWithHangRetry(background, {
      runner: setup.role.runner,
      runId: qaSandboxRunId(sweep.id, session.id),
      tenantId: product.tenantId,
      role: "explorer",
      sandbox: view,
      ref,
      workingDirectory: folder,
      prompt: renderExplorerPrompt({
        area: { name: area.name, purpose: area.purpose, routes: area.routes },
        baseUrl,
        docsDirectory: copied === "0" ? null : docs,
        productGoal: product.productGoal,
        accounts: signedIn,
        known: known.map((finding) => ({ title: finding.title, state: finding.state, dismissReason: finding.dismissReason, route: finding.entry === null ? null : routeOfEntry(finding.entry) })),
        outputDirectory: output,
      }),
      promptVersion: EXPLORER_PROMPT_VERSION,
      deadline: deadlineOf(sweep),
      maxBudgetUsd: session.budgetUsd,
      addCost: (costUsd) => sweeps.addCost(session.id, costUsd),
      // The findings of the hung session stay: each one is a whole file.
      clear: () => Promise.resolve(),
    });
    if (!(await dependencies.leases.holdsSandbox(ref.adapter, ref.id))) return "taken";
    const { findings, dropped } = await readFindings(ref, output, { product, repository, sha: session.sha, accounts: accounts.map((account) => account.name), docsDirectory: docs });
    // A session that never worked explored nothing, so the area waits for the next sweep.
    if (!result.completed && findings.length === 0 && result.outcome !== "cost_cap") return { ended: `The explorer did not finish.${unfinishedNote(redactor, result)}` };
    const ids = await sweeps.saveExploration(session, findings, now());
    for (const [index, finding] of findings.entries()) if (finding.known !== null) await sweeps.settle(ids[index]!, finding.known, now());
    const notes = [unfinishedNote(redactor, result).trim(), dropped.length === 0 ? "" : `Factoree dropped: ${clean(dropped.join("; "), 1_500)}.`].filter((note) => note !== "");
    return { value: ids.filter((_, index) => findings[index]!.known === null), reason: notes.length === 0 ? null : notes.join(" ") };
  };

  return {
    /** Opens the sweep of a product. Null: another sweep runs, or the product takes no work. */
    async claimQaSweep(input: { tenantId: string; productId: string; trigger: SweepTrigger }): Promise<{ sweepId: string } | null> {
      const { tenantId, productId, trigger } = input;
      const product = await dependencies.products.findById(tenantId, productId);
      if (product === null || product.status !== "active") return null;
      const settings = await sweeps.settings(tenantId, productId);
      // No person approved the ticket of a sweep, so a person merges its fix unless an operator raises the cap.
      const caps = product.riskCaps ?? DEFAULT_RISK_CAPS;
      if (!(await sweeps.hasSweeps(tenantId, productId)) && !Object.keys(caps).some((label) => label.trim().toLowerCase() === QA_SWEEP_LABEL)) {
        await dependencies.products.updatePolicy(tenantId, productId, { riskCaps: { ...caps, [QA_SWEEP_LABEL]: QA_SWEEP_RISK_CAP } }, null);
      }
      const held =
        (await dependencies.drainMode?.isOn()) === true
          ? "Factoree waits for its update, so no sweep starts."
          : ((await dependencies.budget?.heldLineOf(productId)) ?? null) !== null
            ? "The product spent its monthly budget, so no sweep starts."
            : null;
      const sweep = await sweeps.claimSweep({ tenantId, productId, trigger, costCapUsd: settings.costCapUsd, held, now: now() });
      return sweep === null || sweep.status !== "running" ? null : { sweepId: sweep.id };
    },

    /** Reads how the open issues of the product ended, in Linear and by a merged pull request. */
    async syncQaIssues(input: { sweepId: string }): Promise<void> {
      const { tenantId, productId } = await sweepOf(input.sweepId);
      await sweeps.markMerged(tenantId, now());
      const open = await sweeps.openIssues(productId);
      if (open.length === 0) return;
      const status = await dependencies.issueStatus(tenantId);
      for (const { findingId, linearIssueId } of open) {
        const state = (await status.read(linearIssueId))?.state.type ?? "canceled";
        if (state === "completed") await sweeps.closeIssue(findingId, "fixed", now());
        if (state === "canceled") await sweeps.closeIssue(findingId, "canceled", now());
      }
    },

    /** Pins the commit of each repository, and answers the findings of earlier sweeps that are not settled. */
    async prepareQaSweep(input: { sweepId: string }): Promise<{ findingIds: string[] }> {
      const { tenantId, productId } = await sweepOf(input.sweepId);
      const settings = await sweeps.settings(tenantId, productId);
      const areas = await sweeps.areas(tenantId, productId, true);
      const members = (await dependencies.repositories.listByProduct(productId)).filter((repository) => repository.tenantId === tenantId && isMember(repository));
      const swept: SweptRepository[] = [];
      for (const repository of members.toSorted((left, right) => left.fullName.localeCompare(right.fullName))) {
        swept.push(await prepareRepository(repository, areas.filter((area) => area.repositoryFullName === repository.fullName), settings.excludedRepositories));
      }
      await sweeps.setRepositories(input.sweepId, swept);
      return { findingIds: await sweeps.unsettled(productId) };
    },

    /** The next mapper or explorer of the sweep. */
    async nextQaWork(input: { sweepId: string }): Promise<WorkClaim> {
      if ((await dependencies.drainMode?.isOn()) === true) return { kind: "none", reason: "Factoree waits for its update, so the sweep started no new session." };
      const { productId } = await sweepOf(input.sweepId);
      return sweeps.claimWork(input.sweepId, await monthLeftOf(productId), now());
    },

    /** Opens the second start of a session whose sandbox a run took. */
    async startQaSessionAgain(input: { sessionId: string; maxStarts: number }): Promise<string | null> {
      const { session } = await sweeps.session(input.sessionId);
      return sweeps.startAgain(input.sessionId, input.maxStarts, await monthLeftOf(session.productId), now());
    },

    /** docs/specs/qa-sweep.md, "Areas". */
    async mapQaAreas(input: { sessionId: string }): Promise<QaSessionEnd> {
      const end = await inSession(input.sessionId, async ({ session, sweep, product, repository, begin }) => {
        const setup = await sessionSetupOf(background, product, "mapper");
        if ("problem" in setup) throw new AppUnavailableError(setup.problem);
        const old = (await sweeps.areas(session.tenantId, session.productId, true)).filter((area) => area.repositoryFullName === session.repositoryFullName);
        const files: Array<{ name: string; holds: string; text: string }> = [
          ...(product.productGoal === null ? [] : [{ name: "product-goal.md", holds: "the goal of the product, written by an operator", text: product.productGoal }]),
          ...(old.length === 0 ? [] : [{ name: "last-list.json", holds: "your list for an earlier commit", text: JSON.stringify({ areas: old.map(({ name, purpose, routes, sourcePaths }) => ({ name, purpose, routes, sourcePaths })) }, null, 2) }]),
        ];
        const archive = await reading(repository, (url) => repositoryReader.archive(url, session.sha, MAX_ARCHIVE_BYTES));
        await begin(setup, MAPPER_PROMPT_VERSION);
        const result = await runSourceSession(background, {
          runId: qaSandboxRunId(sweep.id, session.id),
          role: "mapper",
          tenantId: session.tenantId,
          productId: session.productId,
          product,
          setup,
          archive,
          folder: "context",
          files,
          prompt: ({ sourceDirectory, fileDirectory, resultPath }) =>
            renderMapperPrompt({ repository: repository.fullName, sha: session.sha, sourceDirectory, files: files.map((file) => ({ path: `${fileDirectory}/${file.name}`, holds: file.holds })), resultPath }),
          promptVersion: MAPPER_PROMPT_VERSION,
          maxBudgetUsd: session.budgetUsd,
          deadline: deadlineOf(sweep),
          addCost: (costUsd) => sweeps.addCost(session.id, costUsd),
        });
        if (result === "taken") return "taken";
        if (result.kind === "ended") return { ended: result.reason };
        const parsed = parseAreas(result.text);
        if ("problem" in parsed) return { ended: parsed.problem };
        return reading(repository, async (url) => {
          const areas = withExistingPaths(redactor.redact(parsed.value), await repositoryReader.paths(url, session.sha));
          if (areas.length === 0) return { ended: "The mapper named no area whose source files exist." };
          const known = await sweeps.areas(session.tenantId, session.productId, false);
          const isChanged = await changesSince(url, known.flatMap((area) => (area.repositoryFullName === session.repositoryFullName && area.lastExploredSha !== null ? [area.lastExploredSha] : [])), session.sha);
          await sweeps.saveAreas(session, areas, (area, since) => isChanged(area.sourcePaths, since));
          const missing = parsed.value.length - areas.length;
          return { value: null, reason: missing === 0 ? null : `Factoree dropped ${String(missing)} areas whose source files do not exist.` };
        });
      });
      return end === "taken" ? "taken" : "ended";
    },

    /** docs/specs/qa-sweep.md, "Explore". The findings that Factoree must repeat. */
    async exploreQaArea(input: { sessionId: string }): Promise<ExplorerEnd> {
      const end = await inSession(input.sessionId, async ({ session, sweep, area, product, repository, begin }) => {
        if (area === null) throw new SubjectGoneError("The area of the session is gone.");
        const setup = await sessionSetupOf(background, product, "explorer");
        if ("problem" in setup) throw new AppUnavailableError(setup.problem);
        const environment = await testSecretsOf(dependencies.secrets, product.tenantId, product.id);
        const evictions = await sweeps.evictions(sweep.id);
        const ready = await prepareFreshSandbox(dependencies, {
          runId: qaSandboxRunId(sweep.id, session.id),
          product,
          repository,
          sha: session.sha,
          testFile: null,
          environment,
          agentHosts: [setup.modelHost],
          browserTools: true,
          owner: "the explorer",
          taken: async () => (await sweeps.evictions(sweep.id)) !== evictions,
        });
        if ("blocked" in ready) throw new AppUnavailableError(ready.blocked);
        const { ref } = ready.prepared;
        let started = false;
        try {
          return await explore(ready.prepared, {
            session,
            sweep,
            area,
            product,
            repository,
            setup,
            environment,
            begin: async () => {
              await begin(setup, EXPLORER_PROMPT_VERSION);
              started = true;
            },
          });
        } catch (failure) {
          if (!(await dependencies.leases.holdsSandbox(ref.adapter, ref.id))) {
            if (started) return "taken";
            throw new SandboxSlotUnavailableError("a run took the sandbox slot of the explorer");
          }
          if (failure instanceof SandboxFaultError) throw new AppUnavailableError(`The sandbox stopped: ${failure.message}`);
          throw failure;
        } finally {
          await destroySandboxes(background, [{ adapter: ref.adapter, sandboxId: ref.id }]);
        }
      });
      return end === "taken" ? "taken" : { findingIds: end === "ended" ? [] : end.value };
    },

    /**
     * docs/specs/qa-sweep.md, "Prove". One run of a reproduction in its own new sandbox. Each call stores
     * its run, so a retry goes on from the last one. `refute`: the finding is proven and new.
     */
    async replayQaFinding(input: { sweepId: string; findingId: string }): Promise<"again" | "refute" | "done"> {
      const finding = await sweeps.finding(input.findingId);
      if (finding === null || finding.state !== "open") return "done";
      const { kind, entry } = finding;
      if (finding.result !== null) return finding.result === "proven" && finding.verdict === null ? "refute" : "done";
      if (kind === "look" || entry === null) return "done";
      const settle = async (runs: readonly ReplayRun[]): Promise<"again" | "refute" | "done"> => {
        const judged = judgeReplays(entry, runs);
        if (judged === null) return "again";
        const counted = await sweeps.settle(finding.id, judged, now());
        logger.info("QA finding repeated", { finding_id: finding.id, sweep_id: input.sweepId, result: judged.result, counted, step: "qa_sweep" });
        return judged.result === "proven" && !counted ? "refute" : "done";
      };
      // A worker that stopped between the last run and the result.
      if (finding.replays.length >= REPLAYS) return settle(finding.replays);
      let subject;
      try {
        subject = await subjectOf(finding);
      } catch (failure) {
        if (!(failure instanceof SubjectGoneError)) throw failure;
        return settle([...finding.replays, { result: "blocked", signatures: [], reason: failure.message }]);
      }
      const { product, repository } = subject;
      const runId = qaSandboxRunId(input.sweepId, `${finding.id}-${String(finding.replays.length + 1)}`);
      const { run, evidence } = await repeat(finding, { runId, sha: finding.sha, product, repository, owner: "the QA sweep", evictions: () => sweeps.evictions(input.sweepId) });
      const runs = [...finding.replays, run];
      await sweeps.saveReplays(finding.id, runs, evidence);
      return settle(runs);
    },

    /** Factoree could not repeat a finding, so nothing proves it. */
    async failQaFinding(input: { findingId: string; reason: string }): Promise<void> {
      const finding = await sweeps.finding(input.findingId);
      if (finding === null || finding.result !== null || finding.entry === null) return;
      const runs: ReplayRun[] = [...finding.replays, { result: "blocked", signatures: [], reason: clean(input.reason, 1_000) }];
      await sweeps.saveReplays(finding.id, runs, NO_EVIDENCE);
      await sweeps.settle(finding.id, judgeReplays(finding.entry, runs)!, now());
    },

    async claimQaRefuter(input: { sweepId: string; findingId: string }): Promise<{ sessionId: string } | "wait" | null> {
      if ((await dependencies.drainMode?.isOn()) === true) return null;
      const { productId } = await sweepOf(input.sweepId);
      return sweeps.claimRefuter(input.sweepId, input.findingId, await monthLeftOf(productId), now());
    },

    /** docs/specs/qa-sweep.md, "Prove". The refuter sees the code, the finding and the evidence, and nothing of the explorer. */
    async refuteQaFinding(input: { sessionId: string }): Promise<QaSessionEnd> {
      const end = await inSession(input.sessionId, async ({ session, sweep, finding, product, repository, begin }) => {
        if (finding === null) throw new SubjectGoneError("The finding of the session is gone.");
        const setup = await sessionSetupOf(background, product, "refuter");
        if ("problem" in setup) return { ended: setup.problem };
        const image = await sweeps.image(finding.tenantId, finding.id);
        const files: Array<SessionFile & { holds: string }> = [
          { name: "finding.json", holds: "the finding, with its steps and its source", text: JSON.stringify({ kind: finding.kind, title: finding.title, description: finding.description, source: finding.source, entry: finding.entry }, null, 2) },
          { name: "runs.json", holds: `what Factoree saw in each of its ${String(REPLAYS)} runs`, text: JSON.stringify(finding.replays, null, 2) },
          ...(image === null ? [] : [{ name: "page.png", holds: "the page at the end of the first run", base64: Buffer.from(image.bytes).toString("base64") }]),
        ];
        const archive = await reading(repository, (url) => repositoryReader.archive(url, finding.sha, MAX_ARCHIVE_BYTES));
        await begin(setup, REFUTER_PROMPT_VERSION);
        const result = await runSourceSession(background, {
          runId: qaSandboxRunId(sweep.id, session.id),
          role: "refuter",
          tenantId: session.tenantId,
          productId: session.productId,
          product,
          setup,
          archive,
          folder: "finding",
          files,
          prompt: ({ sourceDirectory, fileDirectory, resultPath }) =>
            renderRefuterPrompt({ repository: repository.fullName, sha: finding.sha, sourceDirectory, files: files.map((file) => ({ path: `${fileDirectory}/${file.name}`, holds: file.holds })), resultPath }),
          promptVersion: REFUTER_PROMPT_VERSION,
          maxBudgetUsd: session.budgetUsd,
          deadline: deadlineOf(sweep),
          addCost: (costUsd) => sweeps.addCost(session.id, costUsd),
        });
        if (result === "taken") return "taken";
        const parsed = result.kind === "ended" ? { problem: result.reason } : parseVerdict(result.text);
        if ("problem" in parsed) {
          await sweeps.saveVerdict(finding.id, { verdict: "unsure", reason: clean(parsed.problem), citations: [] });
          return { ended: parsed.problem };
        }
        const { verdict, reason, citations: cited } = parsed.value;
        const citations = await readCitations(repository, finding.sha, cited);
        const unproven = citations.length === 0 && verdict !== "unsure";
        await sweeps.saveVerdict(finding.id, {
          verdict: unproven ? "unsure" : verdict,
          reason: clean(unproven ? `The refuter answered "${verdict}", and none of its cited lines exists at this commit. ${reason}` : reason),
          citations,
        });
        return { value: null, reason: null };
      });
      return end === "taken" ? "taken" : "ended";
    },

    /**
     * The issue of a proven fault that the refuter confirmed, or of a finding that a person chose with
     * `by`. `waiting`: the day has its cap. docs/specs/qa-finding-recheck.md: `recheck`: the default branch
     * moved since the proof, so the check runs there first. `checked`: it did, and it still fails.
     */
    async createQaIssue(input: { findingId: string; owner?: string; by?: string; checked?: boolean }): Promise<"created" | "waiting" | "recheck" | "none"> {
      const { findingId, by, checked, owner = "qa-issues" } = input;
      const finding = await sweeps.finding(findingId);
      if (finding === null || finding.state !== "open") return "none";
      const rechecking = isRechecking(finding, now());
      if (by === undefined ? !isAutomaticIssue(finding) || (rechecking && finding.recheckOwner !== owner) : finding.recheckOwner !== owner) return "none";
      const product = await dependencies.products.findById(finding.tenantId, finding.productId);
      if (product === null) return "none";
      if (by === undefined) {
        const { dailyIssueCap } = await sweeps.settings(finding.tenantId, finding.productId);
        if (!(await sweeps.takeIssueSlot(finding.id, dailyIssueCap, now()))) return "waiting";
      }
      try {
        if (checked !== true && isDelegable(finding)) {
          // The answer of the last call was lost.
          if (rechecking && finding.recheckSha !== null) return "recheck";
          const { repository } = await subjectOf(finding);
          const head = await headOf(repository);
          if (head !== finding.sha) return (await sweeps.beginRecheck(finding.id, { owner, sha: head }, now())) ? "recheck" : "none";
        }
        await createIssue(finding, product, by ?? null);
      } catch (failure) {
        await sweeps.giveIssueSlotBack(finding.id, clean(messageOf(failure), 1_000));
        if (failure instanceof SubjectGoneError) return "none";
        throw failure;
      }
      return "created";
    },

    /**
     * docs/specs/qa-finding-recheck.md. One run of the check at the head of the default branch, in its own
     * new sandbox. Each call stores its run, so a retry goes on from the last one. `issue`: the head
     * still shows the finding.
     */
    async recheckQaFinding(input: { findingId: string; owner: string }): Promise<"again" | "issue" | "ended"> {
      const { findingId, owner } = input;
      const finding = await sweeps.finding(findingId);
      if (finding === null || finding.state !== "open" || finding.recheckStartedAt === null || finding.recheckOwner !== owner) return "ended";
      const { kind, entry, recheckSha: sha } = finding;
      if (kind === "look" || entry === null || sha === null) throw new Error(`the finding ${findingId} has no check to repeat`);
      let subject;
      try {
        subject = await subjectOf(finding);
      } catch (failure) {
        if (!(failure instanceof SubjectGoneError)) throw failure;
        await sweeps.endRecheck(findingId, owner, failure.message);
        return "ended";
      }
      const { product, repository } = subject;
      const place = `${repository.defaultBranch} at ${sha.slice(0, 7)}`;
      const settle = async (runs: readonly ReplayRun[], evidence: FindingEvidence): Promise<"again" | "issue" | "ended"> => {
        const judged = judgeRecheck(entry, finding.signature, runs);
        if (judged === null) return "again";
        logger.info("QA finding checked again", { finding_id: findingId, sha, result: judged.kind, step: "qa_sweep" });
        const checked = { ...finding, recheckReplays: [...runs] };
        if (judged.kind === "still") {
          await sweeps.moveProof(checked, evidence);
          return "issue";
        }
        if (judged.kind === "fixed") await sweeps.endRecheckFixed(findingId, owner, `The check passed in ${String(REPLAYS)} of ${String(REPLAYS)} new sandboxes on ${place}, so the defect is gone. Factoree created no issue.`, now());
        else if (judged.kind === "blocked") await sweeps.endRecheck(findingId, owner, `Factoree could not repeat the check on ${place}. ${judged.reason}`);
        else await sweeps.endRecheckChanged(checked, owner, `Factoree repeated the check on ${place}, and its result changed.`, judged.settled);
        return "ended";
      };
      const done = finding.recheckReplays;
      // A worker that stopped between the last run and the result.
      if (done.length >= REPLAYS || done.some((run) => run.result === "blocked")) return settle(done, NO_EVIDENCE);
      const runId = qaSandboxRunId(findingId, `recheck-${String(done.length + 1)}`);
      const { run, evidence } = await repeat(finding, { runId, sha, product, repository, owner: "the re-check", evictions: () => sweeps.recheckEvictions(findingId) });
      const runs = [...done, run];
      await sweeps.saveRecheckRuns(findingId, runs);
      return settle(runs, evidence);
    },

    /** A re-check that could not go on. A finding keeps its earlier proof. */
    async endQaRecheck(input: { findingId: string; owner: string; reason: string | null }): Promise<void> {
      await destroySandboxes(background, await dependencies.leases.sandboxesOf(qaSandboxPrefix(input.findingId)));
      await sweeps.endRecheck(input.findingId, input.owner, input.reason === null ? null : clean(input.reason, 1_000));
    },

    /** The findings of the product that wait for an issue. */
    async waitingQaIssues(input: { productId: string }): Promise<string[]> {
      return sweeps.automatic(input.productId);
    },

    /** The worker of a session stopped, so nothing ended its row. */
    async failQaSession(input: { sessionId: string; reason: string }): Promise<void> {
      await sweeps.endSession(input.sessionId, { status: "failed", reason: clean(input.reason, 2_000), started: true }, now());
    },

    async finishQaSweep(input: { sweepId: string; status: "finished" | "failed"; reason: string | null }): Promise<void> {
      await destroySandboxes(background, await dependencies.leases.sandboxesOf(qaSandboxPrefix(input.sweepId)));
      await sweeps.endSweep(input.sweepId, input.status, input.reason === null ? null : clean(input.reason, 2_000), now());
    },
  };
};
export type QaSweepActivities = ReturnType<typeof createQaSweepActivities>;
