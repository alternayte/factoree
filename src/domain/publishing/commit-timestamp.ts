/**
 * The author date and the committer date of a Factoree commit, in the git ISO form such as
 * `2026-11-30T12:00:00Z`. A workflow takes the time once and passes it to the activity, so every
 * retry of that activity builds the identical commit object and the second push is a no-op.
 */
export const gitCommitTimestamp = (epochMs: number): string => new Date(epochMs).toISOString().replace(/\.\d{3}Z$/, "Z");

/**
 * The date of a commit whose activity input carries no date: an activity that a workflow history
 * scheduled before the date was an input. It keeps the commit of that retry identical.
 */
export const LEGACY_COMMIT_TIMESTAMP = "1970-01-01T00:00:00Z";

export const commitTimestampOf = (timestamp: string | undefined): string => timestamp ?? LEGACY_COMMIT_TIMESTAMP;
