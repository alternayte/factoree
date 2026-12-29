/** The most files that one line names. */
const MAX_NAMED_FILES = 40;

/**
 * DI-21.726. What the implementer, the reviewer and Sayso read about the files that people added to the
 * pull request. Without it a review calls such a file unrequested, and the repair removes it. Null when
 * no person added one. It imports nothing, so a workflow can read it.
 */
export const personFilesLine = (targets: ReadonlyArray<{ repository: string; files: readonly string[] }>): string | null => {
  const paths = targets.flatMap((target) => target.files.map((file) => JSON.stringify(targets.length > 1 ? `${target.repository}: ${file}` : file)));
  if (paths.length === 0) return null;
  const more = paths.length > MAX_NAMED_FILES ? ` and ${String(paths.length - MAX_NAMED_FILES)} more` : "";
  return (
    `A person, not Factoree, added these files to the pull request: ${paths.slice(0, MAX_NAMED_FILES).join(", ")}${more}. ` +
    "They belong to the pull request, also when no requirement names them, so they are not out of scope. Keep them, unless a person asks on the pull request to remove one."
  );
};
