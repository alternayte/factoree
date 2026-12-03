/**
 * docs/specs/live-matrix.md, docs/specs/change-sets.md. The change-set scenario: one issue that names
 * a provider and its consumer.
 *
 * The run must reach READY_FOR_HUMAN with one pull request in each fixture, each body linking the
 * other, and the proof pack must list both targets with their base SHAs. The driver then merges
 * the provider: the issue stays open. It merges the consumer: the issue moves to Done.
 */
import { delegate, MINUTE, RUN_TIMEOUT_MS, waitForEnd, waitForNewRun, waitUntil, watchFor } from "../context.js";
import { changeSetDescription, FIXTURE, FIXTURE_CONSUMER, liveToken } from "../fixtures.js";
import { pullRequestOf } from "../github.js";
import { issueAttachmentUrls, issueStateType } from "../linear.js";
import type { Scenario } from "../scenario.js";

const TWO_PULL_REQUESTS = { slug: "change-sets", line: 1 };
const DONE_AFTER_EVERY_MERGE = { slug: "change-sets", line: 6 };

export const changeSet = (): Scenario => ({
  name: "change-set",
  rows: [TWO_PULL_REQUESTS, DONE_AFTER_EVERY_MERGE],
  repositories: [FIXTURE, FIXTURE_CONSUMER],
  credentials: [],
  precheck: () => Promise.resolve([]),
  async run(context, record) {
    const token = liveToken();
    const issue = await delegate(context, {
      title: `Factoree live change-set ${token}`,
      description: changeSetDescription(token),
      l3: true,
    });
    record.evidence(issue.identifier);
    const run = await waitForEnd(context, (await waitForNewRun(context, issue, [], 5 * MINUTE)).id, RUN_TIMEOUT_MS);
    if (run.status !== "READY_FOR_HUMAN") throw new Error(`run ${run.id} ended ${run.status}: ${run.failureMessage ?? ""}`);

    const targets = [FIXTURE, FIXTURE_CONSUMER].map((repository) => {
      const target = run.targets.find((candidate) => candidate.repositoryFullName === repository);
      const pull = target?.pullRequestUrl === null || target?.pullRequestUrl === undefined ? null : pullRequestOf(target.pullRequestUrl);
      return { repository, url: target?.pullRequestUrl ?? null, number: pull?.number ?? null, baseSha: target?.baseSha ?? null };
    });
    for (const target of targets) if (target.number !== null) record.evidence(`${target.repository}#${target.number}`);
    const [provider, consumer] = targets as [(typeof targets)[number], (typeof targets)[number]];
    const bodies = await Promise.all(
      targets.map(async (target) => (target.number === null ? "" : ((await context.driver.pullRequest(target.repository, target.number)).body ?? ""))),
    );
    const linked = provider.url !== null && consumer.url !== null && bodies[0]?.includes(consumer.url) === true && bodies[1]?.includes(provider.url) === true;
    const listed = targets.every((target) =>
      run.proofPackDocument?.targetResults.some((result) => result.repository === target.repository && result.baseSha === target.baseSha && target.baseSha !== null),
    );
    record.row(
      TWO_PULL_REQUESTS,
      targets.every((target) => target.number !== null) && linked && listed,
      `pull requests ${targets.map((target) => target.url ?? `none in ${target.repository}`).join(", ")}; ${linked ? "each body links the other" : "a body does not link the other"}; ${listed ? "the proof pack lists both targets with their base SHAs" : "the proof pack misses a target or its base SHA"}`,
    );
    if (provider.number === null || consumer.number === null) return;

    const attachments = await issueAttachmentUrls(context.linear, issue.id);
    const attachedBoth = targets.every((target) => attachments.some((url) => target.url !== null && url.startsWith(target.url)));
    await context.driver.mergePullRequest(FIXTURE, provider.number);
    context.log(`Merged the provider ${FIXTURE}#${provider.number}.`);
    const doneEarly = await watchFor(3 * MINUTE, async () => ((await issueStateType(context.linear, issue.id)) === "completed" ? true : null));
    await context.driver.mergePullRequest(FIXTURE_CONSUMER, consumer.number);
    context.log(`Merged the consumer ${FIXTURE_CONSUMER}#${consumer.number}.`);
    const done = await waitUntil(`${issue.identifier} moving to Done`, 10 * MINUTE, async () =>
      (await issueStateType(context.linear, issue.id)) === "completed" ? true : null,
    ).catch(() => false);
    record.row(
      DONE_AFTER_EVERY_MERGE,
      attachedBoth && doneEarly === null && done,
      `${attachedBoth ? "the issue shows one attachment per pull request" : "an attachment is missing"}; ${doneEarly === null ? "the issue stayed open after the provider merged" : "the issue moved to Done before the consumer merged"}; ${done ? "it moved to Done after the last merge" : "it did not move to Done"}`,
    );
  },
});
