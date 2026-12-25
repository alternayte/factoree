import { afterEach, describe, expect, it, vi } from "vitest";
import { createPullRequestActivities, type SteerAutoMergeOutput } from "~/activities/pull-request.activities.js";
import type { AutoMergeGate, AutoMergePort, MergeMethod, PullRequestOnGitHub } from "~/domain/pull-requests/auto-merge.js";
import type { AutoMergeUpdate, PublishedPullRequest, PullRequestStore } from "~/domain/pull-requests/pull-request-store.js";
import type { ProductRecord } from "~/domain/products/product-registry.js";
import type { CheckOnCommit, ReviewThreadOnGitHub } from "~/domain/pull-requests/review-apps.js";
import { headCheckHolds } from "~/domain/pull-requests/head-checks.js";
import type { ChangeSet } from "~/domain/pull-requests/change-set-status.js";
import { Redactor } from "~/telemetry/redaction.js";
import { createLogger } from "~/telemetry/logger.js";
import { HttpSaysoClient } from "~/adapters/sayso/sayso-client.js";
import { SaysoError, type SaysoClient, type SaysoReview } from "~/domain/review/sayso.js";

const reject = () => Promise.reject(new Error("not used"));

const build = (
  options: {
    gate?: AutoMergeGate;
    github?: Partial<PullRequestOnGitHub>;
    autoMerge?: PublishedPullRequest["autoMerge"];
    behindBy?: number;
    /** docs/specs/change-sets.md. The state of the provider pull request of a set where this one is the consumer. */
    provider?: PublishedPullRequest["state"];
    /** docs/specs/pr-feedback-loop.md, DI-21.212. The conclusion of the review app sayso's check on the head, or none. */
    sayso?: string | null;
    /** docs/specs/unattended-runs.md. The CI checks per commit, by name: a conclusion, or null while it runs. */
    checks?: Record<string, Record<string, string | null>>;
    /** GitHub's refusal of auto-merge. */
    refusal?: string;
    /** docs/specs/check-file-policy.md. The policy of the product, and the held files of the checked head. */
    checkFilePolicy?: ProductRecord["checkFilePolicy"];
    checkFiles?: string[];
    /** The files GitHub lists for the pull request. Absent rejects the read. */
    gitHubFiles?: Array<{ path: string; status: string; previousPath: string | null }>;
    /** GitHub returned only a part of the files. */
    gitHubListCut?: boolean;
    /** docs/specs/sayso-early-review.md. What the Sayso API answers for the head. */
    saysoApi?: () => Partial<SaysoReview> | SaysoError;
    /** The Sayso client in place of `saysoApi`, the Sayso app of the install settings, and the apps the product mutes. */
    saysoClient?: SaysoClient;
    saysoApp?: string;
    denyList?: string[];
    /** The author of the one open review thread. */
    threadBy?: string;
  } = {},
) => {
  const ciChecks = (sha: string): CheckOnCommit[] =>
    Object.entries(options.checks?.[sha] ?? {}).map(([name, conclusion]) => ({
      kind: "check_run",
      id: 7,
      name,
      appSlug: name === "Factoree" ? "factoreetemp" : "github-actions",
      creatorLogin: null,
      completed: conclusion !== null,
      conclusion,
      title: null,
      summary: null,
      text: null,
      detailsUrl: null,
    }));
  const record: PublishedPullRequest = {
    id: "pr-1",
    tenantId: "tenant-1",
    repositoryId: "repo-1",
    repositoryFullName: "acme/api",
    number: 12,
    url: "https://github.com/acme/api/pull/12",
    headBranch: "factoree/run-1",
    headSha: "head-1",
    baseBranch: "main",
    originRunId: "run-1",
    state: "open",
    mergeCommitSha: null,
    closedAt: null,
    reviewerFollowUps: 0,
    contractRevision: 1,
    autoMerge: options.autoMerge ?? "off",
    autoMergeReason: null,
    verifiedHeadSha: "head-1",
    autonomyLevel: "L4",
    autoMergeGateBase: null,
    verifiedBaseSha: "base-1",
    verifiedRunId: "run-1",
    reviewerHandledKey: null,
    reviewerFollowUpKeys: [],
    answeredFindingFingerprints: [],
    reviewAppNoticeKey: null,
    previewUrl: null,
    previewHeadSha: null,
    checkFiles: options.checkFiles ?? [],
    checkFilesHeadSha: "head-1",
    openMajors: [],
    openMajorsHeadSha: null,
    contestedFindings: [],
    bringCurrentHeadSha: null,
    workflowId: "pr:tenant-1:acme/api#12",
  };
  const github: PullRequestOnGitHub = {
    nodeId: "PR_1",
    headSha: "head-1",
    open: true,
    merged: false,
    mergedAt: null,
    mergeCommitSha: null,
    draft: false,
    mergeableState: "blocked",
    mergeable: true,
    autoMergeEnabled: false,
    baseBranch: "main",
    ...options.github,
  };
  const calls: string[] = [];
  const said: string[] = [];
  const counted: string[] = [];
  const store: PullRequestStore = {
    recordPublished: reject,
    listOpenByAgentSession: reject,
    findByNumber: reject,
    findByCommit: reject,
    recordEvent: reject,
    markClosed: reject,
    listAutoMergeUnavailable: reject,
    originFacts: reject,
    markReviewerHandled: reject,
    addAnsweredFingerprints: reject,
    addContestedFindings: reject,
    markReviewAppNotice: reject,
    countReviewerFollowUp: (_tenantId: string, _id: string, key: string) => {
      counted.push(key);
      record.reviewerFollowUps += 1;
      record.reviewerFollowUpKeys = [...record.reviewerFollowUpKeys, key];
      return Promise.resolve(record.reviewerFollowUps);
    },
    markBringCurrentTried: reject,
    recordBaseFollowUp: reject,
    baseFollowUpOutcome: reject,
    markConflictNotice: reject,
    listOpenByBase: reject,
    listEvents: reject,
    listMergedForDeploy: reject,
    listDeploys: reject,
    recordDeploy: reject,
    setDeployIssueMove: reject,
    openDeployFailure: reject,
    markDeployFollowedUp: reject,
    find: () => Promise.resolve({ ...record }),
    steeringFacts: () => Promise.resolve({ productId: "product-1", githubInstallationId: "42", linearAgentSessionId: "session-1" }),
    setAutoMerge: (_tenantId: string, _id: string, update: AutoMergeUpdate) => {
      const before = { ...record };
      record.autoMerge = update.state;
      record.autoMergeReason = update.reason;
      if (update.gateBase !== undefined) record.autoMergeGateBase = update.gateBase;
      return Promise.resolve(before);
    },
  };
  const port: AutoMergePort = {
    pullRequest: () => Promise.resolve({ ...github }),
    gate: () =>
      Promise.resolve(
        options.gate ?? {
          settings: { allowAutoMerge: true, allowSquash: true, allowMergeCommit: true, allowRebase: false },
          baseRequirements: ["pull_request"],
          requiresUpToDate: false,
        },
      ),
    reviews: () => Promise.resolve([]),
    enable: (_slug: string, pullRequest: PullRequestOnGitHub, method: MergeMethod) => {
      calls.push(`enable ${pullRequest.headSha} ${method}`);
      if (options.refusal !== undefined) return Promise.resolve({ kind: "refused", message: options.refusal });
      github.autoMergeEnabled = true;
      return Promise.resolve({ kind: "enabled" });
    },
    disable: () => {
      calls.push("disable");
      github.autoMergeEnabled = false;
      return Promise.resolve();
    },
    behindBy: () => Promise.resolve(options.behindBy ?? 0),
    merge: (_slug: string, _number: number, sha: string, method: MergeMethod) => {
      calls.push(`merge ${sha} ${method}`);
      return Promise.resolve({ kind: "merged" });
    },
  };
  // docs/specs/change-sets.md, DI-21.157. With `provider`, this pull request consumes one provider pull request.
  const changeSet: ChangeSet | null =
    options.provider === undefined
      ? null
      : {
          originRunId: "run-1",
          targets: ["acme/api", "acme/core"],
          members: [
            { repositoryId: "repo-1", repositoryFullName: "acme/api", githubInstallationId: "1", number: 12, url: record.url, workflowId: record.workflowId, record, statusKey: null },
            {
              repositoryId: "repo-2",
              repositoryFullName: "acme/core",
              githubInstallationId: "1",
              number: 3,
              url: "https://github.com/acme/core/pull/3",
              workflowId: "pr:tenant-1:acme/core#3",
              record: { ...record, id: "pr-2", repositoryId: "repo-2", repositoryFullName: "acme/core", number: 3, state: options.provider },
              statusKey: null,
            },
          ],
          edges: [{ provider: "acme/core", consumer: "acme/api" }],
        };
  let storedApp = options.saysoApp ?? null;
  const activities = createPullRequestActivities({
    pullRequests: store,
    close: { closeOfRecord: reject, afterFailedDeploy: reject },
    logger: createLogger({ level: "error", redactor: new Redactor() }),
    autoMerge: port,
    deploys: { contains: reject, previousSuccess: reject },
    products: { findById: () => Promise.resolve({ reviewAppDenyList: options.denyList ?? [], automaticFollowUpLimit: 3, checkFilePolicy: options.checkFilePolicy ?? "hold" } as unknown as ProductRecord) },
    agentSession: {
      respond: (_sessionId: string, body: string) => {
        said.push(body);
        return Promise.resolve();
      },
    },
    reviews: {
      review: reject,
      canWrite: reject,
      reply: reject,
      comment: reject,
      reviews: () =>
        Promise.resolve(
          options.sayso === undefined ? [] : [{ reviewId: 1, authorLogin: "sayso[bot]", authorType: "Bot", state: "COMMENTED", commitSha: "head-1", body: "" }],
        ),
      checksOnCommit: (_slug: string, sha: string) =>
        Promise.resolve(
          options.sayso === undefined || options.sayso === null
            ? ciChecks(sha)
            : [
                {
                  kind: "check_run" as const,
                  id: 1,
                  name: "sayso",
                  appSlug: "sayso",
                  creatorLogin: null,
                  completed: true,
                  conclusion: options.sayso,
                  title: null,
                  summary: null,
                  text: null,
                  detailsUrl: null,
                  externalId: "round-1",
                },
              ],
        ),
      annotations: reject,
      reviewThreads: () =>
        Promise.resolve(
          options.threadBy === undefined
            ? []
            : [{ id: "t-1", isResolved: false, path: "src/a.ts", line: 3, comments: [{ commentId: 1, authorLogin: options.threadBy, body: "**S-1 · minor** t", url: null }] } as unknown as ReviewThreadOnGitHub],
        ),
      jobLog: reject,
      react: reject,
      unreact: reject,
      conversationComment: reject,
      lineComment: reject,
      lineComments: reject,
      commentBodies: reject,
      changedFiles: () => (options.gitHubFiles === undefined ? reject() : Promise.resolve({ files: options.gitHubFiles, cut: options.gitHubListCut ?? false })),
    },
    repositories: { listByProduct: reject },
    workItems: { facts: reject },
    repositoryBaseUrl: () => Promise.resolve("https://github.com"),
    // docs/specs/change-sets.md. The pull request belongs to no change set.
    changeSets: {
      changeSetOfPullRequest: () => Promise.resolve(changeSet),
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
    ...(options.saysoApi === undefined && options.saysoClient === undefined
      ? {}
      : {
          sayso: () =>
            Promise.resolve({
              appSlug: storedApp,
              recordApp: (slug: string) => {
                storedApp = slug;
                return Promise.resolve();
              },
              client:
                options.saysoClient ??
                ({
                  headReview: () => {
                    const answer = options.saysoApi?.();
                    if (answer instanceof SaysoError) return Promise.reject(answer);
                    return Promise.resolve({ status: "done", reason: "", mode: "gate", verdict: "looks_good", override: null, roundId: "round-1", roundUrl: null, findings: [], ...answer });
                  },
                } as unknown as SaysoClient),
            }),
        }),
    redactText: (text: string) => text.replaceAll("s3cr3t-value", "[REDACTED]"),
  });
  // DI-21.521. The PR workflow keeps the head the last steer saw, and the time to steer again.
  const headChecks: Pick<SteerAutoMergeOutput, "seenHead" | "recheckAt"> = {};
  const steer = async (trigger: "start" | "new_head" | "auto_merge_disabled" | "event" | "base_moved", eventHeadSha: string | null = null, eventSenderLogin: string | null = null) => {
    const { hold, seenHead, recheckAt, ...steered } = await activities.steerAutoMerge({
      tenantId: "tenant-1",
      pullRequestId: "pr-1",
      trigger,
      eventHeadSha,
      eventSenderLogin,
      seenHead: headChecks.seenHead ?? null,
    });
    Object.assign(headChecks, { seenHead: seenHead ?? headChecks.seenHead, recheckAt });
    // DI-21.520. The hold is the reason of an auto-merge that is not on.
    expect(hold ?? null).toBe(steered.state === "enabled" ? null : record.autoMergeReason);
    return steered;
  };
  return { steer, headChecks, record, github, calls, said, counted, activities };
};

/** docs/specs/pr-review-merge-and-deploy.md, D5, DI-21.104 to DI-21.106. */
describe("steerAutoMerge", () => {
  afterEach(() => void vi.useRealTimers());

  it("turns on auto-merge with squash, pinned to the verified head, and says so once", async () => {
    const { steer, calls, said, record } = build();
    expect(await steer("start")).toEqual({ state: "enabled" });
    expect(await steer("event")).toEqual({ state: "enabled" });
    expect(calls).toEqual(["enable head-1 squash"]);
    expect(said).toHaveLength(1);
    expect(record.autoMergeGateBase).toBe("main");
  });

  // docs/specs/pr-feedback-loop.md, DI-21.212.
  it("turns on no auto-merge while a review app's check on the verified head is not success, and names the app", async () => {
    const neutral = build({ sayso: "neutral" });
    expect(await neutral.steer("start")).toEqual({ state: "off" });
    expect(neutral.calls).toEqual([]);
    expect(neutral.record.autoMergeReason).toContain("The check of the review app sayso did not pass");
    const passed = build({ sayso: "success" });
    expect(await passed.steer("start")).toEqual({ state: "enabled" });
    expect(passed.calls).toEqual(["enable head-1 squash"]);
  });

  // docs/specs/check-file-policy.md.
  it("turns on no auto-merge for a held check file and names it, and the allow policy merges", async () => {
    const held = build({ checkFiles: ["package.json"] });
    expect(await held.steer("start")).toEqual({ state: "off" });
    expect(held.calls).toEqual([]);
    expect(held.record.autoMergeReason).toContain("package.json");
    const allowed = build({ checkFiles: ["package.json"], checkFilePolicy: "allow" });
    expect(await allowed.steer("start")).toEqual({ state: "enabled" });
  });

  it("reads the files from GitHub when the record holds the files of an older head", async () => {
    const files = [{ path: "src/a.ts", status: "modified", previousPath: null }];
    const { steer, record, github } = build({ checkFiles: ["package.json"], gitHubFiles: files });
    record.headSha = record.verifiedHeadSha = github.headSha = "head-2";
    expect(await steer("new_head")).toEqual({ state: "enabled" });
    files.push({ path: "vitest.config.ts", status: "modified", previousPath: null });
    expect(await steer("event")).toEqual({ state: "off" });
    expect(record.autoMergeReason).toContain("vitest.config.ts");
  });

  it("holds a head whose file list GitHub cut, and says why", async () => {
    const { steer, record } = build({ gitHubFiles: [{ path: "src/a.ts", status: "modified", previousPath: null }], gitHubListCut: true });
    record.checkFilesHeadSha = null;
    expect(await steer("event")).toEqual({ state: "off" });
    expect(record.autoMergeReason).toContain("GitHub lists only a part of the changed files");
  });

  it("keeps the pull request as L3 and posts Needs your attention once when the gate fails", async () => {
    const { steer, calls, said } = build({
      gate: { settings: { allowAutoMerge: false, allowSquash: true, allowMergeCommit: false, allowRebase: false }, baseRequirements: [], requiresUpToDate: false },
    });
    expect(await steer("start")).toEqual({ state: "unavailable" });
    expect(await steer("event")).toEqual({ state: "unavailable" });
    expect(calls).toEqual([]);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("Needs your attention");
    expect(said[0]).toContain("Allow auto-merge");
  });

  it("turns auto-merge off on a head Factoree did not verify, and on again for a new verified head", async () => {
    const { steer, calls, github, record } = build();
    await steer("start");
    github.headSha = "head-2";
    expect(await steer("new_head")).toEqual({ state: "off" });
    record.verifiedHeadSha = "head-3";
    record.checkFilesHeadSha = "head-3";
    github.headSha = "head-3";
    expect(await steer("new_head")).toEqual({ state: "enabled" });
    expect(calls).toEqual(["enable head-1 squash", "disable", "enable head-3 squash"]);
  });

  it("never turns auto-merge on again after a human turned it off", async () => {
    const { steer, calls, github } = build();
    await steer("start");
    github.autoMergeEnabled = false;
    expect(await steer("auto_merge_disabled", "head-1")).toEqual({ state: "stopped" });
    expect(await steer("event")).toEqual({ state: "stopped" });
    expect(calls).toEqual(["enable head-1 squash"]);
  });

  // docs/specs/unattended-runs.md, DI-21.518. GitHub merges an `unstable` pull request at once.
  it("merges no pull request with a pending check or a failed optional check, and names the check", async () => {
    const github = { mergeableState: "unstable" };
    const checks: Record<string, Record<string, string | null>> = { "head-1": { build: "success", lint: null, Factoree: null }, "base-1": { build: "success" } };
    const built = build({ github, checks });
    expect(await built.steer("event")).toEqual({ state: "off" });
    expect(built.record.autoMergeReason).toBe("The check lint is still pending on the head commit.");
    checks["head-1"] = { build: "success", lint: "failure" };
    expect(await built.steer("event")).toEqual({ state: "off" });
    expect(built.record.autoMergeReason).toBe("The check lint failed on the head commit.");
    expect(built.calls).toEqual([]);
    // The base is broken in the same check, so the pull request did not break it.
    checks["base-1"] = { build: "success", lint: "failure" };
    expect(await built.steer("event")).toEqual({ state: "enabled" });
    expect(built.calls).toEqual(["merge head-1 squash"]);
  });

  // DI-21.521. An edit or a comment review can arrive before GitHub creates the first check.
  it("holds a head with no check for 10 minutes, whatever steers it, and merges it after them", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const pushed = Date.now();
    const checks: Record<string, Record<string, string | null>> = { "base-1": { build: "success" } };
    const built = build({ github: { mergeableState: "clean" }, checks });
    expect(await built.steer("start")).toEqual({ state: "off" });
    expect(built.record.autoMergeReason).toBe("The checks of the head commit did not start yet.");
    vi.setSystemTime(pushed + 9 * 60_000);
    expect(await built.steer("event")).toEqual({ state: "off" });
    expect(built.headChecks.recheckAt).toBe(pushed + 10 * 60_000);
    // A new head starts its own 10 minutes, also when an event other than the push shows it first.
    built.github.headSha = built.record.verifiedHeadSha = built.record.checkFilesHeadSha = "head-2";
    vi.setSystemTime(pushed + 11 * 60_000);
    expect(await built.steer("event")).toEqual({ state: "off" });
    expect(built.headChecks.recheckAt).toBe(pushed + 21 * 60_000);
    expect(built.calls).toEqual([]);
    vi.setSystemTime(pushed + 21 * 60_000);
    expect(await built.steer("event")).toEqual({ state: "enabled" });
    expect(built.headChecks.recheckAt).toBeUndefined();
    expect(built.calls).toEqual(["merge head-2 squash"]);
  });

  it("writes no secret of a check name to the record, the state check or Linear", async () => {
    const built = build({ checks: { "head-1": { "deploy s3cr3t-value": "failure" } } });
    await built.steer("event");
    expect(built.record.autoMergeReason).toBe("The check deploy [REDACTED] failed on the head commit.");
    const refused = build({ refusal: "bad token s3cr3t-value" });
    await refused.steer("event");
    await refused.steer("event");
    expect(refused.record.autoMergeReason).toContain("bad token [REDACTED]");
    expect(refused.said).toEqual([expect.stringContaining("bad token [REDACTED]")]);
  });

  it("takes no late auto-merge event of its own app as a human", async () => {
    const built = build();
    await built.steer("start");
    expect(await built.steer("auto_merge_disabled", "head-1", "factoreetemp[bot]")).toEqual({ state: "enabled" });
    expect(await built.steer("auto_merge_disabled", "head-1", "dana")).toEqual({ state: "stopped" });
  });

  // docs/specs/unattended-runs.md, DI-21.519.
  it("reads the gate again at each steer, and never against a human who turned auto-merge off", async () => {
    const gate = { settings: { allowAutoMerge: false, allowSquash: true, allowMergeCommit: false, allowRebase: false }, baseRequirements: ["pull_request"], requiresUpToDate: false };
    const built = build({ gate });
    expect(await built.steer("start")).toEqual({ state: "unavailable" });
    gate.settings.allowAutoMerge = true;
    expect(await built.steer("event")).toEqual({ state: "enabled" });
    // The gate broke again, so the auto-merge that Factoree turned on goes off.
    gate.settings.allowAutoMerge = false;
    expect(await built.steer("event")).toEqual({ state: "unavailable" });
    expect(built.calls).toEqual(["enable head-1 squash", "disable"]);

    const stopped = build({ autoMerge: "stopped", gate });
    expect(await stopped.steer("event")).toEqual({ state: "stopped" });
    expect(stopped.said).toEqual([]);
  });

  it("posts one refusal of GitHub once, however many events follow", async () => {
    const checks: Record<string, Record<string, string | null>> = {};
    const built = build({ refusal: "the plan has no auto-merge", checks });
    await built.steer("event");
    checks["head-1"] = { lint: null };
    await built.steer("event");
    checks["head-1"] = { lint: "success" };
    expect(await built.steer("event")).toEqual({ state: "unavailable" });
    expect(built.said).toHaveLength(1);
  });

  // docs/specs/pr-review-merge-and-deploy.md, D7, DI-21.157.
  it("holds a consumer of a change set until every provider pull request merged", async () => {
    const waiting = build({ provider: "open" });
    expect(await waiting.steer("start")).toEqual({ state: "off" });
    expect(waiting.calls).toEqual([]);
    const merged = build({ provider: "merged" });
    expect(await merged.steer("start")).toEqual({ state: "enabled" });
    expect(merged.calls).toEqual(["enable head-1 squash"]);
  });

  it("merges at once, pinned to the head, when GitHub can merge it now", async () => {
    const { steer, calls } = build({ github: { mergeableState: "clean" } });
    await steer("start");
    expect(calls).toEqual(["merge head-1 squash"]);
  });

  // docs/specs/pr-review-merge-and-deploy.md, slice 4, DI-21.115.
  it("asks for a bring-current update before an L4 merge when the base requires the branch up to date", async () => {
    const strict = {
      settings: { allowAutoMerge: true, allowSquash: true, allowMergeCommit: false, allowRebase: false },
      baseRequirements: ["required_status_checks"],
      requiresUpToDate: true,
    };
    const behind = build({ gate: strict, behindBy: 2 });
    expect(await behind.steer("start")).toEqual({ state: "off", bringCurrent: "up_to_date" });
    expect(behind.calls).toEqual([]);

    const current = build({ gate: strict, behindBy: 0 });
    expect(await current.steer("start")).toEqual({ state: "enabled" });
    expect(current.calls).toEqual(["enable head-1 squash"]);
  });

  it("asks for a bring-current update instead of a merge when the branch conflicts", async () => {
    const { steer, calls } = build({ github: { mergeable: false, mergeableState: "dirty" } });
    expect(await steer("start")).toEqual({ state: "off", bringCurrent: "conflict" });
    expect(calls).toEqual([]);
  });

  it("checks an auto-merge that is on again when the base branch moves", async () => {
    const strict = {
      settings: { allowAutoMerge: true, allowSquash: true, allowMergeCommit: false, allowRebase: false },
      baseRequirements: ["required_status_checks"],
      requiresUpToDate: true,
    };
    const built = build({ gate: strict });
    await built.steer("start");
    built.github.mergeableState = "behind";
    expect(await built.steer("event")).toEqual({ state: "enabled" });
    expect(await built.steer("base_moved")).toEqual({ state: "enabled", bringCurrent: "up_to_date" });
  });
});

/** DI-21.114. An activity retry after a successful write must not count a PR reviewer follow-up run twice. */
describe("countReviewerFollowUp", () => {
  it("counts one PR follow-up run once per run id", async () => {
    const { activities, counted } = build();
    const count = (runId: string) => activities.countReviewerFollowUp({ tenantId: "tenant-1", pullRequestId: "pr-1", runId });
    expect(await count("run-2")).toEqual({ count: 1 });
    expect(await count("run-2")).toEqual({ count: 1 });
    expect(await count("run-3")).toEqual({ count: 2 });
    expect(counted).toEqual(["run-2", "run-3"]);
  });
});

/** docs/specs/pr-review-merge-and-deploy.md, slice 4, DI-21.117. A stale event starts no bring-current run. */
describe("planBringCurrent", () => {
  const plan = (built: ReturnType<typeof build>, reason: "conflict" | "up_to_date") =>
    built.activities.planBringCurrent({ tenantId: "tenant-1", pullRequestId: "pr-1", reason, triggerKey: "delivery-1" });

  it("starts no run when the head holds the base already", async () => {
    const built = build({ github: { mergeable: false, mergeableState: "dirty" }, behindBy: 0 });
    expect(await plan(built, "conflict")).toEqual({ kind: "none", reason: "the head holds the base already" });
  });

  it("starts no run when GitHub reports no conflict now", async () => {
    const built = build({ github: { mergeable: true, mergeableState: "clean" }, behindBy: 3 });
    expect(await plan(built, "conflict")).toEqual({ kind: "none", reason: "the branch does not conflict" });
  });

  it("starts no run when the head on GitHub is not the recorded head", async () => {
    const built = build({ github: { headSha: "head-2", mergeable: false, mergeableState: "dirty" }, behindBy: 3 });
    expect(await plan(built, "conflict")).toEqual({ kind: "none", reason: "the head moved" });
  });

  it("goes on to plan the run when the branch conflicts and is behind", async () => {
    // The fake store refuses `originFacts`, so reaching it proves the gate let the update through.
    const built = build({ github: { mergeable: false, mergeableState: "dirty" }, behindBy: 3 });
    await expect(plan(built, "conflict")).rejects.toThrow("not used");
    const strict = build({ github: { mergeableState: "behind" }, behindBy: 1 });
    await expect(plan(strict, "up_to_date")).rejects.toThrow("not used");
  });
});

/** docs/specs/unattended-runs.md, DI-21.518. */
describe("headCheckHolds", () => {
  const run = (id: number, name: string, conclusion: string | null, appSlug = "github-actions"): CheckOnCommit => ({
    kind: "check_run",
    id,
    name,
    appSlug,
    creatorLogin: null,
    completed: conclusion !== null,
    conclusion,
    title: null,
    summary: null,
    text: null,
    detailsUrl: null,
  });
  const holds = (head: CheckOnCommit[], base: CheckOnCommit[], inGrace = false) => headCheckHolds({ head, base, reviewApps: ["sayso"], factoreeSlug: "factoreetemp", inGrace });
  const failed = [{ reason: "failed", names: ["test"] }];

  it.each(["cancelled", "stale", "action_required"])("excuses no failure with a base check that ended %s", (conclusion) => {
    expect(holds([run(1, "test", "failure")], [run(2, "test", conclusion)])).toEqual(failed);
  });

  it.each(["failure", "timed_out", "startup_failure"])("excuses a failure with a base check that ended %s", (conclusion) => {
    expect(holds([run(1, "test", "failure")], [run(2, "test", conclusion)])).toEqual([]);
  });

  it("replaces only a cancelled or stale run with a newer run of one app and name", () => {
    expect(holds([run(5, "test", "cancelled"), run(9, "test", "success")], [])).toEqual([]);
    expect(holds([run(5, "test", "stale"), run(9, "test", "success")], [])).toEqual([]);
    expect(holds([run(5, "test", "success"), run(9, "test", "cancelled")], [])).toEqual(failed);
    // Two workflows can hold a job of one name, so a newer pass hides no failure and no pending run.
    expect(holds([run(5, "test", "failure"), run(9, "test", "success")], [])).toEqual(failed);
    expect(holds([run(5, "test", null), run(9, "test", "success")], [])).toEqual([{ reason: "pending", names: ["test"] }]);
    expect(holds([run(5, "test", "failure")], [run(3, "test", "success"), run(4, "test", "failure")])).toEqual(failed);
    expect(holds([run(9, "test", "failure"), run(5, "test", "success")], [])).toEqual(failed);
    // The base passes again, so its old failure excuses nothing.
    expect(holds([run(9, "test", "failure")], [run(3, "test", "failure"), run(4, "test", "success")])).toEqual(failed);
    // Another app with the same check name decides for itself.
    expect(holds([run(5, "test", "failure"), run(9, "test", "success", "circleci")], [run(3, "test", "failure", "circleci")])).toEqual(failed);
  });

  it("waits for the first check while only a review app wrote one", () => {
    expect(holds([run(1, "sayso", "success", "sayso")], [run(2, "test", "success")], true)).toEqual([{ reason: "not_started", names: [] }]);
    expect(holds([run(1, "sayso", "success", "sayso")], [run(2, "sayso", "success", "sayso")], true)).toEqual([]);
  });
});

// docs/specs/sayso-early-review.md, "After publication". At L4 the merge waits for a finished Sayso review.
describe("steerAutoMerge with a Sayso connection", () => {
  const BLOCKER = {
    id: "S-2", status: "open", severity: "blocker", category: "correctness", blocking: true, preExisting: false, evidence: "test", challenge: "confirmed",
    path: "src/a.ts", startLine: 3, endLine: 3, title: "t", body: "b",
  };

  it("waits for the first review of a head that no Sayso check names, and steers again by itself", async () => {
    let answer: Partial<SaysoReview> = { status: "none", roundId: null };
    const { steer, record, calls, headChecks } = build({ saysoApi: () => answer });
    expect(await steer("start")).toEqual({ state: "off" });
    expect(record.autoMergeReason).toBe("Sayso did not finish its review of the head commit.");
    expect(headChecks.recheckAt).toBeGreaterThan(Date.now());
    answer = {};
    expect(await steer("event")).toEqual({ state: "enabled" });
    expect(calls).toEqual(["enable head-1 squash"]);
    expect(headChecks.recheckAt).toBeUndefined();
  });

  it("reads the API and not the check: a minor and an override pass, an open blocker holds", async () => {
    expect(await build({ sayso: "neutral", saysoApi: () => ({ findings: [{ ...BLOCKER, severity: "minor", blocking: false }] }) }).steer("start")).toEqual({ state: "enabled" });
    expect(await build({ sayso: "failure", saysoApi: () => ({ findings: [BLOCKER], override: { login: "sam", reason: "known" } }) }).steer("start")).toEqual({ state: "enabled" });
    const held = build({ sayso: "neutral", saysoApi: () => ({ findings: [BLOCKER] }) });
    expect(await held.steer("start")).toEqual({ state: "off" });
    expect(held.record.autoMergeReason).toBe("Sayso has an open finding on the head commit: S-2 (blocker) at src/a.ts:3.");
  });

  it("holds while Sayso does not answer, and holds nothing where Sayso must not act or does not know the repository", async () => {
    const down = build({ saysoApi: () => new SaysoError("unavailable", "Sayso did not answer: s3cr3t-value") });
    expect(await down.steer("start")).toEqual({ state: "off" });
    expect(down.record.autoMergeReason).toBe("Factoree could not read the Sayso review of the head commit: Sayso did not answer: [REDACTED].");
    expect(await build({ saysoApi: () => ({ status: "none", mode: "shadow" }) }).steer("start")).toEqual({ state: "enabled" });
    expect(await build({ saysoApi: () => new SaysoError("unknown_repository", "Sayso does not know the repository") }).steer("start")).toEqual({ state: "enabled" });
  });

  // DI-21.536. A proxy that answers 404 for a stopped Sayso must not merge a head that nobody reviewed.
  it("holds on the 404 of a proxy", async () => {
    const saysoClient = new HttpSaysoClient({ url: "https://sayso.test", serviceKey: "k" }, () => Promise.resolve(new Response("404 page not found", { status: 404, headers: { "content-type": "text/plain" } })));
    const held = build({ saysoClient });
    expect(await held.steer("start")).toEqual({ state: "off" });
    expect(held.record.autoMergeReason).toContain("Factoree could not read the Sayso review of the head commit: Sayso answered 404");
  });

  // DI-21.540. The stored app decides the mute, so an outage of a muted Sayso holds nothing.
  it("stores the app of the first Sayso check, and then asks nothing of a muted Sayso", async () => {
    let calls = 0;
    const down = () => {
      calls += 1;
      return new SaysoError("unavailable", "Sayso did not answer");
    };
    expect(await build({ saysoApi: down, saysoApp: "sayso", denyList: ["Sayso"] }).steer("start")).toEqual({ state: "enabled" });
    expect(calls).toBe(0);
    expect(await build({ saysoApi: down, denyList: ["Sayso"] }).steer("start")).toEqual({ state: "off" });

    let answer: Partial<SaysoReview> | SaysoError = {};
    const learned = build({ sayso: "neutral", denyList: ["sayso"], saysoApi: () => answer });
    expect(await learned.steer("start")).toEqual({ state: "enabled" });
    answer = new SaysoError("unavailable", "Sayso did not answer");
    expect(await learned.steer("event")).toEqual({ state: "enabled" });
  });

  it("reads an old Sayso thread on a head with no Sayso check as Sayso's own, once the app is stored", async () => {
    const saysoApi = () => ({ findings: [{ ...BLOCKER, severity: "minor", blocking: false }] });
    expect(await build({ sayso: null, threadBy: "sayso[bot]", saysoApi, saysoApp: "sayso" }).steer("start")).toEqual({ state: "enabled" });
  });

  // DI-21.541. The pull request says that auto-merge stays off while the major is open.
  it("holds by the recorded major whatever the mode and the connection are now, until Sayso finished its review of the head", async () => {
    const steerWith = async (options: Parameters<typeof build>[0], head = "head-1") => {
      const built = build(options);
      Object.assign(built.record, { openMajors: ["(major, correctness) at src/a.ts:3: The total is wrong"], openMajorsHeadSha: head });
      return { ...(await built.steer("start")), reason: built.record.autoMergeReason, recheckAt: built.headChecks.recheckAt };
    };
    const held = await steerWith({});
    expect(held).toMatchObject({ state: "off", reason: "Factoree published the head commit with an open Sayso finding: (major, correctness) at src/a.ts:3: The total is wrong. Sayso gave no finished review of it since." });
    expect(held.recheckAt).toBeGreaterThan(Date.now());
    expect((await steerWith({ saysoApi: () => ({ mode: "shadow" }) })).state).toBe("off");
    expect((await steerWith({ saysoApi: () => ({}), saysoApp: "sayso", denyList: ["sayso"] })).state).toBe("off");
    expect((await steerWith({ saysoApi: () => ({}) })).state).toBe("enabled");
    expect((await steerWith({ saysoApi: () => ({ status: "failed", override: { login: "sam", reason: "known" } }) })).state).toBe("enabled");
    expect((await steerWith({}, "head-0")).state).toBe("enabled");
  });
});
