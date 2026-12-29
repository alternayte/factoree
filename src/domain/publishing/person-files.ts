import { TRUSTED_ENVIRONMENT, TRUSTED_GIT, TRUSTED_GIT_OPTIONS } from "./trusted-git.js";
import { SKILL_PROPOSALS_DIRECTORY } from "~/domain/runs/skill-registry.js";
import type { PatchDependencies, PatchInput } from "./patch.js";
import { PatchError } from "./patch.js";

/**
 * DI-21.724. The files that a person added to the pull request after the last verified commit of
 * Factoree, and that the staged worktree of the work sprite no longer holds. A moved file is no
 * removed file. Factoree writes `openspec/` itself, so those paths do not count. It answers null when
 * the head does not hold the verified commit, such as after a force push: no commit says then what a
 * person added.
 */
export const removedPersonFiles = async (
  dependencies: Pick<PatchDependencies, "sandbox" | "redactor">,
  input: Pick<PatchInput, "ref" | "primaryPath"> & { verifiedHead: string; pullRequestHead: string },
): Promise<string[] | null> => {
  const git = (args: string[]) =>
    dependencies.sandbox.exec(input.ref, { file: TRUSTED_GIT, args: [...TRUSTED_GIT_OPTIONS, "-C", input.primaryPath, ...args], env: TRUSTED_ENVIRONMENT, isolated: true });
  const paths = async (args: string[]): Promise<string[]> => {
    const result = await git(["diff", "--no-ext-diff", "--no-textconv", "--name-only", "-z", ...args, "--"]);
    if (result.exitCode !== 0) throw new PatchError(`git diff ${args.join(" ")} failed with exit code ${String(result.exitCode)}: ${dependencies.redactor.redactText(result.stderr.trim())}`);
    return result.stdout.split("\0").filter((path) => path !== "");
  };
  if ((await git(["merge-base", "--is-ancestor", input.verifiedHead, input.pullRequestHead])).exitCode !== 0) return null;
  const added = new Set(await paths(["--no-renames", "--diff-filter=A", input.verifiedHead, input.pullRequestHead]));
  if (added.size === 0) return [];
  const removed = await paths(["--cached", "--find-renames", "--diff-filter=D", input.pullRequestHead]);
  return removed.filter((path) => added.has(path) && !path.startsWith("openspec/") && !path.startsWith(`${SKILL_PROPOSALS_DIRECTORY}/`)).sort();
};

/** DI-21.724. The repair finding of one removed file. */
export const removedPersonFileFinding = (file: string): string =>
  `You removed ${file}, which a person added to the pull request. Put it back as it was at the pull request head, and repair the failed check with that file in place. ` +
  "Never remove the work of a person to make a check pass.";
