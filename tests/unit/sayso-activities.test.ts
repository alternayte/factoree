import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSaysoActivities, type RequestEarlyReviewInput } from "~/activities/sayso.activities.js";
import { LocalProcessSandbox } from "~/adapters/sandbox/local/local-process-sandbox.js";
import type { ProductRecord } from "~/domain/products/product-registry.js";
import { capturePatch } from "~/domain/publishing/patch.js";
import { SaysoError, type SaysoClient, type SaysoEarlyRequest, type SaysoFault, type SaysoFinding, type SaysoReview } from "~/domain/review/sayso.js";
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
  const client: SaysoClient = {
    connection: () => Promise.resolve({ version: "0.5.0", mode: options.mode ?? "gate" }),
    requestEarlyReview: (request) => {
      requests.push(request);
      return options.fault === undefined ? Promise.resolve({ id: "early-1" }) : Promise.reject(new SaysoError(options.fault, `Sayso said no to ${SECRET}`));
    },
    earlyReview: () =>
      options.fault === undefined
        ? Promise.resolve({ status: "done", reason: "", mode: "gate", verdict: "blocking", override: null, roundId: "r-1", roundUrl: "https://sayso.test/rounds/r-1", findings: [], ...options.review })
        : Promise.reject(new SaysoError(options.fault, "no answer")),
    headReview: () => Promise.reject(new Error("not used")),
  };
  const activities = createSaysoActivities({
    sayso: () => Promise.resolve(options.connected === false ? null : client),
    products: { findById: () => Promise.resolve({ earlySaysoReview: options.switchOn ?? true } as unknown as ProductRecord) },
    sandbox,
    secrets: new MemorySecretStore(),
    redactor,
    logger: createLogger({ level: "silent", redactor }),
    runPageUrl: (runId) => `https://factoree.example/runs/${runId}`,
  });
  const input: RequestEarlyReviewInput = {
    tenantId: "tenant-1", productId: "product-1", runId: "run-1", attempt: 2, spriteId: ref.id, adapter: ref.adapter, workspacePath: ref.workspacePath,
    target: { repository: "Acme/App", path, baseSha, treeSha: captured.treeSha, patchSha256: captured.patchSha256 },
    changeSet: false, title: `Name the state ${SECRET}`, previousId: "early-0", pullRequest: 7,
  };
  return { activities, input, requests, captured, baseSha };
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

  it.each([[{ connected: false }], [{ switchOn: false }], [{ mode: "shadow" }], [{ mode: "off" }], [{ fault: "unknown_repository" }]] as Options[][])(
    "is off with %o",
    async (options) => {
      const { activities, input } = await build(options);
      expect(await activities.requestEarlyReview(input)).toEqual({ kind: "off" });
    },
  );

  it("is missing after a refusal, and tries again after an outage", async () => {
    const refused = await build({ fault: "forbidden" });
    expect(await refused.activities.requestEarlyReview(refused.input)).toEqual({ kind: "missing", reason: "Sayso said no to [REDACTED]" });
    const down = await build({ fault: "unavailable" });
    await expect(down.activities.requestEarlyReview(down.input)).rejects.toThrow(SaysoError);
  });
});

describe("readEarlyReview", { timeout: 30_000 }, () => {
  const read = { tenantId: "tenant-1", productId: "product-1", id: "early-1", repository: "acme/app", changeSet: false };
  const finding: SaysoFinding = {
    id: "S-1", status: "open", severity: "blocker", category: "security", blocking: true, preExisting: false, evidence: "test", challenge: "confirmed",
    path: "src/a.ts", startLine: 3, endLine: 4, title: "A key leaks", body: `The log prints ${SECRET}. ${"x".repeat(9_000)}`,
  };

  it("redacts and clips each finding, and carries no ledger id into the history", async () => {
    const { activities } = await build({ review: { findings: [finding, { ...finding, id: "S-2", status: "fixed" }] } });
    const answer = await activities.readEarlyReview(read);
    if (answer.kind !== "done") throw new Error(answer.kind);
    expect(answer.findings).toHaveLength(1);
    expect(answer.findings[0]).toMatchObject({ rank: "blocker", place: "src/a.ts:3-4", title: "A key leaks" });
    expect(answer.findings[0]?.body).toHaveLength(4_000);
    expect(JSON.stringify(answer)).not.toContain(SECRET);
    expect(JSON.stringify(answer)).not.toContain("S-1");
  });

  it("waits through an outage and ends without a verdict after a failed round", async () => {
    expect(await (await build({ fault: "unavailable" })).activities.readEarlyReview(read)).toEqual({ kind: "pending", fault: "no answer" });
    expect(await (await build({ review: { status: "publishing" } })).activities.readEarlyReview(read)).toEqual({ kind: "pending" });
    expect(await (await build({ review: { status: "budget_exceeded" } })).activities.readEarlyReview(read)).toEqual({ kind: "missing", reason: "the Sayso review spent its budget" });
  });
});
