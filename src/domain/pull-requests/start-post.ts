/**
 * docs/specs/pr-feedback-loop.md and docs/specs/pr-live-state.md. The start post of a PR follow-up run
 * and of a bring-current run. The agent session gets it as the first activity of the run, and the
 * `Factoree` state check of the pull request shows it in its summary (DI-21.405).
 *
 * The agent-run workflow imports this module, so it imports nothing at run time but relative modules.
 */
import type { BringCurrentInput } from "./bring-current.js";
import { decisionPlace, followUpParts, unresolvedSentences, type PrFollowUpInput } from "./pr-follow-up.js";

/** The PR reviewer of a history from before the review apps, as `slug (check name)`. */
export const reviewerName = (followUp: PrFollowUpInput): string =>
  followUp.reviewer === undefined || followUp.reviewer === null ? "PR reviewer" : `${followUp.reviewer.appSlug} (${followUp.reviewer.checkName})`;

/** The names of the review apps and the CI checks of an automatic run, for the greeting and the proof pack. */
export const automaticSources = (followUp: PrFollowUpInput): string => {
  if (followUp.trigger === "reviewer") return reviewerName(followUp);
  const parts = followUpParts(followUp);
  const names = [...new Set(parts.reviewAppFindings.map((finding) => finding.appSlug)), ...parts.ciFindings.map((finding) => finding.name)];
  return names.length === 0 ? "The review apps" : names.join(", ");
};

/** The humans whose decisions started a run. */
export const deciders = (followUp: PrFollowUpInput): string => {
  const names = [...new Set(followUpParts(followUp).decisions.map((decision) => decision.author))];
  return names.length === 0 ? (followUp.reviewerLogin ?? "A human") : names.join(", ");
};

/** The most source lines one greeting lists. The proof pack names the rest. */
const MAX_GREETING_LINES = 10;

const clipped = (text: string, limit: number): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit)}…`;
};

/**
 * docs/specs/pr-feedback-loop.md. The lines of the start post that name each source of the run: each
 * human decision with its place and link, each review app with its count of findings, and each
 * failed CI check with its link.
 */
const sourceLines = (followUp: PrFollowUpInput): string[] => {
  const parts = followUpParts(followUp);
  const lines = [
    ...parts.decisions.map(
      (decision) =>
        `- ${decision.author} in ${decisionPlace(decision)}: ${clipped(decision.body, 160)}${decision.url === null ? "" : ` (${decision.url})`}` +
        // Issue #157, DI-21.312 and DI-21.313. The findings a decision names, and the references that name none.
        ((decision.namedFindings ?? []).length === 0 ? "" : ` It references ${(decision.namedFindings ?? []).map((finding) => `${finding.label} of ${finding.appSlug}`).join(", ")}.`) +
        unresolvedSentences(decision).map((sentence) => ` ${sentence}`).join(""),
    ),
    ...[...new Set(parts.reviewAppFindings.map((finding) => finding.appSlug))].map((app) => {
      const count = parts.reviewAppFindings.filter((finding) => finding.appSlug === app).length;
      return `- Review app ${app}: ${String(count)} open ${count === 1 ? "finding" : "findings"} to triage.`;
    }),
    ...parts.ciFindings.map((finding) => `- CI check ${finding.name} failed (${finding.conclusion})${finding.detailsUrl === null ? "." : `: ${finding.detailsUrl}`}`),
  ];
  return lines.length <= MAX_GREETING_LINES ? lines : [...lines.slice(0, MAX_GREETING_LINES), `- ${String(lines.length - MAX_GREETING_LINES)} more.`];
};

/**
 * docs/specs/pr-feedback-loop.md. The one post in the agent session when a PR follow-up run starts:
 * what started it, who, and a link to each thread, check or reply it acts on.
 */
export const prFollowUpGreeting = (followUp: PrFollowUpInput): string => {
  if (followUp.trigger === "base") {
    return `Factoree could not bring ${followUp.url} current with ${followUp.baseBranch} on its own, so it started a PR follow-up run.`;
  }
  if (followUp.trigger === "reviewer") {
    return `The PR reviewer check failed on ${followUp.url}, so Factoree started a PR follow-up run. It triages the findings first.`;
  }
  const parts = followUpParts(followUp);
  const head =
    followUp.trigger === "human"
      ? `${deciders(followUp)} asked for a change on ${followUp.url}, so Factoree started a PR follow-up run. A human decision outranks every other request.`
      : `The reviews of ${followUp.url} settled, and ${automaticSources(followUp)} did not pass, so Factoree started a PR follow-up run.`;
  const triage = parts.reviewAppFindings.length === 0 ? [] : ["", "Factoree triages the review app findings first. It acts only on a finding that names a concrete defect, a rule and evidence."];
  return [head, "", ...sourceLines(followUp), ...triage].join("\n");
};

/** Slice 4. The one post in the agent session when a bring-current run starts. */
export const bringCurrentGreeting = (update: BringCurrentInput): string =>
  update.reason === "conflict"
    ? `${update.url} conflicts with ${update.baseBranch}, so Factoree brings it current. It merges the base and checks the merge with no agent.`
    : `${update.baseBranch} requires ${update.url} to be up to date before the merge, so Factoree brings it current. It merges the base and checks the merge with no agent.`;
