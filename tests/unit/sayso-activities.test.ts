import type { PublishedPullRequest } from "~/domain/pull-requests/pull-request-store.js";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSaysoActivities, type RequestEarlyReviewInput } from "~/activities/sayso.activities.js";
import { LocalProcessSandbox } from "~/adapters/sandbox/local/local-process-sandbox.js";
import type { RecordSaysoFindingInput } from "~/domain/review/review-finding-store.js";
import type { ProductRecord } from "~/domain/products/product-registry.js";
import { capturePatch } from "~/domain/publishing/patch.js";
import { SaysoError, type SaysoClient, type SaysoEarlyRequest, type SaysoFault, type SaysoFinding, type SaysoMode, type SaysoReview } from "~/domain/review/sayso.js";
import { Redactor } from "~/telemetry/redaction.js";
import { createLogger } from "~/telemetry/logger.js";
import { MemorySecretStore } from "../support/memory-secret-store.js";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const SECRET = "s3cr3t-value";

interface Options {
  mode?: "off" | "shadow" | "comment" | "gate";
  connected?: boolean;
  switchOn?: boolean;
  fault?: SaysoFault;
  review?: Partial<SaysoReview>;
  /** The Sayso app of the install settings, and the apps the product mutes. */
  appSlug?: string;
  denyList?: string[];
  /** The version of this Sayso, and the app it names. */
  version?: string;
  namesApp?: string;
  contested?: string[];
}

/** One checkout with a captured change, and a Sayso that records what it receives. */
const build = async (options: Options = {}) => {
  const root = mkdtempSync(join(tmpdir(), "factoree-sayso-"));
  directories.push(root);
  const sandbox = new LocalProcessSandbox({ rootDirectory: root });
  const ref = await sandbox.create({ runId: "run-1", tenantId: "tenant-1", productId: "product-1" });
  const path = join(ref.workspacePath, "primary");
  mkdirSync(path, { recursive: true });
  const git = (...args: string[]): string =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-C", path, ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  writeFileSync(join(path, "a.txt"), "one\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  const baseSha = git("rev-parse", "HEAD");
  writeFileSync(join(path, "a.txt"), "two\n");
  writeFileSync(join(path, "b.bin"), Buffer.from([0, 255, 1, 254]));
  const redactor = new Redactor([SECRET]);
  const captured = await capturePatch({ sandbox, redactor }, { ref, primaryPath: path, baseSha });
  // A validator session writes in the same worktree while Factoree reads the patch.
  writeFileSync(join(path, "a.txt"), "three\n");

  const requests: SaysoEarlyRequest[] = [];
  const stored: RecordSaysoFindingInput[] = [];
  const cancelled: string[] = [];
  const contested = [...(options.contested ?? [])];
  const client: SaysoClient = {
    connection: () => (options.appSlug === undefined ? Promise.resolve({ version: options.version ?? "0.5.0", mode: options.mode ?? "gate", ...(options.namesApp === undefined ? {} : { appSlug: options.namesApp }) }) : Promise.reject(new Error("no call was expected"))),
    requestEarlyReview: (request) => {
      requests.push(request);
      return options.fault === undefined ? Promise.resolve({ id: "early-1" }) : Promise.reject(new SaysoError(options.fault, `Sayso said no to ${SECRET}`));
    },
    earlyReview: () =>
      options.fault === undefined
        ? Promise.resolve({ status: "done", reason: "", mode: "gate", verdict: "blocking", override: null, roundId: "r-1", roundUrl: "https://sayso.test/rounds/r-1", findings: [], ...options.review })
        : Promise.reject(new SaysoError(options.fault, "no answer")),
    headReview: () => Promise.reject(new Error("not used")),
    cancelEarlyReview: (id) => {
      cancelled.push(id);
      return id === "early-gone" ? Promise.reject(new SaysoError("refused", "no such early review")) : Promise.resolve();
    },
  };
  const activities = createSaysoActivities({
    sayso: () => Promise.resolve(options.connected === false ? null : { client, appSlug: options.appSlug ?? null, recordApp: () => Promise.resolve() }),
    products: { findById: () => Promise.resolve({ earlySaysoReview: options.switchOn ?? true, reviewAppDenyList: options.denyList ?? [] } as unknown as ProductRecord) },
    sandbox,
    secrets: new MemorySecretStore(),
    redactor,
    logger: createLogger({ level: "silent", redactor }),
    reviewFindings: {
      recordSayso: (finding) => {
        stored.push(finding);
        return Promise.resolve();
      },
    },
    pullRequests: {
      find: () => Promise.resolve({ contestedFindings: contested } as unknown as PublishedPullRequest),
      addContestedFindings: (_tenantId, _id, keys) => {
        contested.push(...keys);
        return Promise.resolve();
      },
    },
    runPageUrl: (runId) => `https://factoree.example/runs/${runId}`,
  });
  const input: RequestEarlyReviewInput = {
    tenantId: "tenant-1", productId: "product-1", runId: "run-1", attempt: 2, spriteId: ref.id, adapter: ref.adapter, workspacePath: ref.workspacePath,
    target: { repository: "Acme/App", path, baseSha, treeSha: captured.treeSha, patchSha256: captured.patchSha256 },
    changeSet: false, title: `Name the state ${SECRET}`, previousId: "early-0", pullRequest: 7,
  };
  return { activities, input, requests, captured, baseSha, stored, cancelled, contested };
};

/** docs/specs/sayso-early-review.md, "The early review". */
describe("requestEarlyReview", { timeout: 30_000 }, () => {
  it("sends the exact captured patch and only the fields of the spec, whatever the worktree holds now", async () => {
    const { activities, input, requests, captured, baseSha } = await build();
    expect(await activities.requestEarlyReview(input)).toEqual({ kind: "requested", id: "early-1" });
    const { patch, ...rest } = requests[0] as SaysoEarlyRequest;
    expect(Buffer.from(patch).toString("base64")).toBe(captured.patchBase64);
    expect(rest).toEqual({
      idempotencyKey: "run-1/2",
      repository: "Acme/App",
      baseSha,
      treeSha: captured.treeSha,
      patchSha256: captured.patchSha256,
      title: "Name the state [REDACTED]",
      runUrl: "https://factoree.example/runs/run-1",
      previousId: "early-0",
      pullRequest: 7,
    });
  });

  it("sends the same request on a retry, and names the repository in the key of a change set", async () => {
    const { activities, input, requests } = await build();
    await activities.requestEarlyReview({ ...input, changeSet: true });
    await activities.requestEarlyReview({ ...input, changeSet: true });
    expect(requests[1]).toEqual(requests[0]);
    expect(requests[0]?.idempotencyKey).toBe("run-1/2/acme/app");
  });

  it("sends nothing when the tree does not give the verified patch", async () => {
    const { activities, input, requests } = await build();
    await expect(activities.requestEarlyReview({ ...input, target: { ...input.target, patchSha256: "0".repeat(64) } })).rejects.toThrow("verified patch");
    expect(requests).toEqual([]);
  });

  it.each([[{ connected: false }], [{ switchOn: false }], [{ mode: "shadow" }], [{ mode: "off" }], [{ fault: "unknown_repository" }], [{ appSlug: "sayso", denyList: ["Sayso"] }]] as Options[][])(
    "is off with %o",
    async (options) => {
      const { activities, input } = await build(options);
      expect(await activities.requestEarlyReview(input)).toEqual({ kind: "off" });
    },
  );

  // docs/specs/sayso-integration.md.
  const intent = { goal: `Show the state ${SECRET}`, criteria: ["The list shows the state."], unchecked: ["The state reads well."], constraints: ["No new dependency."] };
  const answer = { finding: "S-1", reason: `The caller checks it, ${SECRET}.`, citations: [{ path: "a.txt", line: 1 }], key: "a.txt a key leaks" };

  it("sends the intent and the answers, redacted, only to a Sayso that knows the fields", async () => {
    const old = await build();
    await old.activities.requestEarlyReview({ ...old.input, pullRequestId: "pr-1", intent, answers: [answer] });
    expect(Object.keys(old.requests[0] ?? {})).not.toContain("description");
    expect(Object.keys(old.requests[0] ?? {})).not.toContain("answers");
    expect(old.contested).toEqual([]);

    const { activities, input, requests, contested } = await build({ version: "0.6.0" });
    expect(await activities.requestEarlyReview({ ...input, pullRequestId: "pr-1", intent, answers: [answer] })).toEqual({ kind: "requested", id: "early-1", takesAnswers: true, answered: true });
    expect(requests[0]?.description).toBe(
      "Goal:\nShow the state [REDACTED]\n\nWhat the change must do:\n- The list shows the state.\n\nWhat the ticket also asks for, and no check proves:\n- The state reads well.\n\nConstraints:\n- No new dependency.",
    );
    expect(requests[0]?.answers).toEqual([{ finding: "S-1", reason: "The caller checks it, [REDACTED].", citations: [{ path: "a.txt", line: 1 }] }]);
    expect(contested).toEqual(["a.txt a key leaks"]);
  });

  it("sends no answer that no ledger can hold, because Sayso refuses the request", async () => {
    const { activities, input, requests } = await build({ version: "0.6.0" });
    expect(await activities.requestEarlyReview({ ...input, previousId: null, pullRequest: null, answers: [answer] })).toEqual({ kind: "requested", id: "early-1", takesAnswers: true });
    expect(requests[0]?.answers).toBeUndefined();
  });

  it("is missing in a mode it does not know, and off when the named app is muted", async () => {
    const unknown = await build({ mode: "advise" as SaysoMode });
    expect(await unknown.activities.requestEarlyReview(unknown.input)).toEqual({ kind: "missing", reason: 'Sayso answered the mode "advise", which this Factoree does not know' });
    const muted = await build({ version: "0.6.0", namesApp: "sayso-acme", denyList: ["sayso-acme"] });
    expect(await muted.activities.requestEarlyReview(muted.input)).toEqual({ kind: "off" });
  });

  it("is missing after a refusal, and tries again after an outage", async () => {
    const refused = await build({ fault: "forbidden" });
    expect(await refused.activities.requestEarlyReview(refused.input)).toEqual({ kind: "missing", reason: "Sayso said no to [REDACTED]" });
    const down = await build({ fault: "unavailable" });
    await expect(down.activities.requestEarlyReview(down.input)).rejects.toThrow(SaysoError);
  });
});

describe("readEarlyReview", { timeout: 30_000 }, () => {
  const read = { tenantId: "tenant-1", productId: "product-1", runId: "run-1", attempt: 2, id: "early-1", repository: "acme/app", changeSet: false };
  const finding: SaysoFinding = {
    id: "S-1", status: "open", severity: "blocker", category: "security", blocking: true, preExisting: false, evidence: "test", challenge: "confirmed",
    path: "src/a.ts", startLine: 3, endLine: 4, title: "A key leaks", body: `The log prints ${SECRET}. ${"x".repeat(9_000)}`,
  };

  it("redacts and clips each finding, and names the status of each one of the round", async () => {
    const proof = { evidenceDetail: `It fails with ${SECRET}`, testPath: "a.test.ts", challengeReason: "A guest reaches it." };
    const closed = { ...finding, id: "S-2", status: "withdrawn", answer: { outcome: "withdrawn", reason: `The guard holds ${SECRET}` } };
    const { activities } = await build({ review: { costUsd: 0.4, findings: [{ ...finding, ...proof }, closed] } });
    const answer = await activities.readEarlyReview(read);
    if (answer.kind !== "done") throw new Error(answer.kind);
    expect(answer.findings).toHaveLength(1);
    expect(answer.findings[0]).toMatchObject({ rank: "blocker", place: "src/a.ts:3-4", title: "A key leaks" });
    expect(answer.findings[0]?.body).toHaveLength(4_000);
    expect(JSON.stringify(answer)).not.toContain(SECRET);
    expect(answer.findings[0]).toMatchObject({ id: "S-1", evidence: "It fails with [REDACTED]", testPath: "a.test.ts", challengeReason: "A guest reaches it." });
    expect(answer.findings[0]?.contestable).toBeUndefined();
    expect(answer).toMatchObject({ costUsd: 0.4, ledger: [{ finding: "S-1", status: "open" }, { finding: "S-2", status: "withdrawn", decision: { outcome: "withdrawn", reason: "The guard holds [REDACTED]" } }] });
  });

  // docs/specs/sayso-integration.md, DI-21.676.
  it("offers a finding for one contest per pull request, whatever its line and its id are now", async () => {
    const other = { ...finding, id: "S-9", title: "Another defect" };
    const { activities } = await build({ version: "0.6.0", contested: ["src/a.ts a key leaks"], review: { findings: [finding, other] } });
    const answer = await activities.readEarlyReview({ ...read, takesAnswers: true, pullRequestId: "pr-1" });
    if (answer.kind !== "done") throw new Error(answer.kind);
    expect(answer.findings.map(({ id, contestable, contested }) => [id, contestable, contested])).toEqual([["S-1", undefined, true], ["S-9", true, undefined]]);
  });

  it("ends the wait at once with a word it does not know, and names what a queued round waits for", async () => {
    expect(await (await build({ review: { status: "parked" } })).activities.readEarlyReview(read)).toEqual({ kind: "missing", reason: 'Sayso answered the status "parked", which this Factoree does not know' });
    expect(await (await build({ review: { status: "queued", mode: "advise" } })).activities.readEarlyReview(read)).toMatchObject({ kind: "missing" });
    expect(await (await build({ review: { status: "queued", waitsFor: "Waits for a free agent slot, 2 ahead" } })).activities.readEarlyReview(read)).toEqual({ kind: "pending", waitsFor: "Waits for a free agent slot, 2 ahead" });
  });

  // DI-21.543. The draft rule and the follow-up run read the stored findings after a failed run.
  it("stores each acting finding with the run and its attempt, redacted, and no listed one", async () => {
    const minor = { ...finding, id: "S-3", severity: "minor", blocking: false };
    const { activities, stored } = await build({ review: { findings: [finding, { ...finding, id: "S-2", severity: "major", blocking: false }, minor] } });
    await activities.readEarlyReview(read);
    expect(stored.map(({ runId, attempt, findingKey, severity, blocking, evidence }) => [runId, attempt, findingKey, severity, blocking, evidence])).toEqual([
      ["run-1", 2, "sayso:S-1", "blocker", true, "src/a.ts:3-4"],
      ["run-1", 2, "sayso:S-2", "major", false, "src/a.ts:3-4"],
    ]);
    expect(JSON.stringify(stored)).not.toContain(SECRET);
  });

  it("waits through an outage and ends without a verdict after a failed round", async () => {
    expect(await (await build({ fault: "unavailable" })).activities.readEarlyReview(read)).toEqual({ kind: "pending", fault: "no answer" });
    expect(await (await build({ review: { status: "publishing" } })).activities.readEarlyReview(read)).toEqual({ kind: "pending" });
    expect(await (await build({ review: { status: "budget_exceeded" } })).activities.readEarlyReview(read)).toEqual({ kind: "missing", reason: "the Sayso review spent its budget" });
  });
});

// docs/specs/sayso-integration.md, DI-21.681.
describe("cancelEarlyReviews", { timeout: 30_000 }, () => {
  it("cancels each review of a stopped run, and asks nothing of a Sayso without the call", async () => {
    const { activities, cancelled } = await build({ version: "v0.6.1" });
    await activities.cancelEarlyReviews({ tenantId: "tenant-1", runId: "run-1", ids: ["early-gone", "early-1"] });
    expect(cancelled).toEqual(["early-gone", "early-1"]);
    const old = await build();
    await old.activities.cancelEarlyReviews({ tenantId: "tenant-1", runId: "run-1", ids: ["early-1"] });
    expect(old.cancelled).toEqual([]);
  });
});
