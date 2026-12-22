import type { CheckFilePolicy } from "~/domain/products/check-file-policy.js";
import type { WeakenedTests } from "~/domain/validation/original-tests.js";

/**
 * docs/specs/check-file-policy.md. How a report names the check-defining files and the weakened test
 * files of a change, and what the policy of the product did with them. Pure, so the workflow and the
 * proof pack use it.
 */

/** What a report needs. An older history names no policy, and it opened a draft. */
export interface CheckFileFacts {
  policy: CheckFilePolicy | undefined;
  /** True for a commit on an open pull request, which Factoree never turns into a draft. */
  onOpenPullRequest: boolean;
  checkDefiningFiles: readonly string[];
  weakenedTests: readonly WeakenedTests[];
}

const effectOf = (facts: CheckFileFacts): string => {
  if (facts.policy === "allow") return "and the product allows that";
  if (facts.policy === "hold" || facts.onOpenPullRequest) return "so Factoree does not turn on auto-merge";
  return "so the pull request is a draft";
};

/** One item for the check-defining files, and one for each reason a test file is weakened. */
export const checkFileItems = (facts: CheckFileFacts): string[] => {
  const effect = effectOf(facts);
  return [
    ...(facts.checkDefiningFiles.length === 0
      ? []
      : [`${facts.checkDefiningFiles.join(", ")}: the change edits files that define a check, ${effect}. Read them first.`]),
    ...facts.weakenedTests.map((item) => `${item.files.join(", ")}: ${item.reason}, ${effect}. Read the test change first.`),
  ];
};

/** The output tail of each original tests run that marked the change, in a fence no output can close. */
export const originalTestOutputLines = (weakenedTests: readonly WeakenedTests[]): string[] =>
  weakenedTests.flatMap((item) => {
    if (item.output === null || item.output.trim() === "") return [];
    const longest = Math.max(2, ...[...item.output.matchAll(/`+/g)].map((match) => match[0].length));
    const fence = "`".repeat(longest + 1);
    return [`**Original test files:** ${item.reason}.`, "", fence, item.output.trim(), fence, ""];
  });

/** The section a bring-current report adds, or no line when the change touches no check. */
export const checkFileLines = (facts: CheckFileFacts): string[] => {
  const items = checkFileItems(facts);
  return items.length === 0 ? [] : ["", "### Needs your attention", "", ...items.map((item) => `- ${item}`), "", ...originalTestOutputLines(facts.weakenedTests)];
};
