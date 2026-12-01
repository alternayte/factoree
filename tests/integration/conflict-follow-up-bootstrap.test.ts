import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalProcessSandbox } from "~/adapters/sandbox/local/local-process-sandbox.js";
import { SandboxManager } from "~/domain/runs/sandbox-manager.js";
import { DEFAULT_PROJECT_DEFAULTS } from "~/domain/runs/project-runtime-config.js";

/**
 * Issue #154, DI-21.301. The bootstrap stands in for `npm ci`, `dotnet restore` or any install: it
 * refuses a lockfile with a conflict marker, and installs into an ignored folder.
 */
const BOOTSTRAP = "! grep -q '^<<<<<<<' deps.lock && mkdir -p deps && cp deps.lock deps/installed";

const CONFIG = `version: 1
identity:
  product: fixture-product
  linear:
    teamKey: FIX
bootstrap:
  command: "${BOOTSTRAP}"
verify:
  commands:
    - name: check
      run: "true"
`;

let root: string;
let origin: string;
let baseSha: string;
let headSha: string;
let cleanHeadSha: string;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.email=fixture@factoree.test", "-c", "user.name=fixture", ...args], { cwd, encoding: "utf8" });

const commit = (cwd: string, files: Record<string, string>, message: string): string => {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, name), text);
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", message);
  return git(cwd, "rev-parse", "HEAD").trim();
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "factoree-conflict-bootstrap-"));
  origin = join(root, "origin");
  mkdirSync(join(origin, ".factoree"), { recursive: true });
  git(root, "init", "-q", "--initial-branch=main", origin);
  git(origin, "config", "protocol.file.allow", "always");
  // A sandbox fetches the head by its SHA, as GitHub serves it.
  git(origin, "config", "uploadpack.allowAnySHA1InWant", "true");
  writeFileSync(join(origin, ".factoree", "config.yaml"), CONFIG);
  const verified = commit(origin, { ".gitignore": "deps/\n", "deps.lock": "left-pad 1\n", "app.txt": "app\n", "notes ü.txt": "notes\n" }, "base");
  // The pull request adds one dependency and one file.
  git(origin, "checkout", "-q", "-b", "factoree/pr");
  headSha = commit(origin, { "deps.lock": "left-pad 1\nis-odd 1\n", "feature.txt": "feature\n", "notes ü.txt": "head notes\n" }, "pr");
  git(origin, "checkout", "-q", "-b", "factoree/clean", verified);
  cleanHeadSha = commit(origin, { "feature.txt": "feature\n" }, "clean pr");
  // The base moves on: another merge adds a dependency on the same line.
  git(origin, "checkout", "-q", "main");
  baseSha = commit(origin, { "deps.lock": "left-pad 1\nis-even 1\n", "notes ü.txt": "base notes\n" }, "other pr");
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const prepare = async (head: string) => {
  const sandboxRoot = mkdtempSync(join(root, "sandboxes-"));
  const sandbox = new LocalProcessSandbox({ rootDirectory: sandboxRoot });
  const manager = new SandboxManager({ sandbox, allowUnenforcedNetwork: true });
  const prepared = await manager.prepare({
    runId: "run-conflict",
    tenantId: "tenant-1",
    productId: "product-1",
    primary: { url: origin, ref: baseSha },
    references: [],
    defaults: DEFAULT_PROJECT_DEFAULTS,
    pullRequestHead: head,
    pullRequestMerge: true,
  });
  return { sandbox, manager, prepared, sandboxRoot };
};

/** Issue #154, DI-21.301. A bring-current conflict in a file the bootstrap reads. */
describe("the work sprite of a conflict follow-up", () => {
  it("bootstraps the pull request head, then starts the agent on the conflicted merge", async () => {
    const { manager, prepared, sandboxRoot } = await prepare(headSha);
    try {
      const path = prepared.checkout.primary.path;
      // The bootstrap installed from the head lockfile, which holds no marker.
      expect(readFileSync(join(path, "deps", "installed"), "utf8")).toBe("left-pad 1\nis-odd 1\n");
      // The worktree is the merge, conflict markers and all, on the new base.
      const lock = readFileSync(join(path, "deps.lock"), "utf8");
      expect(lock).toMatch(/^<<<<<<< /m);
      expect(lock).toContain("is-odd 1");
      expect(lock).toContain("is-even 1");
      expect(readFileSync(join(path, "feature.txt"), "utf8")).toBe("feature\n");
      expect(prepared.checkout.primary.baseSha).toBe(baseSha);
      expect(git(path, "rev-parse", "HEAD").trim()).toBe(baseSha);
      // The captured patch stays the change against the new base.
      expect(git(path, "-c", "core.quotePath=false", "diff", "--name-only", baseSha).trim().split("\n").sort()).toEqual(["deps.lock", "notes ü.txt"]);
      expect(readFileSync(join(path, "feature.txt"), "utf8")).toBe("feature\n");
      // DI-21.310. A conflicted name with a space and a non-ASCII letter keeps its bytes.
      expect(prepared.mergeConflicts).toEqual([{ repository: prepared.targets[0]?.repository, path, files: ["deps.lock", "notes ü.txt"], bootstrapCommand: BOOTSTRAP }]);
      // The baseline checkpoint holds the tree the agent starts on.
      const checkpoint = prepared.baselineCheckpoint?.id ?? "";
      expect(readFileSync(join(sandboxRoot, prepared.ref.id, "checkpoints", checkpoint, "primary", "deps.lock"), "utf8")).toBe(lock);
    } finally {
      await manager.release(prepared);
      expect(existsSync(prepared.checkout.primary.path)).toBe(false);
    }
  });

  it("keeps the merge before the bootstrap when the merge is clean", async () => {
    const { manager, prepared } = await prepare(cleanHeadSha);
    try {
      const path = prepared.checkout.primary.path;
      expect(readFileSync(join(path, "deps", "installed"), "utf8")).toBe("left-pad 1\nis-even 1\n");
      expect(readFileSync(join(path, "feature.txt"), "utf8")).toBe("feature\n");
      expect(prepared.mergeConflicts).toEqual([]);
    } finally {
      await manager.release(prepared);
    }
  });
});
