import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from "prom-client";

export const registry = new Registry();
collectDefaultMetrics({ register: registry });

export interface ActiveRunCount {
  tenantId: string;
  productId: string;
  count: number;
}

let activeRunsSource: { read: () => Promise<ActiveRunCount[]>; onError: (error: unknown) => void } | undefined;

/** docs/specs/worker-health-and-metrics.md. The worker names the store `factoree_active_runs` reads. */
export const setActiveRunsSource = (read: () => Promise<ActiveRunCount[]>, onError: (error: unknown) => void): void => {
  activeRunsSource = { read, onError };
};

// Every metric now carries a Product id, because the Project entity no longer exists.
const labelNames = ["tenant_id", "product_id"] as const;

export const metrics = {
  registry,
  runsStarted: new Counter({
    name: "factoree_runs_started_total",
    help: "Runs started",
    labelNames,
    registers: [registry],
  }),
  runsReady: new Counter({
    name: "factoree_runs_ready_total",
    help: "Runs that reached READY_FOR_HUMAN",
    labelNames,
    registers: [registry],
  }),
  runsReported: new Counter({
    name: "factoree_runs_reported_total",
    help: "L0 and L1 Runs that posted their report and ended REPORTED",
    labelNames,
    registers: [registry],
  }),
  // docs/specs/pr-feedback-loop.md. PR follow-up runs that answered questions and pushed nothing.
  runsAnswered: new Counter({
    name: "factoree_runs_answered_total",
    help: "PR follow-up Runs that answered every human decision and ended ANSWERED",
    labelNames,
    registers: [registry],
  }),
  // docs/specs/draft-of-failed-run.md. A draft keeps its failure, so a failed run counted once in
  // runsFailed counts here too when a human asks for its draft.
  runsDraftPublished: new Counter({
    name: "factoree_runs_draft_published_total",
    help: "Failed Runs whose last patch Factoree published as a draft pull request (DRAFT_PUBLISHED)",
    labelNames,
    registers: [registry],
  }),
  runsFailed: new Counter({
    name: "factoree_runs_failed_total",
    help: "Runs that reached a failure state",
    // SDD section 67 requires a normalized category. The reason stays, because an operator
    // needs the exact rule. The category groups the reasons an operator acts on the same way.
    labelNames: [...labelNames, "reason", "category"],
    registers: [registry],
  }),
  runsCancelled: new Counter({
    name: "factoree_runs_cancelled_total",
    help: "Runs that were cancelled",
    labelNames,
    registers: [registry],
  }),
  runDuration: new Histogram({
    name: "factoree_run_duration_seconds",
    help: "Run duration in seconds",
    labelNames,
    buckets: [30, 60, 300, 900, 1800, 3600, 5400],
    registers: [registry],
  }),
  // docs/specs/worker-health-and-metrics.md, DI-21.248. The gauge reads the run table at each scrape,
  // so it survives a restart and a second replica. Only the worker sets a source. The API has none,
  // and its scrape holds no sample of this gauge.
  activeRuns: new Gauge({
    name: "factoree_active_runs",
    help: "Runs that are not in a terminal state",
    labelNames,
    registers: [registry],
    async collect() {
      if (activeRunsSource === undefined) return;
      const { read, onError } = activeRunsSource;
      let rows: ActiveRunCount[];
      try {
        rows = await read();
      } catch (error) {
        // A stale count is a wrong number, so the gauge has no sample. The scrape keeps every other metric.
        this.reset();
        onError(error);
        return;
      }
      // One synchronous replace after the read, so two scrapes at once never see a half-set gauge.
      this.reset();
      for (const row of rows) this.set({ tenant_id: row.tenantId, product_id: row.productId }, row.count);
    },
  }),
  implementationDuration: new Histogram({
    name: "factoree_implementation_duration_seconds",
    help: "Implementer duration in seconds",
    labelNames: [...labelNames, "runner"],
    buckets: [10, 30, 60, 300, 900, 1800, 3600],
    registers: [registry],
  }),
  sandboxesCreated: new Counter({
    name: "factoree_sandboxes_created_total",
    help: "Sandboxes created",
    labelNames: [...labelNames, "adapter"],
    registers: [registry],
  }),
  sandboxesDestroyed: new Counter({
    name: "factoree_sandboxes_destroyed_total",
    help: "Sandboxes destroyed",
    labelNames: ["adapter", "reason"],
    registers: [registry],
  }),
  humanInterventions: new Counter({
    name: "factoree_human_interventions_total",
    help: "Human interventions such as elicitation answers and stop requests",
    labelNames,
    registers: [registry],
  }),
  verificationDuration: new Histogram({
    name: "factoree_verification_duration_seconds",
    help: "Deterministic verification duration in seconds",
    labelNames,
    buckets: [5, 15, 60, 180, 600, 1800],
    registers: [registry],
  }),
  refinementDuration: new Histogram({
    name: "factoree_refinement_duration_seconds",
    help: "Refinement duration in seconds",
    labelNames,
    buckets: [0.01, 0.1, 1, 5, 30],
    registers: [registry],
  }),
  contextResolutionDuration: new Histogram({
    name: "factoree_context_resolution_duration_seconds",
    help: "Context resolution duration in seconds",
    labelNames,
    buckets: [1, 5, 15, 60, 300, 900],
    registers: [registry],
  }),
  validationContractDuration: new Histogram({
    name: "factoree_validation_contract_duration_seconds",
    help: "Validation Contract build and freeze duration in seconds",
    labelNames,
    buckets: [0.01, 0.1, 1, 5, 30],
    registers: [registry],
  }),
  contextConflicts: new Counter({
    name: "factoree_context_conflicts_total",
    help: "Context conflicts recorded on a Context Contract",
    labelNames: [...labelNames, "resolution"],
    registers: [registry],
  }),
  validationDuration: new Histogram({
    name: "factoree_validation_duration_seconds",
    help: "User validation duration in seconds",
    labelNames,
    buckets: [0.1, 1, 5, 30, 120, 600],
    registers: [registry],
  }),
  reviewDuration: new Histogram({
    name: "factoree_review_duration_seconds",
    help: "Independent review duration in seconds",
    labelNames,
    buckets: [0.1, 1, 5, 30, 120, 600],
    registers: [registry],
  }),
  publishDuration: new Histogram({
    name: "factoree_publish_duration_seconds",
    help: "Publication duration in seconds",
    labelNames,
    buckets: [0.1, 1, 5, 30, 120, 600],
    registers: [registry],
  }),
  // docs/specs/webhook-recovery.md, DI-21.257. The result is GitHub's answer to the request: sent or refused.
  webhookRedeliveries: new Counter({
    name: "factoree_webhook_redeliveries_total",
    help: "GitHub App webhook redeliveries that the worker requested, by event and result",
    labelNames: ["event", "result"],
    registers: [registry],
  }),
  repairs: new Counter({
    name: "factoree_repairs_total",
    help: "Repair attempts started",
    labelNames: [...labelNames, "reason"],
    registers: [registry],
  }),
};
