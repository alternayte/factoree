import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createPullRequestActivities, type StateCheckIntent } from "~/activities/pull-request.activities.js";
import { GitHubAppAuthError } from "~/adapters/github/app-token-provider.js";
import { GitHubStateCheck } from "~/adapters/github/github-state-check.js";
import type { NewRunEvent, RunEventStore } from "~/domain/diagnostics/run-event.js";
import type { ProductRecord } from "~/domain/products/product-registry.js";
import { causesOfMessage, commitCauses, withTrailers } from "~/domain/publishing/commit-trailers.js";
import type { PrFollowUpInput, PullRequestReviewPort } from "~/domain/pull-requests/pr-follow-up.js";
import type { PublishedPullRequest, PullRequestStore } from "~/domain/pull-requests/pull-request-store.js";
import type { CheckOnCommit } from "~/domain/pull-requests/review-apps.js";
import type { ChangeSet } from "~/domain/pull-requests/change-set-status.js";
import { checkFileHoldLine } from "~/domain/pull-requests/auto-merge.js";
import { NEXT_EVENT, stateCheckView, type StateCheckPort, type StateCheckState } from "~/domain/pull-requests/state-check.js";
import { outsideFailureFingerprint } from "~/domain/refinement/outside-failures.js";
import { createLogger } from "~/telemetry/logger.js";
import { Redactor } from "~/telemetry/redaction.js";

const HEAD = "a".repeat(40);
const NEW_HEAD = "b".repeat(40);
const links = { runPage: "https://factoree.example/runs/run-2", agentSession: "https://linear.app/acme/issue/FAC-1#agent-session" };

const followUp: PrFollowUpInput = {
  pullRequestId: "pr-1",
  repositoryId: "repo-1",
  repositoryFullName: "acme/api",
  number: 12,
  url: "https://github.com/acme/api/pull/12",
  headBranch: "factoree/run-1",
  headSha: HEAD,
  baseSha: "c".repeat(40),
  baseBranch: "main",
  contractRevision: 2,
  trigger: "automatic",
  omittedFindings: 0,
  reviewAppFindings: [
    { key: "comment-7", appSlug: "sayso", label: "S-1", reviewId: 0, commentId: 7, author: "sayso[bot]", path: "src/a.ts", line: 4, body: "null" },
    { key: "comment-8", appSlug: "sayso", label: "S-2", reviewId: 0, commentId: 8, author: "sayso[bot]", path: "src/a.ts", line: 9, body: "name" },
  ],
  ciFindings: [{ key: "check-2", name: "test", appSlug: "github-actions", conclusion: "failure", summary: "", annotations: [], logTail: null, detailsUrl: null }],
  decisions: [],
};

// docs/specs/pr-live-state.md, DI-21.404. The state check informs and never gates: no state concludes `failure`.
describe("the state check of each state", () => {
  const cases: Array<[StateCheckState, string, string | null, RegExp]> = [
    [{ kind: "settling", headSha: HEAD, pendingApps: ["sayso"], until: Date.UTC(2026, 11, 3, 21, 30) }, "queued", null, /^Waits for the reviews of aaaaaaa to settle: sayso pending, until 21:30 UTC at the latest$/],
    [{ kind: "follow_up", followUp, startPost: "The reviews settled." }, "in_progress", null, /^PR follow-up run: triages 2 open sayso findings \(S-1, S-2\) and repairs 1 failed CI check$/],
    [{ kind: "pushed", sha: NEW_HEAD, causes: ["sayso S-1, S-2", "ci test"] }, "completed", "success", /^Pushed bbbbbbb: answers sayso S-1, S-2; ci test$/],
    [{ kind: "waiting" }, "completed", "success", /^Next: Factoree acts on a review app finding, a failed check, a human decision or a base conflict$/],
    [{ kind: "no_commit", reason: "triage kept no finding" }, "completed", "neutral", /^No commit: triage kept no finding$/],
    [{ kind: "handover", reason: "the run ended FAILED" }, "completed", "neutral", /^Handed over to a human: the run ended FAILED$/],
    [{ kind: "superseded", by: NEW_HEAD }, "completed", "neutral", /^Superseded by bbbbbbb$/],
  ];
  it.each(cases)("%j", (state, status, conclusion, title) => {
    const view = stateCheckView(state, links);
    expect(view.status).toBe(status);
    expect(view.conclusion).toBe(conclusion);
    expect(view.title).toMatch(title);
  });

  it("puts the start post, the run page and the agent session in the summary of a run", () => {
    const view = stateCheckView({ kind: "follow_up", followUp, startPost: "The reviews of the pull request settled." }, links);
    expect(view.summary).toContain("The reviews of the pull request settled.");
    expect(view.summary).toContain(`Run page: ${links.runPage}`);
    expect(view.summary).toContain(`Linear agent session: ${links.agentSession}`);
  });

  it("names the conflict files of a base update", () => {
    const base = { ...followUp, trigger: "base" as const, baseUpdate: { previousBaseSha: "d".repeat(40), conflicts: ["a.ts", "b.ts"], failure: null } };
    expect(stateCheckView({ kind: "follow_up", followUp: base, startPost: "" }, links).title).toBe("Resolves the conflict with main in 2 files");
  });

  it("names the files that hold an L4 merge back in the state that ends on a head", () => {
    const view = stateCheckView({ kind: "waiting" }, links, { files: ["package.json"], listCut: false });
    expect(view.title).toContain("package.json");
    expect(view.summary).toContain("Auto-merge stays off.");
    expect(stateCheckView({ kind: "no_commit", reason: "nothing changed" }, links, { files: ["package.json"], listCut: false }).summary).toContain("package.json");
  });

  // docs/specs/unattended-runs.md, DI-21.523. The auto-merge reason holds both sentences.
  it("names a failed check of the head and the check files together, each once", () => {
    const held = { files: ["package.json"], listCut: false };
    const reason = `The check lint failed on the head commit. ${checkFileHoldLine(held) ?? ""}`;
    const waiting = stateCheckView({ kind: "waiting" }, links, held, reason);
    expect(waiting.title).toContain("The check lint failed on the head commit. The change edits files that define a check");
    for (const view of [waiting, stateCheckView({ kind: "no_commit", reason: "nothing changed" }, links, held, reason)]) {
      expect(view.summary.split("The check lint failed on the head commit.")).toHaveLength(2);
      expect(view.summary.split("package.json")).toHaveLength(2);
    }
  });
});

// docs/specs/pr-live-state.md, DI-21.403. Git, not Factoree, must read the trailers.
describe("the cause trailers of a commit", () => {
  const git = (cwd: string, args: string[], input?: string): string =>
    execFileSync("git", args, { cwd, encoding: "utf8", ...(input === undefined ? {} : { input }), env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });

  it("parse with git interpret-trailers and git log", () => {
    const causes = commitCauses({
      findings: followUp.reviewAppFindings ?? [],
      decisions: [{ author: "dana" }, { author: "dana" }],
      ciChecks: ["test"],
      base: { kind: "base-conflict", branch: "main" },
    });
    expect(causes).toEqual(["sayso S-1, S-2", "ci test", "human dana", "base-conflict main"]);
    const message = withTrailers(
      ["Name the loading state (FAC-1) (contract revision 2)", "", "Run ID: run-2", "Base SHA: base", "Patch SHA-256: hash", "Contract revision: 2"].join("\n"),
      { causes, runUrl: links.runPage },
    );
    const directory = mkdtempSync(join(tmpdir(), "trailers-"));
    try {
      expect(git(directory, ["interpret-trailers", "--parse"], message).trim().split("\n")).toEqual([
        "Factoree-Cause: sayso S-1, S-2",
        "Factoree-Cause: ci test",
        "Factoree-Cause: human dana",
        "Factoree-Cause: base-conflict main",
        `Factoree-Run: ${links.runPage}`,
      ]);
      git(directory, ["init", "-q"]);
      writeFileSync(join(directory, "message"), message);
      git(directory, ["-c", "user.name=Factoree", "-c", "user.email=factoree@example.com", "commit", "-q", "--allow-empty", "-F", "message"]);
      expect(git(directory, ["log", "-1", "--format=%(trailers:key=Factoree-Cause,valueonly)"]).trim().split("\n")).toEqual(["sayso S-1, S-2", "ci test", "human dana", "base-conflict main"]);
      expect(causesOfMessage(git(directory, ["log", "-1", "--format=%B"]))).toEqual(causes);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("gives a first publication the run trailer only", () => {
    expect(withTrailers("Title\n\nRun ID: run-1", { causes: [], runUrl: links.runPage })).toBe(`Title\n\nRun ID: run-1\n\nFactoree-Run: ${links.runPage}\n`);
  });
});

const record: PublishedPullRequest = {
  id: "pr-1",
  tenantId: "tenant-1",
  repositoryId: "repo-1",
  repositoryFullName: "acme/api",
  number: 12,
  url: "https://github.com/acme/api/pull/12",
  headBranch: "factoree/run-1",
  headSha: HEAD,
  baseBranch: "main",
  originRunId: "run-1",
  state: "open",
  mergeCommitSha: null,
  closedAt: null,
  reviewerFollowUps: 0,
  contractRevision: 1,
  autoMerge: "off",
  autoMergeReason: null,
  verifiedHeadSha: HEAD,
  autonomyLevel: "L3",
  autoMergeGateBase: null,
  verifiedBaseSha: "c".repeat(40),
  verifiedRunId: "run-1",
  reviewerHandledKey: null,
  reviewerFollowUpKeys: [],
  answeredFindingFingerprints: [],
  reviewAppNoticeKey: null,
  previewUrl: null,
  previewHeadSha: null,
  checkFiles: [],
  checkFilesHeadSha: null,
  openMajors: [],
  openMajorsHeadSha: null,
  contestedFindings: [],
  bringCurrentHeadSha: null,
  workflowId: "pr:tenant-1:acme/api#12",
};

const reject = () => Promise.reject(new Error("not used"));

const checkRun = (appSlug: string, completed: boolean): CheckOnCommit => ({
  kind: "check_run",
  id: 1,
  name: appSlug === "factoreetemp" ? "Factoree" : appSlug,
  appSlug,
  creatorLogin: null,
  completed,
  conclusion: completed ? "success" : null,
  title: null,
  summary: null,
  text: null,
  detailsUrl: null,
});

const build = (stateChecks: StateCheckPort, options: { state?: PublishedPullRequest["state"]; inSet?: boolean; hold?: string; checks?: CheckOnCommit[]; answered?: string[] } = {}) => {
  const events: NewRunEvent[] = [];
  const store: RunEventStore = {
    record: (event) => {
      events.push(event);
      return Promise.resolve();
    },
    list: reject,
    newest: reject,
    find: reject,
  };
  const reviews = {
    reviews: () => Promise.resolve([{ reviewId: 1, authorLogin: "sayso[bot]", authorType: "Bot", state: "COMMENTED", commitSha: HEAD, body: "" }]),
    // Factoree's own state check is queued on the head while the review app finished.
    checksOnCommit: () => Promise.resolve([checkRun("sayso", true), checkRun("factoreetemp", false), ...(options.checks ?? [])]),
  } as unknown as PullRequestReviewPort;
  const logger = createLogger({ level: "error", redactor: new Redactor() });
  const activities = createPullRequestActivities({
    pullRequests: {
      find: () => Promise.resolve({ ...record, state: options.state ?? "open", answeredFindingFingerprints: options.answered ?? [], ...(options.hold === undefined ? {} : { autonomyLevel: "L4", autoMergeReason: options.hold }) }),
      originFacts: () =>
        Promise.resolve({
          productId: "product-1",
          githubInstallationId: "42",
          originWorkflowId: "linear:workspace-1:session-1",
          linearAgentSessionId: "session-1",
          linearIssueId: null,
          workItemTitle: null,
          workItemUrl: null,
          answeredFacts: [],
        }),
    } as unknown as PullRequestStore,
    close: { closeOfRecord: reject, afterFailedDeploy: reject },
    logger,
    autoMerge: { pullRequest: reject, gate: reject, reviews: reject, enable: reject, disable: reject, behindBy: reject, merge: reject },
    deploys: { contains: reject, previousSuccess: reject },
    products: { findById: () => Promise.resolve({ id: "product-1", reviewAppDenyList: [] } as unknown as ProductRecord) },
    agentSession: { respond: reject, url: () => Promise.resolve(links.agentSession) },
    reviews,
    repositories: { listByProduct: () => Promise.resolve([]) },
    workItems: { facts: reject },
    repositoryBaseUrl: () => Promise.resolve("https://github.com"),
    changeSets: {
      changeSetOfPullRequest: () => Promise.resolve(options.inSet === true ? ({} as ChangeSet) : null),
      changeSetOfRun: () => Promise.resolve(null),
      markChangeSetStatus: reject,
      changeSetLock: reject,
      acquireChangeSetLock: reject,
      releaseChangeSetLock: reject,
      recordCheckedHead: reject,
      recordCheckFiles: reject,
    },
    commitStatuses: { setStatus: reject },
    factoreeAppSlug: () => Promise.resolve("factoreetemp"),
    stateChecks,
    runPageUrl: (runId) => `https://factoree.example/runs/${runId}`,
    runIdOfWorkflow: () => Promise.resolve("run-2"),
    events: { store, redactor: new Redactor(), logger },
  });
  return { activities, events };
};

const write = (activities: ReturnType<typeof build>["activities"], intent: StateCheckIntent) =>
  activities.writeStateCheck({ tenantId: "tenant-1", pullRequestId: "pr-1", intent });

// docs/specs/pr-live-state.md. Settle must not wait for Factoree's own check.
describe("readReviewSettle", () => {
  it("ignores Factoree's own queued state check", async () => {
    const { activities } = build({ write: reject, commitMessage: reject });
    expect(await activities.readReviewSettle({ tenantId: "tenant-1", pullRequestId: "pr-1" })).toMatchObject({ pending: false });
  });

  // docs/specs/sayso-early-review.md, DI-21.537. A CI failure keeps the window, so one run takes the failures that follow it.
  it("ends the settle early only for a review app event with every other check passed", async () => {
    const complete = async (openedBy: string, checks: CheckOnCommit[]) =>
      (await build({ write: reject, commitMessage: reject }, { checks }).activities.readReviewSettle({ tenantId: "tenant-1", pullRequestId: "pr-1", openedBy })).complete;
    const ci = checkRun("github-actions", true);
    expect(await complete("sayso", [ci])).toBe(true);
    expect(await complete("github-actions", [ci])).toBe(false);
    expect(await complete("sayso", [{ ...ci, conclusion: "failure" }])).toBe(false);
    expect(await complete("sayso", [checkRun("github-actions", false)])).toBe(false);
  });
});

// docs/specs/pr-live-state.md, DI-21.406. A missing `checks: write` records a run event and stops nothing.
describe("writeStateCheck", () => {
  it("records one run event and answers when the installation refuses the check run", async () => {
    const { activities, events } = build({ write: () => Promise.resolve({ kind: "refused", status: 403, message: "Resource not accessible by integration" }), commitMessage: reject });
    expect(await write(activities, { kind: "waiting" })).toEqual({ written: false });
    expect(events.map((event) => [event.kind, event.subject, event.idempotencyKey])).toEqual([["state_check_refused", { runId: "run-1" }, "pull_request:pr-1:state_check_refused"]]);
  });

  const recording = () => {
    const writes: Array<{ headSha: string; status: string; conclusion: string | null; title: string; when: string }> = [];
    const port: StateCheckPort = {
      write: (input) => {
        writes.push({ headSha: input.headSha, status: input.view.status, conclusion: input.view.conclusion, title: input.view.title, when: input.when });
        return Promise.resolve({ kind: "written" });
      },
      commitMessage: reject,
    };
    return { writes, port };
  };

  // DI-21.408. A set run that pushed nothing to this member is no handover.
  it("shows a set run that pushed nothing to this pull request as no commit", async () => {
    const { writes, port } = recording();
    const { activities } = build(port, { inSet: true });
    await write(activities, { kind: "run_ended", workflowId: "pr-follow-up:1", headSha: HEAD, result: { runId: "run-2", status: "READY_FOR_HUMAN" } });
    expect(writes).toEqual([{ headSha: HEAD, status: "completed", conclusion: "neutral", title: "No commit: the change set pushed no commit to this pull request", when: "always" }]);
  });

  // docs/specs/unattended-runs.md, DI-21.520. The state check names the check that holds the merge.
  it("names the hold of an L4 merge, and keeps the state of the last run", async () => {
    const { writes, port } = recording();
    const { activities } = build(port, { hold: "The check lint failed on the head commit." });
    await write(activities, { kind: "hold_changed", shown: null });
    await write(activities, { kind: "hold_changed", shown: { kind: "handover", reason: "the limit is reached" } });
    expect(writes.map((entry) => entry.title)).toEqual([
      "Factoree does not merge this pull request now: The check lint failed on the head commit.",
      "Handed over to a human: the limit is reached",
    ]);
  });

  // docs/specs/outside-failures.md, DI-21.723. A later review and a passed re-run each change what holds.
  it("names an outside failure as long as the answered check still fails on the head, and no longer", async () => {
    const failed: CheckOnCommit = { ...checkRun("github-actions", true), id: 7, name: "preview", conclusion: "failure" };
    const answered = [outsideFailureFingerprint(HEAD, "check-7")];
    const ended: StateCheckIntent = { kind: "run_ended", workflowId: "pr-follow-up:1", headSha: HEAD, result: { runId: "run-2", status: "ANSWERED", noCommit: "outside_failure" } };
    const titles = async (checks: CheckOnCommit[]) => {
      const { writes, port } = recording();
      const { activities } = build(port, { checks, answered });
      await write(activities, { kind: "waiting" });
      await write(activities, ended);
      return writes.map((entry) => [entry.title, entry.conclusion]);
    };
    const outside = ["No commit: a CI check failed for a reason outside this change, so a person must run it again", "neutral"];
    expect(await titles([failed])).toEqual([outside, outside]);
    expect(await titles([{ ...failed, id: 8, conclusion: "success" }])).toEqual([[NEXT_EVENT, "success"], [NEXT_EVENT, "success"]]);
  });

  // DI-21.408. No state stays queued or in progress on a merged or closed pull request.
  it("completes the check run of a closed pull request, and writes nothing else there", async () => {
    const { writes, port } = recording();
    const { activities } = build(port, { state: "closed" });
    await write(activities, { kind: "waiting" });
    await write(activities, { kind: "ended" });
    expect(writes).toEqual([{ headSha: HEAD, status: "completed", conclusion: "neutral", title: "The pull request closed", when: "present" }]);
  });

  it("records once why an install with no App slug writes no state check", async () => {
    const { activities, events } = build({ write: () => Promise.resolve({ kind: "unconfigured", message: "the install settings name no GitHub App slug" }), commitMessage: reject });
    expect(await write(activities, { kind: "waiting" })).toEqual({ written: false });
    expect(events.map((event) => event.message)).toEqual(["Factoree wrote no Factoree check run on acme/api#12, because the install settings name no GitHub App slug."]);
  });

  it("writes the pushed head with the causes of its commit and supersedes the head the run read", async () => {
    const writes: Array<{ headSha: string; title: string; when: string; detailsUrl: string | null }> = [];
    const { activities } = build({
      write: (input) => {
        writes.push({ headSha: input.headSha, title: input.view.title, when: input.when, detailsUrl: input.detailsUrl });
        return Promise.resolve({ kind: "written" });
      },
      commitMessage: () => Promise.resolve(withTrailers("Fix", { causes: ["sayso S-1"], runUrl: links.runPage })),
    });
    // The bring-current run pushed a merge commit.
    const result = { runId: "run-2", status: "READY_FOR_HUMAN" as const, bringCurrent: { kind: "pushed" as const, commitSha: NEW_HEAD, baseSha: "c".repeat(40) } };
    expect(await write(activities, { kind: "run_ended", workflowId: "pr-follow-up:1", headSha: HEAD, result })).toEqual({ written: true });
    expect(writes).toEqual([
      { headSha: NEW_HEAD, title: "Pushed bbbbbbb: answers sayso S-1", when: "always", detailsUrl: "https://factoree.example/runs/run-2" },
      { headSha: HEAD, title: "Superseded by bbbbbbb", when: "present", detailsUrl: "https://factoree.example/runs/run-2" },
    ]);
  });
});

describe("GitHubStateCheck", () => {
  const tokens = (error: Error | null) => ({ tokenForInstallation: () => (error === null ? Promise.resolve("token") : Promise.reject(error)) });
  const view = stateCheckView({ kind: "waiting" }, links);
  const input = { slug: "acme/api", headSha: HEAD, installationId: "42", view, detailsUrl: null, when: "always" as const };

  it("answers refused when the token mint lacks checks: write", async () => {
    const error = new GitHubAppAuthError("422", 422, "42", ["acme/api"], "The permissions requested are not granted to this installation.");
    const port = new GitHubStateCheck({ apiBaseUrl: "https://api.github.com", tokens: tokens(error), appSlug: () => Promise.resolve("factoreetemp") });
    expect((await port.write(input)).kind).toBe("refused");
  });

  it("writes nothing when the install settings name no App slug", async () => {
    const port = new GitHubStateCheck({ apiBaseUrl: "https://api.github.com", tokens: tokens(null), appSlug: () => Promise.resolve(null), fetch: reject });
    expect((await port.write(input)).kind).toBe("unconfigured");
  });

  it("throws a 403 of a secondary rate limit, so Temporal tries again", async () => {
    const fetch = () => Promise.resolve(new Response(JSON.stringify({ message: "You have exceeded a secondary rate limit" }), { status: 403 }));
    const port = new GitHubStateCheck({ apiBaseUrl: "https://api.github.com", tokens: tokens(null), appSlug: () => Promise.resolve("factoreetemp"), fetch });
    await expect(port.write(input)).rejects.toThrow(/secondary rate limit/);
  });

  it("answers refused when GitHub answers 403", async () => {
    const fetch = () => Promise.resolve(new Response(JSON.stringify({ message: "Resource not accessible by integration" }), { status: 403 }));
    const port = new GitHubStateCheck({ apiBaseUrl: "https://api.github.com", tokens: tokens(null), appSlug: () => Promise.resolve("factoreetemp"), fetch });
    expect(await port.write(input)).toMatchObject({ kind: "refused", status: 403 });
  });

  it("updates the check run of Factoree's App on the head, and not another app's run of the same name", async () => {
    const calls: Array<{ method: string; url: string }> = [];
    const fetch = (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", url: url instanceof Request ? url.url : url.toString() });
      if ((init?.method ?? "GET") === "GET") {
        return Promise.resolve(
          new Response(JSON.stringify({ check_runs: [{ id: 5, name: "Factoree", app: { slug: "other" } }, { id: 6, name: "Factoree", app: { slug: "factoreetemp" } }] }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    };
    const port = new GitHubStateCheck({ apiBaseUrl: "https://api.github.com", tokens: tokens(null), appSlug: () => Promise.resolve("factoreetemp"), fetch });
    expect(await port.write(input)).toEqual({ kind: "written" });
    expect(calls.map((call) => `${call.method} ${call.url.replace("https://api.github.com/repos/acme/api", "")}`)).toEqual([
      `GET /commits/${HEAD}/check-runs?check_name=Factoree&filter=latest&per_page=100`,
      "PATCH /check-runs/6",
    ]);
  });
});
