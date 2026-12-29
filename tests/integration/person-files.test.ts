import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalProcessSandbox } from "~/adapters/sandbox/local/local-process-sandbox.js";
import { capturePatch } from "~/domain/publishing/patch.js";
import { personFilesOf, removedPersonFiles } from "~/domain/publishing/person-files.js";
import { Redactor } from "~/telemetry/redaction.js";

/**
 * DI-21.724. Live on alternayte/c-dash#75: a person pushed a route, a CI test failed because of it, and
 * the PR follow-up run deleted the route. The test passed, and the work of the person was gone. The person
 * pushed the route again, and the early review called it unrequested (DI-21.726).
 */
let root: string;
let work: string;
let baseSha: string;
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
  commit("the change of Factoree\n\nFactoree-Run: https://factoree.example.test/runs/1");
  mkdirSync(join(work, "api"));
  writeFileSync(join(work, "api/hé alth.ts"), "export const health = () => ({ ok: true });\n");
  writeFileSync(join(work, "draft.ts"), "export const draft = 1;\n");
  commit("a person adds a route");
  // Factoree pushes after the person, and the person removes a file of their own.
  writeFileSync(join(work, "notes.md"), "a repair\n");
  commit("a repair of Factoree\n\nFactoree-Cause: ci unit\nFactoree-Run: https://factoree.example.test/runs/2");
  rmSync(join(work, "draft.ts"));
  // The person takes the new base, which adds a file that is not theirs.
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "a person removes a draft");
  git(work, "checkout", "-q", "-b", "base", baseSha);
  writeFileSync(join(work, "base.ts"), "export const base = 1;\n");
  commit("the base moves");
  git(work, "checkout", "-q", "main");
  git(work, "merge", "-q", "--no-ff", "-m", "Merge the base", "base");
  pullRequestHead = git(work, "rev-parse", "HEAD");
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const removedAfter = async (change: (path: string) => void): Promise<{ added: string[]; removed: string[] }> => {
  const sandboxRoot = mkdtempSync(join(tmpdir(), "factoree-person-files-sandbox-"));
  const sandbox = new LocalProcessSandbox({ rootDirectory: sandboxRoot });
  const ref = await sandbox.create({ runId: "run-person", tenantId: "tenant-1", productId: "product-1" });
  const primaryPath = `${ref.workspacePath}/primary`;
  const dependencies = { sandbox, redactor: new Redactor([]) };
  try {
    // The work sprite of a PR follow-up run: the base, with the full change of the pull request as uncommitted change.
    execFileSync("git", ["clone", "-q", work, primaryPath]);
    git(primaryPath, "reset", "-q", "--soft", baseSha);
    const added = await personFilesOf(dependencies, { ref, primaryPath, baseSha, pullRequestHead });
    change(primaryPath);
    await capturePatch(dependencies, { ref, primaryPath, baseSha });
    return { added, removed: await removedPersonFiles(dependencies, { ref, primaryPath, personFiles: added, pullRequestHead }) };
  } finally {
    await sandbox.destroy(ref);
    rmSync(sandboxRoot, { recursive: true, force: true });
  }
};

describe("the files of a person in a captured patch", () => {
  it("finds the file a person added, also after a later commit of Factoree, and names it once the patch does not hold it", async () => {
    expect(await removedAfter((path) => rmSync(join(path, "api/hé alth.ts")))).toEqual({ added: ["api/hé alth.ts"], removed: ["api/hé alth.ts"] });
  });

  it("names nothing for an edited or moved file of the person, or a removed file of Factoree", async () => {
    expect((await removedAfter((path) => writeFileSync(join(path, "api/hé alth.ts"), "export const health = () => ({ ok: false });\n"))).removed).toEqual([]);
    expect((await removedAfter((path) => renameSync(join(path, "api/hé alth.ts"), join(path, "health.ts")))).removed).toEqual([]);
    expect((await removedAfter((path) => rmSync(join(path, "version.ts")))).removed).toEqual([]);
  });
});
