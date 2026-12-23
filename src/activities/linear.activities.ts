import type { AgentSessionPort, WorkItemFacts, WorkItemPort } from "~/domain/runs/ports.js";
import type { AgentSessionRole } from "~/domain/runs/agent-session.js";
import { sessionProgressLine, type SessionPulseReader } from "~/domain/runs/session-pulse.js";
import type { Redactor } from "~/telemetry/redaction.js";

export interface LinearActivityDependencies {
  agentSession: AgentSessionPort;
  workItems: WorkItemPort;
  /** docs/specs/run-failure-detail.md. An error post holds error text, so it is redacted. */
  redactor: Redactor;
  /** Issue 242. The session pulses of the factory floor. Absent in a test that records none. */
  pulses?: SessionPulseReader | undefined;
}

export const createLinearActivities = (dependencies: LinearActivityDependencies) => ({
  acknowledgeSession: (input: { sessionId: string; message: string }): Promise<void> =>
    dependencies.agentSession.acknowledge(input.sessionId, input.message),
  postProgress: (input: { sessionId: string; message: string }): Promise<void> =>
    dependencies.agentSession.progress(input.sessionId, input.message),
  /**
   * Issue 242, DI-21.571. One line while a long agent session runs, so Linear does not mark the agent
   * session as stale. A pulse that cannot be read leaves only the time, because the post matters more.
   */
  async postSessionProgress(input: { tenantId: string; runId: string; sessionId: string; role: AgentSessionRole; minutes: number }): Promise<void> {
    const pulse = (await dependencies.pulses?.newest(input.tenantId, input.runId, input.role).catch(() => null)) ?? null;
    await dependencies.agentSession.progress(input.sessionId, sessionProgressLine({ role: input.role, minutes: input.minutes, pulse, now: new Date() }));
  },
  postElicitation: (input: { sessionId: string; question: string }): Promise<void> =>
    dependencies.agentSession.elicit(input.sessionId, input.question),
  postFinalResponse: (input: { sessionId: string; body: string }): Promise<void> =>
    dependencies.agentSession.respond(input.sessionId, input.body),
  postError: (input: { sessionId: string; message: string }): Promise<void> =>
    dependencies.agentSession.fail(input.sessionId, dependencies.redactor.redactText(input.message)),
  /**
   * SDD section 28. The agent session webhook carries no label, so the cap needs a read against
   * the Linear API. An issue that no longer exists, and a transport fault the retry policy has
   * already exhausted, both yield no label, and the Run then runs at its Project default. The
   * cap must never invent a label it did not see.
   */
  async fetchWorkItemFacts(input: { sessionId: string; issueId: string }): Promise<WorkItemFacts> {
    return await dependencies.workItems.facts(input.sessionId, input.issueId);
  },
});
