import { describe, expect, it } from "vitest";
import { readSettledSaysoHead } from "~/activities/sayso-head.js";
import type { CheckOnCommit } from "~/domain/pull-requests/review-apps.js";
import type { ReviewThreadOnGitHub } from "~/domain/pull-requests/review-apps.js";
import { provenSaysoFindings, reviewsComplete, saysoBlocked, saysoHeadOf, saysoHoldLine, type SaysoHead } from "~/domain/pull-requests/sayso-head.js";
import { withdrawnOnHeadKey, type SaysoClient, type SaysoFinding, type SaysoReview } from "~/domain/review/sayso.js";
import { Redactor } from "~/telemetry/redaction.js";
import { createLogger } from "~/telemetry/logger.js";

const check = (appSlug: string, completed: boolean, externalId: string | null = null): CheckOnCommit => ({
  kind: "check_run", id: 1, name: appSlug, appSlug, creatorLogin: null, completed, conclusion: completed ? "neutral" : null,
  title: null, summary: null, text: null, detailsUrl: null, externalId,
});

const review = (fields: Partial<SaysoReview> = {}): SaysoReview => ({
  status: "done", reason: "", mode: "comment", verdict: "looks_good", override: null, roundId: "round-1", roundUrl: null, findings: [], ...fields,
});

/** docs/specs/sayso-early-review.md, "After publication". The settle ends with the last check of a review app. */
describe("reviewsComplete", () => {
  const absent = { kind: "absent" } as const;

  it("needs a completed check of each review app, so an app with no check keeps the quiet window", () => {
    expect(reviewsComplete(["one", "two"], [check("one", true), check("two", true)], absent)).toBe(true);
    expect(reviewsComplete(["one", "two"], [check("one", true), check("two", false)], absent)).toBe(false);
    expect(reviewsComplete(["one", "two"], [check("one", true)], absent)).toBe(false);
    expect(reviewsComplete([], [check("github-actions", true)], absent)).toBe(false);
  });

  it("counts Sayso before its first review on the pull request", () => {
    const done = [check("sayso", true, "round-1")];
    expect(reviewsComplete([], done, saysoHeadOf(review(), done, []))).toBe(true);
    expect(reviewsComplete(["one"], [check("one", true)], saysoHeadOf(review({ status: "none", roundId: null }), [], []))).toBe(false);
    expect(saysoHeadOf(review(), done, ["Sayso"])).toEqual(absent);
  });
});

describe("readSettledSaysoHead", () => {
  it("waits a moment for a round whose check is complete already", async () => {
    const statuses = ["publishing", "publishing", "done"] as const;
    let reads = 0;
    const client = { headReview: () => Promise.resolve(review({ status: statuses[reads++] ?? "done" })) } as unknown as SaysoClient;
    const dependencies = { sayso: () => Promise.resolve({ client, appSlug: null, recordApp: () => Promise.resolve() }), logger: createLogger({ level: "silent", redactor: new Redactor() }) };
    const input = { repository: "acme/api", number: 1, headSha: "head-1", denyList: [] };
    const head = await readSettledSaysoHead(dependencies, { ...input, checks: [check("sayso", true, "round-1")] }, () => Promise.resolve());
    expect(head).toMatchObject({ kind: "read", review: { status: "done" } });
    reads = 0;
    await readSettledSaysoHead(dependencies, { ...input, checks: [check("sayso", false, "round-1")] }, () => Promise.resolve());
    expect(reads).toBe(1);
  });
});

const finding: SaysoFinding = {
  id: "S-1", status: "open", severity: "blocker", category: "correctness", blocking: true, preExisting: false, evidence: "test", challenge: "confirmed",
  path: "src/a.ts", startLine: 3, endLine: 3, title: "The parser reads null", body: "The caller passes null.",
};
const head = (fields: Partial<SaysoReview>): SaysoHead => ({ kind: "read", appSlug: "sayso", review: review(fields) });
const thread = (last: string): ReviewThreadOnGitHub =>
  ({
    isResolved: false,
    path: "src/a.ts",
    line: 3,
    comments: [
      { commentId: 7, authorLogin: "sayso[bot]", body: "**S-1 · blocker** The parser reads null.", url: null },
      { commentId: 8, authorLogin: "factoree[bot]", body: last, url: null },
    ],
  });

/** docs/specs/sayso-integration.md, "Waits and holds", DI-21.678. */
describe("saysoHoldLine", () => {
  it.each([
    [{ status: "skipped", blockedBy: "skip_label" }, "remove the label"],
    [{ status: "none", blockedBy: "paused" }, "`/sayso resume`"],
    [{ status: "skipped", blockedBy: "budget" }, "raise the budget"],
    [{ status: "none", blockedBy: "embargo" }, '"embargo"'],
    [{ status: "parked" }, '"parked"'],
  ])("names the cause of %o and how to release it", (fields, text) => {
    expect(saysoHoldLine(head(fields))).toContain(text);
    expect(saysoBlocked(head(fields))).toBe(true);
  });

  it("holds nothing after an override, whatever stops the review", () => {
    expect(saysoHoldLine(head({ status: "skipped", blockedBy: "skip_label", override: { login: "sam", reason: "known" } }))).toBeNull();
  });
});

describe("provenSaysoFindings", () => {
  const keep = (text: string) => text;
  const open = head({ findings: [finding] });

  // DI-21.677. The "Fixed in" reply hid an open finding from every later follow-up run.
  it("takes an open finding again after a Fixed in reply, and not after a dropped one", () => {
    expect(provenSaysoFindings(open, [thread("Fixed in cccccccccccc: The parser reads null.")], "factoree", keep)).toHaveLength(1);
    expect(provenSaysoFindings(open, [thread("Factoree triaged this finding and did not act on it.")], "factoree", keep)).toEqual([]);
  });

  // DI-21.676 and DI-21.682.
  it("offers a finding for one contest, and starts nothing for one that Sayso withdrew on this head", () => {
    const key = "src/a.ts the parser reads null";
    const proven = (contested: string[]) => provenSaysoFindings(open, [], "factoree", keep, { taken: true, contested, headSha: "head-1" }).map((item) => item.proven);
    expect(proven([])).toMatchObject([{ contestable: true }]);
    expect(proven([key])).toMatchObject([{ contested: true }]);
    expect(proven([key, withdrawnOnHeadKey("head-1", key)])).toEqual([]);
    expect(proven([key, withdrawnOnHeadKey("head-0", key)])).toHaveLength(1);
  });
});
