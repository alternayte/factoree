/**
 * docs/specs/live-matrix.md, docs/specs/pr-review-merge-and-deploy.md. The bring-current scenario: a
 * push to main that conflicts with an open Factoree pull request.
 *
 * A run opens a pull request at L3 that adds the proof file. The driver then adds the same file
 * with other content on main, so GitHub shows the pull request as conflicting. Factoree must bring
 * the branch current: a merge commit after a check sprite passes, or a PR follow-up run when the
 * merge conflicts. Either way the head ends up holding main, and the pull request merges cleanly.
 */
import { delegate, MINUTE, pullRequestOfRun, RUN_TIMEOUT_MS, waitForEnd, waitForNewRun, waitUntil, watchFor } from "../context.js";
import { FIXTURE, fixtureDescription, liveToken, MAIN, PROOF_FILE } from "../fixtures.js";
import type { Scenario } from "../scenario.js";

const BRING_CURRENT = { slug: "pr-review-merge-and-deploy", line: 4 };

export const bringCurrent = (): Scenario => ({
  name: "bring-current",
  rows: [BRING_CURRENT],
  repositories: [FIXTURE],
  credentials: [],
  precheck: () => Promise.resolve([]),
  async run(context, record) {
    const token = liveToken();
    const issue = await delegate(context, {
      title: `Factoree live bring-current ${token}`,
      description: fixtureDescription(token, FIXTURE),
      l3: true,
    });
    record.evidence(issue.identifier);
    const origin = await waitForEnd(context, (await waitForNewRun(context, issue, [], 5 * MINUTE)).id, RUN_TIMEOUT_MS);
    if (origin.status !== "READY_FOR_HUMAN") throw new Error(`the first run ended ${origin.status}: ${origin.failureMessage ?? ""}`);
    const pull = pullRequestOfRun(origin);
    record.evidence(`${pull.repository}#${pull.number}`);
    const headBefore = (await context.driver.pullRequest(FIXTURE, pull.number)).head.sha;

    const pushed = await context.driver.putFile(FIXTURE, PROOF_FILE, MAIN, `base change ${token}\n`, `live: conflict with ${issue.identifier}`);
    context.log(`Pushed a conflicting commit ${pushed.slice(0, 7)} to ${MAIN}.`);
    // GitHub computes mergeability after a push. The conflict shows as the state "dirty".
    const conflicted = await watchFor(10 * MINUTE, async () => {
      const current = await context.driver.pullRequest(FIXTURE, pull.number);
      return current.mergeable_state === "dirty" || current.head.sha !== headBefore ? current.mergeable_state : null;
    });

    const current = await waitUntil(`${FIXTURE}#${pull.number} holding ${pushed.slice(0, 7)} and merging cleanly`, RUN_TIMEOUT_MS, async () => {
      const candidate = await context.driver.pullRequest(FIXTURE, pull.number);
      if (candidate.head.sha === headBefore || candidate.mergeable !== true) return null;
      return (await context.driver.contains(FIXTURE, pushed, candidate.head.sha)) ? candidate : null;
    }).catch(() => null);
    const parents = current === null ? [] : await context.driver.commitParents(FIXTURE, current.head.sha);
    record.row(
      BRING_CURRENT,
      conflicted === "dirty" && current !== null,
      `after the push GitHub showed ${conflicted ?? "no state change"}; ${current === null ? "the head never held main with a clean merge" : `head ${current.head.sha.slice(0, 7)} holds ${pushed.slice(0, 7)}, ${parents.length} parents, mergeable`}`,
    );
  },
});
