import type { PrismaClient } from "@prisma/client";
import type { AgentSessionRole } from "~/domain/runs/agent-session.js";
import { TOOL_KINDS, type SessionPulse, type SessionPulseReader, type SessionPulseRecorder, type ToolKind } from "~/domain/runs/session-pulse.js";
import { parseRetroSessionRunId } from "~/domain/retro/retro-settings.js";
import { parseErrorSandboxRunId } from "~/domain/error-watch/error-watch.js";
import { parseQaSandboxRunId } from "~/domain/qa-sweep/qa-sweep.js";
import { isTestReviewSandboxRunId } from "~/domain/test-review/test-review.js";

const SETUP_OWNER = "setup:";
const SELF_RETRO_OWNER = "self-retro:";

/**
 * docs/specs/factory-floor.md. The `session_pulse` table. A setup session runs under the run id
 * `setup:<setupId>`, so the owner names the setup there and the run everywhere else.
 */
export class PrismaSessionPulseStore implements SessionPulseRecorder, SessionPulseReader {
  constructor(private readonly prisma: PrismaClient) {}

  async newest(tenantId: string, runId: string, role: AgentSessionRole): ReturnType<SessionPulseReader["newest"]> {
    const row = await this.prisma.sessionPulse.findFirst({ where: { tenantId, runId, role }, orderBy: { createdAt: "desc" } });
    if (row === null) return null;
    const toolKind: ToolKind = TOOL_KINDS.find((kind) => kind === row.toolKind) ?? "think";
    return { toolKind, lastOutputAt: row.lastOutputAt, at: row.createdAt };
  }

  async record(pulse: SessionPulse): Promise<void> {
    // docs/specs/self-retro.md. A self retro session has no figure on the factory floor.
    // docs/specs/test-review.md. Neither has a session of a test review.
    if (pulse.owner.startsWith(SELF_RETRO_OWNER) || isTestReviewSandboxRunId(pulse.owner)) return;
    const setup = pulse.owner.startsWith(SETUP_OWNER);
    // docs/specs/retro-agent.md. A retro session runs under `retro:<retroId>:<productId>`.
    const retro = parseRetroSessionRunId(pulse.owner);
    // docs/specs/error-watch.md. An investigator session runs under `error-watch:<investigationId>:<part>`.
    const investigationId = parseErrorSandboxRunId(pulse.owner)?.investigationId ?? null;
    const investigation =
      investigationId === null ? null : await this.prisma.errorInvestigation.findUnique({ where: { id: investigationId }, select: { productId: true } });
    if (investigationId !== null && investigation === null) return;
    // docs/specs/qa-sweep.md. A session of a sweep runs under `qa-sweep:<sweepId>:<sessionId>`.
    const qaSessionId = parseQaSandboxRunId(pulse.owner)?.part ?? null;
    const qaSession = qaSessionId === null ? null : await this.prisma.qaSession.findUnique({ where: { id: qaSessionId }, select: { productId: true } });
    if (qaSessionId !== null && qaSession === null) return;
    await this.prisma.sessionPulse.create({
      data: {
        tenantId: pulse.tenantId,
        runId: setup || retro !== null || investigationId !== null || qaSessionId !== null ? null : pulse.owner,
        setupId: setup ? pulse.owner.slice(SETUP_OWNER.length) : null,
        retroId: retro?.retroId ?? null,
        investigationId,
        qaSessionId,
        productId: retro?.productId ?? investigation?.productId ?? qaSession?.productId ?? null,
        role: pulse.role,
        toolKind: pulse.toolKind,
        lastOutputAt: pulse.lastOutputAt,
        createdAt: pulse.at,
      },
    });
  }
}
