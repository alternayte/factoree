import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalProcessSandbox } from "~/adapters/sandbox/local/local-process-sandbox.js";
import { capturePatch } from "~/domain/publishing/patch.js";
import { removedPersonFiles } from "~/domain/publishing/person-files.js";
import { Redactor } from "~/telemetry/redaction.js";

/**
 * DI-21.724. Live on alternayte/c-dash#75: a person pushed a route, a CI test failed because of it, and
 * the PR follow-up run deleted the route. The test passed, and the work of the person was gone.
 */
let root: string;
let work: string;
let baseSha: string;
let verifiedHead: string;
let pullRequestHead: string;

const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const commit = (message: string): string => {
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", message);
  return git(work, "rev-parse", "HEAD");
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "factoree-person-files-"));
  work = join(root, "work");
  execFileSync("git", ["init", "-q", "--initial-branch=main", work]);
  git(work, "config", "user.email", "fixture@example.test");
  git(work, "config", "user.name", "Fixture");
  writeFileSync(join(work, "README.md"), "base\n");
  baseSha = commit("base");
  writeFileSync(join(work, "version.ts"), "export const version = 1;\n");
  verifiedHead = commit("the change of Factoree");
  mkdirSync(join(work, "api"));
  writeFileSync(join(work, "api/hé alth.ts"), "export const health = () => ({ ok: true });\n");
  pullRequestHead = commit("a person adds a route");
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const removedAfter = async (change: (path: string) => void, verified = verifiedHead): Promise<string[] | null> => {
  const sandboxRoot = mkdtempSync(join(tmpdir(), "factoree-person-files-sandbox-"));
  const sandbox = new LocalProcessSandbox({ rootDirectory: sandboxRoot });
  const ref = await sandbox.create({ runId: "run-person", tenantId: "tenant-1", productId: "product-1" });
  const primaryPath = `${ref.workspacePath}/primary`;
  const dependencies = { sandbox, redactor: new Redactor([]) };
  try {
    // The work sprite of a PR follow-up run: the base, with the full change of the pull request as uncommitted change.
    execFileSync("git", ["clone", "-q", work, primaryPath]);
    git(primaryPath, "reset", "-q", "--soft", baseSha);
    change(primaryPath);
    await capturePatch(dependencies, { ref, primaryPath, baseSha });
    return await removedPersonFiles(dependencies, { ref, primaryPath, verifiedHead: verified, pullRequestHead });
  } finally {
    await sandbox.destroy(ref);
    rmSync(sandboxRoot, { recursive: true, force: true });
  }
};

describe("the files of a person in a captured patch", () => {
  it("names a file the person added that the patch no longer holds", async () => {
    expect(await removedAfter((path) => rmSync(join(path, "api/hé alth.ts")))).toEqual(["api/hé alth.ts"]);
  });

  it("names nothing for an edited or moved file of the person, or a removed file of Factoree", async () => {
    expect(await removedAfter((path) => writeFileSync(join(path, "api/hé alth.ts"), "export const health = () => ({ ok: false });\n"))).toEqual([]);
    expect(await removedAfter((path) => renameSync(join(path, "api/hé alth.ts"), join(path, "health.ts")))).toEqual([]);
    expect(await removedAfter((path) => rmSync(join(path, "version.ts")))).toEqual([]);
  });

  it("answers null when the head does not hold the verified commit", async () => {
    expect(await removedAfter(() => undefined, "d".repeat(40))).toBeNull();
  });
});
