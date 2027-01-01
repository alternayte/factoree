/**
 * docs/specs/pr-live-state.md, DI-21.404. The state check: the one `Factoree` check run on each head
 * of a Factoree pull request. It states what Factoree does now, why, and what comes next. It updates
 * in place, and its conclusion is `success` or `neutral`, never `failure`, so it never gates a merge.
 */
import type { BringCurrentInput } from "./bring-current.js";
import { checkFileHoldLine, NO_CHECK_FILE_HOLD, type CheckFileHold } from "./auto-merge.js";
import { followUpParts, type PrFollowUpInput } from "./pr-follow-up.js";

export const STATE_CHECK_NAME = "Factoree";

export type StateCheckStatus = "queued" | "in_progress" | "completed";
/** The state check itself never fails. `failure` is for the check of docs/specs/pr-proof.md. */
export type StateCheckConclusion = "success" | "neutral" | "failure";

/** What the check run shows: its status, its conclusion when completed, a title and a markdown summary. */
export interface StateCheckView {
  status: StateCheckStatus;
  conclusion: StateCheckConclusion | null;
  title: string;
  summary: string;
}

/** The links of the summary: the run page and the Linear agent session, each when known. */
export interface StateCheckLinks {
  runPage: string | null;
  agentSession: string | null;
}

/** One state of a head. */
export type StateCheckState =
  /** Factoree waits for the next event of the pull request. */
  | { kind: "waiting" }
  /** The reviews of the head settle (DI-21.209). `until` is the latest end, in milliseconds since the epoch. */
  | { kind: "settling"; headSha: string; pendingApps: readonly string[]; until: number }
  /** A PR follow-up run runs. `startPost` is the post the agent session got. */
  | { kind: "follow_up"; followUp: PrFollowUpInput; startPost: string }
  /** A bring-current run runs. */
  | { kind: "bring_current"; update: BringCurrentInput; startPost: string }
  /** The run pushed this head. `causes` are the `Factoree-Cause` trailers of its commit. */
  | { kind: "pushed"; sha: string; causes: readonly string[] }
  /** The run ended with no commit, for this reason. */
  | { kind: "no_commit"; reason: string }
  /** The run ended, and a human decides the next step. */
  | { kind: "handover"; reason: string }
  /** A newer head holds the state now. */
  | { kind: "superseded"; by: string }
  /** DI-21.408. A run waits to start, for this reason, such as drain mode or a spent budget. */
  | { kind: "held"; reason: string }
  /** DI-21.408. The pull request merged or closed, so Factoree does nothing more on it. */
  | { kind: "ended"; merged: boolean };

/** The next step while Factoree waits. Each completed state but a superseded one ends with it. */
export const NEXT_EVENT = "Next: Factoree acts on a review app finding, a failed check, a human decision or a base conflict";

/** A check run title is one short line. */
const MAX_TITLE = 200;

const title = (text: string): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= MAX_TITLE ? flat : `${flat.slice(0, MAX_TITLE - 1)}…`;
};

const short = (sha: string): string => sha.slice(0, 7);

const plural = (count: number, one: string, many: string): string => `${String(count)} ${count === 1 ? one : many}`;

/** "a", "a and b", "a, b and c". */
const listed = (items: readonly string[]): string =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1] ?? ""}`;

/** `21:30`, the hour and the minute in UTC. */
const utcTime = (epochMs: number): string => new Date(epochMs).toISOString().slice(11, 16);

/** The title of a PR follow-up run: what it does, and the findings, checks, decisions or conflict files that started it. */
export const followUpTitle = (followUp: PrFollowUpInput): string => {
  const update = followUp.baseUpdate;
  if (followUp.trigger === "base" && update !== undefined) {
    return update.conflicts.length > 0
      ? `Resolves the conflict with ${followUp.baseBranch} in ${plural(update.conflicts.length, "file", "files")}`
      : `PR follow-up run: repairs the check that failed after the merge of ${followUp.baseBranch}`;
  }
  const parts = followUpParts(followUp);
  const apps = [...new Set(parts.reviewAppFindings.map((finding) => finding.appSlug))].map((app) => {
    const findings = parts.reviewAppFindings.filter((finding) => finding.appSlug === app);
    const labels = findings.flatMap((finding) => (finding.label === undefined ? [] : [finding.label]));
    return `${plural(findings.length, `open ${app} finding`, `open ${app} findings`)}${labels.length === 0 ? "" : ` (${labels.join(", ")})`}`;
  });
  const actions = [
    ...(apps.length === 0 ? [] : [`triages ${listed(apps)}`]),
    ...(parts.ciFindings.length === 0 ? [] : [`repairs ${plural(parts.ciFindings.length, "failed CI check", "failed CI checks")}`]),
    ...(parts.decisions.length === 0
      ? []
      : [`acts on ${plural(parts.decisions.length, "human decision", "human decisions")} of ${listed([...new Set(parts.decisions.map((decision) => decision.author))])}`]),
  ];
  return actions.length === 0 ? "PR follow-up run" : `PR follow-up run: ${listed(actions)}`;
};

const linkLines = (links: StateCheckLinks): string[] => [
  ...(links.runPage === null ? [] : [`Run page: ${links.runPage}`]),
  ...(links.agentSession === null ? [] : [`Linear agent session: ${links.agentSession}`]),
];

const summaryOf = (paragraphs: ReadonlyArray<string | readonly string[]>): string =>
  paragraphs
    .map((paragraph) => (typeof paragraph === "string" ? paragraph : paragraph.join("\n")))
    .filter((paragraph) => paragraph.trim() !== "")
    .join("\n\n");

/**
 * The check run of one state, with the links of its summary. `held` names the check files that hold an
 * L4 merge of this head back (docs/specs/check-file-policy.md), and each completed state of the head shows
 * them. `autoMergeHold` is every reason Factoree does not merge the pull request now
 * (docs/specs/unattended-runs.md, DI-21.520). What it adds to the check files comes first.
 */
export const stateCheckView = (
  state: StateCheckState,
  links: StateCheckLinks,
  held: CheckFileHold = NO_CHECK_FILE_HOLD,
  autoMergeHold: string | null = null,
): StateCheckView => {
  const view = viewOf(state, links, held);
  const fileLine = checkFileHoldLine(held);
  const others = (fileLine === null ? (autoMergeHold ?? "") : (autoMergeHold ?? "").replace(fileLine, "")).replace(/\s+/g, " ").trim();
  if (others === "" || view.status !== "completed" || state.kind === "superseded" || state.kind === "ended") return view;
  const line = `Factoree does not merge this pull request now: ${others}`;
  return { ...view, title: state.kind === "waiting" ? title(fileLine === null ? line : `${line} ${fileLine}`) : view.title, summary: `${line}\n\n${view.summary}` };
};

const viewOf = (state: StateCheckState, links: StateCheckLinks, held: CheckFileHold): StateCheckView => {
  const holdLine = checkFileHoldLine(held);
  const hold = holdLine === null ? "" : `Auto-merge stays off. ${holdLine}`;
  switch (state.kind) {
    case "waiting":
      return {
        status: "completed",
        conclusion: "success",
        title: title(holdLine === null ? NEXT_EVENT : `Auto-merge stays off for a human: ${held.files.length === 0 ? "GitHub lists only a part of the changed files" : held.files.join(", ")}`),
        summary: summaryOf(["Factoree does nothing on this head now.", hold, `${NEXT_EVENT}.`, linkLines(links)]),
      };
    case "settling": {
      const pending = state.pendingApps.length === 0 ? "no review app pending" : `${state.pendingApps.join(", ")} pending`;
      return {
        status: "queued",
        conclusion: null,
        title: title(`Waits for the reviews of ${short(state.headSha)} to settle: ${pending}, until ${utcTime(state.until)} UTC at the latest`),
        summary: summaryOf([
          "Factoree waits until each review app completed its check on this head, or until no check is pending and no new review arrives for 2 minutes. It waits at most 30 minutes from the first review event.",
          "Next: Factoree plans one PR follow-up run from every review app finding, failed check and human decision of this head, or does nothing when nothing needs a change.",
          linkLines(links),
        ]),
      };
    }
    case "follow_up":
      return {
        status: "in_progress",
        conclusion: null,
        title: title(followUpTitle(state.followUp)),
        summary: summaryOf([
          state.startPost,
          linkLines(links),
          "Next: Factoree pushes one verified commit and replies in each thread it handled, or states here why it pushed none.",
        ]),
      };
    case "bring_current":
      return {
        status: "in_progress",
        conclusion: null,
        title: title(`Brings the branch current with ${state.update.baseBranch}`),
        summary: summaryOf([
          state.startPost,
          linkLines(links),
          "Next: Factoree pushes the merge commit, or starts a PR follow-up run for a conflict or a failed check.",
        ]),
      };
    case "pushed":
      return {
        status: "completed",
        conclusion: "success",
        title: title(state.causes.length === 0 ? `Pushed ${short(state.sha)}` : `Pushed ${short(state.sha)}: answers ${state.causes.join("; ")}`),
        summary: summaryOf([
          `Factoree pushed the verified commit ${state.sha}.`,
          state.causes.length === 0 ? [] : ["It answers:", ...state.causes.map((cause) => `- ${cause}`)],
          hold,
          linkLines(links),
          `${NEXT_EVENT}.`,
        ]),
      };
    case "no_commit":
      return {
        status: "completed",
        conclusion: "neutral",
        title: title(`No commit: ${state.reason}`),
        summary: summaryOf([`Factoree pushed no commit: ${state.reason}.`, hold, linkLines(links), `${NEXT_EVENT}.`]),
      };
    case "handover":
      return {
        status: "completed",
        conclusion: "neutral",
        title: title(`Handed over to a human: ${state.reason}`),
        summary: summaryOf([
          `Factoree pushed no commit and hands this pull request to a human: ${state.reason}.`,
          hold,
          linkLines(links),
          'Next: Factoree acts on a human decision: a mention of Factoree, a "request changes" review or a reply in the agent session.',
        ]),
      };
    case "superseded":
      return {
        status: "completed",
        conclusion: "neutral",
        title: title(`Superseded by ${short(state.by)}`),
        summary: `The state of this pull request is on its new head ${state.by}.`,
      };
    case "held":
      return {
        status: "queued",
        conclusion: null,
        title: title(`Waits to start a run: ${state.reason}`),
        summary: summaryOf([`Factoree holds the next run of this pull request: ${state.reason}`, linkLines(links), "Next: Factoree starts the run when the hold ends."]),
      };
    case "ended": {
      const ended = state.merged ? "merged" : "closed";
      return {
        status: "completed",
        conclusion: "neutral",
        title: title(`The pull request ${ended}`),
        summary: summaryOf([`The pull request ${ended}, so Factoree does nothing more on it.`, linkLines(links)]),
      };
    }
  }
};

/**
 * How one write went. A refusal is the 403 of an installation that did not accept `checks: write`.
 * `unconfigured` means the install settings name no GitHub App slug, so Factoree cannot tell its own
 * check run from another app's, and writes none (DI-21.408).
 */
export type StateCheckWriteResult =
  | { kind: "written" }
  | { kind: "skipped" }
  | { kind: "refused"; status: number; message: string }
  | { kind: "unconfigured"; message: string };

/**
 * The GitHub side of the state check. `when` chooses the write: `always` creates or updates the check
 * run of the head, `absent` creates it only when the head has none, and `present` updates it only
 * when the head has one.
 */
export interface StateCheckPort {
  write(input: {
    slug: string;
    headSha: string;
    installationId: string;
    view: StateCheckView;
    detailsUrl: string | null;
    when: "always" | "absent" | "present";
  }): Promise<StateCheckWriteResult>;
  /** The message of a commit, for its `Factoree-Cause` trailers. */
  commitMessage(slug: string, sha: string, installationId: string): Promise<string>;
}
