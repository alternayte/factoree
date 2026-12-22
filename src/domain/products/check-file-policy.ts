/**
 * docs/specs/check-file-policy.md. The product setting "Changes to checks": what a change to a
 * check-defining file or a weakened test does. `hold` opens the pull request ready and keeps
 * auto-merge off, `draft` opens a draft, and `allow` only lists the files. `.factoree/config.yaml`
 * cannot set it.
 */
export const CHECK_FILE_POLICIES = ["hold", "draft", "allow"] as const;
export type CheckFilePolicy = (typeof CHECK_FILE_POLICIES)[number];

export const CHECK_FILE_POLICY_DEFAULT: CheckFilePolicy = "hold";

/** An unknown stored value reads as the default, which never merges by itself. */
export const checkFilePolicyOf = (value: string): CheckFilePolicy =>
  (CHECK_FILE_POLICIES as readonly string[]).includes(value) ? (value as CheckFilePolicy) : CHECK_FILE_POLICY_DEFAULT;
