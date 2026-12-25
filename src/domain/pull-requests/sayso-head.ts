import {
  actingSaysoFindings,
  contestedFindingKey,
  isSaysoMode,
  MAX_SAYSO_PROOF_CHARACTERS,
  noVerdictReason,
  saysoActs,
  saysoMuted,
  saysoPending,
  saysoPlace,
  unknownSaysoWord,
  withdrawnOnHeadKey,
  type SaysoReview,
} from "../review/sayso.js";
import { findingLabelOf, reviewAppVerdict, type CheckOnCommit, type ReviewThreadOnGitHub } from "./review-apps.js";
import { isFixedReply, MAX_FINDING_BODY_CHARACTERS, MAX_FINDINGS, type ReviewAppFinding } from "./pr-follow-up.js";

/**
 * docs/specs/sayso-early-review.md, "After publication". What the Sayso of the install says about one
 * pull request head.
 * absent: Sayso decides nothing here. The install has no connection, Sayso does not know the
 * repository, its mode there is `off` or `shadow`, or the product mutes its app. Its check then counts
 * as before the spec. unread: Sayso gave no answer. read: the result of the head.
 */
export type SaysoHead =
  | { kind: "absent" }
  | { kind: "unread"; reason: string }
  /** `appSlug` is the GitHub App of Sayso, or null while Factoree saw no check of it (DI-21.533). */
  | { kind: "read"; review: SaysoReview; appSlug: string | null };

/** DI-21.533. The app whose check run on the head carries the id of the Sayso round. */
export const saysoAppOf = (checks: readonly CheckOnCommit[], roundId: string | null): string | null =>
  roundId === null ? null : (checks.find((check) => check.kind === "check_run" && check.externalId === roundId)?.appSlug ?? null);

/**
 * The Sayso result of a head, or `absent` where Sayso must not act or the product mutes its app.
 * `storedSlug` is the app of the install settings, which names the app on a head with no Sayso check.
 * DI-21.674: a mode that Factoree does not know is no `off`, so the head stays read and holds L4.
 */
export const saysoHeadOf = (review: SaysoReview, checks: readonly CheckOnCommit[], denyList: readonly string[], storedSlug: string | null = null): SaysoHead => {
  if (isSaysoMode(review.mode) && !saysoActs(review.mode)) return { kind: "absent" };
  const appSlug = saysoAppOf(checks, review.roundId) ?? storedSlug;
  return saysoMuted(appSlug, denyList) ? { kind: "absent" } : { kind: "read", review, appSlug };
};

/** The app slug of Sayso, when the API answered for this head. */
export const saysoSlugOf = (head: SaysoHead): string | null => (head.kind === "read" ? head.appSlug : null);

/** True while Sayso can still give the head a verdict. */
export const saysoStillReviews = (head: SaysoHead): boolean => head.kind === "read" && saysoPending(head.review.status);

/**
 * docs/specs/sayso-integration.md, DI-21.678. Why Sayso does not review the head, and what a person does
 * to release the hold. Factoree never merges at L4 without the review: a person chose to skip the
 * review, and not to merge without one.
 */
const BLOCKED_LINES: Record<string, string> = {
  skip_label:
    "Sayso does not review the head commit, because the pull request has the label sayso:skip. To release the hold, remove the label, and Sayso then reviews the head. Or merge the pull request yourself.",
  paused:
    "Sayso does not review the head commit, because its review of the pull request is paused. To release the hold, comment `/sayso resume` on the pull request, and Sayso then reviews the head. Or merge the pull request yourself.",
  draft: "Sayso does not review the head commit, because the pull request is a draft. To release the hold, mark the pull request ready for review, and Sayso then reviews the head.",
  budget:
    "Sayso does not review the head commit, because its budget is spent. To release the hold, raise the budget in the Sayso settings and comment `/sayso review` on the pull request. Or merge the pull request yourself.",
};

/** True when a person or a setting stops the Sayso review of the head, so no wait gives it a verdict. */
export const saysoBlocked = (head: SaysoHead): boolean => head.kind === "read" && (head.review.blockedBy !== undefined || unknownSaysoWord(head.review) !== null);

/**
 * docs/specs/sayso-early-review.md. Why Sayso holds back the L4 merge of the head, or null. A finished
 * review with no acting finding passes, and so does an override. A minor holds nothing. A review with no
 * verdict and a Sayso with no answer hold the merge, because L4 waits for a finished review (DI-21.536).
 */
export const saysoHoldLine = (head: SaysoHead): string | null => {
  if (head.kind === "absent") return null;
  if (head.kind === "unread") return `Factoree could not read the Sayso review of the head commit: ${head.reason}.`;
  const { review } = head;
  if (review.override !== null) return null;
  if (unknownSaysoWord(review) !== null) return `Sayso gave no verdict on the head commit: ${noVerdictReason(review)}. Upgrade Factoree, or merge the pull request yourself.`;
  const blocked = review.blockedBy === undefined ? undefined : BLOCKED_LINES[review.blockedBy];
  if (blocked !== undefined) return blocked;
  if (review.status === "none" || saysoPending(review.status)) return "Sayso did not finish its review of the head commit.";
  if (review.status === "budget_exceeded") {
    return `Sayso gave no verdict on the head commit: ${noVerdictReason(review)}. To release the hold, raise the round budget in the Sayso settings and comment \`/sayso review\` on the pull request. Or merge the pull request yourself.`;
  }
  if (review.status !== "done") return `Sayso gave no verdict on the head commit: ${noVerdictReason(review)}. To start the review again, comment \`/sayso review\` on the pull request.`;
  const acting = actingSaysoFindings(review);
  if (acting.length === 0) return null;
  const shown = acting.slice(0, 5).map(({ finding, rank }) => `${finding.id} (${rank === "blocker" ? "blocker" : "confirmed major"}) at ${saysoPlace(finding)}`);
  const more = acting.length - shown.length;
  return `Sayso has ${acting.length === 1 ? "an open finding" : "open findings"} on the head commit: ${shown.join(", ")}${more > 0 ? ` and ${String(more)} more` : ""}.`;
};

/**
 * DI-21.541. Why the open majors that Factoree published on the head hold back its L4 merge, or null.
 * They hold by Factoree's own record, whatever the mode, the mute or the connection is now. A finished
 * Sayso review of the head and an override on it decide instead.
 */
export const openMajorHoldLine = (openMajors: readonly string[], head: SaysoHead): string | null => {
  if (openMajors.length === 0 || (head.kind === "read" && (head.review.override !== null || head.review.status === "done"))) return null;
  const more = openMajors.length - 3;
  return `Factoree published the head commit with ${openMajors.length === 1 ? "an open Sayso finding" : "open Sayso findings"}: ${openMajors.slice(0, 3).join("; ")}${more > 0 ? `; and ${String(more)} more` : ""}. Sayso gave no finished review of it since.`;
};

/** Each sentence of Sayso and of the recorded open majors that holds the L4 merge of the head back. */
export const saysoHoldsOf = (head: SaysoHead, openMajors: readonly string[]): string[] =>
  [saysoHoldLine(head), openMajorHoldLine(openMajors, head)].filter((line) => line !== null);

/** The longest wait between two reads of a head that Sayso holds, and the shortest one. */
const LONGEST_RECHECK_MS = 6 * 60 * 60_000;
const SHORTEST_RECHECK_MS = 2 * 60_000;

/**
 * DI-21.536. When the L4 steer of a head that Sayso holds runs again. An override and a Sayso that
 * answers again can send no GitHub event, so the wait grows with the time since the head appeared.
 */
export const saysoRecheckAt = (now: number, headSeenAt: number): number => now + Math.min(Math.max(now - headSeenAt, SHORTEST_RECHECK_MS), LONGEST_RECHECK_MS);

const botOf = (slug: string): string => `${slug.toLowerCase()}[bot]`;

/**
 * The findings of a finished Sayso review that start a PR follow-up run. Each one carries `proven`, so
 * it skips the triage: Sayso proved it. A finding whose thread is resolved, or whose last comment is
 * Factoree's, was handled, as for every review app (DI-21.207). DI-21.677: a "Fixed in" reply of Factoree
 * handles nothing while Sayso still holds the finding open. `redact` cleans the text of the API.
 * `contests` says whether Sayso takes answers, and which findings of the pull request had one already. A
 * finding that Sayso withdrew on the content of this head starts nothing (DI-21.682).
 */
export const provenSaysoFindings = (
  head: SaysoHead,
  threads: readonly ReviewThreadOnGitHub[],
  factoreeSlug: string | null,
  redact: (text: string) => string,
  contests: { taken: boolean; contested: readonly string[]; headSha: string } = { taken: false, contested: [], headSha: "" },
): ReviewAppFinding[] => {
  if (head.kind !== "read" || head.appSlug === null || head.review.status !== "done" || unknownSaysoWord(head.review) !== null) return [];
  const appSlug = head.appSlug;
  const bot = botOf(appSlug);
  const found: ReviewAppFinding[] = [];
  const proof = (text: string | undefined): string => redact(text ?? "").slice(0, MAX_SAYSO_PROOF_CHARACTERS);
  for (const { finding, rank } of actingSaysoFindings(head.review).slice(0, MAX_FINDINGS)) {
    const thread = threads.findLast((candidate) => {
      const first = candidate.comments[0];
      return first !== undefined && first.authorLogin.toLowerCase() === bot && findingLabelOf(first.body) === finding.id;
    });
    const last = thread?.comments.at(-1);
    const answered = factoreeSlug !== null && last?.authorLogin.toLowerCase() === botOf(factoreeSlug) && !isFixedReply(last.body);
    if (thread?.isResolved === true || answered) continue;
    const title = redact(finding.title).replace(/\s+/g, " ").trim().slice(0, 500);
    const body = redact(finding.body).slice(0, MAX_FINDING_BODY_CHARACTERS);
    const first = thread?.comments[0];
    const contestKey = contestedFindingKey({ place: redact(finding.path), title });
    if (contests.contested.includes(withdrawnOnHeadKey(contests.headSha, contestKey))) continue;
    const contested = finding.answer !== undefined || contests.contested.includes(contestKey);
    found.push({
      key: first === undefined ? `sayso-${finding.id}` : `comment-${String(first.commentId)}`,
      appSlug,
      reviewId: 0,
      commentId: first?.commentId ?? null,
      author: bot,
      path: finding.path,
      line: finding.startLine < 1 ? null : finding.startLine,
      body: first === undefined ? `${title}\n\n${body}` : redact(thread?.comments.map((comment) => (comment.authorLogin.toLowerCase() === bot ? comment.body : `${comment.authorLogin}: ${comment.body}`)).join("\n\n") ?? "").slice(0, MAX_FINDING_BODY_CHARACTERS),
      label: finding.id,
      proven: {
        title,
        severity: finding.severity.slice(0, 40),
        category: redact(finding.category).slice(0, 80),
        rank,
        ...(finding.evidenceDetail === undefined ? {} : { evidence: proof(finding.evidenceDetail) }),
        ...(finding.testPath === undefined ? {} : { testPath: proof(finding.testPath) }),
        ...(finding.challengeReason === undefined ? {} : { challengeReason: proof(finding.challengeReason) }),
        ...(contested ? { contested: true } : contests.taken ? { contestable: true } : {}),
      },
    });
  }
  return found;
};

/**
 * docs/specs/sayso-early-review.md. True when the reviews of a head are complete: at least one review
 * app has a check on the head, and each review app completed its check there. An app with no check on
 * the head keeps the quiet window, because its check can still start.
 */
export const reviewsComplete = (apps: readonly string[], checks: readonly CheckOnCommit[], sayso: SaysoHead): boolean => {
  if (sayso.kind === "read" && (sayso.appSlug === null || saysoPending(sayso.review.status))) return false;
  const slug = saysoSlugOf(sayso);
  const all = slug === null || apps.includes(slug) ? apps : [...apps, slug];
  return all.length > 0 && all.every((app) => ["acts", "success"].includes(reviewAppVerdict(checks, app)));
};
