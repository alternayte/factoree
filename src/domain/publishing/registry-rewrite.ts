import type { Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";
import { registryMappingLine, urlMappingsOf, type RegistryMapping } from "~/domain/products/registry-mappings.js";
import { TRUSTED_ENVIRONMENT, TRUSTED_GIT, TRUSTED_GIT_OPTIONS, trustedGit } from "./trusted-git.js";

/**
 * docs/specs/registry-mapping.md. The direction of one rewrite. `forward` replaces each source
 * prefix with its target prefix, so a restore in the sandbox reaches the target. `reverse` replaces
 * each target prefix with its source prefix, so a capture names only the private sources.
 */
export type RewriteDirection = "forward" | "reverse";

/** What one URL mapping did in one checkout: the count of files it rewrote. */
export interface MappingRewrite {
  mapping: RegistryMapping;
  files: number;
}

/**
 * A mapping whose target prefix the repository holds at the base. The reverse rewrite would change
 * that text at the patch capture, so the setup or the run fails and names the file and the prefix.
 */
export class RegistryMappingConflictError extends RunConfigurationError {}

/**
 * Rewrites every file of `$1` (a NUL-separated list on standard input) in place. A file that holds
 * a NUL byte is binary and stays as it is. The write keeps the inode, so the owner and the mode
 * stay. The prefixes come from the environment, so no quoting reaches the script, and `\Q` makes
 * the source a literal. It prints the count of files it changed.
 */
const PERL_REWRITE = [
  'my $n = 0; $/ = "\\0";',
  "while (defined(my $f = <STDIN>)) {",
  "  chomp $f; next if -l $f || ! -f $f;",
  '  open(my $h, "+<:raw", $f) or die "$f: $!\\n";',
  "  my $c = do { local $/; <$h> };",
  "  if ($c =~ /\\0/) { close $h; next; }",
  "  my $k = ($c =~ s/\\Q$ENV{FACTOREE_FROM}\\E/$ENV{FACTOREE_TO}/g);",
  "  if ($k) { seek($h, 0, 0) or die; print $h $c or die; truncate($h, tell($h)) or die; $n++; }",
  "  close $h or die;",
  "}",
  'print "$n\\n";',
].join("\n");

/**
 * `git grep -lF` lists the text files that hold the prefix: the tracked files and the untracked
 * files that no ignore rule matches. DI-21.382: a check sprite applies the captured patch with
 * `git apply`, which leaves a new file untracked, and a new lockfile there must restore too.
 */
const REWRITE_SCRIPT = [
  'list="$(mktemp)" || exit 2',
  `${TRUSTED_GIT} ${TRUSTED_GIT_OPTIONS.join(" ")} -C "$1" grep -l -z -I -F --untracked -e "$FACTOREE_FROM" > "$list"`,
  "status=$?",
  'if [ "$status" -gt 1 ]; then rm -f "$list"; exit "$status"; fi',
  'cd "$1" || exit 2',
  '/usr/bin/perl -e "$0" < "$list"',
  "status=$?",
  'rm -f "$list"',
  'exit "$status"',
].join("\n");

/**
 * docs/specs/registry-mapping.md. Rewrites one checkout with each URL mapping, in one direction, and
 * returns the count of files per mapping. A `go` mapping changes no file. The order of the mappings
 * does not matter, because no source is a prefix of another source or of a target (DI-21.381).
 */
export const rewriteRegistrySources = async (
  sandbox: Sandbox,
  ref: SandboxRef,
  path: string,
  mappings: readonly RegistryMapping[],
  direction: RewriteDirection,
): Promise<MappingRewrite[]> => {
  const rewrites: MappingRewrite[] = [];
  for (const mapping of urlMappingsOf(mappings)) {
    const [from, to] = direction === "forward" ? [mapping.source, mapping.target] : [mapping.target, mapping.source];
    const result = await sandbox.exec(ref, {
      file: "/bin/sh",
      args: ["-c", REWRITE_SCRIPT, PERL_REWRITE, path],
      env: { ...TRUSTED_ENVIRONMENT, FACTOREE_FROM: from, FACTOREE_TO: to },
      isolated: true,
      cwd: "/",
    });
    if (result.exitCode !== 0) {
      throw new Error(
        `the ${direction} rewrite of the registry mapping ${registryMappingLine(mapping)} failed in ${path} with exit code ${result.exitCode}: ${result.stderr.trim().slice(-1_000)}`,
      );
    }
    rewrites.push({ mapping, files: Number.parseInt(result.stdout.trim(), 10) || 0 });
  }
  return rewrites;
};

/**
 * docs/specs/registry-mapping.md. Refuses a URL mapping whose target prefix occurs in a tracked text
 * file of the checkout at the base. The message names the file and the prefix.
 */
export const assertTargetsAbsentAtBase = async (
  sandbox: Sandbox,
  ref: SandboxRef,
  path: string,
  baseSha: string,
  mappings: readonly RegistryMapping[],
): Promise<void> => {
  for (const mapping of urlMappingsOf(mappings)) {
    const result = await trustedGit(sandbox, ref, ["-C", path, "grep", "-l", "-I", "-F", "-e", mapping.target, baseSha, "--"]);
    if (result.exitCode === 1) continue;
    if (result.exitCode !== 0) {
      throw new Error(`git grep for the registry mapping target ${mapping.target} failed with exit code ${result.exitCode}: ${result.stderr.trim()}`);
    }
    const first = result.stdout.split("\n").find((line) => line.trim() !== "") ?? "";
    const file = first.startsWith(`${baseSha}:`) ? first.slice(baseSha.length + 1) : first;
    throw new RegistryMappingConflictError(
      `The registry mapping ${registryMappingLine(mapping)} cannot apply: ${file} holds the target prefix ${mapping.target} at the base ${baseSha.slice(0, 12)}. ` +
        "Factoree maps the target back to the source at the patch capture, so it would change that file. Choose a target prefix that the repository does not hold, or remove the mapping on the product page.",
    );
  }
};

/**
 * docs/specs/registry-mapping.md. The base check, then the forward rewrite of one checkout. Every
 * sandbox runs it after the checkout and any patch apply, and before the bootstrap.
 */
export const applyRegistryMappings = async (
  sandbox: Sandbox,
  ref: SandboxRef,
  path: string,
  baseSha: string,
  mappings: readonly RegistryMapping[],
): Promise<MappingRewrite[]> => {
  if (urlMappingsOf(mappings).length === 0) return [];
  await assertTargetsAbsentAtBase(sandbox, ref, path, baseSha, mappings);
  return await rewriteRegistrySources(sandbox, ref, path, mappings, "forward");
};

/**
 * docs/specs/registry-mapping.md. Runs `read` on the checkout with the private sources back in
 * every changed or new file, then applies the forward rewrite again, so a later restore still
 * reaches the target. A file whose only change is the rewrite then equals the base and leaves the
 * patch. The forward rewrite runs even when `read` fails.
 */
export const withPrivateSources = async <T>(
  sandbox: Sandbox,
  ref: SandboxRef,
  path: string,
  mappings: readonly RegistryMapping[] | undefined,
  read: () => Promise<T>,
): Promise<T> => {
  if (mappings === undefined || urlMappingsOf(mappings).length === 0) return await read();
  await rewriteRegistrySources(sandbox, ref, path, mappings, "reverse");
  try {
    return await read();
  } finally {
    await rewriteRegistrySources(sandbox, ref, path, mappings, "forward");
  }
};
