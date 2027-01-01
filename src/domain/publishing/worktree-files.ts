import type { RegistryMapping } from "~/domain/products/registry-mappings.js";
import { rewriteRegistrySources, withPrivateSources } from "~/domain/publishing/registry-rewrite.js";
import { TRUSTED_ENVIRONMENT, trustedGit } from "~/domain/publishing/trusted-git.js";
import type { CommandResult, Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";
import type { Redactor } from "~/telemetry/redaction.js";

export interface WorktreeDependencies {
  sandbox: Sandbox;
  redactor: Redactor;
  /** docs/specs/registry-mapping.md. The registry mappings of the product. Absent means none. */
  registryMappings?: readonly RegistryMapping[] | undefined;
}

export interface Worktree {
  ref: SandboxRef;
  path: string;
}

/** One git command takes this many paths at most, so a large change never passes the argument limit. */
const PATHS_PER_COMMAND = 200;

export const chunks = (paths: readonly string[]): string[][] => {
  const parts: string[][] = [];
  for (let index = 0; index < paths.length; index += PATHS_PER_COMMAND) parts.push(paths.slice(index, index + PATHS_PER_COMMAND));
  return parts;
};

const succeed = async (dependencies: Pick<WorktreeDependencies, "redactor">, what: string, result: Promise<CommandResult>): Promise<string> => {
  const { exitCode, stdout, stderr } = await result;
  if (exitCode !== 0) throw new Error(`${what} failed with exit code ${String(exitCode)}: ${dependencies.redactor.redactText(stderr.trim())}`);
  return stdout;
};

const git = (dependencies: WorktreeDependencies, { ref, path }: Worktree, args: string[]): Promise<string> =>
  succeed(dependencies, `git ${args[0] ?? ""}`, trustedGit(dependencies.sandbox, ref, ["--literal-pathspecs", "-C", path, ...args]));

const namesOf = (output: string): string[] => output.split("\0").filter((name) => name !== "");

/** Puts the named files at a commit or a tree into the worktree, and removes the others. */
export const putFiles = async (
  dependencies: Pick<WorktreeDependencies, "sandbox" | "redactor">,
  worktree: Worktree,
  from: string,
  files: { put: readonly string[]; remove: readonly string[] },
): Promise<void> => {
  const removed = files.remove.filter((file) => !files.put.includes(file));
  for (const part of chunks(removed)) {
    await succeed(
      dependencies,
      "the removal of a file",
      dependencies.sandbox.exec(worktree.ref, { file: "/bin/rm", args: ["-f", "--", ...part.map((file) => `${worktree.path}/${file}`)], env: TRUSTED_ENVIRONMENT, isolated: true }),
    );
    // The index follows, or a verify command that reads git, such as `git diff --exit-code`, sees a deletion.
    await git(dependencies, worktree, ["rm", "-q", "-f", "--cached", "--ignore-unmatch", "--", ...part]);
  }
  for (const part of chunks(files.put)) await git(dependencies, worktree, ["checkout", "-f", from, "--", ...part]);
};

/** The tree object of the staged worktree, as the patch capture reads it, from Factoree's own git. */
export const stagedTreeOf = (dependencies: WorktreeDependencies, worktree: Worktree): Promise<string> =>
  withPrivateSources(dependencies.sandbox, worktree.ref, worktree.path, dependencies.registryMappings, async () => {
    await git(dependencies, worktree, ["add", "-A"]);
    return (await git(dependencies, worktree, ["write-tree"])).trim();
  });

/**
 * docs/specs/proof-without-a-page.md, DI-21.692. Puts the worktree back to `tree`, a value of
 * `stagedTreeOf`, and gives the paths that differed. An ignored file stays outside it, as it stays
 * outside the patch.
 */
export const restoreTree = (dependencies: WorktreeDependencies, worktree: Worktree, tree: string): Promise<string[]> =>
  withPrivateSources(dependencies.sandbox, worktree.ref, worktree.path, dependencies.registryMappings, async () => {
    await git(dependencies, worktree, ["add", "-A"]);
    const changed = namesOf(await git(dependencies, worktree, ["diff-index", "--cached", "--no-renames", "--name-only", "-z", tree]));
    if (changed.length > 0) await git(dependencies, worktree, ["read-tree", "--reset", "-u", tree]);
    return changed;
  });

/**
 * docs/specs/proof-without-a-page.md, DI-21.693. Runs `read` with the named files at their version
 * of HEAD, and without the ones HEAD does not hold. The version of the worktree comes back after it,
 * also when `read` fails, so a second attempt of an activity finds the same files.
 */
export const withFilesAtHead = async <T>(dependencies: WorktreeDependencies, worktree: Worktree, files: readonly string[], read: () => Promise<T>): Promise<T> => {
  for (const part of chunks(files)) await git(dependencies, worktree, ["update-index", "--add", "--remove", "--", ...part]);
  const tree = (await git(dependencies, worktree, ["write-tree"])).trim();
  const heldBy = async (from: string): Promise<string[]> => {
    const held: string[] = [];
    for (const part of chunks(files)) held.push(...namesOf(await git(dependencies, worktree, ["ls-tree", "-r", "-z", "--name-only", from, "--", ...part])));
    return held;
  };
  const atHead = await heldBy("HEAD");
  const inWorktree = await heldBy(tree);
  try {
    await putFiles(dependencies, worktree, "HEAD", { put: atHead, remove: files });
    // docs/specs/registry-mapping.md. A file at HEAD names its private source again.
    await rewriteRegistrySources(dependencies.sandbox, worktree.ref, worktree.path, dependencies.registryMappings ?? [], "forward");
    return await read();
  } finally {
    await putFiles(dependencies, worktree, tree, { put: inWorktree, remove: files });
  }
};

/**
 * docs/specs/pr-proof.md. Puts a folder back to what one commit holds, in the worktree and in the
 * index. A file or a link that the worktree added there goes.
 */
export const restoreFolder = async (dependencies: WorktreeDependencies, worktree: Worktree, commit: string, folder: string): Promise<void> => {
  await git(dependencies, worktree, ["rm", "-r", "-q", "-f", "--ignore-unmatch", "--", folder]);
  await git(dependencies, worktree, ["checkout", "-q", commit, "--", folder]);
};
