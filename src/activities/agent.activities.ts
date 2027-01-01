import { isBackgroundRunId } from "~/domain/runs/background-run.js";
import type { Logger } from "~/telemetry/logger.js";
import type { RegistryMappingSource } from "~/domain/products/registry-mappings.js";
import type { AgentExecutionRepository } from "~/domain/runs/agent-execution.js";
import type { AgentRunResult, AgentRunnerRegistry, AgentSessionRef } from "~/domain/runs/agent-runner.js";
import { agentSessionKey, type AgentSessionRole, type AgentSessionStore } from "~/domain/runs/agent-session.js";
import {
  hangOf,
  killedSession,
  providerUnreachableOf,
  recordAgentSession,
  recordSessionRetries,
  type AgentHang,
  type AgentProviderUnreachable,
} from "./agent-session-recording.js";
import { runAgentActivity, sessionDeadlineOf, type AgentSessionSteps } from "./agent-session-steps.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import type { Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";
import { registerProjectSecrets } from "~/domain/products/redaction-loader.js";
import { buildActionPolicy } from "~/domain/policy/action-policy.js";
import { buildImplementerInput } from "~/domain/runs/implementer-input.js";
import type { VerificationCommand } from "~/domain/runs/project-runtime-config.js";
import type { MergeConflictLine } from "~/prompts/implementer.js";
import { attachRunnerEnvironment } from "~/domain/products/runner-credentials.js";
import type { EvidenceStore } from "~/domain/evidence/evidence.js";
import { canonicalEvidenceHash } from "~/domain/evidence/evidence.js";
import { metrics } from "~/telemetry/metrics.js";
import type { Redactor } from "~/telemetry/redaction.js";
import type { RunStageStore } from "~/domain/runs/run-stage.js";
import type { RunSkillStore } from "~/domain/runs/run-skill.js";
import type { SkillRegistrySettings } from "~/domain/runs/skill-registry.js";
import { activatedPathsOf, recordSessionActivations, type SkillRegistryFactory } from "./skill-registry.activities.js";
import { gateMissingHosts, type EgressFacts, type MissingHost } from "~/domain/runs/egress.js";
import { parseImplementerRepositories, parseImplementerResult, parseSaysoAnswers, type MissingRepository } from "~/domain/runs/implementer-result.js";
import type { ContestableFinding, RefusedSaysoAnswer, SaysoAnswer } from "~/domain/review/sayso.js";
import { gateSaysoAnswers } from "./sayso-answers.js";
import type { RunEventRecorder } from "~/domain/diagnostics/run-event.js";

export interface AgentActivityDependencies {
  /** docs/specs/registry-mapping.md. The registry mappings of each product. Absent means none. */
  registryMappings?: RegistryMappingSource | undefined;
  /** docs/specs/run-diagnostics.md. The writer of run events, absent in a test that records none. */
  events?: RunEventRecorder | undefined;
  runners: AgentRunnerRegistry;
  sandbox: Sandbox;
  executions: AgentExecutionRepository;
  /** docs/specs/agent-session-usage-and-hangs.md. One row per agent session. */
  sessions: AgentSessionStore;
  /** docs/specs/run-speed.md. The stage rows of each run. */
  stages?: RunStageStore | undefined;
  secrets: SecretStore;
  redactor: Redactor;
  logger: Logger;
  evidence: EvidenceStore;
  /** docs/specs/skill-registry.md. The skills of each run, and the adapter of each registry kind. */
  skills?: RunSkillStore | undefined;
  registries?: SkillRegistryFactory | undefined;
}

export interface ImplementActivityInput {
  runId: string;
  tenantId: string;
  productId: string;
  runnerName: string;
  spriteId: string;
  adapter: string;
  workspacePath: string;
  primaryPath: string;
  /**
   * docs/specs/change-sets.md. Every target of a change set in the work sprite. The session then works
   * from `<workspace>/targets`. Absent for a run with one target.
   */
  targets?: Array<{ repository: string; path: string }>;
  referencePaths: string[];
  goal: string;
  /** SDD section 21. The rendered Context Contract of this Run. */
  contextContract: string | null;
  /**
   * SDD section 34. The frozen Validation Contract. The Implementer receives it and receives no
   * authority to change it. By the time the Implementer runs, a frozen contract always exists.
   */
  validationContract: string;
  /**
   * docs/specs/requirements-without-a-check.md. The constraints of the ticket and its
   * criteria that no check proves. Absent when there is none, and in an older history.
   */
  requirements?: string[];
  /** SDD section 21 and AT-09. The required-context lines. No file body travels with them. */
  requiredContext: string[];
  /**
   * docs/specs/external-context-delivery.md. One line per context file of the work sprite. Absent
   * in a history recorded before the delivery existed.
   */
  contextFiles?: string[];
  /**
   * docs/specs/work-item-images-and-links.md. One line per image file of the sandbox. Absent in a
   * history recorded before the images existed.
   */
  imageFiles?: string[];
  humanDecisions: string[];
  repositoryInstructions: string;
  /** SDD sections 16 and 34. The applicable skills, as prompt lines. */
  skills: string[];
  /**
   * docs/specs/skill-registry.md. The skill registry of the Product, or null. Absent in a history
   * recorded before the registry existed.
   */
  skillRegistry?: SkillRegistrySettings | null;
  /** docs/specs/skill-registry.md. True when the Product has a source that takes a skill proposal. */
  skillProposals?: boolean;
  repairFindings: string[];
  stagingRead: boolean;
  /**
   * docs/specs/implementer-self-check.md. The checks Factoree runs after the implementer
   * finishes. Absent in a history recorded before the prompt stated them.
   */
  verifyCommands?: VerificationCommand[];
  /** DI-21.301. Each target that starts on a conflicted merge. Absent when none does. */
  mergeConflicts?: MergeConflictLine[];
  /**
   * docs/specs/implementer-self-check.md. True when the work sprite holds agent-browser. An
   * activity scheduled before this change carries the old preview object, which means the same.
   */
  selfCheck?: boolean | { previewCommand: string; readyUrl: string } | null;

  timeoutMs: number;
  /**
   * docs/specs/agent-reattach.md. The absolute Run deadline, in epoch milliseconds. Every attempt of
   * the activity waits until it, so a retry gets no second budget. Absent in an older history, where
   * the schedule time plus `timeoutMs` stands in.
   */
  deadline?: number;
  /**
   * The ordinal of this Implementer attempt within the Run. The workflow counts it, so the
   * value stays the same across every Temporal retry of one activity and changes only for a
   * genuinely distinct attempt, for example a later repair loop attempt.
   */
  attempt: number;
  /**
   * docs/specs/provider-unreachable.md. 0 for the first session, 1 or 2 after a provider-unreachable
   * retry. It keeps the session, result and evidence rows distinct without raising the attempt
   * ordinal, which must count only real attempts. Absent in an older history.
   */
  unreachableRetry?: number;
  /**
   * docs/specs/agent-session-usage-and-hangs.md. The session that hung in the previous attempt.
   * This attempt resumes it with "continue" instead of starting a fresh session. Null or absent
   * starts a fresh session.
   */
  continueSession?: AgentSessionRef | null;
  /**
   * DI-21.690. True from the session that follows a killed one until the attempt ends. The attempt
   * ordinal stays, so the flag keeps the rows of the sessions apart. Absent in an older history.
   */
  afterKill?: boolean;
  /**
   * docs/specs/egress-honesty-and-issue-status.md. The effective allow list of the work sprite and
   * the hosts only the bootstrap reached. Absent in a history recorded before it existed.
   */
  egress?: EgressFacts | null;
  /**
   * docs/specs/sayso-integration.md. The Sayso findings of `repairFindings` that this attempt may answer
   * instead of a repair. Absent when there is none, and in an older history.
   */
  contestable?: ContestableFinding[];
}

export interface ImplementActivityOutput {
  sessionId: string;
  processId: string;
  runner: string;
  completed: boolean;
  exitCode: number;
  cancelled: boolean;
  summary: string;
  durationMs: number;
  /** True when this activity really cancelled its live process for a stop. */
  cancelledSession: boolean;
  /** docs/specs/agent-session-usage-and-hangs.md. Set when the session wrote no output for the silence limit. */
  hang: AgentHang;
  /**
   * docs/specs/provider-unreachable.md. Set when the session could not reach the model provider.
   * Absent in a history recorded before it existed.
   */
  providerUnreachable?: AgentProviderUnreachable;
  /** DI-21.690. True when the session was killed, and not by Factoree. Absent otherwise. */
  killed?: boolean;
  /**
   * docs/specs/egress-honesty-and-issue-status.md, DI-21.48. The named hosts the effective allow
   * list does not hold. Any one ends the Run. Absent in a history recorded before it existed.
   */
  missingHosts?: MissingHost[];
  /**
   * docs/specs/change-sets.md, DI-21.142. The repositories outside the set that the implementer
   * named. The set froze with the validation contract, so each is a new criterion. Absent in an
   * older history.
   */
  missingRepositories?: MissingRepository[];
  /** docs/specs/sayso-integration.md. The answers to Sayso findings that passed the gate, and the others. */
  saysoAnswers?: SaysoAnswer[];
  refusedSaysoAnswers?: RefusedSaysoAnswer[];
}

/**
 * DI-21.47. The result file of one implementer attempt. It sits outside the primary worktree, so
 * it never reaches the patch, and each attempt has its own, so a repair never reads an old one.
 */
export const implementerResultPath = (workspacePath: string, attempt: number, unreachableRetry = 0): string =>
  `${workspacePath}/implementer/result-${String(attempt)}${unreachableRetry > 0 ? `-unreachable-${String(unreachableRetry)}` : ""}.json`;

/** docs/specs/agent-session-usage-and-hangs.md. The whole prompt of the resume after a hang. */
export const CONTINUE_PROMPT = "continue";

/**
 * docs/specs/agent-reattach.md. One attempt of `implement`. `runAgentActivity` decides what a worker
 * shutdown, a stop and a retry mean, and `steps` takes over the process an earlier attempt left.
 */
const implementOf = (dependencies: AgentActivityDependencies) =>
  async (input: ImplementActivityInput, steps: AgentSessionSteps): Promise<ImplementActivityOutput> => {
    // SDD section 60: every Project secret must reach the redactor before any output is captured.
    await registerProjectSecrets(
      dependencies.redactor,
      dependencies.secrets,
      input.tenantId,
      input.productId,
      dependencies.logger,
    );

    // SDD section 30: a non-production test secret reaches the Implementer only when the
    // operator injects it explicitly. The mark on the secret is that explicit act. Every other
    // Project secret stays out of the sandbox, and the redactor above still holds its value.
    // `buildImplementerInput` keeps its own rejection of forbidden material as the last control.
    const descriptors = await dependencies.secrets.list(input.tenantId, input.productId);
    const projectTestSecrets: Record<string, string> = {};
    for (const descriptor of descriptors) {
      // A credential of another kind reaches its carrier by its own path, never this map.
      if (descriptor.kind !== "test" || !descriptor.injectIntoImplementer) continue;
      const value = await dependencies.secrets.get(input.tenantId, input.productId, descriptor.name);
      if (value !== null) projectTestSecrets[descriptor.name] = value;
    }

    const actionPolicy = buildActionPolicy({ stagingRead: input.stagingRead });
    const unreachableRetry = input.unreachableRetry ?? 0;
    const afterKill = input.afterKill === true;
    const sandboxRef = { id: input.spriteId, adapter: input.adapter, workspacePath: input.workspacePath };
    const contestable = input.contestable ?? [];
    const resultPath =
      (input.egress === undefined || input.egress === null) && contestable.length === 0 ? null : implementerResultPath(input.workspacePath, input.attempt, unreachableRetry);
    if (resultPath !== null) {
      await dependencies.sandbox.exec(sandboxRef, { file: "mkdir", args: ["-p", `${input.workspacePath}/implementer`], cwd: "/" });
    }
    const setTargets = input.targets !== undefined && input.targets.length > 1 ? input.targets : null;
    // DI-21.387. The list the run froze at its first read.
    const registryMappings = (await dependencies.registryMappings?.forRun(input.tenantId, input.productId, input.runId)) ?? [];
    const implementerInput = buildImplementerInput({
      goal: input.goal,
      humanDecisions: input.humanDecisions,
      validationContract: input.validationContract,
      requirements: input.requirements ?? [],
      contextContract: input.contextContract,
      requiredContext: input.requiredContext,
      contextFiles: input.contextFiles ?? [],
      imageFiles: input.imageFiles ?? [],
      primaryRepositoryPath: input.primaryPath,
      ...(setTargets === null ? {} : { targetRepositories: setTargets }),
      referenceRepositoryPaths: input.referencePaths,
      repositoryInstructions: input.repositoryInstructions,
      skills: input.skills,
      skillProposals: input.skillProposals === true,
      actionPolicy,
      repairFindings: input.repairFindings,
      projectTestSecrets,
      verifyCommands: input.verifyCommands ?? [],
      mergeConflicts: input.mergeConflicts ?? [],
      selfCheck: input.selfCheck !== undefined && input.selfCheck !== null && input.selfCheck !== false,
      egress: input.egress ?? null,
      resultPath,
      contestable,
      registryMappings,
    });

    // SDD section 30. The runner credential is attached again here, because the attachment lives
    // in the worker process that made it, and another worker can run this activity. It reaches
    // the agent process environment, never the prompt and never `ImplementerInput`.
    await attachRunnerEnvironment(dependencies.sandbox, sandboxRef, dependencies.secrets, input.tenantId, input.productId, registryMappings);

    const runner = dependencies.runners.get(input.runnerName);
    const deadline = sessionDeadlineOf(input);
    const sessionKey = agentSessionKey(input.runId, "implementer", input.attempt, afterKill, unreachableRetry);
    const invocation = {
      runId: input.runId,
      tenantId: input.tenantId,
      role: "implementer" as const,
      sandbox: dependencies.sandbox,
      ref: sandboxRef,
      // docs/specs/change-sets.md. A change set works from the folder that holds every target.
      workingDirectory: setTargets === null ? input.primaryPath : `${input.workspacePath}/targets`,
      repositoryPath: input.primaryPath,
      environment: implementerInput.environment,
      actionPolicy,
      deadline,
    };

    // docs/specs/agent-session-usage-and-hangs.md, docs/specs/agent-reattach.md. After a hang or a
    // kill (DI-21.690) the Implementer resumes its own session with "continue", so the work it already did stays in its
    // context. The CLI keeps its session in the sandbox, so any worker resumes it. Only a session
    // the CLI never named starts fresh with the whole prompt. DI-14.46.
    const stopped = input.continueSession ?? null;
    const continues = stopped === null || stopped.sessionId === stopped.processId ? null : stopped.sessionId;
    await recordSessionRetries(dependencies.events, { tenantId: input.tenantId, runId: input.runId, role: "implementer", attempt: input.attempt, stage: "IMPLEMENTING", afterHang: stopped !== null && !afterKill, afterKill, unreachableRetry });
    // DI-21.271. The step keeps the tool inputs that load a skill of the run, so an attempt after a
    // worker stop that replays the ended session still records its skill activations.
    const runSkills = await skillsOfRun(dependencies, input);
    const result: AgentRunResult = await steps.step(
      continues === null ? "pass" : "continue",
      { key: sessionKey, continues },
      (control) =>
        continues === null
          ? runner.run({ ...invocation, ...control, prompt: implementerInput.prompt, promptVersion: implementerInput.promptVersion })
          : runner.resume({ ...invocation, ...control, cliSessionId: continues, prompt: CONTINUE_PROMPT }),
      { keepToolInputs: (toolInputs) => toolInputs.filter((toolInput) => activatedPathsOf([toolInput], runSkills).length > 0) },
    );
    const cancelledSession = steps.cancelledSession;

    // The evidence of a cancelled run is kept. The activity returns the result of the runner
    // rather than a cancellation error, so the AgentExecution row still holds the summary.
    await dependencies.executions.record({
      tenantId: input.tenantId,
      runId: input.runId,
      role: "implementer",
      runner: runner.name,
      model: null,
      sessionRef: result.session.sessionId,
      promptVersion: implementerInput.promptVersion,
      durationMs: result.durationMs,
      finalResult: {
        completed: result.completed,
        exitCode: result.exitCode,
        cancelled: result.cancelled,
        summary: result.summary,
      },
      // A Temporal retry presents the same Run, the same role, and the same attempt ordinal, so
      // it upserts the one row. A later attempt carries a different ordinal and writes its own
      // row.
      idempotencyKey: `run:${input.runId}:implementer:${input.attempt}${afterKill ? ":after-kill" : ""}${unreachableRetry > 0 ? `:unreachable-${unreachableRetry}` : ""}`,
    });

    // SDD section 39. An implementation that did not finish leaves one immutable artifact, so the
    // reason outlives the sandbox. SDD section 51 destroys the sandbox after its retention window,
    // and the process files of the agent go with it. A finished implementation writes no row: its
    // outcome is the patch, and the verification evidence covers the rest.
    if (!result.completed && result.failureLog !== null) {
      await dependencies.evidence.record({
        tenantId: input.tenantId,
        runId: input.runId,
        validationAssertionId: null,
        kind: "command-output",
        source: `implement:${runner.name}`,
        sha256: canonicalEvidenceHash({
          runner: runner.name,
          attempt: input.attempt,
          exitCode: result.exitCode,
          summary: result.summary,
          log: result.failureLog,
        }),
        metadata: {
          runner: runner.name,
          attempt: input.attempt,
          exitCode: result.exitCode,
          cancelled: result.cancelled,
          durationMs: result.durationMs,
          sessionRef: result.session.sessionId,
          summary: result.summary,
          // The retained, redacted log of SDD section 61. It is bounded and it is never a full
          // transcript.
          log: result.failureLog,
        },
        // A Temporal retry of this activity writes nothing new, and a repair attempt carries its
        // own ordinal and writes its own row.
        idempotencyKey: `run:${input.runId}:implement:${input.attempt}${afterKill ? ":after-kill" : ""}${unreachableRetry > 0 ? `:unreachable-${unreachableRetry}` : ""}`,
      });
    }

    await recordAgentSession(
      { sessions: dependencies.sessions, logger: dependencies.logger, stages: dependencies.stages, events: dependencies.events },
      {
        tenantId: input.tenantId,
        productId: input.productId,
        runId: input.runId,
        role: "implementer",
        attempt: input.attempt,
        runner: runner.name,
        idempotencyKey: sessionKey,
        sandboxId: input.spriteId,
        egress: { sandbox: dependencies.sandbox, ref: sandboxRef, allowList: input.egress?.allowed ?? null },
      },
      [result],
    );

    // docs/specs/skill-registry.md. Which skills the session loaded. A fault here is logged and
    // never fails the session.
    await recordSessionActivations(
      {
        secrets: dependencies.secrets,
        redactor: dependencies.redactor,
        logger: dependencies.logger,
        skills: dependencies.skills,
        registries: dependencies.registries,
      },
      {
        tenantId: input.tenantId,
        productId: input.productId,
        runId: input.runId,
        attempt: input.attempt,
        runner: runner.name,
        skillRegistry: input.skillRegistry ?? null,
        githubInstallationId: "",
        toolInputs: result.toolInputs ?? [],
      },
    );

    // DI-21.47 and DI-21.48. The hosts the implementer named. A missing file names none, and a
    // file Factoree cannot read names none and leaves a warning, because a named host can only
    // stop a Run.
    let missingHosts: MissingHost[] = [];
    let missingRepositories: MissingRepository[] = [];
    if (resultPath !== null) {
      const read = await dependencies.sandbox.exec(sandboxRef, { file: "cat", args: [resultPath], cwd: "/" });
      if (read.exitCode === 0 && read.stdout.trim() !== "") {
        missingRepositories = (parseImplementerRepositories(read.stdout) ?? []).map((entry) => ({
          repository: entry.repository.trim(),
          reason: dependencies.redactor.redactText(entry.reason),
        }));
        const named = parseImplementerResult(read.stdout);
        if (named === null) {
          dependencies.logger.warn("the implementer result file is not valid, so Factoree reads no missing host from it", {
            tenant_id: input.tenantId,
            run_id: input.runId,
            step: "implement",
          });
        } else {
          const hosts = gateMissingHosts(named, input.egress?.allowed ?? []);
          missingHosts = hosts.missing;
          if (hosts.dropped.length > 0) {
            dependencies.logger.warn("the implementer named hosts the allow list already holds, and Factoree dropped them", {
              tenant_id: input.tenantId,
              run_id: input.runId,
              step: "implement",
              hosts: hosts.dropped.map((entry) => entry.host).join(", "),
            });
          }
        }
      }
    }

    // docs/specs/sayso-integration.md, DI-21.675. A resumed session knows only the prompt of the attempt
    // that hung, so its answers can be in the result file of that attempt. A killed session resumes in
    // its own attempt, so it writes the file of this one.
    let saysoAnswers: SaysoAnswer[] = [];
    let refusedSaysoAnswers: RefusedSaysoAnswer[] = [];
    if (resultPath !== null && contestable.length > 0 && result.completed) {
      const paths = [resultPath, ...(continues === null || afterKill || input.attempt < 2 ? [] : [implementerResultPath(input.workspacePath, input.attempt - 1)])];
      const written: SaysoAnswer[] = [];
      for (const path of paths) {
        const read = await dependencies.sandbox.exec(sandboxRef, { file: "cat", args: [path], cwd: "/" });
        if (read.exitCode === 0) written.push(...parseSaysoAnswers(read.stdout));
      }
      const gated = await gateSaysoAnswers(dependencies.sandbox, sandboxRef, {
        answers: written,
        contestable,
        primaryPath: input.primaryPath,
        targets: input.targets ?? [],
        redact: (text) => dependencies.redactor.redactText(text),
      });
      saysoAnswers = gated.taken;
      refusedSaysoAnswers = gated.refused;
      if (written.length > 0) {
        dependencies.logger.info("the implementer answered Sayso findings", {
          tenant_id: input.tenantId,
          run_id: input.runId,
          step: "implement",
          taken: saysoAnswers.length,
          refused: refusedSaysoAnswers.length,
        });
      }
    }

    if (!isBackgroundRunId(input.runId)) metrics.implementationDuration.observe(
      { tenant_id: input.tenantId, product_id: input.productId, runner: runner.name },
      result.durationMs / 1000,
    );
    dependencies.logger.info("implementation finished", {
      tenant_id: input.tenantId,
      product_id: input.productId,
      run_id: input.runId,
      runner: runner.name,
      completed: result.completed,
      step: "implement",
    });

    return {
      sessionId: result.session.sessionId,
      processId: result.session.processId,
      runner: runner.name,
      completed: result.completed,
      exitCode: result.exitCode,
      cancelled: result.cancelled,
      summary: result.summary,
      durationMs: result.durationMs,
      cancelledSession,
      hang: hangOf([result]),
      providerUnreachable: providerUnreachableOf([result]),
      ...(killedSession(result) ? { killed: true } : {}),
      missingHosts,
      ...(missingRepositories.length === 0 ? {} : { missingRepositories }),
      ...(saysoAnswers.length === 0 ? {} : { saysoAnswers }),
      ...(refusedSaysoAnswers.length === 0 ? {} : { refusedSaysoAnswers }),
    };
  };

/**
 * The skills of a run, for the tool inputs an implementer step keeps. A fault reads as none: the
 * activations are a metric, and their own recording logs the fault.
 */
const skillsOfRun = async (
  dependencies: AgentActivityDependencies,
  input: { tenantId: string; runId: string },
): Promise<Array<{ name: string; path: string }>> => {
  if (dependencies.skills === undefined) return [];
  try {
    return await dependencies.skills.list(input.tenantId, input.runId);
  } catch {
    return [];
  }
};

export const createAgentActivities = (dependencies: AgentActivityDependencies) => ({
  async implement(input: ImplementActivityInput): Promise<ImplementActivityOutput> {
    // docs/specs/agent-reattach.md. A worker shutdown leaves the process to the next attempt.
    return await runAgentActivity(
      { sessions: dependencies.sessions, sandbox: dependencies.sandbox, logger: dependencies.logger, events: dependencies.events },
      {
        tenantId: input.tenantId,
        runId: input.runId,
        role: "implementer",
        attempt: input.attempt,
        runner: input.runnerName,
        stage: "IMPLEMENTING",
        label: "implementer",
        ref: { id: input.spriteId, adapter: input.adapter, workspacePath: input.workspacePath },
      },
      (steps) => implementOf(dependencies)(input, steps),
    );
  },

  /**
   * docs/specs/agent-reattach.md, SDD section 50. Cancels one agent process of any role, on any
   * worker: the sandbox holds the process, not the worker that started it. With `run`, the running
   * session row of the process ends as `failed`.
   */
  async cancelAgentProcess(input: { sandboxRef: SandboxRef; processId: string; run?: { tenantId: string; runId: string } }): Promise<void> {
    await dependencies.sandbox.cancelProcess(input.sandboxRef, { id: input.processId });
    dependencies.logger.info("the cancel reached the agent process", {
      ...(input.run === undefined ? {} : { tenant_id: input.run.tenantId, run_id: input.run.runId }),
      sandbox_id: input.sandboxRef.id,
      process_id: input.processId,
    });
    if (input.run !== undefined) await dependencies.sessions.closeRunning(input.run.tenantId, input.run.runId, input.processId);
  },

  /**
   * docs/specs/agent-reattach.md. The process of the newest running session of one role and attempt,
   * or null. The workflow cancels it when the activity failed for good or a stop came between two
   * attempts.
   */
  async findRunningAgentProcess(input: {
    tenantId: string;
    runId: string;
    role: AgentSessionRole;
    attempt: number;
  }): Promise<{ processId: string; sandboxId: string | null } | null> {
    const running = await dependencies.sessions.newestRunning(input.tenantId, input.runId, input.role, input.attempt);
    return running === null ? null : { processId: running.processId, sandboxId: running.sandboxId };
  },
});
