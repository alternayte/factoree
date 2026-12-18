import { buildInfo as defaultBuildInfo, type BuildInfo } from "~/config/build-info.js";
import { sealSandbox } from "~/domain/runs/system-packages.js";
import { buildActionPolicy } from "~/domain/policy/action-policy.js";
import { claudeApiHostOf, hasClaudeCredential, CLAUDE_CREDENTIAL_NAMES } from "~/domain/products/agent-settings.js";
import { assertRunnerCredential } from "~/domain/products/runner-credentials.js";
import { FIRST_RETRO_WINDOW_MS, MAX_RETRO_RUNS, runsPerVersionOf } from "~/domain/retro/retro-export.js";
import type { TranscriptStore } from "~/domain/retro/transcript.js";
import type { AgentRunnerRegistry, AgentRunResult } from "~/domain/runs/agent-runner.js";
import type { SandboxProviderSelector } from "~/domain/runs/provider-selection.js";
import type { Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";
import { failureClassOf } from "~/domain/self-retro/failure-classes.js";
import { checkPrediction, firstReleaseHolding, groupedMetricsOf, notSeenSinceOf, ranOnOrAfter, type MetricRun } from "~/domain/self-retro/metrics.js";
import { outwardScrub, sharedWordIndex } from "~/domain/self-retro/outward-scrub.js";
import { checkSelfFinding, MAX_SELF_FINDINGS, selfFindingsFileSchema, type SelfRetroInput } from "~/domain/self-retro/self-finding.js";
import { metricRunOf, scrubSourcesOf, type SelfRunExport } from "~/domain/self-retro/self-export.js";
import { effectiveSelfRetroCredential, SELF_RETRO_DEFAULT_RUNNER, selfRetroSessionRunId, type SelfRetroCredentialEnv } from "~/domain/self-retro/self-retro-settings.js";
import { parseBuildCommits, readSourceArchive, type SourceArchive } from "~/domain/self-retro/source-archive.js";
import type { PrismaSelfRetroSettingsStore, PrismaSelfRetroStore, SelfRetroEvent, StoredSelfFinding } from "~/persistence/prisma/self-retro.prisma.js";
import { SELF_RETRO_PROMPT_VERSION, renderSelfRetroPrompt } from "~/prompts/self-retro.js";
import type { Logger } from "~/telemetry/logger.js";
import type { Redactor } from "~/telemetry/redaction.js";

export interface SelfRetroActivityDependencies {
  settings: Pick<PrismaSelfRetroSettingsStore, "read" | "sharingTenants">;
  selfRetros: PrismaSelfRetroStore;
  transcripts: Pick<TranscriptStore, "forRun">;
  sandbox: Sandbox;
  providerSelector?: SandboxProviderSelector | undefined;
  runners: AgentRunnerRegistry;
  redactor: Redactor;
  logger: Logger;
  credentialEnv: SelfRetroCredentialEnv;
  /** Reads a file of the image: the source archive and the commit list. */
  readFile: (path: string) => Promise<Buffer>;
  buildInfo?: BuildInfo;
  clock?: () => Date;
}

/** What the session spent, and the reason it failed, or null. A failed session fails the self retro. */
export interface SelfRetroSessionOutcome {
  costUsd: number;
  failure: string | null;
}

export type PreparedSelfRetro = { kind: "run"; selfRetroId: string } | { kind: "skipped"; reason: string };

/** The longest the self retro session may run. */
const SESSION_TIMEOUT_MS = 30 * 60_000;
const HANG_RETRY_MIN_MS = 5 * 60_000;
const MAX_TRANSCRIPT_BYTES = 512 * 1024;
/** The base64 bytes of the source archive per file the worker writes into the sandbox. */
const ARCHIVE_CHUNK = 512 * 1024;
/** The runs one prediction check reads, and how far back. */
const PREDICTION_RUNS = 1_000;
const PREDICTION_LOOKBACK_MS = 180 * 24 * 60 * 60_000;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const slug = (value: string): string => value.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 80);

export const createSelfRetroActivities = (dependencies: SelfRetroActivityDependencies) => {
  const now = dependencies.clock ?? (() => new Date());
  const build = dependencies.buildInfo ?? defaultBuildInfo;
  const event = (kind: SelfRetroEvent["kind"], message: string): Omit<SelfRetroEvent, "at"> => ({ kind, message: dependencies.redactor.redactText(message).slice(0, 1_000) });

  let archive: { path: string; bytes: Buffer; source: SourceArchive } | null = null;
  const sourceArchive = async (): Promise<{ bytes: Buffer; source: SourceArchive } | null> => {
    const path = build.sourceArchivePath;
    if (path === null) return null;
    if (archive?.path !== path) {
      const bytes = await dependencies.readFile(path);
      archive = { path, bytes, source: readSourceArchive(bytes) };
    }
    return archive;
  };

  /** The first-parent commits of the running build, newest first (DI-21.445). */
  const buildCommits = async (): Promise<string[]> => {
    if (build.buildCommitsPath === null) return [];
    try {
      return parseBuildCommits((await dependencies.readFile(build.buildCommitsPath)).toString("utf8"));
    } catch {
      return [];
    }
  };

  const recordFailure = async (selfRetroId: string, reason: string, fields: Partial<Parameters<PrismaSelfRetroStore["recordSession"]>[1]> = {}) => {
    await dependencies.selfRetros.recordSession(selfRetroId, {
      runCount: 0,
      runner: null,
      model: null,
      effort: null,
      outcome: null,
      costUsd: null,
      durationMs: null,
      metrics: null,
      ...fields,
    });
    await dependencies.selfRetros.addEvents(selfRetroId, [event("session_failed", reason)]);
    return dependencies.redactor.redactText(reason);
  };

  const runSession = async (selfRetroId: string): Promise<SelfRetroSessionOutcome> => {
    const retro = await dependencies.selfRetros.get(selfRetroId);
    if (retro === null) throw new Error(`the self retro ${selfRetroId} does not exist`);
    const settings = await dependencies.settings.read();
    const started = Date.now();
    if (retro.tenantIds.length === 0) {
      await dependencies.selfRetros.addEvents(selfRetroId, [event("session_skipped", "No tenant shares its runs, so the self retro read nothing.")]);
      return { costUsd: 0, failure: null };
    }
    const credential = effectiveSelfRetroCredential(settings, dependencies.credentialEnv);
    const runnerName = settings.runner ?? SELF_RETRO_DEFAULT_RUNNER;
    if (credential === null) {
      return { costUsd: 0, failure: await recordFailure(selfRetroId, `The self retro holds no runner credential. Add one in Settings > Install > Self retro, or set FACTOREE_SELF_RETRO_CREDENTIAL.`) };
    }
    dependencies.redactor.addSecret(credential.value);
    assertRunnerCredential(credential.name, credential.value);
    const environment = { [credential.name]: credential.value };
    if (runnerName === "claude" && !hasClaudeCredential(environment)) {
      return { costUsd: 0, failure: await recordFailure(selfRetroId, `The self retro runs on Claude Code, and its credential is not ${CLAUDE_CREDENTIAL_NAMES.join(" or ")}.`) };
    }
    const modelHost = runnerName === "claude" ? claudeApiHostOf(environment) : settings.modelHost;
    if (modelHost === null) {
      return { costUsd: 0, failure: await recordFailure(selfRetroId, "The self retro names no model host for its opencode session.") };
    }
    const source = await sourceArchive().catch((error: unknown) => {
      dependencies.logger.warn("the source archive did not read", { self_retro_id: selfRetroId, error: messageOf(error) });
      return null;
    });
    if (source === null) {
      return { costUsd: 0, failure: await recordFailure(selfRetroId, "This build ships no source archive, so the self retro cannot check a cited line. An image from deploy/docker/Dockerfile ships one.") };
    }

    // The shared runs and their transcripts.
    const windowStart = retro.windowStart ?? new Date(retro.windowEnd.getTime() - FIRST_RETRO_WINDOW_MS);
    const runs = await dependencies.selfRetros.exportRuns(retro.tenantIds, windowStart, retro.windowEnd, MAX_RETRO_RUNS);
    const transcriptFiles = new Map<string, string>();
    const transcriptsOf = new Map<string, string[]>();
    const exported: SelfRunExport[] = [];
    for (const run of runs) {
      const kept = await dependencies.transcripts.forRun(run.tenantId, run.id).catch(() => []);
      const paths = kept.map((transcript) => {
        const path = `transcripts/${run.id}-${slug(transcript.role)}-${transcript.attempt}.txt`;
        transcriptFiles.set(path, transcript.text.slice(0, MAX_TRANSCRIPT_BYTES));
        return path;
      });
      transcriptsOf.set(run.id, kept.map((transcript) => transcript.text));
      // The session reads no tenant id: the runs of every sharing tenant read alike.
      const rest: Omit<typeof run, "tenantId"> & { tenantId?: string } = { ...run };
      delete rest.tenantId;
      exported.push({
        ...rest,
        followUpReply: rest.followUpReply === null ? null : dependencies.redactor.redactText(rest.followUpReply),
        humanDecisions: rest.humanDecisions.map((decision) => ({ ...decision, text: dependencies.redactor.redactText(decision.text) })),
        transcripts: paths,
      });
    }
    const metricRuns = exported.map(metricRunOf);
    const metrics = groupedMetricsOf(metricRuns);
    // DI-21.446. "Not seen since" comes from the runs of the window, not from what the model repeats.
    for (const finding of await dependencies.selfRetros.notSeenCandidates()) {
      const seen = notSeenSinceOf(finding.failureClass, finding.factoreeVersion, metricRuns);
      if (seen === "seen" && finding.notSeenSince !== null) await dependencies.selfRetros.setNotSeenSince(finding.id, null);
      if (typeof seen === "object" && finding.notSeenSince === null) await dependencies.selfRetros.setNotSeenSince(finding.id, seen.since);
    }
    if (exported.length === 0) {
      await dependencies.selfRetros.recordSession(selfRetroId, { runCount: 0, runner: runnerName, model: settings.model, effort: settings.effort, outcome: null, costUsd: null, durationMs: Date.now() - started, metrics });
      await dependencies.selfRetros.addEvents(selfRetroId, [event("session_skipped", "No shared run ended in the window, so no session ran.")]);
      return { costUsd: 0, failure: null };
    }
    const dismissals = await dependencies.selfRetros.dismissals(retro.tenantIds);

    const sessionRunId = selfRetroSessionRunId(selfRetroId);
    let sandbox = dependencies.sandbox;
    if (dependencies.providerSelector !== undefined && dependencies.sandbox.forProvider !== undefined) {
      // DI-21.431. The session may use every sandbox provider of the install.
      const providerId = await dependencies.providerSelector.selectForSetup({
        runId: sessionRunId,
        tenantId: retro.tenantIds[0]!,
        allowedProviderIds: [],
        repositoryUrl: null,
        needsDocker: false,
        minimum: null,
      });
      sandbox = await dependencies.sandbox.forProvider(providerId);
    }
    const ref: SandboxRef = await sandbox.create({ runId: sessionRunId, tenantId: retro.tenantIds[0]!, productId: "self-retro" });
    try {
      // docs/specs/system-packages.md, B-2. The agent gets no root package install.
      await sealSandbox(sandbox, ref);
      dependencies.sandbox.attachEnvironment(ref, environment);
      // DI-21.431. The egress is the model host only.
      await dependencies.sandbox.applyNetworkPolicy(ref, { allowedDomains: [modelHost] });
      const root = `${ref.workspacePath}/self-retro`;
      const sourceDirectory = `${root}/source`;
      await dependencies.sandbox.exec(ref, { file: "mkdir", args: ["-p", `${root}/runs`, `${root}/transcripts`, sourceDirectory, `${root}/archive`], cwd: "/" });
      for (const run of exported) await dependencies.sandbox.writeFile(ref, `${root}/runs/${run.id}.json`, JSON.stringify(run, null, 2));
      for (const [path, text] of transcriptFiles) await dependencies.sandbox.writeFile(ref, `${root}/${path}`, text);
      const dismissalsPath = `${root}/dismissals.json`;
      await dependencies.sandbox.writeFile(ref, dismissalsPath, JSON.stringify(dismissals, null, 2));
      // The source archive goes in as base64 parts, then the sandbox unpacks it read only.
      const encoded = source.bytes.toString("base64");
      for (let at = 0, part = 0; at < encoded.length; at += ARCHIVE_CHUNK, part += 1) {
        await dependencies.sandbox.writeFile(ref, `${root}/archive/part-${String(part).padStart(4, "0")}`, encoded.slice(at, at + ARCHIVE_CHUNK));
      }
      const unpacked = await dependencies.sandbox.exec(ref, {
        file: "sh",
        args: ["-c", `cat "${root}"/archive/part-* | base64 -d | tar -xz -C "${sourceDirectory}" && rm -rf "${root}/archive" && chmod -R a-w "${sourceDirectory}"`],
        cwd: "/",
      });
      if (unpacked.exitCode !== 0) throw new Error(`the source archive did not unpack in the sandbox: ${unpacked.stderr.slice(0, 300)}`);

      const findingsPath = `${root}/findings.json`;
      const prompt = renderSelfRetroPrompt({
        factoreeVersion: build.version,
        factoreeCommit: build.commit,
        modifiedBuild: build.modifiedBuild,
        windowStart: windowStart.toISOString(),
        windowEnd: retro.windowEnd.toISOString(),
        runsDirectory: `${root}/runs`,
        runCount: exported.length,
        runsPerVersion: runsPerVersionOf(exported.map((run) => run.factoreeVersion)),
        metrics: metrics.overall,
        sourceDirectory,
        dismissalsPath,
        findingsPath,
      });
      const runner = dependencies.runners.get(runnerName);
      // DI-21.449. The cost cap is the session budget: Claude Code stops at it, and a hang retry
      // gets only what the first session left.
      const startSession = (timeoutMs: number, budgetUsd: number) =>
        runner.run({
          maxBudgetUsd: budgetUsd,
          runId: sessionRunId,
          tenantId: retro.tenantIds[0]!,
          role: "retro",
          sandbox: dependencies.sandbox,
          ref,
          workingDirectory: root,
          prompt,
          promptVersion: SELF_RETRO_PROMPT_VERSION,
          environment: {},
          actionPolicy: buildActionPolicy({ role: "retro" }),
          deadline: Date.now() + timeoutMs,
        });
      const results: AgentRunResult[] = [await startSession(SESSION_TIMEOUT_MS, settings.costCapUsd)];
      const left = SESSION_TIMEOUT_MS - (Date.now() - started);
      const budgetLeft = settings.costCapUsd - (results[0]?.usage?.costUsd ?? 0);
      if (results[0]?.outcome === "hung") {
        if (budgetLeft <= 0) {
          await dependencies.selfRetros.addEvents(selfRetroId, [event("session_skipped", `The session hung after it spent the cost cap of ${settings.costCapUsd.toFixed(2)} USD, so Factoree started it no second time.`)]);
        } else if (left >= HANG_RETRY_MIN_MS) {
          results.push(await startSession(left, budgetLeft));
        }
      }
      const result = results.at(-1)!;
      const costs = results.map((entry) => entry.usage?.costUsd).filter((cost): cost is number => cost !== null && cost !== undefined);
      const costUsd = costs.length === 0 ? null : costs.reduce((sum, cost) => sum + cost, 0);
      const sessionFields = { runCount: exported.length, runner: runnerName, model: result.model ?? settings.model, effort: settings.effort, outcome: result.outcome, costUsd, durationMs: Date.now() - started, metrics };

      const read = await dependencies.sandbox.exec(ref, { file: "cat", args: [findingsPath], cwd: "/" });
      if (read.exitCode !== 0) {
        return { costUsd: costUsd ?? 0, failure: await recordFailure(selfRetroId, `The self retro agent wrote no findings.json.${result.completed ? "" : ` The session ${result.outcome}.`}`, sessionFields) };
      }
      let raw: unknown[];
      try {
        raw = selfFindingsFileSchema.parse(JSON.parse(read.stdout)).findings;
      } catch (error) {
        return { costUsd: costUsd ?? 0, failure: await recordFailure(selfRetroId, `The self retro agent wrote a findings.json that is not valid: ${messageOf(error).slice(0, 300)}`, sessionFields) };
      }

      // An agent claim is never evidence: each run and each line must exist.
      const input: SelfRetroInput = {
        runs: new Map(exported.map((run) => [run.id, { workItem: run.workItem, repairs: run.repairCount, humanTouches: run.humanTouches.length }])),
        lineAt: (path, line) => source.source.lineAt(path, line),
      };
      const known = await dependencies.selfRetros.knownNames(build.upstreamRepository);
      const tickets = await dependencies.selfRetros.ticketTexts(exported.map((run) => run.id));
      const open = await dependencies.selfRetros.openByFingerprint();
      const kept: StoredSelfFinding[] = [];
      const dropped: Array<Omit<SelfRetroEvent, "at">> = [];
      const seen = new Set<string>();
      for (const entry of raw.slice(0, MAX_SELF_FINDINGS)) {
        const checked = checkSelfFinding(entry, input);
        if ("dropped" in checked) {
          dropped.push(event("finding_dropped", `Factoree dropped the finding "${checked.dropped.title}": ${checked.dropped.reason}.`));
          continue;
        }
        const finding = checked.kept;
        if (seen.has(finding.fingerprint)) continue;
        seen.add(finding.fingerprint);
        // docs/specs/self-retro.md. The prose leaves the tenants only scrubbed.
        const cited = exported.filter((run) => finding.runIds.includes(run.id));
        const sources = cited.flatMap((run) => scrubSourcesOf(run, { ticket: tickets.get(run.id) ?? [], transcripts: transcriptsOf.get(run.id) ?? [] }));
        const scrubInput = {
          identifiers: [...known.identifiers, ...exported.map((run) => run.id)],
          names: known.names,
          sources,
          redact: (text: string) => dependencies.redactor.redactText(text),
        };
        const index = sharedWordIndex(sources);
        const redacted = {
          title: dependencies.redactor.redactText(finding.title),
          cause: dependencies.redactor.redactText(finding.cause),
          change: dependencies.redactor.redactText(finding.change),
        };
        kept.push({
          ...finding,
          ...redacted,
          outwardTitle: outwardScrub(finding.title, scrubInput, index),
          outwardCause: outwardScrub(finding.cause, scrubInput, index),
          outwardChange: outwardScrub(finding.change, scrubInput, index),
          duplicateOfId: open.get(finding.fingerprint) ?? null,
          revertOfId: null,
        });
      }
      if (raw.length > MAX_SELF_FINDINGS) dropped.push(event("finding_dropped", `Factoree kept the first ${MAX_SELF_FINDINGS} of ${raw.length} findings.`));
      await dependencies.selfRetros.storeFindings({ selfRetroId, factoreeVersion: build.version, factoreeCommit: build.commit, modifiedBuild: build.modifiedBuild, findings: kept });
      await dependencies.selfRetros.addEvents(selfRetroId, dropped);
      await dependencies.selfRetros.recordSession(selfRetroId, sessionFields);
      return { costUsd: costUsd ?? 0, failure: null };
    } finally {
      await dependencies.sandbox.destroy(ref).catch(() => undefined);
    }
  };

  /**
   * docs/specs/self-retro.md. The prediction check after a release. The first release this install
   * runs that holds the merged self pull request starts the clock. After 20 runs in scope or 14
   * days, the prediction is held, not held or too few runs. A `not held` prediction becomes a finding
   * that proposes the revert.
   */
  const checkPredictions = async (selfRetroId: string): Promise<void> => {
    const retro = await dependencies.selfRetros.get(selfRetroId);
    if (retro === null) return;
    const candidates = await dependencies.selfRetros.predictionsToCheck();
    if (candidates.length === 0) return;
    const commits = await buildCommits();
    const at = now();
    let runs: MetricRun[] | null = null;
    const events: Array<Omit<SelfRetroEvent, "at">> = [];
    for (const finding of candidates) {
      let release = finding.predictionRelease;
      let releaseAt = finding.predictionReleaseAt;
      runs ??= await dependencies.selfRetros.metricRuns(retro.tenantIds, new Date(at.getTime() - PREDICTION_LOOKBACK_MS), PREDICTION_RUNS);
      if (release === null) {
        const merged = await dependencies.selfRetros.mergedSelfPullRequest(finding.linearIssueId!);
        if (merged === null) continue;
        // DI-21.445. The oldest release whose runs' build commit holds the merge commit.
        const first = firstReleaseHolding(commits, merged.mergeCommitSha, runs);
        if (first === null) continue;
        release = first.release;
        releaseAt = first.at;
        await dependencies.selfRetros.setPredictionRelease(finding.id, release, releaseAt);
      }
      const on = release;
      const after = runs.filter((run) => ranOnOrAfter(run.factoreeVersion, on));
      const before = runs.filter((run) => run.factoreeVersion !== null && !ranOnOrAfter(run.factoreeVersion, on));
      const check = checkPrediction({ prediction: finding.prediction, failureClass: finding.failureClass, release, releaseAt: releaseAt ?? at, now: at, before, after });
      if (check === null) continue;
      events.push(event("prediction_checked", `The prediction of "${finding.title}" is ${check.state.replace(/_/g, " ")} on ${release}: ${check.metric} ${check.before ?? "none"} before, ${check.after ?? "none"} after, over ${check.beforeRuns} and ${check.afterRuns} runs.`));
      if (check.state !== "not_held") {
        await dependencies.selfRetros.setPredictionResult(finding.id, check.state, { ...check }, at);
        continue;
      }
      const evidence = after.slice(0, 50).map((run) => run.id);
      const failureClass = failureClassOf(finding.failureClass);
      const revert: StoredSelfFinding = {
        kind: finding.kind,
        failureClass: finding.failureClass,
        title: `Revert: ${finding.title}`.slice(0, 200),
        cause: `The prediction did not hold on ${release}: ${check.metric} was ${check.before ?? "none"} over ${check.beforeRuns} runs before and ${check.after ?? "none"} over ${check.afterRuns} runs after. ${failureClass?.description ?? ""}`.trim(),
        change: `Revert the change of ${finding.linearIssueIdentifier ?? "the self pull request"}. A change that did not help is a cost.`,
        outwardTitle: `Revert: ${finding.outwardTitle}`.slice(0, 200),
        outwardCause: `The prediction did not hold on ${release}: ${check.metric} was ${check.before ?? "none"} before and ${check.after ?? "none"} after, over ${check.beforeRuns} and ${check.afterRuns} runs.`,
        outwardChange: "Revert the change of the self pull request. A change that did not help is a cost.",
        runIds: evidence,
        citedLines: finding.citedLines,
        prediction: { ...finding.prediction, direction: finding.prediction.direction === "up" ? "down" : "up", regressions: `The gain the change claimed: ${finding.prediction.metric}.` },
        counts: { runs: check.beforeRuns + check.afterRuns, workItems: 0, repairs: 0, humanTouches: 0 },
        fingerprint: finding.fingerprint,
        protectedCore: finding.protectedCore,
        duplicateOfId: null,
        revertOfId: finding.id,
      };
      // The revert finding goes first, so a retry after a fault still records it once.
      await dependencies.selfRetros.addRevertFinding({ selfRetroId, factoreeVersion: build.version, factoreeCommit: build.commit, modifiedBuild: build.modifiedBuild, finding: revert });
      await dependencies.selfRetros.setPredictionResult(finding.id, check.state, { ...check }, at);
    }
    await dependencies.selfRetros.addEvents(selfRetroId, events);
  };

  return {
    /** docs/specs/self-retro.md. Opens the self retro of one workflow. One self retro runs at a time. */
    async prepareSelfRetro(input: { workflowId: string; trigger: "schedule" | "manual" }): Promise<PreparedSelfRetro> {
      const existing = await dependencies.selfRetros.findByWorkflow(input.workflowId);
      if (existing === null) {
        const running = await dependencies.selfRetros.running();
        if (running !== null) return { kind: "skipped", reason: `the self retro ${running.id} is still running` };
      }
      const last = await dependencies.selfRetros.lastSuccessful();
      // A retry of this activity reads the row it wrote, with the tenants that shared then.
      const retro =
        existing ??
        (await dependencies.selfRetros.start({
          workflowId: input.workflowId,
          trigger: input.trigger,
          windowStart: last?.windowEnd ?? null,
          windowEnd: now(),
          promptVersion: SELF_RETRO_PROMPT_VERSION,
          factoreeVersion: build.version,
          factoreeCommit: build.commit,
          modifiedBuild: build.modifiedBuild,
          tenantIds: (await dependencies.settings.sharingTenants()).map((tenant) => tenant.id),
        }));
      return { kind: "run", selfRetroId: retro.id };
    },

    /** docs/specs/self-retro.md. The one agent session over the shared runs and the source archive. */
    async runSelfRetroSession(input: { selfRetroId: string }): Promise<SelfRetroSessionOutcome> {
      return runSession(input.selfRetroId);
    },

    /** docs/specs/self-retro.md. The prediction check of each merged self pull request, after its release. */
    async checkSelfRetroPredictions(input: { selfRetroId: string }): Promise<void> {
      await checkPredictions(input.selfRetroId);
    },

    async finishSelfRetro(input: { selfRetroId: string; status: "succeeded" | "failed"; failureMessage: string | null }): Promise<void> {
      await dependencies.selfRetros.finish(input.selfRetroId, input.status, input.failureMessage === null ? null : dependencies.redactor.redactText(input.failureMessage).slice(0, 2_000));
    },
  };
};

export type SelfRetroActivities = ReturnType<typeof createSelfRetroActivities>;
