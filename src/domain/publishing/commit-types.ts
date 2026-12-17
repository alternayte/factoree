/** docs/specs/commit-format.md. The conventional commit types. The refiner picks one, and the `types` map only renames them. */
export const COMMIT_TYPES = ["feat", "fix", "perf", "refactor", "docs", "test", "build", "ci", "chore", "style", "revert"] as const;
export type CommitType = (typeof COMMIT_TYPES)[number];
