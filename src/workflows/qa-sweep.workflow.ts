import { CancellationScope, condition, isCancellation, log, ParentClosePolicy, proxyActivities, sleep, startChild, workflowInfo } from "@temporalio/workflow";
import { WorkflowExecutionAlreadyStartedError } from "@temporalio/common";
import type { Activities, HeartbeatActivities } from "~/activities/index.js";
import { qaIssuesWorkflowId, RECHECK_DURATION_MS, SWEEP_DURATION_MS, SWEEP_LANES, utcDayStart, type SweepTrigger } from "../domain/qa-sweep/qa-sweep.js";
import { SANDBOX_SLOT_UNAVAILABLE_TYPE } from "../domain/runs/sandbox-slot-error.js";
import { messageOf, SESSION_STARTS, SLOT_POLL_MS, withSandbox } from "./sandbox-slot.js";

const prepare = proxyActivities<HeartbeatActivities>({
  startToCloseTimeout: "1 hour",
  heartbeatTimeout: "2 minutes",
  retry: { maximumAttempts: 3, initialInterval: "1 minute" },
});

/** Each call holds one sandbox and stores its run, so a retry goes on from the last one. */
const checks = proxyActivities<HeartbeatActivities>({
  startToCloseTimeout: "1 hour",
  heartbeatTimeout: "2 minutes",
  retry: { maximumAttempts: 3, nonRetryableErrorTypes: [SANDBOX_SLOT_UNAVAILABLE_TYPE] },
});

/** An agent session costs money and is not idempotent, so it runs once. */
const sessions = proxyActivities<HeartbeatActivities>({
  startToCloseTimeout: "90 minutes",
  heartbeatTimeout: "2 minutes",
  retry: { maximumAttempts: 1 },
});

const record = proxyActivities<Activities>({ startToCloseTimeout: "2 minutes", retry: { maximumAttempts: 5 } });

/** A lane asks again after this time, also when no other session ended. */
const WAIT_LIMIT = "10 minutes";
/** The days that the issues over the daily cap wait. The next sweep starts the wait again. */
const MAX_ISSUE_DAYS = 30;
const DAY_MS = 24 * 60 * 60_000;

/**
 * docs/specs/qa-finding-recheck.md. The issue of one finding. When the default branch moved since the
 * proof, Factoree repeats the check there first. `by`: the person who asked for the issue. Only a
 * "recheck" answer reaches the new steps, so an older history replays.
 */
const settleIssue = async (findingId: string, by?: string): Promise<Awaited<ReturnType<typeof record.createQaIssue>> | "ended"> => {
  const owner = workflowInfo().workflowId;
  const request = { findingId, owner, ...(by === undefined ? {} : { by }) };
  const first = await record.createQaIssue(request);
  if (first !== "recheck") return first;
  const end = (reason: string | null): Promise<void> => CancellationScope.nonCancellable(() => record.endQaRecheck({ findingId, owner, reason }));
  const scope = new CancellationScope({ cancellable: true, timeout: RECHECK_DURATION_MS });
  let step: "issue" | "ended";
  try {
    step = await scope.run(async () => {
      for (;;) {
        const next = await withSandbox(() => checks.recheckQaFinding({ findingId, owner }));
        if (next !== "again") return next;
      }
    });
  } catch (error) {
    if (!isCancellation(error)) {
      log.warn("a QA finding was not checked again", { finding_id: findingId, error: messageOf(error) });
      await end(`Factoree could not repeat the check. ${messageOf(error)}`);
      return "ended";
    }
    const stopped = CancellationScope.current().consideredCancelled;
    await end(stopped ? "The re-check was cancelled." : "Factoree got no sandbox for the re-check in 12 hours.");
    if (stopped) throw error;
    return "ended";
  }
  if (step !== "issue") return "ended";
  try {
    return await record.createQaIssue({ ...request, checked: true });
  } catch (error) {
    // The finding shows why Linear refused the issue.
    await end(null);
    throw error;
  }
};

/** docs/specs/qa-finding-recheck.md. "Create issue" of a person on a proven finding. */
export const qaRecheckWorkflow = async (input: { findingId: string; by: string }): Promise<void> => {
  const { findingId, by } = input;
  try {
    await settleIssue(findingId, by);
  } catch (error) {
    if (isCancellation(error)) throw error;
    log.warn("the issue of a QA finding was not created", { finding_id: findingId, error: messageOf(error) });
  } finally {
    // The request of the person opened the re-check, so it ends here whatever came of it.
    await CancellationScope.nonCancellable(() => record.endQaRecheck({ findingId, owner: workflowInfo().workflowId, reason: null }));
  }
};

/** docs/specs/qa-sweep.md. The work of one sweep. It returns why no more sessions started, or null when no area was left. */
const sweep = async (sweepId: string): Promise<string | null> => {
  try {
    await prepare.syncQaIssues({ sweepId });
  } catch (error) {
    if (isCancellation(error)) throw error;
    // An issue whose end Factoree did not read counts as open until the next sweep.
    log.warn("the issue states of a QA sweep did not read", { sweep_id: sweepId, error: messageOf(error) });
  }
  const findings = [...(await prepare.prepareQaSweep({ sweepId })).findingIds];
  /** The explorers that can still add a finding, and the sessions that ended. */
  let [exploring, ended] = [0, 0];
  let stopped = false;
  let reason: string | null = null;

  /** Runs one session, and once more when a run took its sandbox. Null when it gave no result. */
  const run = async <T>(first: string, session: (sessionId: string) => Promise<T | "taken">): Promise<T | null> => {
    try {
      for (let sessionId: string | null = first; sessionId !== null; ) {
        const id: string = sessionId;
        let result: T | "taken";
        try {
          result = await withSandbox(() => session(id));
        } catch (error) {
          if (isCancellation(error)) throw error;
          log.warn("a session of a QA sweep failed", { sweep_id: sweepId, session_id: id, error: messageOf(error) });
          await record.failQaSession({ sessionId: id, reason: messageOf(error) });
          return null;
        }
        if (result !== "taken") return result;
        await sleep(SLOT_POLL_MS);
        sessionId = await record.startQaSessionAgain({ sessionId: id, maxStarts: SESSION_STARTS });
      }
      return null;
    } finally {
      ended += 1;
    }
  };

  const waitForSession = async (seen: number): Promise<void> => {
    await condition(() => findings.length > 0 || ended !== seen, WAIT_LIMIT);
  };

  const prove = async (findingId: string): Promise<void> => {
    let step: Awaited<ReturnType<typeof checks.replayQaFinding>> = "again";
    try {
      while (step === "again") step = await withSandbox(() => checks.replayQaFinding({ sweepId, findingId }));
    } catch (error) {
      if (isCancellation(error)) throw error;
      log.warn("a QA finding was not repeated", { sweep_id: sweepId, finding_id: findingId, error: messageOf(error) });
      await record.failQaFinding({ findingId, reason: messageOf(error) });
      return;
    }
    if (step === "refute") {
      for (;;) {
        const seen = ended;
        const refuter = await record.claimQaRefuter({ sweepId, findingId });
        if (refuter === null) return;
        if (refuter !== "wait") {
          await run(refuter.sessionId, (sessionId) => sessions.refuteQaFinding({ sessionId }));
          break;
        }
        await condition(() => ended !== seen, WAIT_LIMIT);
      }
    }
    await settleIssue(findingId);
  };

  const lane = async (): Promise<void> => {
    for (;;) {
      const findingId = findings.shift();
      if (findingId !== undefined) {
        try {
          await prove(findingId);
        } catch (error) {
          // One finding never ends the sweep. The next sweep takes it again.
          if (isCancellation(error)) throw error;
          log.warn("a QA finding was not settled", { sweep_id: sweepId, finding_id: findingId, error: messageOf(error) });
        }
        continue;
      }
      if (stopped) {
        if (exploring === 0) return;
        await condition(() => findings.length > 0 || exploring === 0);
        continue;
      }
      const seen = ended;
      const work = await record.nextQaWork({ sweepId });
      if (work.kind === "none") {
        stopped = true;
        reason ??= work.reason;
      } else if (work.kind === "wait") {
        await waitForSession(seen);
      } else if (work.kind === "map") {
        await run(work.sessionId, (sessionId) => sessions.mapQaAreas({ sessionId }));
      } else {
        exploring += 1;
        try {
          const found = await run(work.sessionId, (sessionId) => sessions.exploreQaArea({ sessionId }));
          if (found !== null) findings.push(...found.findingIds);
        } finally {
          exploring -= 1;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: SWEEP_LANES }, lane));
  return reason;
};

/** docs/specs/qa-sweep.md. One QA sweep of a product, from its Temporal Schedule or "Run now". */
export const qaSweepWorkflow = async (input: { tenantId: string; productId: string; trigger: SweepTrigger }): Promise<void> => {
  const claimed = await record.claimQaSweep(input);
  if (claimed === null) return;
  const { sweepId } = claimed;
  const finish = (status: "finished" | "failed", reason: string | null): Promise<void> =>
    CancellationScope.nonCancellable(() => record.finishQaSweep({ sweepId, status, reason }));
  // The scope throws the cancellation of its activities when the time is over.
  const scope = new CancellationScope({ cancellable: true, timeout: SWEEP_DURATION_MS });
  try {
    await finish("finished", await scope.run(() => sweep(sweepId)));
  } catch (error) {
    if (isCancellation(error)) {
      const timedOut = !CancellationScope.current().consideredCancelled;
      await finish(timedOut ? "finished" : "failed", timedOut ? "The sweep ended after 12 hours. The next sweep goes on." : "The sweep was cancelled.");
      if (!timedOut) throw error;
    } else {
      log.warn("the QA sweep failed", { sweep_id: sweepId, error: messageOf(error) });
      await finish("failed", messageOf(error));
    }
  }
  if ((await record.waitingQaIssues({ productId: input.productId })).length === 0) return;
  try {
    await startChild(qaIssuesWorkflow, { workflowId: qaIssuesWorkflowId(input.productId), args: [{ productId: input.productId }], parentClosePolicy: ParentClosePolicy.ABANDON });
  } catch (error) {
    // The running workflow takes these findings too.
    if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
  }
};

/** docs/specs/qa-sweep.md, "Issue and fix". The findings over the daily cap get their issues on the next days. */
export const qaIssuesWorkflow = async (input: { productId: string }): Promise<void> => {
  for (let day = 0; day < MAX_ISSUE_DAYS; day += 1) {
    for (const findingId of await record.waitingQaIssues(input)) {
      try {
        if ((await settleIssue(findingId)) === "waiting") break;
      } catch (error) {
        if (isCancellation(error)) throw error;
        log.warn("the issue of a QA finding was not created", { finding_id: findingId, error: messageOf(error) });
      }
    }
    if ((await record.waitingQaIssues(input)).length === 0) return;
    const at = new Date();
    await sleep(utcDayStart(at).getTime() + DAY_MS + 60_000 - at.getTime());
  }
};
