export { TRUSTED_GIT, trustedGit } from "./trusted-git.js";
import { SKILL_PROPOSALS_DIRECTORY } from "~/domain/runs/skill-registry.js";
import { createHash } from "node:crypto";
import type { Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";
import { TRUSTED_ENVIRONMENT, TRUSTED_GIT, TRUSTED_GIT_OPTIONS, trustedGit } from "./trusted-git.js";
import { withPrivateSources } from "./registry-rewrite.js";
import type { RegistryMapping } from "~/domain/products/registry-mappings.js";
import type { Redactor } from "~/telemetry/redaction.js";
import { grepPatternsOf, heldIn, scanPatch, type KnownSecret, type SecretHit } from "~/domain/security/secret-scan.js";

/**
 * Every git configuration value that can change the bytes of a diff. DI-9.3. The
 * sandbox capture and the control-plane recomputation both use this list. A git configuration on
 * either machine therefore cannot break the SDD section 46 hash assertion for the wrong reason.
 */
export const PATCH_GIT_OPTIONS = [
  "-c", "core.abbrev=40",
  "-c", "core.quotePath=true",
  "-c", "core.autocrlf=false",
  "-c", "core.fileMode=true",
  "-c", "core.eol=lf",
  "-c", "core.attributesFile=",
  "-c", "diff.algorithm=myers",
  "-c", "diff.mnemonicPrefix=false",
  "-c", "diff.noprefix=false",
  "-c", "diff.renames=false",
  "-c", "diff.external=",
  "-c", "diff.orderFile=/dev/null",
];

/** SDD section 44. The diff of the staged tree against the base SHA, in an applicable form. */
export const PATCH_DIFF_ARGS = [
  "diff",
  "--cached",
  "--binary",
  "--no-renames",
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--unified=3",
];

export class PatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PatchError";
  }
}

/**
 * SDD section 44. Every check passed and the primary worktree holds no change against the base
 * SHA, so there is no verified artifact to publish. A later task maps this to the `EMPTY_PATCH`
 * Run failure reason.
 */
export class EmptyPatchError extends Error {
  constructor() {
    super(
      "the primary worktree holds no change against the base SHA, so Factoree has nothing to " +
        "publish",
    );
    this.name = "EmptyPatchError";
  }
}

const SHA = /^[0-9a-f]{40}$/;

export interface VerifiedPatch {
  /** The patch bytes, base64 encoded. DI-9.4 explains the encoding. */
  patchBase64: string;
  /** The SHA-256 of the decoded patch bytes. SDD section 44 names this value `patch_sha256`. */
  patchSha256: string;
  changedFiles: string[];
  /** The git tree object of the staged worktree. DI-9.12. */
  treeSha: string;
  byteLength: number;
  /**
   * The git version of the sandbox that captured this patch. SDD section 46 compares the
   * captured diff text with the diff text of the trusted checkout. Two git versions can
   * produce two texts from one tree, and the mismatch message must be able to say so.
   */
  gitVersion: string;
}

export const sha256OfBase64 = (base64: string): string =>
  createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex");

/** Reads one C-quoted git path, as `core.quotePath=true` writes it, without its quotes. */
const unquoteGitPath = (quoted: string): string => {
  const bytes: number[] = [];
  const escapes: Record<string, number> = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, '"': 34, "\\": 92 };
  for (let index = 0; index < quoted.length; index += 1) {
    const char = quoted[index] ?? "";
    if (char !== "\\") {
      bytes.push(...Buffer.from(char, "utf8"));
      continue;
    }
    const next = quoted[index + 1] ?? "";
    const octal = /^[0-7]{3}$/.exec(quoted.slice(index + 1, index + 4));
    if (octal !== null) {
      bytes.push(parseInt(octal[0], 8));
      index += 3;
    } else {
      bytes.push(escapes[next] ?? next.charCodeAt(0));
      index += 1;
    }
  }
  return Buffer.from(bytes).toString("utf8");
};

/**
 * docs/specs/draft-of-failed-run.md. The files a stored patch changes, read from its `diff --git`
 * lines. The patch has no rename (PATCH_DIFF_ARGS), so both paths of a line are the same path.
 */
export const changedFilesOfPatch = (patch: string): string[] => {
  const files = new Set<string>();
  for (const line of patch.split("\n")) {
    if (!line.startsWith("diff --git ")) continue;
    const rest = line.slice("diff --git ".length);
    if (rest.startsWith('"')) {
      // `"a/<path>" "b/<path>"`, with the same quoted path twice.
      const length = (rest.length - 9) / 2;
      if (Number.isInteger(length) && length > 0) files.add(unquoteGitPath(rest.slice(3, 3 + length)));
      continue;
    }
    // `a/<path> b/<path>`, with the same path twice.
    const length = (rest.length - 5) / 2;
    if (Number.isInteger(length) && length > 0) files.add(rest.slice(2, 2 + length));
  }
  return [...files].sort();
};

export interface PatchDependencies {
  sandbox: Sandbox;
  redactor: Redactor;
  /**
   * docs/specs/registry-mapping.md. The registry mappings of the product. A capture maps each
   * target prefix back to its source first and applies the forward rewrite again after it, so the
   * patch names only the private sources. Absent or empty captures the worktree as it is.
   */
  registryMappings?: readonly RegistryMapping[] | undefined;
}

export interface PatchInput {
  ref: SandboxRef;
  primaryPath: string;
  baseSha: string;
}

const git = async (
  dependencies: PatchDependencies,
  input: PatchInput,
  args: string[],
): Promise<string> => {
  const result = await dependencies.sandbox.exec(input.ref, {
    file: TRUSTED_GIT,
    args: [...TRUSTED_GIT_OPTIONS, ...args],
    env: TRUSTED_ENVIRONMENT,
    isolated: true,
  });
  if (result.exitCode !== 0) {
    throw new PatchError(
      `git ${args.join(" ")} failed with exit code ${result.exitCode}: ` +
        dependencies.redactor.redactText(result.stderr.trim()),
    );
  }
  return result.stdout;
};

/**
 * SDD section 44. Captures the verified implementation artifact of one Run.
 *
 * The patch is never redacted. DI-9.5. A redacted patch does not apply and its
 * hash does not match, so redaction here would break the SDD section 46 assertion.
 */
export const capturePatch = (dependencies: PatchDependencies, input: PatchInput): Promise<VerifiedPatch> =>
  withPrivateSources(dependencies.sandbox, input.ref, input.primaryPath, dependencies.registryMappings, () => captureWorktree(dependencies, input));

const captureWorktree = async (
  dependencies: PatchDependencies,
  input: PatchInput,
): Promise<VerifiedPatch> => {
  if (!SHA.test(input.baseSha)) {
    throw new PatchError(`the base SHA is not forty hexadecimal characters: "${input.baseSha}"`);
  }
  const at = ["-C", input.primaryPath];

  // SDD section 44 step 1. Staging changes no source file. It records what the worktree holds,
  // so a new file reaches the patch as well as a changed file.
  await git(dependencies, input, [...at, "add", "-A"]);
  // docs/specs/skill-registry.md. A skill proposal is never part of the change. The index of its
  // directory goes back to the base commit, so the pull request never holds it and the patch hash
  // stays what publication reproduces (SDD section 44).
  await git(dependencies, input, [...at, "reset", "-q", input.baseSha, "--", SKILL_PROPOSALS_DIRECTORY]);

  const names = await git(dependencies, input, [
    ...at,
    ...PATCH_GIT_OPTIONS,
    ...PATCH_DIFF_ARGS,
    "--name-only",
    input.baseSha,
  ]);
  const changedFiles = names
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .sort();

  // DI-9.12. The tree object of the staged worktree. It is recorded beside the
  // patch hash, and it never replaces the SDD section 46 assertion.
  const treeSha = (await git(dependencies, input, [...at, "write-tree"])).trim();

  // Records the git version of the sandbox, beside the tree object. SDD section 46 compares two
  // diff texts, and a mismatch message needs the version of each git binary that produced one.
  const gitVersion = (await git(dependencies, input, [...at, "--version"])).trim();

  // DI-9.4. `Sandbox.exec` decodes stdout as UTF-8, so a binary hunk cannot
  // travel through stdout. The patch goes to a file, and `base64` carries it back intact.
  const patchPath = `${input.ref.workspacePath}/patch.diff`;
  const written = await dependencies.sandbox.exec(input.ref, {
    file: "/bin/sh",
    args: [
      "-c",
      `${TRUSTED_GIT} "$@" > "$0"`,
      patchPath,
      ...TRUSTED_GIT_OPTIONS,
      ...at,
      ...PATCH_GIT_OPTIONS,
      ...PATCH_DIFF_ARGS,
      input.baseSha,
    ],
    env: TRUSTED_ENVIRONMENT,
    isolated: true,
  });
  if (written.exitCode !== 0) {
    throw new PatchError(
      `the patch capture failed with exit code ${written.exitCode}: ` +
        dependencies.redactor.redactText(written.stderr.trim()),
    );
  }

  // The command reads the file through standard input. The GNU form and the BSD form both accept
  // that, so a host with either coreutils runs the same capture.
  const encoded = await dependencies.sandbox.exec(input.ref, {
    file: "/bin/sh",
    args: ["-c", 'base64 < "$0"', patchPath],
    env: TRUSTED_ENVIRONMENT,
    isolated: true,
  });
  if (encoded.exitCode !== 0) {
    throw new PatchError(
      `the patch could not be read with exit code ${encoded.exitCode}: ` +
        dependencies.redactor.redactText(encoded.stderr.trim()),
    );
  }
  const patchBase64 = encoded.stdout.replace(/\s+/g, "");

  return {
    patchBase64,
    patchSha256: sha256OfBase64(patchBase64),
    changedFiles,
    treeSha,
    byteLength: Buffer.from(patchBase64, "base64").byteLength,
    gitVersion,
  };
};

/**
 * docs/specs/sayso-early-review.md. Reads the patch of an attempt again from the tree its capture
 * wrote, with the diff options of that capture. It touches no index and no worktree file, so it is
 * safe beside the validator session of the same check sprite. The answer is null for a patch over
 * `maxBytes`. The bytes must have the SHA-256 the capture recorded: only that patch passed the secret
 * scan, and only that patch is published.
 */
export const readCapturedPatch = async (
  dependencies: Pick<PatchDependencies, "sandbox" | "redactor">,
  input: PatchInput & { treeSha: string; patchSha256: string; maxBytes: number },
): Promise<Buffer | null> => {
  if (!SHA.test(input.baseSha) || !SHA.test(input.treeSha)) throw new PatchError("the base SHA or the tree SHA is not forty hexadecimal characters");
  const path = `${input.ref.workspacePath}/early-review-${input.treeSha}.diff`;
  const run = async (what: string, args: string[]): Promise<string> => {
    const result = await dependencies.sandbox.exec(input.ref, { file: "/bin/sh", args, env: TRUSTED_ENVIRONMENT, isolated: true });
    if (result.exitCode !== 0) {
      throw new PatchError(`${what} failed with exit code ${String(result.exitCode)}: ${dependencies.redactor.redactText(result.stderr.trim())}`);
    }
    return result.stdout;
  };
  try {
    const size = await run("the read of the captured patch", [
      "-c",
      `${TRUSTED_GIT} "$@" > "$0" && wc -c < "$0"`,
      path,
      ...TRUSTED_GIT_OPTIONS,
      "-C",
      input.primaryPath,
      ...PATCH_GIT_OPTIONS,
      ...PATCH_DIFF_ARGS.filter((argument) => argument !== "--cached"),
      input.baseSha,
      input.treeSha,
    ]);
    if (Number(size.trim()) > input.maxBytes) return null;
    // DI-9.4. `Sandbox.exec` decodes stdout as UTF-8, so base64 carries a binary hunk intact.
    const patch = Buffer.from((await run("the copy of the captured patch", ["-c", 'base64 < "$0"', path])).replace(/\s+/g, ""), "base64");
    const sha256 = createHash("sha256").update(patch).digest("hex");
    if (sha256 !== input.patchSha256) throw new PatchError(`the tree ${input.treeSha} gives patch ${sha256}, and this attempt verified patch ${input.patchSha256}`);
    return patch;
  } finally {
    await dependencies.sandbox.exec(input.ref, { file: "/bin/rm", args: ["-f", path], env: TRUSTED_ENVIRONMENT, isolated: true }).catch(() => undefined);
  }
};

/**
 * docs/specs/secret-in-patch.md. Scans a patch just captured in the sandbox that holds it. The scan
 * runs on the worker over the patch bytes, so no known value enters the sandbox. The sandbox answers
 * two things only: the new bytes of a binary file, read from the index as base64 as DI-9.4 carries
 * the patch, and whether the base SHA holds a format string the patch already put there, through
 * `git grep -F` under the trusted git binary.
 */
export const scanCapturedPatch = async (
  dependencies: PatchDependencies,
  input: PatchInput & {
    /**
     * The pull request head of a PR follow-up run, whose work sprite holds the diff from the base to
     * it. The implementer did not write what the head already holds, so a string held there is exempt
     * as one held at the base is. Absent for every other run.
     */
    pullRequestHead?: string;
  },
  patch: Pick<VerifiedPatch, "patchBase64">,
  known: readonly KnownSecret[],
): Promise<SecretHit[]> =>
  scanPatch(Buffer.from(patch.patchBase64, "base64"), known, {
    readBinary: async (file) => {
      const blobPath = `${input.ref.workspacePath}/secret-scan.blob`;
      const written = await dependencies.sandbox.exec(input.ref, {
        file: "/bin/sh",
        args: ["-c", `${TRUSTED_GIT} "$@" > "$0"`, blobPath, ...TRUSTED_GIT_OPTIONS, "-C", input.primaryPath, "cat-file", "blob", `:${file}`],
        env: TRUSTED_ENVIRONMENT,
        isolated: true,
      });
      if (written.exitCode !== 0) {
        throw new PatchError(`the new content of ${file} could not be read with exit code ${written.exitCode}: ${dependencies.redactor.redactText(written.stderr.trim())}`);
      }
      const encoded = await dependencies.sandbox.exec(input.ref, {
        file: "/bin/sh",
        args: ["-c", 'base64 < "$0"; rm -f "$0"', blobPath],
        env: TRUSTED_ENVIRONMENT,
        isolated: true,
      });
      if (encoded.exitCode !== 0) {
        throw new PatchError(`the new content of ${file} could not be read with exit code ${encoded.exitCode}: ${dependencies.redactor.redactText(encoded.stderr.trim())}`);
      }
      return Buffer.from(encoded.stdout.replace(/\s+/g, ""), "base64");
    },
    baseHolds: async (strings) => {
      // One `git grep` per revision reads every string at once from a patterns file. The file holds
      // only strings the patch already put in this sandbox.
      const patterns = grepPatternsOf(strings);
      const held = new Set<string>();
      if (patterns.length === 0) return held;
      const patternsPath = `${input.ref.workspacePath}/secret-scan.patterns`;
      await dependencies.sandbox.writeFile(input.ref, patternsPath, `${patterns.join("\n")}\n`);
      try {
        for (const revision of [input.baseSha, ...(input.pullRequestHead === undefined ? [] : [input.pullRequestHead])]) {
          const result = await trustedGit(dependencies.sandbox, input.ref, ["-C", input.primaryPath, "grep", "-F", "-a", "-o", "-h", "-f", patternsPath, revision, "--"]);
          if (result.exitCode !== 0 && result.exitCode !== 1) {
            throw new PatchError(`git grep at ${revision} failed with exit code ${result.exitCode}: ${dependencies.redactor.redactText(result.stderr.trim())}`);
          }
          for (const value of heldIn(patterns, result.stdout)) held.add(value);
        }
      } finally {
        await dependencies.sandbox.exec(input.ref, { file: "/bin/rm", args: ["-f", patternsPath], env: TRUSTED_ENVIRONMENT, isolated: true }).catch(() => undefined);
      }
      return held;
    },
  });

/**
 * docs/specs/check-isolation.md. Applies a captured patch to a fresh checkout at the base SHA.
 * The patch travels as base64 text, because `Sandbox.writeFile` writes text, and the sandbox
 * decodes it. An empty patch changes nothing.
 */
export const applyPatch = async (
  dependencies: PatchDependencies,
  input: PatchInput & {
    patchBase64: string;
    /**
     * docs/specs/proof-without-a-page.md. The only paths of the patch to apply, for a base sprite.
     * Absent applies the whole patch. An empty list applies nothing.
     */
    include?: readonly string[];
  },
): Promise<void> => {
  if (input.patchBase64 === "") return;
  if (input.include !== undefined && input.include.length === 0) return;
  const encodedPath = `${input.ref.workspacePath}/patch.b64`;
  const patchPath = `${input.ref.workspacePath}/patch.diff`;
  await dependencies.sandbox.writeFile(input.ref, encodedPath, input.patchBase64);
  const decoded = await dependencies.sandbox.exec(input.ref, {
    file: "/bin/sh",
    args: ["-c", 'base64 -d < "$0" > "$1"', encodedPath, patchPath],
    env: TRUSTED_ENVIRONMENT,
    isolated: true,
  });
  if (decoded.exitCode !== 0) {
    throw new PatchError(
      `the patch could not be decoded with exit code ${decoded.exitCode}: ` +
        dependencies.redactor.redactText(decoded.stderr.trim()),
    );
  }
  // git reads an --include value as a glob, so a glob character in a path is escaped.
  const includes = (input.include ?? []).map((path) => `--include=${path.replace(/[[\]*?\\]/g, (character) => `\\${character}`)}`);
  const index = input.include === undefined ? ["--index"] : [];
  await git(dependencies, input, ["-C", input.primaryPath, "apply", "--binary", ...index, "--whitespace=nowarn", ...includes, patchPath]);
};

/**
 * DI-9.2. The change under review and the change under publication must name the
 * same files. This check fails closed. An extra file stops the publication, and a missing file
 * stops it too.
 */
export const assertSameChangedFiles = (reviewed: string[], published: string[]): void => {
  const left = [...new Set(reviewed)].sort();
  const right = [...new Set(published)].sort();
  if (left.length === right.length && left.every((value, index) => value === right[index])) return;
  const added = right.filter((value) => !left.includes(value));
  const removed = left.filter((value) => !right.includes(value));
  throw new PatchError(
    "the verified patch does not name the files the independent review examined. " +
      `Files only in the patch: ${added.join(", ") || "none"}. ` +
      `Files only in the review: ${removed.join(", ") || "none"}.`,
  );
};

/**
 * docs/specs/change-sets.md, DI-21.133. The identity of the patches of a change set: the SHA-256 of
 * one line `<owner/repo> <patch_sha256>` per target, in set order. Two check sprites of one attempt
 * hold the same set when this value matches. Each target keeps its own patch hash for publication.
 */
export const setPatchSha256 = (targets: ReadonlyArray<{ repository: string; patchSha256: string }>): string =>
  createHash("sha256")
    .update(targets.map((target) => `${target.repository} ${target.patchSha256}\n`).join(""))
    .digest("hex");
