import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalProcessSandbox } from "~/adapters/sandbox/local/local-process-sandbox.js";
import { capturePatch, scanCapturedPatch } from "~/domain/publishing/patch.js";
import { publishToBranch } from "~/domain/publishing/trusted-checkout.js";
import { describeHit, FORMAT_HIT_ADVICE, findingOfHit, SecretInPatchError, type KnownSecret, type SecretHit } from "~/domain/security/secret-scan.js";
import { Redactor } from "~/telemetry/redaction.js";

/**
 * docs/specs/secret-in-patch.md. The scan of a captured patch, with Factoree's own git in a local
 * sandbox, and the last gate of the trusted checkout against a bare remote. Every key below is built
 * at runtime, so this file holds no string in a credential format.
 */

// The value of a product test secret, as an operator stores it.
const SECRET_VALUE = ["test", "secret", "4f9c2a7e1b"].join("-");
const KNOWN: KnownSecret[] = [{ name: "STRIPE_TEST_KEY", value: SECRET_VALUE }];
// An OpenAI-style fixture string that the repository holds at the base SHA.
const FIXTURE_KEY = ["sk", "Zx81Yw72Vu63Ts54Rq45Po36"].join("-");
// A GitHub token format that Factoree does not hold.
const FOREIGN_TOKEN = ["gh", "p_", "N4m3b2V1c0X9z8L7k6J5h4G3f2D1s0A9p8O7"].join("");

let root: string;
let bare: string;
let baseSha: string;
/** The head of a pull request branch on the base, which adds a format string a human wrote. */
let headSha: string;
const HUMAN_TOKEN = ["gh", "p_", "H7u6M5a4N3w2R1i0T9e8S7t6U5v4W3x2Y1z0"].join("");

const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8" });

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "factoree-secret-"));
  bare = join(root, "remote.git");
  const work = join(root, "work");
  execFileSync("git", ["init", "--bare", "--initial-branch=main", bare]);
  execFileSync("git", ["clone", bare, work]);
  git(work, "config", "user.email", "fixture@example.test");
  git(work, "config", "user.name", "Fixture");
  writeFileSync(join(work, "README.md"), "base\n");
  writeFileSync(join(work, ".env.test"), `MODE=test\nSTRIPE_KEY=${SECRET_VALUE}\n`);
  mkdirSync(join(work, "fixtures"));
  writeFileSync(join(work, "fixtures/keys.ts"), `export const KEY = "${FIXTURE_KEY}";\n`);
  git(work, "add", "-A");
  git(work, "commit", "-m", "base");
  git(work, "push", "origin", "main");
  baseSha = git(work, "rev-parse", "HEAD").trim();
  git(work, "checkout", "-q", "-b", "factoree/pr-1");
  writeFileSync(join(work, "human.ts"), `export const HUMAN = "${HUMAN_TOKEN}";\n`);
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "human commit on the pull request");
  git(work, "push", "-q", "origin", "factoree/pr-1");
  headSha = git(work, "rev-parse", "HEAD").trim();
  git(work, "checkout", "-q", "main");
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Clones the base into a local sandbox, lets `change` edit the worktree, captures and scans the patch. */
const scan = async (change: (path: string) => void, known: KnownSecret[] = KNOWN, pullRequestHead?: string): Promise<SecretHit[]> => {
  const sandboxRoot = mkdtempSync(join(tmpdir(), "factoree-secret-sandbox-"));
  const sandbox = new LocalProcessSandbox({ rootDirectory: sandboxRoot });
  const ref = await sandbox.create({ runId: "run-secret", tenantId: "tenant-1", productId: "product-1" });
  const primaryPath = `${ref.workspacePath}/primary`;
  try {
    execFileSync("git", ["clone", "-q", bare, primaryPath]);
    change(primaryPath);
    const redactor = new Redactor([]);
    const patch = await capturePatch({ sandbox, redactor }, { ref, primaryPath, baseSha });
    return await scanCapturedPatch(
      { sandbox, redactor },
      { ref, primaryPath, baseSha, ...(pullRequestHead === undefined ? {} : { pullRequestHead }) },
      patch,
      known,
    );
  } finally {
    await sandbox.destroy(ref);
    rmSync(sandboxRoot, { recursive: true, force: true });
  }
};

describe("the secret scan of a captured patch", () => {
  it("names the file, the line and the secret of a known value, never the value", async () => {
    const hits = await scan((path) => writeFileSync(join(path, "app.env"), `A=1\nB=2\nTOKEN=${SECRET_VALUE}\n`));
    expect(hits).toEqual([{ file: "app.env", line: 3, kind: "known", name: "STRIPE_TEST_KEY" }]);
    const finding = findingOfHit(hits[0]!);
    expect(finding).toContain("app.env, line 3");
    expect(finding).toContain("STRIPE_TEST_KEY");
    expect(finding).not.toContain(SECRET_VALUE);
  });

  it("finds the value base64-encoded at each offset inside a base64 env blob", async () => {
    for (const prefix of ["", "A", "AB"]) {
      const blob = Buffer.from(`${prefix}MODE=test\nKEY=${SECRET_VALUE}\n`).toString("base64");
      const hits = await scan((path) => writeFileSync(join(path, "fixture.json"), `{\n  "env": "${blob}"\n}\n`));
      expect(hits, `prefix "${prefix}"`).toEqual([{ file: "fixture.json", line: 2, kind: "known", name: "STRIPE_TEST_KEY" }]);
    }
  });

  it("finds the value URL-encoded", async () => {
    const value = "p@ss word/with+signs";
    const hits = await scan(
      (path) => writeFileSync(join(path, "link.txt"), `https://example.test/?key=${encodeURIComponent(value)}\n`),
      [{ name: "LOGIN_PASSWORD", value }],
    );
    expect(hits).toEqual([{ file: "link.txt", line: 1, kind: "known", name: "LOGIN_PASSWORD" }]);
  });

  it("passes a patch that removes the line holding the value", async () => {
    const hits = await scan((path) => writeFileSync(join(path, ".env.test"), "MODE=test\n"));
    expect(hits).toEqual([]);
  });

  it("finds the value in the new content of a binary file", async () => {
    const hits = await scan((path) => writeFileSync(join(path, "blob.bin"), Buffer.concat([Buffer.from([0, 1, 2, 255]), Buffer.from(SECRET_VALUE), Buffer.from([0, 0])])));
    expect(hits).toEqual([{ file: "blob.bin", line: null, kind: "known", name: "STRIPE_TEST_KEY" }]);
  });

  it("refuses a new string in a credential format with the runtime-key advice and its first 4 characters only", async () => {
    const hits = await scan((path) => writeFileSync(join(path, "test.ts"), `const token = "${FOREIGN_TOKEN}";\n`));
    expect(hits).toEqual([{ file: "test.ts", line: 1, kind: "format", name: "github-token", start: "ghp_" }]);
    const text = `${findingOfHit(hits[0]!)} ${describeHit(hits[0]!)}`;
    expect(text).toContain(FORMAT_HIT_ADVICE);
    expect(text).not.toContain(FOREIGN_TOKEN.slice(0, 5));
  });

  it("passes a format string that the repository holds at the base SHA, moved to a new file", async () => {
    const hits = await scan((path) => {
      rmSync(join(path, "fixtures/keys.ts"));
      writeFileSync(join(path, "fixtures/moved.ts"), `export const MOVED = "${FIXTURE_KEY}";\n`);
    });
    expect(hits).toEqual([]);
  });

  it("exempts a test secret whose value the base already holds, and never a credential", async () => {
    const change = (path: string) => writeFileSync(join(path, "copy.env"), `KEY=${SECRET_VALUE}\n`);
    expect(await scan(change, [{ ...KNOWN[0]!, heldIsExempt: true }])).toEqual([]);
    expect(await scan(change, KNOWN)).toEqual([{ file: "copy.env", line: 1, kind: "known", name: "STRIPE_TEST_KEY" }]);
  });

  it("exempts what the pull request head of a PR follow-up run already holds", async () => {
    // The work sprite of a PR follow-up run holds the diff from the base to the head.
    const fromHead = (path: string) => {
      git(path, "fetch", "-q", "origin", "factoree/pr-1");
      git(path, "checkout", "-q", headSha, "--", "human.ts");
    };
    expect(await scan(fromHead, KNOWN, headSha)).toEqual([]);
    expect(await scan(fromHead, KNOWN)).toEqual([{ file: "human.ts", line: 1, kind: "format", name: "github-token", start: "ghp_" }]);
  });

  it("refuses a credential in the name of a new file", async () => {
    const hits = await scan((path) => writeFileSync(join(path, `${FOREIGN_TOKEN}.txt`), "x\n"));
    expect(hits).toEqual([{ file: `${FOREIGN_TOKEN}.txt`, line: null, inPath: true, kind: "format", name: "github-token", start: "ghp_" }]);
    expect(describeHit(hits[0]!)).toContain("(file name)");
  });

  it("ignores a known value shorter than 8 characters", async () => {
    const hits = await scan((path) => writeFileSync(join(path, "short.txt"), "value=abc123\n"), [{ name: "SHORT", value: "abc123" }]);
    expect(hits).toEqual([]);
  });
});

describe("the last gate of the trusted checkout", () => {
  it("passes a PR follow-up commit whose format string the pull request head already holds", async () => {
    const work = join(root, "gate-follow-up");
    execFileSync("git", ["clone", "-q", bare, work]);
    git(work, "checkout", "-q", headSha, "--", "human.ts");
    git(work, "add", "-A");
    const sandboxRoot = mkdtempSync(join(tmpdir(), "factoree-secret-gate-"));
    const sandbox = new LocalProcessSandbox({ rootDirectory: sandboxRoot });
    const ref = await sandbox.create({ runId: "run-gate-pr", tenantId: "tenant-1", productId: "product-1" });
    try {
      const patch = await capturePatch({ sandbox, redactor: new Redactor([]) }, { ref, primaryPath: work, baseSha });
      const publication = await publishToBranch({
        cloneUrl: bare,
        baseSha,
        baseBranch: "main",
        branch: "factoree/pr-1",
        parentSha: headSha,
        allowUnchanged: true,
        patchBase64: patch.patchBase64,
        verifiedPatchSha256: patch.patchSha256,
        verifiedGitVersion: patch.gitVersion,
        commitMessage: "Factoree change\n",
        commitTimestamp: "1970-01-01T00:00:00Z",
        authorName: "Factoree",
        authorEmail: "factoree@example.test",
        knownSecrets: KNOWN,
      });
      expect(publication.unchanged).toBe(true);
    } finally {
      await sandbox.destroy(ref);
      rmSync(sandboxRoot, { recursive: true, force: true });
    }
  });

  it("refuses a patch with a known value and pushes no branch", async () => {
    const work = join(root, "gate");
    execFileSync("git", ["clone", "-q", bare, work]);
    writeFileSync(join(work, "config.yaml"), `token: ${SECRET_VALUE}\n`);
    git(work, "add", "-A");
    const sandboxRoot = mkdtempSync(join(tmpdir(), "factoree-secret-gate-"));
    const sandbox = new LocalProcessSandbox({ rootDirectory: sandboxRoot });
    const ref = await sandbox.create({ runId: "run-gate", tenantId: "tenant-1", productId: "product-1" });
    try {
      const patch = await capturePatch({ sandbox, redactor: new Redactor([]) }, { ref, primaryPath: work, baseSha });
      const publication = publishToBranch({
        cloneUrl: bare,
        baseSha,
        baseBranch: "main",
        branch: "factoree/run-gate",
        patchBase64: patch.patchBase64,
        verifiedPatchSha256: patch.patchSha256,
        verifiedGitVersion: patch.gitVersion,
        commitMessage: "Factoree change\n",
        commitTimestamp: "1970-01-01T00:00:00Z",
        authorName: "Factoree",
        authorEmail: "factoree@example.test",
        knownSecrets: KNOWN,
      });
      await expect(publication).rejects.toBeInstanceOf(SecretInPatchError);
      await expect(publication).rejects.toThrow("config.yaml, line 1: the secret STRIPE_TEST_KEY");
      await publication.catch((error: unknown) => expect(String(error)).not.toContain(SECRET_VALUE));
      expect(git(bare, "for-each-ref", "refs/heads/factoree/run-gate")).toBe("");
    } finally {
      await sandbox.destroy(ref);
      rmSync(sandboxRoot, { recursive: true, force: true });
    }
  });
});
