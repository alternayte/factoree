import { describe, expect, it } from "vitest";
import { GitHubPullRequestReviews } from "~/adapters/github/github-pull-request-reviews.js";

const reviewsWith = (total: number) =>
  new GitHubPullRequestReviews({
    apiBaseUrl: "https://api.example.test",
    tokens: { tokenForInstallation: () => Promise.resolve("ghp_x") },
    fetch: ((url: string) => {
      const page = Number(new URL(url).searchParams.get("page"));
      const files = Array.from({ length: Math.max(0, Math.min(100, total - (page - 1) * 100)) }, (_, index) => ({
        filename: `src/${String((page - 1) * 100 + index)}.ts`,
        status: "modified",
      }));
      return Promise.resolve(new Response(JSON.stringify(files), { status: 200, headers: { "content-type": "application/json" } }));
    }) as unknown as typeof fetch,
  });

// docs/specs/check-file-policy.md. A check file past the cut would merge with no human look.
describe("GitHubPullRequestReviews.changedFiles", () => {
  it("reads past 1,000 files, and says when GitHub cut the list at 3,000", async () => {
    const whole = await reviewsWith(1_250).changedFiles("o/r", 7, "42");
    expect([whole.files.length, whole.cut]).toEqual([1_250, false]);
    const cut = await reviewsWith(5_000).changedFiles("o/r", 7, "42");
    expect([cut.files.length, cut.cut]).toEqual([3_000, true]);
  });
});
