import type { Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";
import type { Redactor } from "~/telemetry/redaction.js";
import { PATCH_GIT_OPTIONS } from "~/domain/publishing/patch.js";
import { trustedGit } from "~/domain/publishing/trusted-git.js";
import { testFileChangesOf, type TestFileChange } from "./original-tests.js";

/**
 * docs/specs/check-file-policy.md. Reads the test files of the base that a patch edits or deletes,
 * from the tree Factoree captured in the check sprite, or from the staged worktree when `tree` is
 * null. The rename detection is on, because an unchanged renamed file is no edit. The patch itself
 * names both paths (DI-9.3).
 */
export const readTestFileChanges = async (
  dependencies: { sandbox: Sandbox; redactor: Redactor },
  input: { ref: SandboxRef; path: string; baseSha: string; tree: string | null; testPaths: readonly string[] },
): Promise<TestFileChange[]> => {
  const result = await trustedGit(dependencies.sandbox, input.ref, [
    ...PATCH_GIT_OPTIONS, "-C", input.path, "diff", "-M", "--no-ext-diff", "--name-status", "-z",
    ...(input.tree === null ? ["--cached", input.baseSha] : [input.baseSha, input.tree]),
    "--",
  ]);
  if (result.exitCode !== 0) {
    throw new Error(`the test files of the change were not read, exit code ${String(result.exitCode)}: ${dependencies.redactor.redactText(result.stderr.trim())}`);
  }
  return testFileChangesOf(result.stdout, input.testPaths);
};
