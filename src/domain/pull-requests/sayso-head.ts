import { actingSaysoFindings, noVerdictReason, saysoActs, saysoMuted, saysoPending, saysoPlace, type SaysoReview } from "../review/sayso.js";
import { findingLabelOf, reviewAppVerdict, type CheckOnCommit, type ReviewThreadOnGitHub } from "./review-apps.js";
import { MAX_FINDING_BODY_CHARACTERS, MAX_FINDINGS, type ReviewAppFinding } from "./pr-follow-up.js";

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
 */
export const saysoHeadOf = (review: SaysoReview, checks: readonly CheckOnCommit[], denyList: readonly string[], storedSlug: string | null = null): SaysoHead => {
  if (!saysoActs(review.mode)) return { kind: "absent" };
  const appSlug = saysoAppOf(checks, review.roundId) ?? storedSlug;
  return saysoMuted(appSlug, denyList) ? { kind: "absent" } : { kind: "read", review, appSlug };
};

/** The app slug of Sayso, when the API answered for this head. */
export const saysoSlugOf = (head: SaysoHead): string | null => (head.kind === "read" ? head.appSlug : null);

/** True while Sayso can still give the head a verdict. */
export const saysoStillReviews = (head: SaysoHead): boolean => head.kind === "read" && saysoPending(head.review.status);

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
  if (review.status === "none" || saysoPending(review.status)) return "Sayso did not finish its review of the head commit.";
  if (review.status !== "done") return `Sayso gave no verdict on the head commit: ${noVerdictReason(review)}.`;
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
 * Factoree's, was handled, as for every review app (DI-21.207). `redact` cleans the text of the API.
 */
export const provenSaysoFindings = (
  head: SaysoHead,
  threads: readonly ReviewThreadOnGitHub[],
  factoreeSlug: string | null,
  redact: (text: string) => string,
): ReviewAppFinding[] => {
  if (head.kind !== "read" || head.appSlug === null || head.review.status !== "done") return [];
  const appSlug = head.appSlug;
  const bot = botOf(appSlug);
  const found: ReviewAppFinding[] = [];
  for (const { finding } of actingSaysoFindings(head.review).slice(0, MAX_FINDINGS)) {
    const thread = threads.findLast((candidate) => {
      const first = candidate.comments[0];
      return first !== undefined && first.authorLogin.toLowerCase() === bot && findingLabelOf(first.body) === finding.id;
    });
    const last = thread?.comments.at(-1);
    if (thread?.isResolved === true || (factoreeSlug !== null && last?.authorLogin.toLowerCase() === botOf(factoreeSlug))) continue;
    const title = redact(finding.title).replace(/\s+/g, " ").trim().slice(0, 500);
    const body = redact(finding.body).slice(0, MAX_FINDING_BODY_CHARACTERS);
    const first = thread?.comments[0];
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
      proven: { title, severity: finding.severity.slice(0, 40), category: redact(finding.category).slice(0, 80) },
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
