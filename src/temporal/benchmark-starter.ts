import { WorkflowExecutionAlreadyStartedError, WorkflowIdReusePolicy, WorkflowNotFoundError, type Client } from "@temporalio/client";
import { benchmarkCheckWorkflowId, benchmarkWorkflowId, type PastRunChecks } from "~/domain/benchmark/benchmark.js";
import { benchmarkCheckWorkflow, benchmarkWorkflow, pastRunChecksQuery, stopBenchmarkSignal } from "~/workflows/benchmark.workflow.js";

/** docs/specs/benchmark.md. Starts and stops the workflows of the benchmarks. */
export interface BenchmarkStarter {
  /** Checks the past runs of a product. A check that runs already goes on. */
  startCheck(product: { tenantId: string; productId: string }): Promise<void>;
  /** The newest check of the product with its start, or null when Temporal holds none. */
  checks(productId: string): Promise<(PastRunChecks & { startedAt: Date }) | null>;
  start(benchmarkId: string): Promise<void>;
  /** False when no workflow of the benchmark runs. */
  stop(benchmarkId: string): Promise<boolean>;
}

export const createBenchmarkStarter = (client: Client, taskQueue: string): BenchmarkStarter => ({
  async startCheck(product) {
    try {
      await client.workflow.start(benchmarkCheckWorkflow, { taskQueue, workflowId: benchmarkCheckWorkflowId(product.productId), workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE, args: [product] });
    } catch (error) {
      if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    }
  },

  async checks(productId) {
    const handle = client.workflow.getHandle(benchmarkCheckWorkflowId(productId));
    try {
      const { startTime, status } = await handle.describe();
      const state = await handle.query(pastRunChecksQuery);
      // A check that an operator ended in Temporal checks no more runs.
      return { ...state, done: state.done || status.name !== "RUNNING", startedAt: startTime };
    } catch (error) {
      if (error instanceof WorkflowNotFoundError) return null;
      throw error;
    }
  },

  async start(benchmarkId) {
    await client.workflow.start(benchmarkWorkflow, { taskQueue, workflowId: benchmarkWorkflowId(benchmarkId), args: [{ benchmarkId }] });
  },

  async stop(benchmarkId) {
    try {
      await client.workflow.getHandle(benchmarkWorkflowId(benchmarkId)).signal(stopBenchmarkSignal);
      return true;
    } catch (error) {
      if (error instanceof WorkflowNotFoundError) return false;
      throw error;
    }
  },
});
