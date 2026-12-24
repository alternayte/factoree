import type { Logger } from "~/telemetry/logger.js";
import type { AgentSessionStore } from "~/domain/runs/agent-session.js";
import { describeAgentRole, type AgentSessionRole, type BackgroundSessionRole } from "~/domain/runs/agent-session.js";
import type { RunDraftStore } from "~/domain/runs/run-draft.js";
import { recordRunEvent, type RunEventRecorder } from "~/domain/diagnostics/run-event.js";
import { costCapMessage, type RunCost } from "~/domain/runs/cost-limits.js";

export interface CostActivityDependencies {
  sessions: AgentSessionStore;
  drafts: RunDraftStore;
  events?: RunEventRecorder | undefined;
  logger: Logger;
}

/** docs/specs/cost-limits.md. The cost cap of a run: the check before each session, and the end at the cap. */
export const createCostActivities = (dependencies: CostActivityDependencies) => ({
  /** The cost cap of the run's product, read now, and what the run's sessions recorded. */
  async readRunCost(input: { tenantId: string; runId: string }): Promise<RunCost> {
    return await dependencies.sessions.runCost(input.tenantId, input.runId);
  },

  /**
   * The failure message of a run that the cost cap ended: the spend, the cap and the stage, and
   * whether the run keeps a patch to publish as a draft. It records the `cost_cap_reached` run event,
   * which the diagnosis names as the cause.
   */
  async describeCostCap(input: {
    tenantId: string;
    runId: string;
    stage: string;
    role: Exclude<AgentSessionRole, "retro" | "setup" | BackgroundSessionRole>;
    attempt: number;
    inSession: boolean;
  }): Promise<string> {
    const cost = await dependencies.sessions.runCost(input.tenantId, input.runId);
    const facts = await dependencies.drafts.facts(input.tenantId, input.runId);
    const capUsd = cost.capUsd ?? cost.spentUsd;
    const message = costCapMessage({
      spentUsd: cost.spentUsd,
      capUsd,
      stage: input.stage,
      role: describeAgentRole(input.role),
      inSession: input.inSession,
      hasPatch: facts?.hasPatch ?? false,
    });
    await recordRunEvent(dependencies.events, {
      tenantId: input.tenantId,
      subject: { runId: input.runId },
      stage: input.stage,
      attempt: input.attempt,
      role: input.role,
      kind: "cost_cap_reached",
      message,
      detail: { spentUsd: cost.spentUsd, capUsd, inSession: input.inSession },
      idempotencyKey: `run:${input.runId}:cost-cap`,
    });
    dependencies.logger.info("the run reached its cost cap", { tenant_id: input.tenantId, run_id: input.runId, step: "cost_cap", spent_usd: cost.spentUsd, cap_usd: capUsd });
    return message;
  },
});
