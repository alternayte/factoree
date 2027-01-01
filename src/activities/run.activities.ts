import type { FactoreeDecision } from "~/domain/runs/factoree-decision.js";
import { isBackgroundRunId } from "~/domain/runs/background-run.js";
import { workItemSha256 } from "~/domain/benchmark/past-run.js";
import type { Logger } from "~/telemetry/logger.js";
import type { Redactor } from "~/telemetry/redaction.js";
import type { CreateRunInput, RunRepository } from "~/domain/runs/run-repository.js";
import type { RunFailureReason, RunStatus } from "~/domain/runs/run-status.js";
import type { AgentSessionPort } from "~/domain/runs/ports.js";
import type { RunSlotClaim, RunSlots } from "~/domain/runs/run-slots.js";
import { metrics } from "~/telemetry/metrics.js";
import { FAULT_KINDS, recordRunEvent, type RunEventRecorder } from "~/domain/diagnostics/run-event.js";
import { isTerminalRunStatus } from "~/domain/runs/run-status.js";
import { failureCategoryOf } from "~/domain/runs/failure-category.js";
import { mergeOrderOf, type MergeOrder, type TargetEdge } from "~/domain/runs/merge-order.js";
import { buildInfo } from "~/config/build-info.js";

export interface RunActivityDependencies {
  runs: RunRepository;
  /** docs/specs/release-0-1-0.md, DI-15.13. The maxConcurrentRuns slots of each Product. */
  slots: RunSlots;
  logger: Logger;
  agentSession: AgentSessionPort;
  /** docs/specs/run-failure-detail.md. A failure message holds error text, so it is redacted. */
  redactor: Redactor;
  /** docs/specs/run-diagnostics.md. A repair start and the end of a run write run events. */
  events?: RunEventRecorder | undefined;
}

export const createRunActivities = (dependencies: RunActivityDependencies) => ({
  /**
   * docs/specs/blocked-by-wait.md, DI-21.90. A released run adopts the row its delegation wrote, and counts
   * as created, because its work starts now. A row that ended before this workflow started, as a
   * waiting run a stop cancelled, answers `ended`, and the workflow ends with it.
   */
  async createRun(
    input: Omit<CreateRunInput, "workItemSha256"> & { workItemDescription?: string },
  ): Promise<{ runId: string; created: boolean; adopted?: boolean; ended?: boolean; status?: RunStatus }> {
    // docs/specs/retro-agent.md, DI-21.410. The run records the release and commit of this worker.
    const factoreeBuild = { version: buildInfo.version, commit: buildInfo.commit };
    // docs/specs/benchmark.md. A benchmark reads the ticket again and compares it with this hash.
    const { workItemDescription, ...fields } = input;
    const ticketSha256 = workItemDescription === undefined || input.workItemTitle === undefined ? null : workItemSha256(input.workItemTitle, workItemDescription);
    const adoptedRun = await dependencies.runs.adoptWaiting(input.temporalWorkflowId, factoreeBuild, ticketSha256);
    // docs/specs/retro-agent.md. The reply is human text, so it is stored redacted.
    const stored = {
      ...fields,
      factoreeBuild,
      workItemSha256: ticketSha256,
      ...(input.followUpReply === undefined || input.followUpReply === null ? {} : { followUpReply: dependencies.redactor.redactText(input.followUpReply) }),
    };
    const { run, created } = adoptedRun === null ? await dependencies.runs.createIfAbsent(stored) : { run: adoptedRun, created: true };
    if (!created && isTerminalRunStatus(run.status)) {
      dependencies.logger.info("run already ended before its workflow started", {
        tenant_id: run.tenantId,
        run_id: run.id,
        workflow_id: run.temporalWorkflowId,
        status: run.status,
        step: "receive",
      });
      return { runId: run.id, created, ended: true, status: run.status };
    }
    if (created) {
      metrics.runsStarted.inc({ tenant_id: input.tenantId, product_id: input.productId });
    }
    dependencies.logger.info("run received", {
      tenant_id: run.tenantId,
      product_id: run.productId,
      run_id: run.id,
      workflow_id: run.temporalWorkflowId,
      step: "receive",
      ...(adoptedRun === null ? {} : { adopted: "waiting_for_blockers" }),
    });
    return { runId: run.id, created, ...(adoptedRun === null ? {} : { adopted: true }) };
  },

  async setRunStatus(input: {
    runId: string;
    status: RunStatus;
    startedAt?: string;
    /** SDD section 42. The number of repairs the Run has started. */
    repairCount?: number;
    /**
     * SDD section 42 and section 62. The stage that asked for this repair. Three stages can ask
     * for one, so the metric must name the right stage. The default keeps an older caller
     * correct. `AGENT_HUNG` is the resume of a hung Implementer session, which
     * docs/specs/agent-session-usage-and-hangs.md charges to the repair budget.
     */
    repairReason?: "VERIFICATION" | "VALIDATION" | "REVIEW" | "AGENT_HUNG" | "SECRET";
  }): Promise<void> {
    const run = await dependencies.runs.updateStatus(input.runId, input.status, {
      ...(input.startedAt === undefined ? {} : { startedAt: new Date(input.startedAt) }),
      ...(input.repairCount === undefined ? {} : { repairCount: input.repairCount }),
    });
    if (input.status === "REPAIRING") {
      // SDD section 62. The counter belongs in the activity, not in the workflow, because a
      // workflow must stay deterministic. docs/specs/benchmark.md. A trial is no run in the metrics.
      if (!isBackgroundRunId(run.id)) {
        metrics.repairs.inc({
          tenant_id: run.tenantId,
          product_id: run.productId,
          reason: input.repairReason ?? "VERIFICATION",
        });
      }
      const repair = input.repairCount ?? 0;
      const reason = input.repairReason ?? "VERIFICATION";
      await recordRunEvent(dependencies.events, {
        tenantId: run.tenantId,
        subject: { runId: run.id },
        stage: "REPAIRING",
        attempt: repair,
        role: "implementer",
        kind: "repair_started",
        message:
          reason === "AGENT_HUNG"
            ? `Factoree resumes the hung implementer as repair ${String(repair)}.`
            : reason === "SECRET"
              ? `Factoree starts repair ${String(repair)}, because the patch adds a secret.`
              : `Factoree starts repair ${String(repair)} after the ${reason.toLowerCase()} stage failed.`,
        detail: { repair, reason },
        idempotencyKey: `run:${run.id}:repair:${String(repair)}`,
      });
    }
  },

  /**
   * docs/specs/release-0-1-0.md, DI-15.13. Grants the Run a slot of its Product before PREPARING,
   * or writes QUEUED and reports how many Runs are ahead. The workflow polls it while it waits.
   */
  async claimRunSlot(input: { runId: string }): Promise<RunSlotClaim> {
    const claim = await dependencies.slots.claim(input.runId);
    dependencies.logger.info(claim.granted ? "run slot granted" : "run queued", {
      run_id: input.runId,
      step: "queue",
      ...(claim.granted ? {} : { ahead: claim.ahead }),
    });
    return claim;
  },

  /** docs/specs/waiting-slot.md. A Run that waits for an answer gives back its run slot and its unused sandbox slots. */
  async giveBackRunSlots(input: { runId: string }): Promise<void> {
    await dependencies.slots.giveBack(input.runId);
    dependencies.logger.info("the run gave back its slots while it waits for an answer", { run_id: input.runId, step: "human_wait" });
  },

  /**
   * SDD section 28. Refinement caps the autonomy level. The Run row is created before Refinement
   * runs, so the capped level reaches the row here.
   */
  async setRunAutonomyLevel(input: {
    tenantId: string;
    runId: string;
    autonomyLevel: string;
  }): Promise<void> {
    await dependencies.runs.setAutonomyLevel(input.tenantId, input.runId, input.autonomyLevel);
  },

  async completeRun(input: {
    tenantId: string;
    runId: string;
    status: RunStatus;
    failureReason?: RunFailureReason;
    /** docs/specs/run-visibility.md. The sentence the human read. Absent in an older history. */
    failureMessage?: string;
    /** The final response a REPORTED or ANSWERED run posts. Absent in an older history. */
    finalResponse?: string;
    completedAt: string;
    /** DI-21.56. The total wait for a run slot or a sandbox slot. Absent in an older history. */
    waitedMs?: number;
    /** docs/specs/benchmark.md. The messages and answers that people sent to the run. Absent in an older history. */
    humanMessages?: number;
  }): Promise<void> {
    const before = await dependencies.runs.findById(input.tenantId, input.runId);
    const alreadyTerminal = before !== null && isTerminalRunStatus(before.status);
    // SDD section 67. The category is derived from the reason, never supplied by the caller.
    const failureCategory =
      input.failureReason === undefined ? undefined : failureCategoryOf(input.failureReason);
    const run = await dependencies.runs.updateStatus(input.runId, input.status, {
      ...(input.failureReason === undefined ? {} : { failureReason: input.failureReason }),
      ...(failureCategory === undefined ? {} : { failureCategory }),
      ...(input.failureMessage === undefined ? {} : { failureMessage: dependencies.redactor.redactText(input.failureMessage) }),
      ...(input.finalResponse === undefined ? {} : { finalResponse: dependencies.redactor.redactText(input.finalResponse) }),
      completedAt: new Date(input.completedAt),
      ...(input.waitedMs === undefined ? {} : { waitedMs: Math.max(0, Math.round(input.waitedMs)) }),
      ...(input.humanMessages === undefined ? {} : { humanMessages: input.humanMessages }),
    });
    const labels = { tenant_id: run.tenantId, product_id: run.productId };
    const completedAt = run.completedAt ?? new Date(input.completedAt);
    // An activity retry after a successful write must not count the terminal state twice.
    if (!alreadyTerminal && !isBackgroundRunId(run.id)) {
      metrics.runDuration.observe(labels, Math.max(0, completedAt.getTime() - run.createdAt.getTime() - (input.waitedMs ?? 0)) / 1000);
      if (input.status === "READY_FOR_HUMAN") metrics.runsReady.inc(labels);
      else if (input.status === "REPORTED") metrics.runsReported.inc(labels);
      else if (input.status === "ANSWERED") metrics.runsAnswered.inc(labels);
      else if (input.status === "CANCELLED") metrics.runsCancelled.inc(labels);
      else
        metrics.runsFailed.inc({
          ...labels,
          reason: input.failureReason ?? "UNKNOWN",
          category: failureCategory ?? "INTERNAL",
        });
    }
    // docs/specs/run-diagnostics.md. The end of the run, linked to its newest fault. The status the
    // run held before this write is the stage it ended in.
    const failed = input.status !== "READY_FOR_HUMAN" && input.status !== "REPORTED" && input.status !== "ANSWERED" && input.status !== "CANCELLED";
    if (!alreadyTerminal && dependencies.events !== undefined) {
      const cause = failed ? await dependencies.events.store.newest(run.tenantId, { runId: run.id }, FAULT_KINDS).catch(() => null) : null;
      await recordRunEvent(dependencies.events, {
        tenantId: run.tenantId,
        subject: { runId: run.id },
        stage: before?.status ?? input.status,
        attempt: run.repairCount ?? 0,
        role: null,
        kind: "run_ended",
        message: input.failureMessage ?? `The run ended ${input.status}.`,
        detail: { status: input.status, reason: input.failureReason ?? null, lastStatus: before?.status ?? null, causeEventId: cause?.id ?? null },
        idempotencyKey: `run:${run.id}:ended`,
      });
    }
    dependencies.logger.info("run completed", {
      tenant_id: run.tenantId,
      product_id: run.productId,
      run_id: run.id,
      step: "complete",
      status: input.status,
    });
  },

  /**
   * Specification section 10. Records the repository target the workflow selected. A Version 1
   * Run has one target.
   */
  async recordRunTarget(input: {
    tenantId: string;
    runId: string;
    repositoryId: string;
    selectionReason: string;
  }): Promise<string> {
    const target = await dependencies.runs.createRunTarget(input);
    dependencies.logger.info("run target recorded", {
      tenant_id: input.tenantId,
      run_id: input.runId,
      step: "target_selection",
    });
    return target.id;
  },

  /**
   * Specification section 14. Records the per-target facts of one RunTarget as they become
   * known: the base SHA after context resolution, the patch hash and commit SHA after
   * publication, and the pull request URL once the pull request exists.
   */
  async recordRunTargetFacts(input: {
    tenantId: string;
    runId: string;
    repositoryId: string;
    baseSha?: string;
    patchSha256?: string;
    commitSha?: string;
    pullRequestUrl?: string;
  }): Promise<void> {
    const { tenantId, runId, repositoryId, ...patch } = input;
    await dependencies.runs.updateRunTarget(tenantId, runId, repositoryId, patch);
  },

  /**
   * docs/specs/change-sets.md, DI-21.141. Records the edges the refiner cited between the targets
   * of the run, and the merge order they give: providers before consumers, no place for a target
   * no edge names, and no place at all for a cycle. Answers the order for the decision.
   */
  async recordRunTargetEdges(input: { tenantId: string; runId: string; edges: TargetEdge[] }): Promise<MergeOrder> {
    const targets = await dependencies.runs.listRunTargets(input.tenantId, input.runId);
    const idOf = (repository: string): string | undefined =>
      targets.find((target) => target.repositoryFullName.toLowerCase() === repository.toLowerCase())?.repositoryId;
    const edges = input.edges.flatMap((edge) => {
      const providerRepositoryId = idOf(edge.provider);
      const consumerRepositoryId = idOf(edge.consumer);
      return providerRepositoryId === undefined || consumerRepositoryId === undefined
        ? []
        : [{ providerRepositoryId, consumerRepositoryId, file: edge.file, line: edge.line }];
    });
    const order = mergeOrderOf(
      targets.map((target) => target.repositoryFullName),
      input.edges.filter((edge) => idOf(edge.provider) !== undefined && idOf(edge.consumer) !== undefined),
    );
    const places =
      order.kind === "ordered"
        ? order.places.flatMap((entry) => {
            const repositoryId = idOf(entry.repository);
            return repositoryId === undefined ? [] : [{ repositoryId, place: entry.place }];
          })
        : [];
    await dependencies.runs.recordTargetEdges(input.tenantId, input.runId, edges, places);
    dependencies.logger.info("run target edges recorded", {
      tenant_id: input.tenantId,
      run_id: input.runId,
      step: "target_edges",
      edges: edges.length,
      order: order.kind,
    });
    return order;
  },

  /**
   * Specification section 10. Posts the Linear notice that names the confident target and its
   * reason. The notice reaches the Run's own agent session. The activity resolves the session
   * id from the Run record.
   */
  /**
   * docs/specs/own-proposals-and-parallel-runs.md. Records a proposal Factoree took without asking.
   * The workflow posts it to Linear apart from this record, so a Linear fault never loses it.
   */
  async recordDecision(input: { tenantId: string; runId: string; decision: FactoreeDecision }): Promise<void> {
    const redact = (text: string): string => dependencies.redactor.redactText(text);
    // The run page shows the record, and an agent can write a part of it.
    await dependencies.runs.appendDecision(input.tenantId, input.runId, {
      ...input.decision,
      statement: redact(input.decision.statement),
      reason: redact(input.decision.reason),
    });
  },

  /**
   * Issue #157, DI-21.370. Records that the triage of the findings human decisions reference did
   * not run, so the run goes on with no verdict. A second call writes no second row.
   */
  async recordTriageSkipped(input: { tenantId: string; runId: string; stage: string; findings: number; reason: string }): Promise<void> {
    await recordRunEvent(dependencies.events, {
      tenantId: input.tenantId,
      subject: { runId: input.runId },
      stage: input.stage,
      attempt: 0,
      role: "reviewer",
      kind: "triage_skipped",
      message: `Factoree could not triage the ${String(input.findings)} ${input.findings === 1 ? "finding" : "findings"} that human decisions reference, so the run went on without a verdict. ${input.reason}`,
      detail: { findings: input.findings, reason: input.reason },
      idempotencyKey: `run:${input.runId}:triage-skipped`,
    });
  },
});
