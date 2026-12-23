import type { Logger } from "~/telemetry/logger.js";
import type { Redactor } from "~/telemetry/redaction.js";
import type { RunDetail, RunViewReader } from "~/domain/runs/run-view.js";
import { renderFailurePost } from "~/domain/runs/run-recovery.js";
import { bothRunsFailedLines, recoveryDelayMs, recoveryLine, type RecoveryRunStore } from "~/domain/runs/recovery-run.js";
import type { StopRequest } from "~/domain/runs/run-stop.js";
import type { RunFailureReason } from "~/domain/runs/run-status.js";
import type { AgentRunWorkflowInput } from "~/workflows/agent-run.workflow.js";
import { buildRecoveryWorkflowId } from "~/temporal/workflow-id.js";

export interface RecoveryActivityDependencies {
  runViews?: RunViewReader | undefined;
  redactor: Redactor;
  logger: Logger;
  /** docs/specs/run-diagnostics.md. The Run page of a run, where its diagnosis is. */
  runPageUrl?: ((runId: string) => string) | undefined;
  /** docs/specs/unattended-runs.md. Absent in a test of another concern: no run then gets a recovery run. */
  recoveryRuns?: RecoveryRunPorts | undefined;
}

/** docs/specs/unattended-runs.md. What the end of a failed run needs to start its recovery run. */
export interface RecoveryRunPorts {
  store: Pick<RecoveryRunStore, "plan">;
  /** Starts the named recovery run when its time came. The sweep of the worker starts a later one. */
  release: (runId: string) => Promise<void>;
  /** Stops the recovery run, whether it waits as a row or its workflow runs. */
  stop: (input: { tenantId: string; runId: string; workflowId: string; request: StopRequest }) => Promise<void>;
}

export const createRecoveryActivities = (dependencies: RecoveryActivityDependencies) => ({
  /**
   * docs/specs/run-recovery.md. The failure post of a run that can take a follow-up: the message,
   * what blocked the run from its recorded facts, and example replies. A read fault leaves the
   * message alone, because the post must still reach the human.
   */
  async describeRunFailure(input: {
    tenantId: string;
    runId: string;
    message: string;
    kind?: "run" | "configuration" | "cost" | "credential";
  }): Promise<string> {
    // docs/specs/run-diagnostics.md. The person in Linear reaches the full diagnosis in one click.
    const link = dependencies.runPageUrl === undefined ? "" : `\n\nThe diagnosis of this run: ${dependencies.runPageUrl(input.runId)}`;
    const redact = (text: string): string => dependencies.redactor.redactText(text);
    try {
      const run = (await dependencies.runViews?.detail(input.tenantId, input.runId)) ?? null;
      if (run === null) return `${redact(input.message)}${link}`;
      const first = run.recoveryOfRunId === null ? null : ((await dependencies.runViews?.detail(input.tenantId, run.recoveryOfRunId)) ?? null);
      // docs/specs/unattended-runs.md. The post of a failed recovery run names both runs.
      const named = (detail: Pick<RunDetail, "id" | "failureReason" | "failureMessage">) => ({
        id: detail.id,
        failureReason: detail.failureReason,
        failureMessage: detail.failureMessage,
        url: dependencies.runPageUrl?.(detail.id) ?? null,
      });
      const message = first === null ? input.message : [...bothRunsFailedLines(named(first), named(run)), "", input.message].join("\n");
      return `${redact(renderFailurePost(message, run, input.kind ?? "run"))}${link}`;
    } catch (error) {
      dependencies.logger.warn("the failure post was built without the run facts", {
        run_id: input.runId,
        error: String(error),
      });
      return `${redact(input.message)}${link}`;
    }
  },

  /**
   * docs/specs/unattended-runs.md, DI-21.510. Creates the one recovery run of a failed run, or answers
   * null when the run gets none. A retry answers the row the first attempt created. The line is the one
   * Linear gets in place of the failure post. It holds error text, so it is redacted before it is cut.
   */
  async planRecoveryRun(input: {
    tenantId: string;
    runId: string;
    reason: RunFailureReason;
    message: string;
    startInput: AgentRunWorkflowInput;
  }): Promise<{ runId: string; workflowId: string; line: string } | null> {
    if (dependencies.recoveryRuns === undefined) return null;
    const plan = await dependencies.recoveryRuns.store.plan({
      tenantId: input.tenantId,
      failedRunId: input.runId,
      startInput: input.startInput,
      workflowId: buildRecoveryWorkflowId(input.startInput.workspaceId, input.startInput.agentSessionId, input.runId),
      dueAt: new Date(Date.now() + recoveryDelayMs(input.reason)),
    });
    const log = { tenant_id: input.tenantId, run_id: input.runId, step: "recovery" };
    if (plan.kind === "none") {
      dependencies.logger.info("the failed run gets no recovery run", { ...log, reason: plan.reason });
      return null;
    }
    dependencies.logger.info("the failed run gets a recovery run", { ...log, recovery_run_id: plan.runId, reason: input.reason });
    return { runId: plan.runId, workflowId: plan.workflowId, line: recoveryLine(input.reason, dependencies.redactor.redactText(input.message)) };
  },

  /** Starts the recovery run now when its time came. The sweep of the worker tries again each minute. */
  async releaseRecoveryRun(input: { runId: string }): Promise<void> {
    await dependencies.recoveryRuns?.release(input.runId);
  },

  /** A stop reached the failed run while its recovery run was planned. */
  async stopRecoveryRun(input: { tenantId: string; runId: string; workflowId: string; request: StopRequest }): Promise<void> {
    await dependencies.recoveryRuns?.stop(input);
  },
});
