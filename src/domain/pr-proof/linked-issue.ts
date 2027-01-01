import { visibleIssueText } from "~/domain/context/hidden-text.js";

/** docs/specs/pr-proof.md. The issue that a pull request links, before Factoree reads it. */
export type IssueLink = { tracker: "workspace"; reference: string; whole: boolean } | { tracker: "github"; repository: string; number: number; whole: boolean };

const KEY = "[A-Za-z][A-Za-z0-9]{0,9}-[0-9]+";
/** The words that say the pull request does the whole issue, and the words that say it does a part of it. */
const WHOLE = "close[sd]?|fix(?:e[sd])?|resolve[sd]?";
const PART = "part\\s+of|refs?";
const SLUG = "[A-Za-z0-9._-]+/[A-Za-z0-9._-]+";

const LINK = new RegExp(
  `(?<![A-Za-z0-9_-])(${WHOLE}|${PART})\\s*:?\\s+(?:issue\\s+)?\\[?\\s*(?:` +
    `https?://[^\\s/)\\]]+/(${SLUG})/issues/([0-9]+)|` +
    `https?://linear\\.app/[^\\s/)\\]]+/issue/(${KEY})|` +
    `(${SLUG})?#([0-9]+)|` +
    `(${KEY}))(?![A-Za-z0-9_])`,
  "gi",
);

/** The description without what a reader does not read as a promise: hidden text, code and quotes. */
const promisesIn = (description: string): string => {
  const lines: string[] = [];
  let fenced = false;
  for (const line of visibleIssueText("", description).description.split(/\r?\n/)) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      fenced = !fenced;
      continue;
    }
    if (!fenced && !trimmed.startsWith(">")) lines.push(line.replace(/`[^`]*`/g, ""));
  }
  return lines.join("\n");
};

/** The first key of a known team in a text. `UTF-8` and `node-20` name no team. */
const keyIn = (text: string, teamKeys: ReadonlySet<string>): string | null => {
  for (const match of text.matchAll(new RegExp(`(?<![A-Za-z0-9])(${KEY})(?![A-Za-z0-9])`, "g"))) {
    const key = match[1]!.toUpperCase();
    if (teamKeys.has(key.slice(0, key.lastIndexOf("-")))) return key;
  }
  return null;
};

/**
 * docs/specs/pr-proof.md. The issue that a pull request links: a key in its title or in its branch
 * name, or an issue that its description names after a closing word, "part of" or "refs". A plain
 * mention promises nothing. The title goes before the branch name, and the branch name before the
 * description. The words of the description decide whether the pull request does the whole issue,
 * also for an issue that the title or the branch names.
 */
export const linkedIssue = (pullRequest: { title: string; branch: string; description: string; repository: string }, product: { teamKeys: readonly string[]; repositories: readonly string[] }): IssueLink | null => {
  const teams = new Set(product.teamKeys.map((key) => key.toUpperCase()));
  // An issue outside the product is no requirement, and it must not hide one of the product.
  const repositories = new Set(product.repositories.map((name) => name.toLowerCase()));
  const described: IssueLink[] = [];
  for (const match of promisesIn(pullRequest.description).matchAll(LINK)) {
    const [, word = "", urlRepository, urlNumber, urlKey, shortRepository, shortNumber, plainKey] = match;
    const whole = new RegExp(`^(?:${WHOLE})$`, "i").test(word);
    const key = urlKey ?? plainKey;
    if (key !== undefined) {
      if (keyIn(key, teams) !== null) described.push({ tracker: "workspace", reference: key.toUpperCase(), whole });
    } else {
      const repository = urlRepository ?? shortRepository ?? pullRequest.repository;
      if (repositories.has(repository.toLowerCase())) described.push({ tracker: "github", repository, number: Number(urlNumber ?? shortNumber), whole });
    }
  }
  const named = keyIn(pullRequest.title, teams) ?? keyIn(pullRequest.branch, teams);
  if (named !== null) return described.find((link) => link.tracker === "workspace" && link.reference === named) ?? { tracker: "workspace", reference: named, whole: true };
  return described.find((link) => link.whole) ?? described[0] ?? null;
};
