import { describe, expect, it } from "vitest";
import { readSettledSaysoHead } from "~/activities/sayso-head.js";
import type { CheckOnCommit } from "~/domain/pull-requests/review-apps.js";
import { reviewsComplete, saysoHeadOf } from "~/domain/pull-requests/sayso-head.js";
import type { SaysoClient, SaysoReview } from "~/domain/review/sayso.js";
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
