import { isBackgroundRunId } from "~/domain/runs/background-run.js";
import { createHash } from "node:crypto";
import type { RegistryMappingSource } from "~/domain/products/registry-mappings.js";
import type { Logger } from "~/telemetry/logger.js";
import type { Redactor } from "~/telemetry/redaction.js";
import type { Sandbox } from "~/domain/runs/sandbox.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import { guardAgainstForbiddenMaterial } from "~/domain/runs/implementer-input.js";
import { attachRunnerEnvironment } from "~/domain/products/runner-credentials.js";
import type { EvidenceStore } from "~/domain/evidence/evidence.js";
import { canonicalEvidenceHash } from "~/domain/evidence/evidence.js";
import type { ServicesConfig, VerificationCommand } from "~/domain/runs/project-runtime-config.js";
import { pauseServices, startServices } from "~/domain/runs/services.js";
import type { VerificationCheckResult } from "~/domain/runs/verification.js";
import { runVerification } from "~/domain/runs/verification.js";
import { registerProjectSecrets } from "~/domain/products/redaction-loader.js";
import { metrics } from "~/telemetry/metrics.js";
import { timeStage, type RunStageStore } from "~/domain/runs/run-stage.js";
import { recordRunEvent, type RunEventRecorder } from "~/domain/diagnostics/run-event.js";
import { faultEgressFacts, withDeniedHosts } from "~/domain/diagnostics/egress-facts.js";
import { readSandboxFault, readSandboxPeak, reportSandboxFault, type SandboxFaultSink } from "~/domain/runs/sandbox-fault.js";
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";

/** The SHA-256 of an empty output, for a check that ran no command. */
const EMPTY_SHA256 = createHash("sha256").update("", "utf8").digest("hex");

export interface VerificationActivityDependencies {
  /** docs/specs/registry-mapping.md. The registry mappings of each product. Absent means none. */
  registryMappings?: RegistryMappingSource | undefined;
  sandbox: Sandbox;
  evidence: EvidenceStore;
  secrets: SecretStore;
  redactor: Redactor;
  logger: Logger;
  /** docs/specs/run-speed.md. The stage rows of each run. */
  stages?: RunStageStore | undefined;
  /** docs/specs/run-diagnostics.md. A failed check writes a run event. */
  events?: RunEventRecorder | undefined;
  /** docs/specs/sandbox-memory-and-size.md. Starts the setup run after a sandbox fault. */
  onSandboxFault?: SandboxFaultSink | undefined;
}

export interface VerifyActivityInput {
  runId: string;
  tenantId: string;
  productId: string;
  spriteId: string;
  adapter: string;
  workspacePath: string;
  primaryPath: string;
  commands: VerificationCommand[];
  timeoutMs: number;
  /** The ordinal of this verification pass. The first pass is 1, and a repair raises it. */
  attempt: number;
  /**
   * docs/specs/change-sets.md, DI-21.146. The stack of each target of a change set. The commands
   * of each target run with only its stack started, one target after the other. Absent for a run
   * with one target, whose stack runs through the whole check sprite.
   */
  stacks?: Array<{ repository: string; path: string; services: ServicesConfig | null }>;
}

export interface VerifyActivityOutput {
  passed: boolean;
  checks: VerificationCheckResult[];
  /** A short text an operator and a repair attempt can both read. */
  summary: string;
  /** The failing checks, formatted for `ImplementActivityInput.repairFindings`. */
  failures: string[];
}

/**
 * The text one failing check contributes to the repair attempt. It carries the name, the exact
 * command, the exit code, and the retained log, so the Implementer acts on evidence rather than
 * on a claim.
 */
const describeFailure = (check: VerificationCheckResult): string =>
  [
    `Verification check "${check.name}" failed with exit code ${check.exitCode}.`,
    `Command: ${check.command}`,
    check.timedOut ? "The command reached its timeout." : "",
    check.log ?? "",
  ]
    .filter((line) => line !== "")
    .join("\n");

export const createVerificationActivities = (dependencies: VerificationActivityDependencies) => ({
  /**
   * SDD section 35. Runs every configured command from a clean shell, records the exact result
   * of each one, and reports whether the implementation passed. No agent claim reaches this
   * function, so a false claim cannot change the outcome.
   */
  async verify(input: VerifyActivityInput): Promise<VerifyActivityOutput> {
    // SDD section 60: every Project secret must reach the redactor before any output is
    // captured. A verification command prints build output, which can hold one.
    await registerProjectSecrets(
      dependencies.redactor,
      dependencies.secrets,
      input.tenantId,
      input.productId,
      dependencies.logger,
    );

    // SDD section 30: a non-production test secret reaches a command only when the operator
    // marked it. Every other Project secret stays out of the shell.
    const descriptors = await dependencies.secrets.list(input.tenantId, input.productId);
    const environment: Record<string, string> = {};
    for (const descriptor of descriptors) {
      // A credential of another kind reaches its carrier by its own path, never this map.
      if (descriptor.kind !== "test" || !descriptor.injectIntoImplementer) continue;
      const value = await dependencies.secrets.get(input.tenantId, input.productId, descriptor.name);
      if (value !== null) environment[descriptor.name] = value;
    }

    // SDD section 30. The runner credential is attached again here, because the attachment lives
    // in the worker process that made it, and another worker can run this activity.
    await attachRunnerEnvironment(
      dependencies.sandbox,
      { id: input.spriteId, adapter: input.adapter, workspacePath: input.workspacePath },
      dependencies.secrets,
      input.tenantId,
      input.productId,
      (await dependencies.registryMappings?.forRun(input.tenantId, input.productId, input.runId)),
    );

    // SDD section 30. The implementer, the user validator, and the reviewer all reject forbidden
    // material before their session starts. A verification command runs in the same sandbox, so
    // it needs the same guard.
    guardAgainstForbiddenMaterial(environment);

    const startedAt = Date.now();
    const ref = { id: input.spriteId, adapter: input.adapter, workspacePath: input.workspacePath };
    const verifyIn = (commands: VerificationCommand[], timeoutMs: number) =>
      runVerification({
        sandbox: dependencies.sandbox,
        ref,
        workingDirectory: input.primaryPath,
        commands,
        environment,
        timeoutMs,
        redactor: dependencies.redactor,
      });
    const outcome = await timeStage(
      dependencies.stages,
      dependencies.logger,
      { tenantId: input.tenantId, runId: input.runId, stage: "verify", attempt: input.attempt, sandboxId: input.spriteId },
      async () => {
        const stacks = input.stacks;
        if (stacks === undefined) return verifyIn(input.commands, input.timeoutMs);
        // DI-21.146. One target at a time, each with its own stack, in the order of the commands.
        const deadline = Date.now() + input.timeoutMs;
        const checks: VerificationCheckResult[] = [];
        const paths = [...new Set(input.commands.map((command) => command.workingDirectory ?? input.primaryPath))];
        for (const path of paths) {
          const commands = input.commands.filter((command) => (command.workingDirectory ?? input.primaryPath) === path);
          const stack = stacks.find((candidate) => candidate.path === path);
          const services = stack?.services ?? null;
          if (services !== null) {
            try {
              await startServices(dependencies.sandbox, ref, path, services);
            } catch (error) {
              // A stack that does not start fails the checks of its target, not the activity.
              const now = new Date().toISOString();
              checks.push({
                name: `${stack?.repository ?? path}: services`,
                command: "docker compose up --wait",
                startedAt: now,
                endedAt: now,
                exitCode: 1,
                stdoutSha256: EMPTY_SHA256,
                stderrSha256: EMPTY_SHA256,
                log: dependencies.redactor.redactText(error instanceof Error ? error.message : String(error)),
                timedOut: false,
                durationMs: 0,
                passed: false,
              });
              continue;
            }
          }
          try {
            checks.push(...(await verifyIn(commands, Math.max(1, deadline - Date.now()))).checks);
          } finally {
            if (services !== null) await pauseServices(dependencies.sandbox, ref, path, services);
          }
        }
        return { passed: checks.length > 0 && checks.every((check) => check.passed), checks };
      },
    );

    // docs/specs/sandbox-memory-and-size.md. The message of the first sandbox fault, which ends the
    // run with no repair: a repair would change correct code.
    let sandboxFault: string | null = null;

    // SDD section 39. One immutable row per check. The idempotency key carries the attempt, so
    // a Temporal retry of this activity writes nothing new and a repair pass writes its own row.
    for (const check of outcome.checks) {
      await dependencies.evidence.record({
        tenantId: input.tenantId,
        runId: input.runId,
        validationAssertionId: null,
        kind: "deterministic_check",
        source: `verify:${check.name}`,
        sha256: canonicalEvidenceHash({
          name: check.name,
          command: check.command,
          exitCode: check.exitCode,
          stdoutSha256: check.stdoutSha256,
          stderrSha256: check.stderrSha256,
        }),
        // SDD section 35 requires the stdout hash and the stderr hash separately, and SDD
        // section 39 requires one artifact hash. Both live on the row.
        metadata: {
          name: check.name,
          command: check.command,
          startedAt: check.startedAt,
          endedAt: check.endedAt,
          exitCode: check.exitCode,
          stdoutSha256: check.stdoutSha256,
          stderrSha256: check.stderrSha256,
          timedOut: check.timedOut,
          durationMs: check.durationMs,
          passed: check.passed,
          attempt: input.attempt,
          // The retained, redacted log of SDD section 35. A passing check retains none.
          log: check.log,
        },
        idempotencyKey: `run:${input.runId}:verify:${input.attempt}:${check.name}`,
      });
      let note: string | null = null;
      if (!check.passed && sandboxFault === null) {
        const isServices = check.name.endsWith(": services");
        const reading = await readSandboxFault(dependencies.sandbox, ref, {
          exitCode: isServices ? null : check.exitCode,
          stoppedByFactoree: check.timedOut,
          output: check.log ?? "",
        });
        if (reading.fault !== null) {
          sandboxFault = await reportSandboxFault({
            recorder: dependencies.events,
            sink: dependencies.onSandboxFault,
            tenantId: input.tenantId,
            productId: input.productId,
            repositoryFullName: input.stacks?.find((stack) => check.name.startsWith(`${stack.repository}: `))?.repository ?? null,
            subject: { runId: input.runId },
            stage: "VERIFYING",
            attempt: input.attempt,
            step: "verify",
            checkName: isServices ? "the compose stack" : `the verify command ${check.name}`,
            command: check.command,
            exitCode: check.exitCode,
            log: check.log,
            fault: reading.fault,
            peak: await readSandboxPeak(dependencies.sandbox, ref),
            idempotencyKey: `run:${input.runId}:verify:${input.attempt}:${check.name}:event`,
          });
          continue;
        }
        note = reading.note;
      }
      if (!check.passed && sandboxFault === null) {
        // docs/specs/run-diagnostics.md. The verify input names no allow list, so a failed check
        // carries the egress log but no host hints.
        const facts = await faultEgressFacts({ sandbox: dependencies.sandbox, ref, allowList: null }, check.log);
        await recordRunEvent(dependencies.events, {
          tenantId: input.tenantId,
          subject: { runId: input.runId },
          stage: "VERIFYING",
          attempt: input.attempt,
          role: null,
          kind: "command_failed",
          message: withDeniedHosts(
            check.timedOut
              ? `The verify command ${check.name} ran out of time after ${String(Math.round(check.durationMs / 1000))} seconds.`
              : `The verify command ${check.name} failed with exit code ${String(check.exitCode)}.${note === null ? "" : ` ${note}`}`,
            facts,
          ),
          detail: {
            step: "verify",
            command: check.command,
            exitCode: check.exitCode,
            durationMs: check.durationMs,
            log: check.log,
            ...facts,
          },
          idempotencyKey: `run:${input.runId}:verify:${input.attempt}:${check.name}:event`,
        });
      }
    }

    if (sandboxFault !== null) throw new RunConfigurationError(sandboxFault);

    if (!isBackgroundRunId(input.runId)) metrics.verificationDuration.observe(
      { tenant_id: input.tenantId, product_id: input.productId },
      (Date.now() - startedAt) / 1000,
    );

    const failed = outcome.checks.filter((check) => !check.passed);
    const summary = outcome.passed
      ? `Deterministic verification passed. ${outcome.checks.length} of ${outcome.checks.length} checks exited 0.`
      : `Deterministic verification failed. ${failed.length} of ${outcome.checks.length} checks did not exit 0: ` +
        `${failed.map((check) => check.name).join(", ")}.`;

    dependencies.logger.info("verification finished", {
      tenant_id: input.tenantId,
      product_id: input.productId,
      run_id: input.runId,
      passed: outcome.passed,
      checks: outcome.checks.length,
      failed: failed.length,
      attempt: input.attempt,
      step: "verify",
    });

    return { passed: outcome.passed, checks: outcome.checks, summary, failures: failed.map(describeFailure) };
  },
});
