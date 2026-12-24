import type { Command, CommandResult, Sandbox, SandboxRef } from "./sandbox.js";
import { MERGE_PREPARATION_MARK, RunConfigurationError } from "./run-configuration-error.js";
import { credentialEnvironment } from "~/domain/security/git-credential-environment.js";

export interface RepositorySpec {
  url: string;
  /** A branch, a tag, or a commit SHA. */
  ref: string;
  /**
   * docs/specs/benchmark.md. The checkout then holds the commit `ref` and no other, because the later
   * commits hold the original change. `ref` is a full SHA.
   */
  singleCommit?: boolean;
}

export interface CheckedOutRepository {
  url: string;
  /** The absolute path inside the sandbox. */
  path: string;
  /** The commit the checkout landed on. SDD section 55 requires the recorded SHA. */
  baseSha: string;
  readOnly: boolean;
}

export interface CheckoutInput {
  primary: RepositorySpec;
  references: RepositorySpec[];
}

export interface CheckoutResult {
  primary: CheckedOutRepository;
  references: CheckedOutRepository[];
}

const SHA = /^[0-9a-f]{40}$/;

/**
 * Removes the userinfo of every URL in a text. The clone URL of a private repository holds an
 * access token there. That token is not a Project secret, so the redactor holds no copy of it, and only this
 * function can keep it out of an error message. SDD section 60 requires the removal before the
 * error reaches Temporal history.
 */
export const withoutUrlCredentials = (text: string): string =>
  text.replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/\s@]+@/g, "$1");

/**
 * The safe form of one URL for an error message. SDD section 60. A credential can sit in the
 * userinfo, but it can also sit in a query parameter or in a fragment, and an error message
 * reaches the Context Contract and Linear. Only the scheme, the host, and the path survive. A
 * text that is not a URL degrades to a fixed placeholder rather than being echoed raw.
 */
export const safeUrlForMessage = (url: string): string => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "the configured URL";
  }
  return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
};

// The command line of a clone holds the repository URL, and that URL can carry an access
// token. Every message therefore passes through `withoutUrlCredentials`.
// DI-21.307. "merge" makes a failed command a configuration fault that carries the merge preparation mark.
const run = async (
  sandbox: Sandbox,
  ref: SandboxRef,
  command: Command,
  configurationFault: boolean | "merge" = false,
): Promise<CommandResult> => {
  const result = await sandbox.exec(ref, command);
  if (result.exitCode !== 0) {
    const line = withoutUrlCredentials([command.file, ...command.args].join(" "));
    const message =
      `the command "${line}" failed with exit code ${result.exitCode}: ` +
      withoutUrlCredentials(result.stderr.trim());
    if (configurationFault === "merge") throw new RunConfigurationError(`${MERGE_PREPARATION_MARK} ${message}`);
    throw configurationFault ? new RunConfigurationError(message) : new Error(message);
  }
  return result;
};

/**
 * The read-only repository credential of the Run, or undefined when the repository is public.
 * SDD section 30 forbids a GitHub write credential in an agent session, so this token must never
 * be able to push.
 */
export type RepositoryCredential = string | undefined;

/**
 * Clones one repository at one ref. It reports the commit it landed on. `checkoutPrimary`,
 * `checkoutReferences`, `checkoutOrganizationSkills`, and `cloneSibling` all share this
 * function, so every checkout disables the push URL and captures the base SHA the same way.
 */
export const cloneRepository = async (
  sandbox: Sandbox,
  ref: SandboxRef,
  spec: RepositorySpec,
  path: string,
  credential: RepositoryCredential,
): Promise<string> => {
  // `--no-hardlinks` stops a clone of a local path from hardlinking object files into the
  // checkout. Without it, the read-only control on a reference checkout, and the permission
  // repair when the sandbox is destroyed, both change the mode of an inode the source
  // repository still shares. A sandbox must never change anything outside itself. Git applies
  // the local optimization only to a clone of a local path, so the option costs a remote
  // clone nothing.
  //
  // `--no-tags` was removed. `RepositorySpec.ref` allows a tag, and a clone that fetches no
  // tag leaves the later checkout of that tag with nothing to resolve. Git then reads the tag
  // as a path and the command fails.
  // The credential reaches git through the environment of this one command. It is absent from
  // the command line, so `ps` and `/proc/<pid>/cmdline` never hold it, and it is absent from
  // `.git/config`, so the agent that works in this checkout later cannot read it. SDD section 30.
  const credentialEnv = credentialEnvironment(spec.url, credential);
  const env = Object.keys(credentialEnv).length === 0 ? {} : { env: credentialEnv };
  if (spec.singleCommit === true) {
    if (!SHA.test(spec.ref)) throw new Error(`a checkout of one commit needs a full SHA, not "${spec.ref}"`);
    await run(sandbox, ref, { file: "git", args: ["init", "--quiet", path] });
    await run(sandbox, ref, { file: "git", args: ["-C", path, "remote", "add", "origin", spec.url] });
    await run(sandbox, ref, { file: "git", args: ["-C", path, "fetch", "--quiet", "--depth=1", "--no-tags", "--recurse-submodules=no", "origin", spec.ref], ...env });
  } else {
    await run(sandbox, ref, { file: "git", args: ["clone", "--no-hardlinks", spec.url, path], ...env });
  }
  // A reference that does not exist is a configuration fault. A retry repeats it.
  await run(sandbox, ref, { file: "git", args: ["-C", path, "checkout", "--detach", spec.ref] }, true);
  // SDD section 29 denies git remote write from an agent.
  await run(sandbox, ref, {
    file: "git",
    args: ["-C", path, "remote", "set-url", "--push", "origin", "DISABLED_BY_FACTOREE"],
  });
  const head = await run(sandbox, ref, { file: "git", args: ["-C", path, "rev-parse", "HEAD"] });
  const baseSha = head.stdout.trim();
  if (!SHA.test(baseSha)) {
    throw new Error(
      `the base SHA of ${withoutUrlCredentials(spec.url)} is not forty hexadecimal characters: "${baseSha}"`,
    );
  }
  return baseSha;
};

/** True when a clone URL names a local path or `file:` URL rather than a network remote. */
export const isLocalRepositoryUrl = (url: string): boolean => {
  if (/^[a-zA-Z0-9._-]+@[^:/\s]+:/.test(url)) return false;
  try {
    return new URL(url).protocol === "file:";
  } catch {
    return true;
  }
};

/**
 * Git `-c` options that keep submodule fetches on safe transports and rewrite same-host SSH URLs to
 * the HTTP(S) origin of the superproject, where sandbox egress and token headers work.
 */
export const submoduleTransportOptions = (superprojectUrl: string): string[] => {
  const options = [
    "-c", "protocol.allow=never",
    "-c", "protocol.https.allow=always",
    "-c", "protocol.http.allow=always",
    ...(isLocalRepositoryUrl(superprojectUrl) ? ["-c", "protocol.file.allow=always"] : []),
  ];
  try {
    const parsed = new URL(superprojectUrl);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      const host = parsed.hostname.toLowerCase();
      options.push(
        "-c", `url.${parsed.origin}/.insteadOf=git@${host}:`,
        "-c", `url.${parsed.origin}/.insteadOf=ssh://git@${host}/`,
        "-c", `url.${parsed.origin}/.insteadOf=ssh://${host}/`,
      );
    }
  } catch {
    // A local path or SCP URL carries no HTTP(S) origin to rewrite onto.
  }
  return options;
};

const hasConfiguredSubmodules = async (sandbox: Sandbox, ref: SandboxRef, path: string): Promise<boolean> => {
  const result = await sandbox.exec(ref, {
    file: "git",
    args: ["-C", path, "config", "--file", ".gitmodules", "--get-regexp", "^submodule\\..*\\.url$"],
  });
  return result.exitCode === 0 && result.stdout.trim().length > 0;
};

/**
 * Initializes and updates every git submodule recorded in `.gitmodules` to the commit in the
 * superproject index, cleans untracked leftovers inside each submodule, and disables its push URL.
 */
export const syncSubmodules = async (
  sandbox: Sandbox,
  ref: SandboxRef,
  checkout: Pick<CheckedOutRepository, "path" | "url">,
  credential?: RepositoryCredential,
  /** docs/specs/benchmark.md. Each submodule then keeps only the commit that the superproject names. */
  singleCommit = false,
): Promise<void> => {
  if (!(await hasConfiguredSubmodules(sandbox, ref, checkout.path))) return;
  await run(sandbox, ref, { file: "git", args: ["-C", checkout.path, "submodule", "sync", "--recursive"] }, true);
  const credentialEnv = credentialEnvironment(checkout.url, credential);
  await run(sandbox, ref, {
    file: "git",
    args: [
      ...submoduleTransportOptions(checkout.url),
      "-C",
      checkout.path,
      "submodule",
      "update",
      "--init",
      "--force",
      "--checkout",
      "--recursive",
      ...(singleCommit ? ["--depth=1"] : []),
    ],
    ...(Object.keys(credentialEnv).length === 0 ? {} : { env: credentialEnv }),
  }, true);
  if (singleCommit) {
    // The shallow clone also fetched the head of the default branch, which is a later commit. One remote
    // branch at the checked-out commit stays, because the patch capture asks for a branch that holds it.
    await run(sandbox, ref, {
      file: "git",
      args: [
        "-C",
        checkout.path,
        "submodule",
        "foreach",
        "--quiet",
        "--recursive",
        "git for-each-ref --format='delete %(refname)' | git update-ref --no-deref --stdin && git update-ref refs/remotes/origin/base HEAD && git reflog expire --expire=now --all && git gc --quiet --prune=now",
      ],
    });
  }
  await run(sandbox, ref, {
    file: "git",
    args: [
      "-C",
      checkout.path,
      "submodule",
      "foreach",
      "--quiet",
      "--recursive",
      "git clean -ffd && git remote set-url --push origin DISABLED_BY_FACTOREE",
    ],
  });
};

/**
 * DI-21.486. Refuses a staged patch that points a submodule at a commit that no remote branch or tag
 * of the submodule holds, such as a commit the implementer made inside the submodule. Factoree never
 * pushes a submodule, so a check sprite could not fetch that commit, and a publication would point
 * at nothing. Runs in the work sprite after the capture staged every change.
 */
export const refuseUnreachableSubmoduleCommits = async (sandbox: Sandbox, ref: SandboxRef, path: string, baseSha: string): Promise<void> => {
  const raw = await run(sandbox, ref, { file: "git", args: ["-C", path, "diff", "--cached", "--raw", "--no-abbrev", baseSha] });
  for (const line of raw.stdout.split("\n")) {
    // :<old mode> <new mode> <old sha> <new sha> <status>\t<path>
    const match = /^:\d{6} 160000 [0-9a-f]{40} ([0-9a-f]{40}) [AM]\t(.+)$/.exec(line);
    if (match === null) continue;
    const [, commit, submodule] = match as unknown as [string, string, string];
    const holders = await sandbox.exec(ref, {
      file: "git",
      args: ["-C", `${path}/${submodule}`, "for-each-ref", "--count=1", "--contains", commit, "refs/remotes", "refs/tags"],
    });
    if (holders.exitCode === 0 && holders.stdout.trim() !== "") continue;
    throw new RunConfigurationError(
      `The patch points the submodule ${submodule} at commit ${commit}, which only the work sprite holds. Factoree never pushes a submodule, ` +
        "so no check sprite and no pull request can reach that commit. Change the submodule repository in its own work item, then point the submodule at a commit its remote holds.",
    );
  }
};

/** SDD section 32. Checks out the primary repository. The worktree is writable. */
export const checkoutPrimary = async (
  sandbox: Sandbox,
  ref: SandboxRef,
  spec: RepositorySpec,
  credential?: RepositoryCredential,
): Promise<CheckedOutRepository> => {
  const path = `${ref.workspacePath}/primary`;
  const baseSha = await cloneRepository(sandbox, ref, spec, path, credential);
  return { url: spec.url, path, baseSha, readOnly: false };
};

/**
 * docs/specs/change-sets.md. The checkout of one target of a change set:
 * `<workspace>/targets/<owner>/<repo>`. A run with one target keeps `<workspace>/primary`, so its
 * warm snapshots stay valid. Each segment must be one safe path segment, so no name escapes the
 * `targets/` directory.
 */
export const targetPathOf = (workspacePath: string, repository: string): string => {
  const parts = repository.split("/");
  const safe = (segment: string | undefined): segment is string =>
    segment !== undefined && segment !== "." && segment !== ".." && /^[A-Za-z0-9._-]+$/.test(segment);
  const [owner, name] = parts;
  if (parts.length !== 2 || !safe(owner) || !safe(name)) {
    throw new RunConfigurationError(`the target repository name "${repository}" is not one owner and one repository name`);
  }
  return `${workspacePath}/targets/${owner}/${name}`;
};

/** docs/specs/change-sets.md. Checks out one target of a change set. The worktree is writable. */
export const checkoutTarget = async (
  sandbox: Sandbox,
  ref: SandboxRef,
  spec: RepositorySpec & { repository: string },
  credential?: RepositoryCredential,
): Promise<CheckedOutRepository> => {
  const path = targetPathOf(ref.workspacePath, spec.repository);
  // `git clone` makes the leading directories of its target.
  const baseSha = await cloneRepository(sandbox, ref, spec, path, credential);
  return { url: spec.url, path, baseSha, readOnly: false };
};

/**
 * docs/specs/kiln-sandbox-provider.md. Moves the primary checkout of a sandbox restored from a warm
 * snapshot to the ref of this Run. `git clean` keeps ignored files, so the dependencies the
 * bootstrap installed stay, and the bootstrap that follows only updates them.
 */
export const refreshPrimary = (
  sandbox: Sandbox,
  ref: SandboxRef,
  spec: RepositorySpec,
  credential?: RepositoryCredential,
): Promise<CheckedOutRepository> => refreshCheckout(sandbox, ref, spec, `${ref.workspacePath}/primary`, credential);

/**
 * docs/specs/change-sets.md, DI-21.136. Moves one target checkout of a sandbox restored from a set
 * snapshot to the ref of this Run, as `refreshPrimary` does for the primary checkout.
 */
export const refreshTarget = (
  sandbox: Sandbox,
  ref: SandboxRef,
  spec: RepositorySpec & { repository: string },
  credential?: RepositoryCredential,
): Promise<CheckedOutRepository> =>
  refreshCheckout(sandbox, ref, spec, targetPathOf(ref.workspacePath, spec.repository), credential);

/**
 * docs/specs/change-sets.md, DI-21.136. Moves the primary checkout of a snapshot of one repository
 * to the target folder of that repository, so a change set starts its first target from it.
 */
export const movePrimaryToTarget = async (sandbox: Sandbox, ref: SandboxRef, repository: string): Promise<string> => {
  const path = targetPathOf(ref.workspacePath, repository);
  await run(sandbox, ref, {
    file: "sh",
    args: ["-c", 'mkdir -p -- "$(dirname -- "$1")" && mv -- "$0" "$1"', `${ref.workspacePath}/primary`, path],
  });
  return path;
};

/**
 * docs/specs/change-sets.md, DI-21.144. Removes every ignored file of a checkout that moved from
 * `primary` to its target folder. The dependency folders the bootstrap built there, such as a
 * Python `.venv` or a `node_modules/.bin` link, can hold the absolute path of `primary`, so the
 * bootstrap that follows builds them again in the new folder. The caches outside the checkout and
 * the images stay, so the rebuild downloads little.
 */
export const removeIgnoredFiles = async (sandbox: Sandbox, ref: SandboxRef, path: string): Promise<void> => {
  await run(sandbox, ref, { file: "git", args: ["-C", path, "clean", "-ffdqX"] });
};

const refreshCheckout = async (
  sandbox: Sandbox,
  ref: SandboxRef,
  spec: RepositorySpec,
  path: string,
  credential?: RepositoryCredential,
): Promise<CheckedOutRepository> => {
  const credentialEnv = credentialEnvironment(spec.url, credential);
  // A snapshot of one commit holds the commit already.
  if (spec.singleCommit !== true) {
    await run(sandbox, ref, {
      file: "git",
      args: ["-C", path, "fetch", "--no-tags", "origin", spec.ref],
      ...(Object.keys(credentialEnv).length === 0 ? {} : { env: credentialEnv }),
    });
  }
  await run(sandbox, ref, { file: "git", args: ["-C", path, "checkout", "--force", "--detach", spec.singleCommit === true ? spec.ref : "FETCH_HEAD"] });
  // DI-21.485. A warm snapshot holds each submodule at the commit of its own base. The checkout above
  // does not move them, and `git add -A` in the patch capture would stage those stale commits over
  // the gitlinks of the new base or of the patch. Emptied, a submodule is unpopulated, as in a cold
  // clone, until `syncSubmodules` checks it out at the commit the index names.
  if (await hasConfiguredSubmodules(sandbox, ref, path)) {
    await run(sandbox, ref, { file: "git", args: ["-C", path, "submodule", "deinit", "--all", "--force"] });
  }
  await run(sandbox, ref, { file: "git", args: ["-C", path, "clean", "-ffd"] });
  const head = await run(sandbox, ref, { file: "git", args: ["-C", path, "rev-parse", "HEAD"] });
  const baseSha = head.stdout.trim();
  if (!SHA.test(baseSha)) {
    throw new Error(`the base SHA of ${withoutUrlCredentials(spec.url)} is not forty hexadecimal characters: "${baseSha}"`);
  }
  return { url: spec.url, path, baseSha, readOnly: false };
};

/**
 * DI-21.301. A merge overlay that conflicted. The worktree holds the diff from the base to the head
 * until `applyConflictedMerge` replaces it with this merge tree, conflict markers and all.
 */
export interface ConflictedMerge {
  checkout: CheckedOutRepository;
  headSha: string;
  /** The tree `git merge-tree` wrote, with the conflict markers in each conflicted file. */
  tree: string;
  /** The conflicted paths, relative to the checkout, as git names them. */
  files: string[];
}

/** Applies the diff from one tree-ish to another to the worktree, as uncommitted change. */
const applyTreeDiff = async (
  sandbox: Sandbox,
  ref: SandboxRef,
  path: string,
  from: string,
  to: string,
  fault: "merge" | null = null,
): Promise<void> => {
  const patchPath = `${ref.workspacePath}/pull-request.diff`;
  await run(sandbox, ref, {
    file: "sh",
    args: [
      "-c",
      'git -C "$0" -c core.quotePath=true -c diff.external= diff --binary --no-renames --no-ext-diff --no-textconv --no-color "$1" "$2" > "$3"',
      path,
      from,
      to,
      patchPath,
    ],
  }, fault ?? false);
  await run(sandbox, ref, { file: "git", args: ["-C", path, "apply", "--binary", "--index", "--whitespace=nowarn", patchPath] }, fault ?? true);
  await run(sandbox, ref, { file: "rm", args: ["-f", patchPath] }, fault ?? false);
};

/**
 * docs/specs/pr-review-merge-and-deploy.md, D2. A PR follow-up run works on the full change of its
 * pull request. The primary checkout stays at the verified base, which the configuration was read
 * from, and the diff from the base to the pull request head lands in the worktree as uncommitted
 * change. The captured patch is then the full change against the base, so every check and the
 * reviewer see all of it. This runs in a fresh sandbox, before the bootstrap and before any agent.
 *
 * DI-21.301. A merge that conflicts lands the diff from the base to the head instead, so the
 * bootstrap never reads a conflict marker, and answers the conflicted merge. The caller replaces
 * the worktree with it by `applyConflictedMerge` after the bootstrap. A clean merge, or no merge,
 * answers null.
 */
export const overlayPullRequestHead = async (
  sandbox: Sandbox,
  ref: SandboxRef,
  primary: CheckedOutRepository,
  headSha: string,
  credential?: RepositoryCredential,
  /**
   * docs/specs/pr-review-merge-and-deploy.md, slice 4, DI-21.119. True when the base is a new base:
   * the worktree takes the merge of the head into it, as `git merge-tree` writes it. False keeps
   * the diff from the base to the head (D2).
   */
  merge = false,
): Promise<ConflictedMerge | null> => {
  if (!SHA.test(headSha)) throw new Error(`the pull request head is not forty hexadecimal characters: "${headSha}"`);
  const credentialEnv = credentialEnvironment(primary.url, credential);
  // GitHub serves a commit that a branch reaches by its SHA. A head that no branch reaches any more
  // was force-pushed away, and a retry cannot bring it back.
  await run(
    sandbox,
    ref,
    {
      file: "git",
      args: ["-C", primary.path, "fetch", "--no-tags", "origin", headSha],
      ...(Object.keys(credentialEnv).length === 0 ? {} : { env: credentialEnv }),
    },
    merge ? "merge" : true,
  );
  if (!merge) {
    await applyTreeDiff(sandbox, ref, primary.path, primary.baseSha, headSha);
    return null;
  }
  // The first line is the exit code of `git merge-tree`, the second the merge tree, and each later
  // line one conflicted file. Exit code 1 is a conflict, whose tree holds the conflict markers, and
  // any other code is a fault. DI-21.310: `core.quotePath=false` keeps a non-ASCII name as it is,
  // and a line is never trimmed, so a name keeps its spaces.
  const merged = await run(
    sandbox,
    ref,
    {
      file: "sh",
      args: [
        "-c",
        'out=$(git -C "$0" -c core.quotePath=false merge-tree --write-tree --name-only --no-messages "$2" "$1"); code=$?; ' +
          '[ "$code" -le 1 ] || exit 2; printf \'%s\\n%s\\n\' "$code" "$out"',
        primary.path,
        primary.baseSha,
        headSha,
      ],
    },
    "merge",
  );
  const lines = merged.stdout.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const [code, tree, ...files] = lines;
  if (tree === undefined || !/^[0-9a-f]{40,64}$/.test(tree)) {
    throw new RunConfigurationError(`${MERGE_PREPARATION_MARK} git merge-tree of ${headSha} into ${primary.baseSha} wrote no tree: "${merged.stdout.trim()}"`);
  }
  if (code === "0") {
    await applyTreeDiff(sandbox, ref, primary.path, primary.baseSha, tree, "merge");
    return null;
  }
  await applyTreeDiff(sandbox, ref, primary.path, primary.baseSha, headSha, "merge");
  return { checkout: primary, headSha, tree, files: files.filter((file) => file !== "") };
};

/**
 * DI-21.301. Replaces the worktree of a conflicted merge overlay, which holds the diff from the base
 * to the head, with the diff from the base to the merge tree. Tracked files go back to the base, and
 * the files the head added go, before the merge diff applies. Ignored files, such as the
 * dependencies the bootstrap installed, stay.
 */
export const applyConflictedMerge = async (sandbox: Sandbox, ref: SandboxRef, conflict: ConflictedMerge): Promise<void> => {
  const { checkout } = conflict;
  await run(sandbox, ref, { file: "git", args: ["-C", checkout.path, "reset", "--quiet", "--hard", checkout.baseSha] }, "merge");
  await run(sandbox, ref, {
    file: "sh",
    args: [
      "-c",
      'cd "$0" && git -c core.quotePath=false diff --name-only --no-renames --diff-filter=A -z "$1" "$2" | xargs -0 -r rm -f --',
      checkout.path,
      checkout.baseSha,
      conflict.headSha,
    ],
  }, "merge");
  await applyTreeDiff(sandbox, ref, checkout.path, checkout.baseSha, conflict.tree, "merge");
};

/**
 * Removes the reference checkouts a warm snapshot holds. They are read-only, so the write bit
 * comes back first. `checkoutReferences` then clones each one at the ref of this Run.
 */
export const removeReferences = async (sandbox: Sandbox, ref: SandboxRef): Promise<void> => {
  const path = `${ref.workspacePath}/reference`;
  await run(sandbox, ref, { file: "sh", args: ["-c", `if [ -e "$1" ]; then chmod -R u+w "$1" && rm -rf "$1"; fi`, "sh", path] });
};

/**
 * SDD section 32. Checks out every reference repository and makes it read-only. SDD section 29
 * denies writing a reference repository and denies git remote write from an agent.
 */
export const checkoutReferences = async (
  sandbox: Sandbox,
  ref: SandboxRef,
  specs: RepositorySpec[],
  credential?: RepositoryCredential,
): Promise<CheckedOutRepository[]> => {
  // Every reference name must resolve to its own directory, one level below `reference/`. This
  // check runs before the first reference clone, so a collision fails with a clear message
  // instead of a confusing git error about a non-empty directory.
  const namesByUrl = new Map<string, string>();
  const urlsByName = new Map<string, string>();
  const seenUrls = new Set<string>();
  for (const spec of specs) {
    // The same URL twice resolves to the same directory, and the second clone then fails with a
    // git message about a directory that exists. A reference repository gives read-only context,
    // and one ref of it is enough, so the duplicate is refused here with a clear message. A
    // second directory for a second ref would invent a naming rule that no section of the SDD
    // defines.
    if (seenUrls.has(spec.url)) {
      throw new RunConfigurationError(
        `the reference repository "${withoutUrlCredentials(spec.url)}" appears more than once. ` +
          "Every reference repository must appear once, at one ref.",
      );
    }
    seenUrls.add(spec.url);
    const name = repositoryName(spec.url);
    const existingUrl = urlsByName.get(name);
    if (existingUrl !== undefined && existingUrl !== spec.url) {
      throw new RunConfigurationError(
        `the reference repository URLs "${withoutUrlCredentials(existingUrl)}" and ` +
          `"${withoutUrlCredentials(spec.url)}" both derive the directory name ` +
          `"${name}". Every reference repository must derive a unique directory name.`,
      );
    }
    urlsByName.set(name, spec.url);
    namesByUrl.set(spec.url, name);
  }

  const references: CheckedOutRepository[] = [];
  for (const spec of specs) {
    const name = namesByUrl.get(spec.url) ?? repositoryName(spec.url);
    const path = `${ref.workspacePath}/reference/${name}`;
    const baseSha = await cloneRepository(sandbox, ref, spec, path, credential);
    await syncSubmodules(sandbox, ref, { path, url: spec.url }, credential, spec.singleCommit === true);
    // SDD section 29 denies writing a reference repository. This is a file mode, not a prompt.
    await run(sandbox, ref, { file: "chmod", args: ["-R", "a-w", path] });
    references.push({ url: spec.url, path, baseSha, readOnly: true });
  }

  return references;
};

/**
 * SDD section 16 and section 32. Checks out the organization skills repository and makes it
 * read-only. It lives in its own directory, not under `reference/`, so it can never collide with
 * a reference repository name, and it never appears in the reference path list of the prompt.
 */
export const checkoutOrganizationSkills = async (
  sandbox: Sandbox,
  ref: SandboxRef,
  spec: RepositorySpec,
  credential?: RepositoryCredential,
): Promise<CheckedOutRepository> => {
  const path = `${ref.workspacePath}/organization-skills`;
  const baseSha = await cloneRepository(sandbox, ref, spec, path, credential);
  await syncSubmodules(sandbox, ref, { path, url: spec.url }, credential, spec.singleCommit === true);
  // SDD section 29 denies writing a repository the agent must only read. This is a file mode.
  await run(sandbox, ref, { file: "chmod", args: ["-R", "a-w", path] });
  return { url: spec.url, path, baseSha, readOnly: true };
};

/** The whole SDD section 32 checkout, for a caller that needs no step between the two halves. */
export const checkoutRepositories = async (
  sandbox: Sandbox,
  ref: SandboxRef,
  input: CheckoutInput,
  credential?: RepositoryCredential,
): Promise<CheckoutResult> => {
  const primary = await checkoutPrimary(sandbox, ref, input.primary, credential);
  await syncSubmodules(sandbox, ref, primary, credential, input.primary.singleCommit === true);
  const references = await checkoutReferences(sandbox, ref, input.references, credential);
  return { primary, references };
};

/**
 * Derives a directory name from the last path segment of a repository URL. The derived name must
 * not be empty, must not be the current directory or the parent directory, and must contain only
 * characters that are safe as one path segment. This denies a path that escapes the
 * `reference/` directory.
 */
const repositoryName = (url: string): string => {
  const last = url.split("/").at(-1) ?? url;
  const name = last.replace(/\.git$/, "");
  if (name === "." || name === "..") {
    throw new RunConfigurationError(
      `the repository URL "${withoutUrlCredentials(url)}" derives the directory name "${name}", ` +
        "which is not allowed",
    );
  }
  if (!/^[A-Za-z0-9._-]+$/.test(name)) {
    throw new RunConfigurationError(
      `the repository URL "${withoutUrlCredentials(url)}" does not end in a usable directory name`,
    );
  }
  return name;
};
