import type { RetroRunExport } from "~/domain/retro/retro-export.js";
import type { FailureClassEvidence } from "./failure-classes.js";
import type { MetricRun } from "./metrics.js";

/**
 * docs/specs/self-retro.md, DI-21.434. One shared run as the self retro reads it: the retro export,
 * plus the human corrections of Factoree. Every text is a redacted record Factoree wrote itself.
 */
export interface SelfRunExport extends Omit<RetroRunExport, "verifyCommands"> {
  /** The work item the run belongs to, so a pattern counts work items. Follow-up runs share it. */
  workItem: string;
  /** The prompt version of each agent execution of the run. */
  promptVersions: string[];
  /** The human touches of the run, by kind, as the Results page counts them. */
  humanTouches: Array<{ kind: string; at: string }>;
  /** The "Needs your attention" items of the last proof pack. */
  needsAttention: string[];
  /** The review app findings that the finding triage dropped, with the reason. */
  triageDrops: Array<{ author: string; place: string; body: string; reason: string }>;
  /** The human decisions on the pull requests of the run: request-changes reviews, mentions, Linear replies. */
  humanDecisions: Array<{ kind: string; at: string; text: string }>;
}

/** A dismissed finding and why, for the self retro: a human said a proposal was wrong. */
export interface DismissalExport {
  source: "retro" | "self";
  kind: string;
  title: string;
  /** The reason the admin gave. A tenant retro dismissal holds none. */
  reason: string | null;
  at: string | null;
}

export const failureEvidenceOf = (run: SelfRunExport): FailureClassEvidence => ({
  failureReason: run.failureReason,
  events: run.events,
  repairCauses: run.events.flatMap((event) => {
    if (event.kind !== "repair_started" || event.detail === null || typeof event.detail !== "object") return [];
    const cause = (event.detail as { reason?: unknown }).reason;
    return typeof cause === "string" ? [cause] : [];
  }),
  hungRoles: run.sessions.filter((session) => session.outcome === "hung").map((session) => session.role),
});

export const metricRunOf = (run: SelfRunExport): MetricRun => {
  const costs = run.sessions.flatMap((session) => (session.costUsd === null ? [] : [session.costUsd]));
  return {
    id: run.id,
    status: run.status,
    repairCount: run.repairCount,
    hungSessions: run.sessions.filter((session) => session.outcome === "hung").length,
    costUsd: costs.length === 0 ? null : costs.reduce((sum, cost) => sum + cost, 0),
    humanTouches: run.humanTouches.length,
    factoreeVersion: run.factoreeVersion,
    factoreeCommit: run.factoreeCommit,
    endedAt: run.completedAt,
    promptVersions: run.promptVersions,
    evidence: failureEvidenceOf(run),
  };
};

/** The texts of a run that the outward scrub compares the prose with: ticket, comments, transcripts, tool output. */
export const scrubSourcesOf = (run: SelfRunExport, extra: { ticket: readonly string[]; transcripts: readonly string[] }): string[] => [
  ...(run.workItemTitle === null ? [] : [run.workItemTitle]),
  ...extra.ticket,
  ...(run.followUpReply === null ? [] : [run.followUpReply]),
  ...run.events.flatMap((event) => [event.message, JSON.stringify(event.detail ?? null)]),
  ...run.reviewFindings.flatMap((finding) => [finding.description, finding.decisionReason]),
  ...run.needsAttention,
  ...run.triageDrops.flatMap((drop) => [drop.body, drop.reason]),
  ...run.humanDecisions.map((decision) => decision.text),
  ...extra.transcripts,
];
