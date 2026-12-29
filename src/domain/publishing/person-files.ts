import { TRUSTED_ENVIRONMENT, TRUSTED_GIT, TRUSTED_GIT_OPTIONS } from "./trusted-git.js";
import { CAUSE_TRAILER, RUN_TRAILER } from "./commit-trailers.js";
import { SKILL_PROPOSALS_DIRECTORY } from "~/domain/runs/skill-registry.js";
import type { PatchDependencies, PatchInput } from "./patch.js";
import { PatchError } from "./patch.js";

type Dependencies = Pick<PatchDependencies, "sandbox" | "redactor">;
type Checkout = Pick<PatchInput, "ref" | "primaryPath">;

const gitOf = (dependencies: Dependencies, checkout: Checkout) => async (args: string[]): Promise<string> => {
  const result = await dependencies.sandbox.exec(checkout.ref, {
    file: TRUSTED_GIT,
    args: [...TRUSTED_GIT_OPTIONS, "-C", checkout.primaryPath, ...args],
    env: TRUSTED_ENVIRONMENT,
    isolated: true,
  });
  if (result.exitCode !== 0) throw new PatchError(`git ${args.join(" ")} failed with exit code ${String(result.exitCode)}: ${dependencies.redactor.redactText(result.stderr.trim())}`);
  return result.stdout;
};

const pathsIn = (output: string): string[] => output.split("\0").filter((path) => path !== "");

/**
 * DI-21.726. The files that people added to a pull request of Factoree, and that its head still holds.
 * Each commit of Factoree ends with a `Factoree-Run` or a `Factoree-Cause` trailer, so a commit with
 * neither is the commit of a person, whatever Factoree pushed after it. A merge commit adds no file of
 * its own. Factoree writes `openspec/` itself, so those paths do not count.
 */
export const personFilesOf = async (dependencies: Dependencies, input: Checkout & { baseSha: string; pullRequestHead: string }): Promise<string[]> => {
  const git = gitOf(dependencies, input);
  const trailers = [RUN_TRAILER, CAUSE_TRAILER].map((key) => `%(trailers:key=${key},valueonly)`).join("");
  const log = await git(["log", "--first-parent", "--no-merges", "-z", `--format=%H ${trailers}`, `${input.baseSha}..${input.pullRequestHead}`, "--"]);
  const commits = pathsIn(log).flatMap((entry) => (entry.slice(41).trim() === "" ? [entry.slice(0, 40)] : []));
  if (commits.length === 0) return [];
  const added = new Set<string>();
  for (const commit of commits) {
    for (const path of pathsIn(await git(["diff-tree", "--no-commit-id", "--name-only", "-r", "-z", "--root", "--no-renames", "--diff-filter=A", commit]))) added.add(path);
  }
  const present = pathsIn(await git(["diff", "--no-ext-diff", "--no-textconv", "--name-only", "-z", "--no-renames", "--diff-filter=A", input.baseSha, input.pullRequestHead, "--"]));
  return present.filter((path) => added.has(path) && !path.startsWith("openspec/") && !path.startsWith(`${SKILL_PROPOSALS_DIRECTORY}/`)).sort();
};

/** DI-21.724. The files of a person that the staged worktree no longer holds. A moved file is no removed file. */
export const removedPersonFiles = async (
  dependencies: Dependencies,
  input: Checkout & { personFiles: readonly string[]; pullRequestHead: string },
): Promise<string[]> => {
  const removed = new Set(
    pathsIn(await gitOf(dependencies, input)(["diff", "--no-ext-diff", "--no-textconv", "--cached", "--name-only", "-z", "--find-renames", "--diff-filter=D", input.pullRequestHead, "--"])),
  );
  return input.personFiles.filter((path) => removed.has(path));
};

/** DI-21.724. The repair finding of one removed file. */
export const removedPersonFileFinding = (file: string): string =>
  `You removed ${file}, which a person added to the pull request. Put it back as it was at the pull request head, and repair the failed check with that file in place. ` +
  "Never remove the work of a person to make a check pass or to answer a review finding.";
