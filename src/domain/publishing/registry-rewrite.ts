import type { Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";
import { registryMappingLine, URL_END_CLASS, urlMappingsOf, type RegistryMapping } from "~/domain/products/registry-mappings.js";
import { TRUSTED_ENVIRONMENT, TRUSTED_GIT, TRUSTED_GIT_OPTIONS } from "./trusted-git.js";

/**
 * docs/specs/registry-mapping.md. The direction of one rewrite. `forward` replaces each source
 * prefix with its target prefix, so a restore in the sandbox reaches the target. `reverse` replaces
 * each target prefix with its source prefix, so a capture names only the private sources.
 */
export type RewriteDirection = "forward" | "reverse";

/**
 * What one URL mapping did in one checkout: the count of files that hold its new prefix after the
 * rewrite. After the forward rewrite of a checkout whose base holds no target, that is the count of
 * files the mapping rewrote, also when a capture before it already rewrote them (DI-21.388).
 */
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
 * the prefix a literal. DI-21.401: the pattern is the prefix without its closing `/`, followed by
 * `/`, by a character of URL_END_CLASS or by the end of the file, and the replacement is the other
 * prefix without its closing `/`. So a URL written without the closing `/` maps too, and the reverse
 * pass gives back the same bytes. With the argument `rewrite` it prints the count of files it
 * changed. With `count` it changes nothing and prints the count of text files that hold the new
 * prefix by the same pattern.
 */
const PERL_REWRITE = [
  "my $mode = shift @ARGV;",
  "my ($from, $to) = ($ENV{FACTOREE_FROM}, $ENV{FACTOREE_TO});",
  "$from =~ s{/\\z}{}; $to =~ s{/\\z}{};",
  "my $find = $mode eq 'count' ? $to : $from;",
  `my $pattern = qr/\\Q$find\\E(?=\\/|${URL_END_CLASS}|\\z)/;`,
  'my $n = 0; $/ = "\\0";',
  "while (defined(my $f = <STDIN>)) {",
  "  chomp $f; next if -l $f || ! -f $f;",
  `  open(my $h, $mode eq 'count' ? "<:raw" : "+<:raw", $f) or die "$f: $!\\n";`,
  "  my $c = do { local $/; <$h> };",
  "  $c = '' if !defined $c;",
  "  if ($c =~ /\\0/) { close $h; next; }",
  "  if ($mode eq 'count') { $n++ if $c =~ $pattern; close $h; next; }",
  "  my $k = ($c =~ s/$pattern/$to/g);",
  "  if ($k) { seek($h, 0, 0) or die; print $h $c or die; truncate($h, tell($h)) or die; $n++; }",
  "  close $h or die;",
  "}",
  'print "$n\\n";',
].join("\n");

const GIT = `${TRUSTED_GIT} ${TRUSTED_GIT_OPTIONS.join(" ")}`;

/**
 * `git grep -lF` lists the files that hold the prefix without its closing `/`: the tracked files and
 * the untracked files that no ignore rule matches. Perl then checks the full pattern. DI-21.382: a
 * check sprite applies the captured patch with `git apply`, which leaves a new file untracked, and a
 * new lockfile there must restore too. DI-21.388: no `-I`, because git reads a file that
 * `.gitattributes` marks `-diff`, as many repositories mark their lockfiles, as binary. The perl
 * script skips a file with a NUL byte instead. The script prints the count of text files that hold
 * the new prefix after the rewrite: a file that an earlier pass of the same direction rewrote counts
 * too.
 */
const REWRITE_SCRIPT = [
  'list="$(mktemp)" || exit 2',
  `${GIT} -C "$1" grep -l -z -F --untracked -e "\${FACTOREE_FROM%/}" > "$list"`,
  "status=$?",
  'if [ "$status" -gt 1 ]; then rm -f "$list"; exit "$status"; fi',
  'cd "$1" || exit 2',
  '/usr/bin/perl -e "$0" rewrite < "$list" > /dev/null',
  "status=$?",
  'if [ "$status" -ne 0 ]; then rm -f "$list"; exit "$status"; fi',
  `${GIT} -C "$1" grep -l -z -F --untracked -e "\${FACTOREE_TO%/}" > "$list"`,
  "status=$?",
  'if [ "$status" -gt 1 ]; then rm -f "$list"; exit "$status"; fi',
  '/usr/bin/perl -e "$0" count < "$list"',
  "status=$?",
  'rm -f "$list"',
  'exit "$status"',
].join("\n");

/**
 * DI-21.388, DI-21.401. Prints the first entry of a NUL-separated `git grep -l` list at a commit whose
 * blob holds no NUL byte and holds the target, also without its closing `/` before the end of a URL,
 * so a real binary file never fails the base check and a `-diff` lockfile does.
 */
const FIRST_TEXT_BLOB = [
  "my $target = $ENV{FACTOREE_TARGET}; $target =~ s{/\\z}{};",
  `my $pattern = qr/\\Q$target\\E(?=\\/|${URL_END_CLASS}|\\z)/;`,
  '$/ = "\\0";',
  "while (defined(my $entry = <STDIN>)) {",
  "  chomp $entry;",
  '  open(my $h, "-|", "/usr/bin/git", "-C", $ARGV[0], "cat-file", "blob", $entry) or die "$entry: $!\\n";',
  "  binmode $h;",
  "  my $content = do { local $/; <$h> };",
  "  close $h;",
  "  next if !defined($content) || $content =~ /\\0/ || $content !~ $pattern;",
  '  print "$entry\\n";',
  "  exit 0;",
  "}",
].join("\n");

const BASE_CHECK_SCRIPT = [
  'list="$(mktemp)" || exit 2',
  `${GIT} -C "$1" grep -l -z -F -e "\${FACTOREE_TARGET%/}" "$2" -- > "$list"`,
  "status=$?",
  'if [ "$status" -gt 1 ]; then rm -f "$list"; exit "$status"; fi',
  '/usr/bin/perl -e "$0" "$1" < "$list"',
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
    const result = await sandbox.exec(ref, {
      file: "/bin/sh",
      args: ["-c", BASE_CHECK_SCRIPT, FIRST_TEXT_BLOB, path, baseSha],
      env: { ...TRUSTED_ENVIRONMENT, FACTOREE_TARGET: mapping.target },
      isolated: true,
      cwd: "/",
    });
    if (result.exitCode !== 0) {
      throw new Error(`git grep for the registry mapping target ${mapping.target} failed with exit code ${result.exitCode}: ${result.stderr.trim()}`);
    }
    const first = result.stdout.split("\n").find((line) => line.trim() !== "") ?? "";
    if (first === "") continue;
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
  // DI-21.388. A failed reverse pass can leave some files reversed, so the forward pass runs after it
  // too. The first error is the one the caller gets.
  let failure: { error: unknown } | null = null;
  try {
    await rewriteRegistrySources(sandbox, ref, path, mappings, "reverse");
    return await read();
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    try {
      await rewriteRegistrySources(sandbox, ref, path, mappings, "forward");
    } catch (error) {
      if (failure === null) throw error;
    }
  }
};
