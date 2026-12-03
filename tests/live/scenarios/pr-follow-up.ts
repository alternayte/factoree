/**
 * docs/specs/live-matrix.md, docs/specs/pr-review-merge-and-deploy.md, docs/specs/pr-feedback-loop.md.
 * The pr-follow-up scenario: human decisions on an open Factoree pull request.
 *
 * A run opens a pull request at L3. A second GitHub account with write access asks for a rename
 * in a "request changes" review, then in a mention, then asks a question. A third account with
 * read access mentions Factoree and gets no run. At the end no pull request of the fixture is open.
 */
import { delegate, MINUTE, pullRequestOfRun, RUN_TIMEOUT_MS, runsOf, waitForEnd, waitForNewRun, waitUntil, watchFor, type LiveContext } from "../context.js";
import type { RunDetail } from "../factoree-api.js";
import { FIXTURE, fixtureDescription, liveToken, PROOF_FILE } from "../fixtures.js";
import { GitHub } from "../github.js";
import type { LiveIssue } from "../linear.js";
import { PR_FOLLOW_UP_CREDENTIALS } from "../required-credentials.js";
import type { Scenario } from "../scenario.js";

const REVIEW_RENAME = { slug: "pr-review-merge-and-deploy", line: 2 };
const MENTION_RENAME = { slug: "pr-feedback-loop", line: 6 };
const MENTION_QUESTION = { slug: "pr-feedback-loop", line: 7 };
const NO_OPEN_PULL_REQUEST = { slug: "live-matrix", line: 2 };

const RENAMED = "factoree-live-renamed.md";
const MENTIONED = "factoree-live-mention.md";
/** How long a refused mention must start nothing. */
const REFUSAL_WATCH_MS = 5 * MINUTE;

/** A finding triage is a reviewer session at the start of a PR follow-up run, before any implementer session. */
const triaged = (run: RunDetail): boolean => {
  const ordered = [...run.sessions].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const firstImplementer = ordered.findIndex((session) => session.role === "implementer");
  return ordered.slice(0, firstImplementer === -1 ? ordered.length : firstImplementer).some((session) => session.role === "reviewer");
};

/** Waits for the first run of the work item that `known`, read before the trigger, does not hold, and for its end. */
const nextFollowUp = async (context: LiveContext, issue: LiveIssue, origin: string, known: string[]): Promise<RunDetail> => {
  const started = await waitForNewRun(context, issue, known, 30 * MINUTE);
  const run = await waitForEnd(context, started.id, RUN_TIMEOUT_MS);
  if (run.followUpOfRunId === null) throw new Error(`run ${run.id} of ${issue.identifier} is no follow-up run of ${origin}`);
  return run;
};

export const prFollowUp = (env: NodeJS.ProcessEnv): Scenario => {
  const writer = new GitHub(env.LIVE_GITHUB_WRITE_TOKEN ?? "");
  const reader = new GitHub(env.LIVE_GITHUB_READ_TOKEN ?? "");
  let appSlug = "";
  return {
    name: "pr-follow-up",
    rows: [REVIEW_RENAME, MENTION_RENAME, MENTION_QUESTION, NO_OPEN_PULL_REQUEST],
    repositories: [FIXTURE],
    credentials: PR_FOLLOW_UP_CREDENTIALS,
    async precheck(context) {
      const missing: string[] = [];
      const write = await writer.repository(FIXTURE).catch(() => null);
      if (write?.permissions?.push !== true) missing.push(`LIVE_GITHUB_WRITE_TOKEN: its account has no write access to ${FIXTURE}.`);
      const read = await reader.repository(FIXTURE).catch(() => null);
      if (read?.permissions?.pull !== true || read.permissions.push) {
        missing.push(`LIVE_GITHUB_READ_TOKEN: its account must read ${FIXTURE} and must not write it.`);
      }
      appSlug = (await context.api.installSettings()).github.appSlug ?? "";
      if (appSlug === "") missing.push("The install settings name no GitHub App slug, so a mention has no handle.");
      return missing;
    },
    async run(context, record) {
      const token = liveToken();
      const issue = await delegate(context, {
        title: `Factoree live pr-follow-up ${token}`,
        description: fixtureDescription(token, FIXTURE),
        l3: true,
      });
      record.evidence(issue.identifier);
      const origin = await waitForEnd(context, (await waitForNewRun(context, issue, [], 5 * MINUTE)).id);
      if (origin.status !== "READY_FOR_HUMAN") throw new Error(`the first run ended ${origin.status}: ${origin.failureMessage ?? ""}`);
      const pull = pullRequestOfRun(origin);
      record.evidence(`${pull.repository}#${pull.number}`);

      // A "request changes" review is a human decision: it starts a PR follow-up run with no triage.
      let head = (await context.driver.pullRequest(FIXTURE, pull.number)).head.sha;
      const reviewHead = head;
      const beforeReview = await runsOf(context, issue);
      await writer.requestChanges(FIXTURE, pull.number, `Rename \`${PROOF_FILE}\` to \`${RENAMED}\`. Keep its content.`);
      context.log("Requested changes as the write account.");
      const reviewRun = await nextFollowUp(context, issue, origin.id, beforeReview);
      const afterReview = await context.driver.pullRequest(FIXTURE, pull.number);
      const reviewFiles = await context.driver.pullRequestFiles(FIXTURE, pull.number);
      record.row(
        REVIEW_RENAME,
        afterReview.head.sha !== head && reviewFiles.includes(RENAMED) && !reviewFiles.includes(PROOF_FILE) && !triaged(reviewRun),
        `run ${reviewRun.id.slice(0, 8)} ended ${reviewRun.status}; head ${head.slice(0, 7)} -> ${afterReview.head.sha.slice(0, 7)}; files ${reviewFiles.join(", ")}; ${triaged(reviewRun) ? "a triage ran" : "no triage ran"}`,
      );
      head = afterReview.head.sha;

      // A mention from an account with read access only starts no run.
      const knownBeforeRefusal = await runsOf(context, issue);
      await reader.comment(FIXTURE, pull.number, `@${appSlug} rename \`${RENAMED}\` to \`refused.md\`.`);
      const refusedRun = await watchFor(REFUSAL_WATCH_MS, async () => (await runsOf(context, issue)).find((id) => !knownBeforeRefusal.includes(id)));
      const headAfterRefusal = (await context.driver.pullRequest(FIXTURE, pull.number)).head.sha;
      const refusalHolds = refusedRun === null && headAfterRefusal === head;

      // A mention from an account with write access is a human decision: 👀, then a commit.
      const beforeMention = await runsOf(context, issue);
      const mention = await writer.comment(FIXTURE, pull.number, `@${appSlug} rename \`${RENAMED}\` to \`${MENTIONED}\`.`);
      const mentionRun = await nextFollowUp(context, issue, origin.id, beforeMention);
      const reactions = await context.driver.reactions(FIXTURE, mention.id);
      const eyes = reactions.some((reaction) => reaction.content === "eyes" && reaction.user?.type === "Bot");
      const afterMention = await context.driver.pullRequest(FIXTURE, pull.number);
      const mentionFiles = await context.driver.pullRequestFiles(FIXTURE, pull.number);
      record.row(
        MENTION_RENAME,
        refusalHolds && eyes && afterMention.head.sha !== head && mentionFiles.includes(MENTIONED),
        `read account: ${refusalHolds ? "no run" : `run ${refusedRun ?? "none"}, head ${headAfterRefusal.slice(0, 7)}`}; write account: ${eyes ? "👀" : "no 👀"}, run ${mentionRun.id.slice(0, 8)} ${mentionRun.status}, files ${mentionFiles.join(", ")}`,
      );
      head = afterMention.head.sha;

      // A question gets an answer that cites a file and a line, and no commit.
      const beforeQuestion = await runsOf(context, issue);
      const asked = await writer.comment(FIXTURE, pull.number, `@${appSlug} why does \`${MENTIONED}\` hold only one line?`);
      const questionRun = await nextFollowUp(context, issue, origin.id, beforeQuestion);
      const answer = await waitUntil("Factoree's answer on the pull request", 5 * MINUTE, async () =>
        (await context.driver.comments(FIXTURE, pull.number)).find(
          (comment) => comment.user?.type === "Bot" && comment.created_at > asked.created_at && /\S+\.\w+(:|#L|, line | line )\d+/.test(comment.body),
        ),
      ).catch(() => null);
      const headAfterQuestion = (await context.driver.pullRequest(FIXTURE, pull.number)).head.sha;
      record.row(
        MENTION_QUESTION,
        questionRun.status === "ANSWERED" && answer !== null && headAfterQuestion === head,
        `run ${questionRun.id.slice(0, 8)} ended ${questionRun.status}; ${answer === null ? "no answer cites a file and a line" : "the answer cites a file and a line"}; head ${headAfterQuestion === head ? "unchanged" : "moved"}`,
      );

      // docs/specs/live-matrix.md. The scenario closes its own pull request, then counts the open
      // pull requests of the fixture before the generic cleanup, which would close any it left.
      const reviewHeld = afterReview.head.sha !== reviewHead && reviewFiles.includes(RENAMED) && !reviewFiles.includes(PROOF_FILE) && !triaged(reviewRun);
      const mentionHeld = refusalHolds && eyes && afterMention.head.sha !== afterReview.head.sha && mentionFiles.includes(MENTIONED);
      const questionHeld = questionRun.status === "ANSWERED" && answer !== null && headAfterQuestion === head;
      await context.driver.closePullRequest(FIXTURE, pull.number);
      await context.driver.deleteBranch(FIXTURE, afterMention.head.ref);
      const open = await context.driver.openPullRequests(FIXTURE);
      const allHeld = reviewHeld && mentionHeld && questionHeld;
      record.row(
        NO_OPEN_PULL_REQUEST,
        allHeld && open.length === 0,
        `${allHeld ? "every check held" : "a check failed"}; ${open.length} open pull requests in ${FIXTURE} after the scenario closed its own`,
      );
    },
  };
};
