/**
 * docs/specs/live-matrix.md, docs/specs/pr-review-merge-and-deploy.md,
 * docs/specs/egress-honesty-and-issue-status.md. The l4-merge-deploy scenario: the merge gate and
 * both deploy outcomes.
 *
 * The fixture product runs at L4, and the ruleset of the fixture needs a passing check. A first
 * issue opens a pull request with auto-merge on. It merges after the check passes, the issue moves
 * to Done with the pull request attached, and the deploy workflow deploys to production. A second
 * issue adds the file the deploy workflow fails on. Its deploy fails, the issue moves back from
 * Done with the job log link, and the reply "revert this" starts a follow-up run.
 */
import type { ProofPackDeploy } from "~/domain/evidence/proof-pack.js";
import {
  delegate,
  MINUTE,
  pullRequestOfRun,
  RUN_TIMEOUT_MS,
  runsOf,
  sleep,
  WaitAbandoned,
  waitForEnd,
  waitForNewRun,
  waitUntil,
  type LiveContext,
} from "../context.js";
import type { RunDetail } from "../factoree-api.js";
import { DEPLOY_ENVIRONMENT, DEPLOY_WORKFLOW, FAIL_DEPLOY_FILE, FIXTURE, fixtureDescription, liveToken, BASE_TAG, MAIN } from "../fixtures.js";
import { agentPosts, issueAttachmentUrls, issueStateType, replyInSession, type LiveIssue } from "../linear.js";
import type { Scenario } from "../scenario.js";

const DEPLOY_SUCCESS = { slug: "pr-review-merge-and-deploy", line: 8 };
const DEPLOY_FAILURE = { slug: "pr-review-merge-and-deploy", line: 9 };
const MERGE_MOVES_ISSUE = { slug: "egress-honesty-and-issue-status", line: 5 };

/** One L4 issue to its merge: the run, its pull request and the merge commit. */
const toMerge = async (
  context: LiveContext,
  issue: LiveIssue,
): Promise<{ run: RunDetail; number: number; url: string; autoMerge: boolean; draft: boolean; mergeCommit: string }> => {
  const run = await waitForEnd(context, (await waitForNewRun(context, issue, [], 5 * MINUTE)).id, RUN_TIMEOUT_MS);
  if (run.status !== "READY_FOR_HUMAN") throw new Error(`run ${run.id} of ${issue.identifier} ended ${run.status}: ${run.failureMessage ?? ""}`);
  const pull = pullRequestOfRun(run);
  const opened = await context.driver.pullRequest(FIXTURE, pull.number);
  const merged = await waitUntil(`${FIXTURE}#${pull.number} merging`, 30 * MINUTE, async () => {
    const current = await context.driver.pullRequest(FIXTURE, pull.number);
    if (current.state === "closed" && !current.merged) throw new WaitAbandoned(`${FIXTURE}#${pull.number} closed without a merge`);
    return current.merged ? current : null;
  });
  // A fast check lets GitHub merge before the first read, and a merged pull request reads
  // auto_merge as null, so the timeline event is the record that auto-merge was on.
  const autoMerge = opened.auto_merge !== null || (await context.driver.timelineEvents(FIXTURE, pull.number)).includes("auto_merge_enabled");
  return { run, number: pull.number, url: pull.url, autoMerge, draft: opened.draft, mergeCommit: merged.merge_commit_sha ?? "" };
};

/**
 * Reads the state type of an issue every few seconds from now until `stop`, so a move to Done and
 * back between two waits is still seen.
 */
const watchIssueStates = (context: LiveContext, issue: LiveIssue): { seen: Set<string>; stop: () => Promise<void> } => {
  const seen = new Set<string>();
  let running = true;
  const loop = (async () => {
    while (running) {
      const state = await issueStateType(context.linear, issue.id).catch(() => null);
      if (state !== null) seen.add(state);
      await sleep(5_000);
    }
  })();
  return {
    seen,
    stop: async () => {
      running = false;
      await loop;
    },
  };
};

/** The deploy of `sha` to production that the stored proof pack of the run records. */
const waitForDeploy = (context: LiveContext, runId: string, sha: string): Promise<ProofPackDeploy> =>
  waitUntil(`a ${DEPLOY_ENVIRONMENT} deploy of ${sha.slice(0, 7)} in the proof pack`, 30 * MINUTE, async () => {
    const run = await context.api.run(context.workspaceId, runId);
    return run.proofPackDocument?.afterPublication?.deploys.find((deploy) => deploy.environment === DEPLOY_ENVIRONMENT && deploy.sha === sha);
  });

export const l4MergeDeploy = (): Scenario => ({
  name: "l4-merge-deploy",
  rows: [DEPLOY_SUCCESS, DEPLOY_FAILURE, MERGE_MOVES_ISSUE],
  repositories: [FIXTURE],
  credentials: [],
  async precheck(context) {
    const missing: string[] = [];
    const rules = await context.driver.branchRules(FIXTURE, MAIN).catch(() => []);
    if (!rules.some((rule) => rule.type === "required_status_checks")) missing.push(`${FIXTURE} has no ruleset on ${MAIN} that needs a passing check.`);
    if ((await context.driver.repository(FIXTURE))?.allow_auto_merge !== true) missing.push(`${FIXTURE} does not allow auto-merge.`);
    if ((await context.driver.fileAt(FIXTURE, DEPLOY_WORKFLOW, BASE_TAG)) === null) {
      missing.push(`${FIXTURE} has no ${DEPLOY_WORKFLOW} at ${BASE_TAG}: a deploy to ${DEPLOY_ENVIRONMENT} on each push to ${MAIN} that fails when the commit holds ${FAIL_DEPLOY_FILE}.`);
    }
    return missing;
  },
  async run(context, record) {
    const token = liveToken();
    const good = await delegate(context, {
      title: `Factoree live l4-merge-deploy ${token}`,
      description: fixtureDescription(token, FIXTURE),
      l3: false,
    });
    record.evidence(good.identifier);
    const first = await toMerge(context, good);
    record.evidence(`${FIXTURE}#${first.number}`);

    const done = await waitUntil(`${good.identifier} moving to Done`, 10 * MINUTE, async () =>
      (await issueStateType(context.linear, good.id)) === "completed" ? true : null,
    ).catch(() => false);
    const attached = (await issueAttachmentUrls(context.linear, good.id)).some((url) => url.startsWith(first.url));
    record.row(
      MERGE_MOVES_ISSUE,
      done && attached && first.autoMerge && !first.draft,
      `${FIXTURE}#${first.number} opened ${first.draft ? "as a draft" : "ready"} with auto-merge ${first.autoMerge ? "on" : "off"} and merged; ${good.identifier} ${done ? "moved to Done" : "did not move to Done"}; ${attached ? "the pull request is attached" : "no attachment names the pull request"}`,
    );

    const success = await waitForDeploy(context, first.run.id, first.mergeCommit).catch(() => null);
    const posts = await agentPosts(context.linear, good.id);
    const posted = posts.some((post) => post.body.includes(DEPLOY_ENVIRONMENT) && post.body.includes(first.mergeCommit.slice(0, 7)));
    record.row(
      DEPLOY_SUCCESS,
      success?.state === "success" && posted,
      `the proof pack records ${success === null ? "no deploy" : `a ${success.state} deploy of ${success.sha.slice(0, 7)}`}; ${posted ? "the Linear session names" : "no Linear post names"} ${DEPLOY_ENVIRONMENT} with the commit`,
    );

    const bad = await delegate(context, {
      title: `Factoree live l4-merge-deploy failing deploy ${token}`,
      description: fixtureDescription(token, FIXTURE, FAIL_DEPLOY_FILE),
      l3: false,
    });
    record.evidence(bad.identifier);
    // The watch starts before the merge, so a quick Done and back is seen.
    const states = watchIssueStates(context, bad);
    let second: Awaited<ReturnType<typeof toMerge>>;
    let failure: ProofPackDeploy | null;
    try {
      second = await toMerge(context, bad);
      record.evidence(`${FIXTURE}#${second.number}`);
      const merged = second;
      failure = await waitUntil(`a failed ${DEPLOY_ENVIRONMENT} deploy of ${merged.mergeCommit.slice(0, 7)}`, 30 * MINUTE, async () =>
        (await context.api.run(context.workspaceId, merged.run.id)).proofPackDocument?.afterPublication?.deploys.find(
          (entry) => entry.environment === DEPLOY_ENVIRONMENT && entry.sha === merged.mergeCommit && entry.state === "failure",
        ),
      ).catch(() => null);
      await waitUntil(`${bad.identifier} moving back from Done`, 5 * MINUTE, async () =>
        (await issueStateType(context.linear, bad.id)) !== "completed" ? true : null,
      ).catch(() => false);
    } finally {
      await states.stop();
    }
    const sawDone = states.seen.has("completed");
    const movedBack = (await issueStateType(context.linear, bad.id)) !== "completed";
    const logPosted =
      failure?.logUrl !== null && failure?.logUrl !== undefined && (await agentPosts(context.linear, bad.id)).some((post) => post.body.includes(failure.logUrl ?? ""));

    const known = await runsOf(context, bad);
    await replyInSession(context.linear, bad.id, "revert this");
    const revert = await waitForNewRun(context, bad, known, 10 * MINUTE).catch(() => null);
    record.row(
      DEPLOY_FAILURE,
      failure !== null && sawDone && movedBack && logPosted && revert?.followUpOfRunId === second.run.id,
      `deploy ${failure === null ? "not recorded as failed" : "failed"}; ${bad.identifier} ${sawDone ? "was Done" : "was never seen Done"} and ${movedBack ? "moved back" : "stayed Done"}; ${logPosted ? "the job log link is posted" : "no post holds the job log link"}; "revert this" ${revert === null ? "started no run" : `started run ${revert.id.slice(0, 8)}`}`,
    );
  },
});
