import { CancellationScope, condition, continueAsNew, defineQuery, defineSignal, isCancellation, log, proxyActivities, setHandler, startChild, uuid4, workflowInfo } from "@temporalio/workflow";
import type { HeartbeatActivities } from "~/activities/index.js";
import type { PastRunCheck, PastRunChecks } from "../domain/benchmark/benchmark.js";
import { BENCHMARK_LANES, benchmarkRunId, benchmarkTrialWorkflowId } from "../domain/benchmark/benchmark.js";
import { readStopRequest, type StopRequest } from "../domain/runs/run-stop.js";
import { stopSignal } from "./agent-run.workflow.js";
import { activities } from "./agent-run/activities.js";
import { CostCapReached, Run, RunControl, RunEnded, type RunEnding } from "./agent-run/run.js";
import { runAttempts } from "./agent-run/stages/attempts.js";
import { Workspace } from "./agent-run/stages/preparation.js";
import { releaseMemo } from "./release.js";
import { messageOf, SLOT_POLL_MS } from "./sandbox-slot.js";

const steps = proxyActivities<HeartbeatActivities>({
  startToCloseTimeout: "30 minutes",
  heartbeatTimeout: "2 minutes",
  retry: { maximumAttempts: 3, initialInterval: "10 seconds" },
});

/** The steps that a benchmark of hours or days must not lose to one short outage. */
const lasting = proxyActivities<HeartbeatActivities>({
  startToCloseTimeout: "30 minutes",
  heartbeatTimeout: "2 minutes",
  retry: { maximumAttempts: 12, initialInterval: "10 seconds", maximumInterval: "10 minutes" },
});

/** How many past runs Factoree reads at once. */
const CHECK_LANES = 4;

export const stopBenchmarkSignal = defineSignal("stopBenchmark");
export const pastRunChecksQuery = defineQuery<PastRunChecks>("pastRunChecks");

const eachOf = async <T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> => {
  const left = [...items];
  const lane = async (): Promise<void> => {
    for (let item = left.shift(); item !== undefined; item = left.shift()) await work(item);
  };
  await Promise.all(Array.from({ length: CHECK_LANES }, lane));
};

const checkPastRun = async (tenantId: string, runId: string): Promise<PastRunCheck> => {
  try {
    return await steps.checkPastRun({ tenantId, runId });
  } catch (error) {
    if (isCancellation(error)) throw error;
    return { runId, qualifies: false, reason: `Factoree could not read the input of the run again: ${messageOf(error)}` };
  }
};

/** docs/specs/benchmark.md. Checks which runs of the last 60 days can take part. The page reads each result as it comes. */
export const benchmarkCheckWorkflow = async (input: { tenantId: string; productId: string }): Promise<void> => {
  const state: PastRunChecks = { checks: [], done: false };
  setHandler(pastRunChecksQuery, () => state);
  const { refused, open } = await steps.listPastRuns(input);
  state.checks.push(...refused);
  await eachOf(open, async (runId) => {
    state.checks.push(await checkPastRun(input.tenantId, runId));
  });
  state.done = true;
};

/** A trial posts nothing, and no person reads its failure in Linear. */
const TRIAL_ENDING: RunEnding = { failureNote: "", draftOnInternalError: false, silent: true };

const runTrial = async (runId: string, control: RunControl): Promise<void> => {
  const brief = await steps.openBenchmarkTrial({ runId });
  if (brief.kind === "refused") {
    await activities.completeRun({ tenantId: brief.tenantId, runId, status: "FAILED_CONFIGURATION", failureReason: "CONFIGURATION_INVALID", failureMessage: brief.reason, completedAt: new Date(Date.now()).toISOString() });
    return;
  }
  const run = new Run(runId, brief.input, control, TRIAL_ENDING);
  try {
    await run.enter("RECEIVED", { startedAt: new Date(Date.now()).toISOString() });
    await run.checkpoint();
    run.factoreeDecisions.push(...brief.decisions);
    const { base, goal } = brief;
    const workspace = new Workspace(run, brief.prepare, null, (input) => input, false, [base], goal);
    workspace.openSpec = brief.openSpec;
    await run.enter("PREPARING");
    await workspace.prepare(workspace.workInput(false));
    await run.checkpoint();
    const verified = await runAttempts(run, {
      workspace,
      context: { document: brief.contextDocument, requiredContext: brief.requiredContext, primary: { slug: base.slug, sha: base.sha } },
      validation: { document: brief.validationDocument },
      brief: { goal, contextContract: brief.contextDocument, constraints: brief.constraints, unchecked: [], forYourEye: [], edges: [] },
      initialFindings: [],
      earlyReview: null,
      trial: { deniedHosts: [brief.githubHost] },
    });
    if (verified.changedFiles.length === 0) await run.fail("EMPTY_PATCH", "The implementer changed no file.");
    if (verified.validationUnstableOnly) await run.fail("VALIDATION_BLOCKED", "A stored check gave two answers for the same change, so it proves nothing.");
    await run.succeed();
  } catch (error) {
    if (error instanceof RunEnded) return;
    if (error instanceof CostCapReached) await run.endAtCostCap(error);
    else await run.failInternally(error);
  }
};

/** docs/specs/benchmark.md. One start of a trial: the implementer, the stored checks and the review, and nothing after them. */
export const benchmarkTrialWorkflow = async (input: { runId: string }): Promise<void> => {
  const { runId } = input;
  const control = new RunControl();
  control.runId = runId;
  setHandler(stopSignal, (request?: StopRequest) => {
    if (!control.stopRequested) control.stopRequest = readStopRequest(request);
    control.stopRequested = true;
  });
  let fault: string | null = null;
  try {
    await runTrial(runId, control);
  } catch (error) {
    fault = messageOf(error);
    log.warn("a trial of a benchmark failed", { run_id: runId, error: fault });
  }
  await CancellationScope.nonCancellable(() => lasting.finishBenchmarkTrial({ runId, fault }));
};

/**
 * docs/specs/benchmark.md. One benchmark. It starts a trial when the store and the sandbox providers permit
 * one, and at most `BENCHMARK_LANES` run at once. `checked` is true after a continue-as-new.
 */
export const benchmarkWorkflow = async (input: { benchmarkId: string; checked?: boolean }): Promise<void> => {
  const { benchmarkId } = input;
  let stopped = false;
  setHandler(stopBenchmarkSignal, () => {
    stopped = true;
  });

  const live = new Set<string>();
  let ended = 0;
  /** Why the result of a trial could not be stored. Its trial reads "running" for ever, so the benchmark ends. */
  let unsettled: string | null = null;
  const trial = async (runId: string): Promise<void> => {
    try {
      const child = await startChild(benchmarkTrialWorkflow, { workflowId: benchmarkTrialWorkflowId(runId), args: [{ runId }], memo: releaseMemo() });
      void condition(() => stopped || !live.has(runId))
        .then(() => (live.has(runId) ? child.signal(stopSignal) : undefined))
        .catch(() => undefined);
      await child.result();
    } catch (error) {
      log.warn("the workflow of a trial failed", { run_id: runId, error: messageOf(error) });
      await CancellationScope.nonCancellable(() => lasting.finishBenchmarkTrial({ runId, fault: messageOf(error) })).catch((failure: unknown) => {
        unsettled = messageOf(failure);
      });
    } finally {
      live.delete(runId);
      ended += 1;
    }
  };

  /** Why no more trials started, or null when none was left. `again` asks for a new history. */
  const runTrials = async (): Promise<{ again: boolean; reason: string | null }> => {
    let reason: string | null = null;
    for (;;) {
      if (unsettled !== null) throw new Error(`Factoree could not store the result of a trial: ${String(unsettled)}`);
      if (stopped || workflowInfo().continueAsNewSuggested) break;
      if (live.size >= BENCHMARK_LANES) {
        await condition(() => live.size < BENCHMARK_LANES || stopped);
        continue;
      }
      const seen = ended;
      const runId = benchmarkRunId(uuid4());
      const next = await lasting.startBenchmarkTrial({ benchmarkId, runId });
      if (next.kind === "started") {
        live.add(runId);
        void trial(runId);
      } else if (next.kind === "end") {
        reason = next.reason;
        break;
      } else if (next.kind === "wait") {
        await condition(() => ended !== seen || stopped, SLOT_POLL_MS);
      } else {
        // A running trial that loses its sandbox opens again.
        if (live.size === 0 && ended === seen) return { again: false, reason: null };
        await condition(() => ended !== seen || stopped);
      }
    }
    await condition(() => live.size === 0);
    return { again: !stopped && reason === null, reason };
  };

  const finish = (status: "finished" | "stopped" | "failed", reason: string | null): Promise<void> =>
    CancellationScope.nonCancellable(() => lasting.finishBenchmark({ benchmarkId, status, reason }));
  let result: { again: boolean; reason: string | null };
  try {
    if (input.checked !== true) {
      const benchmark = await activities.readBenchmark({ benchmarkId });
      if (benchmark === null) return;
      await eachOf(benchmark.pastRuns, async (pastRun) => {
        const check = await checkPastRun(benchmark.tenantId, pastRun.runId);
        if (!check.qualifies) await activities.refusePastRun({ pastRunId: pastRun.id, reason: check.reason });
      });
    }
    result = await runTrials();
  } catch (error) {
    log.warn("the benchmark failed", { benchmark_id: benchmarkId, error: messageOf(error) });
    stopped = true;
    await CancellationScope.nonCancellable(() => condition(() => live.size === 0));
    await finish("failed", isCancellation(error) ? "The benchmark was cancelled." : messageOf(error));
    if (isCancellation(error)) throw error;
    return;
  }
  if (result.again) await continueAsNew<typeof benchmarkWorkflow>({ benchmarkId, checked: true });
  else await finish(stopped ? "stopped" : "finished", result.reason);
};
