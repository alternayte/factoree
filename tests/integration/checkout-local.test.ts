import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalProcessSandbox } from "~/adapters/sandbox/local/local-process-sandbox.js";
import { applyPatch, capturePatch } from "~/domain/publishing/patch.js";
import { checkoutPrimary, checkoutRepositories, overlayPullRequestHead, refreshPrimary, refuseUnreachableSubmoduleCommits, syncSubmodules } from "~/domain/runs/checkout.js";
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";
import { Redactor } from "~/telemetry/redaction.js";

const run = promisify(execFile);

/**
 * Creates a git repository on disk that a clone can reach through a file path. The repository
 * allows the file transport, because a newer git version refuses it by default.
 */
const createRepository = async (root: string, name: string, fileName: string): Promise<string> => {
  const path = join(root, name);
  await run("git", ["init", "--initial-branch=main", path]);
  await run("git", ["-C", path, "config", "protocol.file.allow", "always"]);
  await writeFile(join(path, fileName), "original\n", "utf8");
  await run("git", ["-C", path, "add", "."]);
  await run("git", ["-C", path, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", "initial"]);
  return path;
};

describe("checkoutRepositories against real git repositories", () => {
  let root: string;
  let sandboxRoot: string;
  let primaryUrl: string;
  let referenceUrl: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "factoree-repos-"));
    sandboxRoot = await mkdtemp(join(tmpdir(), "factoree-sandbox-"));
    primaryUrl = await createRepository(root, "app", "index.txt");
    referenceUrl = await createRepository(root, "design", "notes.txt");
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(sandboxRoot, { recursive: true, force: true });
  });

  it("captures the real base SHA, writes the primary worktree, and denies the reference worktree", async () => {
    const sandbox = new LocalProcessSandbox({ rootDirectory: sandboxRoot });
    const ref = await sandbox.create({ runId: "r", tenantId: "t", productId: "p" });
    const result = await checkoutRepositories(sandbox, ref, {
      primary: { url: primaryUrl, ref: "main" },
      references: [{ url: referenceUrl, ref: "main" }],
    });

    expect(result.primary.baseSha).toMatch(/^[0-9a-f]{40}$/);

    const writePrimary = await sandbox.exec(ref, {
      file: "sh",
      args: ["-c", `printf changed > ${result.primary.path}/index.txt && printf OK`],
    });
    expect(writePrimary.stdout).toBe("OK");

    const referencePath = result.references[0]?.path ?? "";
    const writeReference = await sandbox.exec(ref, {
      file: "sh",
      args: ["-c", `printf changed > ${referencePath}/notes.txt 2>/dev/null; printf %s $?`],
    });
    expect(writeReference.stdout).not.toBe("0");

    const push = await sandbox.exec(ref, {
      file: "sh",
      args: ["-c", `git -C ${result.primary.path} push origin HEAD 2>&1; printf "|%s" $?`],
    });
    expect(push.stdout).not.toContain("|0");
    // The push must fail because Factoree disabled the push URL, not for an unrelated reason.
    expect(push.stdout).toContain("DISABLED_BY_FACTOREE");

    // Restores write permission before cleanup, because the read-only control also blocks the
    // test harness from removing the directory.
    await sandbox.exec(ref, { file: "chmod", args: ["-R", "u+w", referencePath] });
    await sandbox.destroy(ref);
  });

  it("checks out a tag ref, because RepositorySpec allows a tag", async () => {
    // A clone with `--no-tags` fetches no tag, and `git checkout --detach <tag>` then reads the
    // tag as a path and fails with exit code 128.
    await run("git", ["-C", primaryUrl, "tag", "v1.0.0"]);
    const sandbox = new LocalProcessSandbox({ rootDirectory: sandboxRoot });
    const ref = await sandbox.create({ runId: "tag", tenantId: "t", productId: "p" });
    const result = await checkoutRepositories(sandbox, ref, {
      primary: { url: primaryUrl, ref: "v1.0.0" },
      references: [],
    });
    expect(result.primary.baseSha).toMatch(/^[0-9a-f]{40}$/);
    const tagSha = await run("git", ["-C", primaryUrl, "rev-parse", "v1.0.0^{commit}"]);
    expect(result.primary.baseSha).toBe(tagSha.stdout.trim());
    await sandbox.destroy(ref);
  });

  it("initializes submodules, disables submodule push URLs, and tracks PR overlays and patches that add or bump submodules", async () => {
    const subRoot = await mkdtemp(join(tmpdir(), "factoree-sub-"));
    try {
      const sharedUrl = await createRepository(subRoot, "shared", "lib.txt");
      const superUrl = await createRepository(subRoot, "service", "main.txt");
      const baseWithoutSubSha = (await run("git", ["-C", superUrl, "rev-parse", "HEAD"])).stdout.trim();

      await run("git", ["-C", superUrl, "-c", "protocol.file.allow=always", "submodule", "add", sharedUrl, "vendor/shared"]);
      await run("git", ["-C", superUrl, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", "add submodule"]);
      const addSubSha = (await run("git", ["-C", superUrl, "rev-parse", "HEAD"])).stdout.trim();

      await writeFile(join(sharedUrl, "lib.txt"), "updated-v2\n", "utf8");
      await run("git", ["-C", sharedUrl, "add", "."]);
      await run("git", ["-C", sharedUrl, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", "v2"]);
      const subV2Sha = (await run("git", ["-C", sharedUrl, "rev-parse", "HEAD"])).stdout.trim();

      await run("git", ["-C", join(superUrl, "vendor/shared"), "fetch", "origin", "main"]);
      await run("git", ["-C", join(superUrl, "vendor/shared"), "checkout", subV2Sha]);
      await run("git", ["-C", superUrl, "add", "vendor/shared"]);
      await run("git", ["-C", superUrl, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", "bump submodule"]);
      const bumpSubSha = (await run("git", ["-C", superUrl, "rev-parse", "HEAD"])).stdout.trim();

      const sandbox = new LocalProcessSandbox({ rootDirectory: sandboxRoot });

      // 1. Standard checkout initializes the submodule and disables its push URL.
      const ref1 = await sandbox.create({ runId: "sub-init", tenantId: "t", productId: "p" });
      const checked = await checkoutRepositories(sandbox, ref1, {
        primary: { url: superUrl, ref: addSubSha },
        references: [{ url: superUrl, ref: addSubSha }],
      });
      const subContent = await sandbox.exec(ref1, { file: "cat", args: [`${checked.primary.path}/vendor/shared/lib.txt`] });
      expect(subContent.stdout).toBe("original\n");
      const subPush = await sandbox.exec(ref1, {
        file: "sh",
        args: ["-c", `git -C ${checked.primary.path}/vendor/shared push origin HEAD 2>&1; printf "|%s" $?`],
      });
      expect(subPush.stdout).toContain("DISABLED_BY_FACTOREE");
      const refPath = checked.references[0]?.path ?? "";
      const refSubContent = await sandbox.exec(ref1, { file: "cat", args: [`${refPath}/vendor/shared/lib.txt`] });
      expect(refSubContent.stdout).toBe("original\n");
      await sandbox.exec(ref1, { file: "chmod", args: ["-R", "u+w", refPath] });
      await sandbox.destroy(ref1);

      // 2. PR follow-up overlay adding a brand-new submodule on top of baseWithoutSubSha, plus check-sprite patch apply.
      const refAdd = await sandbox.create({ runId: "sub-pr-add", tenantId: "t", productId: "p" });
      const baseCheckout = await checkoutPrimary(sandbox, refAdd, { url: superUrl, ref: baseWithoutSubSha });
      await overlayPullRequestHead(sandbox, refAdd, baseCheckout, addSubSha);
      await syncSubmodules(sandbox, refAdd, baseCheckout);
      const addedContent = await sandbox.exec(refAdd, { file: "cat", args: [`${baseCheckout.path}/vendor/shared/lib.txt`] });
      expect(addedContent.stdout).toBe("original\n");

      const redactor = new Redactor();
      const captured = await capturePatch({ sandbox, redactor }, { ref: refAdd, primaryPath: baseCheckout.path, baseSha: baseWithoutSubSha });
      expect(captured.changedFiles).toEqual([".gitmodules", "vendor/shared"]);
      await sandbox.destroy(refAdd);

      const refCheck = await sandbox.create({ runId: "sub-check", tenantId: "t", productId: "p" });
      const checkCheckout = await checkoutPrimary(sandbox, refCheck, { url: superUrl, ref: baseWithoutSubSha });
      await applyPatch({ sandbox, redactor }, { ref: refCheck, primaryPath: checkCheckout.path, baseSha: baseWithoutSubSha, patchBase64: captured.patchBase64 });
      await syncSubmodules(sandbox, refCheck, checkCheckout);
      const checkedPatchSub = await sandbox.exec(refCheck, { file: "cat", args: [`${checkCheckout.path}/vendor/shared/lib.txt`] });
      expect(checkedPatchSub.stdout).toBe("original\n");
      await sandbox.destroy(refCheck);

      // 3. Warm-snapshot refresh + PR overlay bumping an already-initialized submodule (with untracked build artifacts).
      const refWarm = await sandbox.create({ runId: "sub-warm-bump", tenantId: "t", productId: "p" });
      const warmCheckout = await checkoutPrimary(sandbox, refWarm, { url: superUrl, ref: addSubSha });
      await syncSubmodules(sandbox, refWarm, warmCheckout);
      await sandbox.exec(refWarm, { file: "sh", args: ["-c", `printf cache > ${warmCheckout.path}/vendor/shared/untracked.tmp`] });
      const refreshed = await refreshPrimary(sandbox, refWarm, { url: superUrl, ref: addSubSha });
      await overlayPullRequestHead(sandbox, refWarm, refreshed, bumpSubSha);
      await syncSubmodules(sandbox, refWarm, refreshed);
      const bumpedContent = await sandbox.exec(refWarm, { file: "cat", args: [`${refreshed.path}/vendor/shared/lib.txt`] });
      expect(bumpedContent.stdout).toBe("updated-v2\n");
      const leftover = await sandbox.exec(refWarm, { file: "test", args: ["-e", `${refreshed.path}/vendor/shared/untracked.tmp`] });
      expect(leftover.exitCode).not.toBe(0);
      await sandbox.destroy(refWarm);
    } finally {
      await rm(subRoot, { recursive: true, force: true });
    }
  });
  it("holds one commit of the repository and of its submodule for a trial of a benchmark, and still captures a patch", async () => {
    // docs/specs/benchmark.md. The later commits hold the change that the past run made.
    const subRoot = await mkdtemp(join(tmpdir(), "factoree-one-"));
    try {
      const sharedUrl = await createRepository(subRoot, "shared", "lib.txt");
      const superUrl = await createRepository(subRoot, "service", "main.txt");
      const commit = (path: string, message: string) => run("git", ["-C", path, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-a", "-m", message]);
      await run("git", ["-C", superUrl, "-c", "protocol.file.allow=always", "submodule", "add", sharedUrl, "vendor/shared"]);
      await commit(superUrl, "add submodule");
      const baseSha = (await run("git", ["-C", superUrl, "rev-parse", "HEAD"])).stdout.trim();
      for (const [path, file] of [[sharedUrl, "lib.txt"], [superUrl, "main.txt"]] as const) {
        await writeFile(join(path, file), "the answer\n", "utf8");
        await commit(path, "the original change");
      }

      const sandbox = new LocalProcessSandbox({ rootDirectory: sandboxRoot });
      const ref = await sandbox.create({ runId: "one", tenantId: "t", productId: "p" });
      const { primary } = await checkoutRepositories(sandbox, ref, { primary: { url: superUrl, ref: baseSha, singleCommit: true }, references: [] });
      expect(primary.baseSha).toBe(baseSha);
      const inSandbox = async (script: string) => (await sandbox.exec(ref, { file: "sh", args: ["-c", script] })).stdout.trim();
      for (const path of [primary.path, `${primary.path}/vendor/shared`]) {
        expect((await inSandbox(`git -C ${path} log --all --format=%H`)).split("\n")).toHaveLength(1);
        expect(await inSandbox(`git -C ${path} cat-file --batch-check --batch-all-objects | grep -c commit`)).toBe("1");
        expect(await inSandbox(`git -C ${path} grep -c "the answer" $(git -C ${path} rev-list --all) || true`)).toBe("");
      }
      await inSandbox(`printf 'mine\\n' > ${primary.path}/main.txt`);
      const patch = await capturePatch({ sandbox, redactor: new Redactor() }, { ref, primaryPath: primary.path, baseSha });
      expect(patch.changedFiles).toEqual(["main.txt"]);
      await sandbox.destroy(ref);
    } finally {
      await rm(subRoot, { recursive: true, force: true });
    }
  });

  // DI-21.485. Review of PR 205: a warm sprite held the submodule at its snapshot commit, and the
  // recapture's `git add -A` staged that commit over the patch's gitlink, so the hash never matched.
  it("recaptures a patch that bumps a submodule with the same hash in a check sprite restored from a warm snapshot", async () => {
    const subRoot = await mkdtemp(join(tmpdir(), "factoree-sub-warm-"));
    const commit = (path: string, message: string) => run("git", ["-C", path, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", message]);
    try {
      const sharedUrl = await createRepository(subRoot, "shared", "lib.txt");
      const superUrl = await createRepository(subRoot, "service", "main.txt");
      await run("git", ["-C", superUrl, "-c", "protocol.file.allow=always", "submodule", "add", sharedUrl, "vendor/shared"]);
      await commit(superUrl, "add submodule");
      const baseSha = (await run("git", ["-C", superUrl, "rev-parse", "HEAD"])).stdout.trim();
      await writeFile(join(sharedUrl, "lib.txt"), "updated-v2\n", "utf8");
      await run("git", ["-C", sharedUrl, "add", "."]);
      await commit(sharedUrl, "v2");
      const subV2Sha = (await run("git", ["-C", sharedUrl, "rev-parse", "HEAD"])).stdout.trim();

      const sandbox = new LocalProcessSandbox({ rootDirectory: sandboxRoot });
      const redactor = new Redactor();

      // The work sprite: the implementer moves the submodule to a commit its remote holds.
      const work = await sandbox.create({ runId: "sub-warm-work", tenantId: "t", productId: "p" });
      const workCheckout = await checkoutPrimary(sandbox, work, { url: superUrl, ref: baseSha });
      await syncSubmodules(sandbox, work, workCheckout);
      await sandbox.exec(work, { file: "sh", args: ["-c", `git -C vendor/shared fetch -q origin && git -C vendor/shared checkout -q ${subV2Sha}`], cwd: workCheckout.path });
      const captured = await capturePatch({ sandbox, redactor }, { ref: work, primaryPath: workCheckout.path, baseSha });
      expect(captured.changedFiles).toEqual(["vendor/shared"]);
      await refuseUnreachableSubmoduleCommits(sandbox, work, workCheckout.path, baseSha);
      await sandbox.destroy(work);

      // The check sprite from a warm snapshot: its submodule is populated at the base's commit.
      const check = await sandbox.create({ runId: "sub-warm-check", tenantId: "t", productId: "p" });
      const snapshot = await checkoutPrimary(sandbox, check, { url: superUrl, ref: baseSha });
      await syncSubmodules(sandbox, check, snapshot);
      const refreshed = await refreshPrimary(sandbox, check, { url: superUrl, ref: baseSha });
      await applyPatch({ sandbox, redactor }, { ref: check, primaryPath: refreshed.path, baseSha, patchBase64: captured.patchBase64 });
      const recaptured = await capturePatch({ sandbox, redactor }, { ref: check, primaryPath: refreshed.path, baseSha });
      expect(recaptured.patchSha256).toBe(captured.patchSha256);
      await syncSubmodules(sandbox, check, refreshed);
      expect((await sandbox.exec(check, { file: "cat", args: [`${refreshed.path}/vendor/shared/lib.txt`] })).stdout).toBe("updated-v2\n");
      await sandbox.destroy(check);
    } finally {
      await rm(subRoot, { recursive: true, force: true });
    }
  });

  // DI-21.486. Factoree never pushes a submodule, so a commit made inside one reaches no check sprite.
  it("refuses a patch that points a submodule at a commit only the work sprite holds", async () => {
    const subRoot = await mkdtemp(join(tmpdir(), "factoree-sub-local-"));
    const commit = (path: string, message: string) => run("git", ["-C", path, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", message]);
    try {
      const sharedUrl = await createRepository(subRoot, "shared", "lib.txt");
      const superUrl = await createRepository(subRoot, "service", "main.txt");
      await run("git", ["-C", superUrl, "-c", "protocol.file.allow=always", "submodule", "add", sharedUrl, "vendor/shared"]);
      await commit(superUrl, "add submodule");
      const baseSha = (await run("git", ["-C", superUrl, "rev-parse", "HEAD"])).stdout.trim();

      const sandbox = new LocalProcessSandbox({ rootDirectory: sandboxRoot });
      const work = await sandbox.create({ runId: "sub-local-commit", tenantId: "t", productId: "p" });
      const workCheckout = await checkoutPrimary(sandbox, work, { url: superUrl, ref: baseSha });
      await syncSubmodules(sandbox, work, workCheckout);
      await sandbox.exec(work, {
        file: "sh",
        args: ["-c", "echo local > lib.txt && git add lib.txt && git -c user.email=t@t -c user.name=t commit -qm local"],
        cwd: `${workCheckout.path}/vendor/shared`,
      });
      await capturePatch({ sandbox, redactor: new Redactor() }, { ref: work, primaryPath: workCheckout.path, baseSha });
      await expect(refuseUnreachableSubmoduleCommits(sandbox, work, workCheckout.path, baseSha)).rejects.toThrow(RunConfigurationError);
      await sandbox.destroy(work);
    } finally {
      await rm(subRoot, { recursive: true, force: true });
    }
  });
});
