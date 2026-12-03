/**
 * docs/specs/live-matrix.md. What every live scenario shares: the install, the accounts, the
 * fixture product, the issues the scenario created, and the waits. A scenario acts as the human
 * through Linear and GitHub, and asserts from Factoree's records through the administration API.
 */
import type { LinearClient } from "@linear/sdk";
import type { FactoreeApi, Product, RunDetail, SandboxProviderView } from "./factoree-api.js";
import { BASE_TAG, FIXTURE, MAIN } from "./fixtures.js";
import type { GitHub } from "./github.js";
import { pullRequestOf } from "./github.js";
import { cancelIssue, delegateIssue, type LiveIssue } from "./linear.js";

export interface LiveContext {
  api: FactoreeApi;
  linear: LinearClient;
  /** The driver account: it resets and cleans the fixtures. */
  driver: GitHub;
  teamId: string;
  workspaceId: string;
  product: Product;
  factoreeUserId: string;
  /** The id of the risk cap label that caps a work item at L3. */
  l3LabelId: string;
  providers: SandboxProviderView[];
  /** The issues the scenario created, which the cleanup cancels. */
  issues: LiveIssue[];
  /** Every run the scenario saw, which the cleanup stops when it has not ended. */
  runIds: Set<string>;
  /** Prints one progress line. */
  log: (line: string) => void;
}

export const POLL_MS = 15_000;
export const MINUTE = 60_000;
/** A run from delegation to its end. */
export const RUN_TIMEOUT_MS = 60 * MINUTE;

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class WaitTimeout extends Error {}

/** A deliberate end of a wait: the awaited state can no longer come, such as a run that ended otherwise. */
export class WaitAbandoned extends Error {}

/**
 * Polls `probe` until it returns a value, or throws WaitTimeout naming `what`. A probe error is
 * transient, such as a network fault or a 502 of the install during a deploy: it is logged and the
 * poll goes on until the deadline (DI-21.400). Only WaitAbandoned ends the wait at once.
 */
export const waitUntil = async <T>(what: string, timeoutMs: number, probe: () => Promise<T | null | undefined>): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const value = await probe();
      if (value !== null && value !== undefined) return value;
    } catch (error) {
      if (error instanceof WaitAbandoned) throw error;
      process.stderr.write(`[${new Date().toISOString()}] ${what || "a watch"}: a poll failed, the wait goes on: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    if (Date.now() > deadline) throw new WaitTimeout(`${what} did not happen within ${Math.round(timeoutMs / MINUTE)} minutes`);
    await sleep(POLL_MS);
  }
};

/** Polls for `ms` and returns the first value `probe` gives, or null when it gave none. */
export const watchFor = async <T>(ms: number, probe: () => Promise<T | null | undefined>): Promise<T | null> => {
  try {
    return await waitUntil("", ms, probe);
  } catch (error) {
    if (error instanceof WaitTimeout) return null;
    throw error;
  }
};

/** Creates and delegates one fixture issue. `l3` adds the risk cap label, so the run opens a pull request that does not merge. */
export const delegate = async (context: LiveContext, input: { title: string; description: string; l3: boolean }): Promise<LiveIssue> => {
  const issue = await delegateIssue(context.linear, {
    teamId: context.teamId,
    factoreeUserId: context.factoreeUserId,
    title: input.title,
    description: input.description,
    labelIds: input.l3 ? [context.l3LabelId] : [],
  });
  context.issues.push(issue);
  context.log(`Delegated ${issue.identifier}: ${input.title}`);
  return issue;
};

const isRunOf = (workItemUrl: string | null, issue: LiveIssue): boolean =>
  workItemUrl !== null && (workItemUrl === issue.url || new RegExp(`/issue/${issue.identifier}(/|$)`).test(workItemUrl));

/** The runs of one work item, newest first, the follow-up runs included. */
export const runsOf = async (context: LiveContext, issue: LiveIssue): Promise<string[]> => {
  const { items } = await context.api.runs(context.workspaceId, context.product.id);
  const ids = items.filter((run) => isRunOf(run.workItemUrl, issue)).map((run) => run.id);
  for (const id of ids) context.runIds.add(id);
  return ids;
};

/** Waits for a run of the issue that `known` does not hold, and returns its detail. */
export const waitForNewRun = async (context: LiveContext, issue: LiveIssue, known: string[], timeoutMs: number): Promise<RunDetail> => {
  const id = await waitUntil(`a new run of ${issue.identifier}`, timeoutMs, async () =>
    (await runsOf(context, issue)).find((candidate) => !known.includes(candidate)),
  );
  return context.api.run(context.workspaceId, id);
};

export const waitForStatus = async (
  context: LiveContext,
  runId: string,
  statuses: string[],
  timeoutMs: number,
  onPoll?: (run: RunDetail) => void,
): Promise<RunDetail> =>
  waitUntil(`run ${runId} reaching ${statuses.join(" or ")}`, timeoutMs, async () => {
    const run = await context.api.run(context.workspaceId, runId);
    onPoll?.(run);
    if (statuses.includes(run.status)) return run;
    if (run.terminal) throw new WaitAbandoned(`run ${runId} ended ${run.status} (${run.failureReason ?? "no reason"}: ${run.failureMessage ?? ""})`);
    return null;
  });

export const waitForEnd = async (context: LiveContext, runId: string, timeoutMs = RUN_TIMEOUT_MS, onPoll?: (run: RunDetail) => void): Promise<RunDetail> =>
  waitUntil(`run ${runId} ending`, timeoutMs, async () => {
    const run = await context.api.run(context.workspaceId, runId);
    onPoll?.(run);
    return run.terminal ? run : null;
  });

/** The first pull request of a run that ended READY_FOR_HUMAN, with its repository and number. */
export const pullRequestOfRun = (run: RunDetail, repository = FIXTURE): { repository: string; number: number; url: string } => {
  const url = run.targets.find((target) => target.repositoryFullName === repository)?.pullRequestUrl ?? null;
  const parsed = url === null ? null : pullRequestOf(url);
  if (url === null || parsed === null) throw new Error(`run ${run.id} names no pull request in ${repository}`);
  return { ...parsed, url };
};

/** Moves the main branch of each fixture to the tag live-base, so an earlier pass changes nothing. */
export const resetFixtures = async (context: LiveContext, repositories: string[]): Promise<void> => {
  for (const repository of repositories) {
    const base = await context.driver.tagCommit(repository, BASE_TAG);
    if (base === null) throw new Error(`${repository} has no tag ${BASE_TAG}`);
    await context.driver.resetBranch(repository, MAIN, base);
    context.log(`Reset ${repository} ${MAIN} to ${BASE_TAG} (${base.slice(0, 7)}).`);
  }
};

/**
 * Stops each run of the scenario that has not ended, closes every open pull request of the
 * fixtures and deletes its branch, and cancels the scenario's issues. Each step runs even when an
 * earlier one fails, and the failures come back as lines.
 */
export const cleanUp = async (context: LiveContext, repositories: string[]): Promise<string[]> => {
  const problems: string[] = [];
  const attempt = async (what: string, step: () => Promise<unknown>): Promise<void> => {
    try {
      await step();
    } catch (error) {
      problems.push(`${what}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  for (const issue of context.issues) await attempt(`list the runs of ${issue.identifier}`, () => runsOf(context, issue));
  for (const runId of context.runIds) {
    await attempt(`stop run ${runId}`, async () => {
      const run = await context.api.run(context.workspaceId, runId);
      if (!run.terminal) await context.api.stopRun(context.workspaceId, runId);
    });
  }
  for (const repository of repositories) {
    await attempt(`close the pull requests of ${repository}`, async () => {
      for (const pull of await context.driver.openPullRequests(repository)) {
        await context.driver.closePullRequest(repository, pull.number);
        if (pull.head.repo?.full_name === repository) await context.driver.deleteBranch(repository, pull.head.ref);
      }
    });
  }
  for (const issue of context.issues) await attempt(`cancel ${issue.identifier}`, () => cancelIssue(context.linear, context.teamId, issue.id));
  return problems;
};

