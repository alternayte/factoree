/**
 * docs/specs/pr-live-state.md, DI-21.403. Each commit that Factoree pushes ends with git trailers: one
 * `Factoree-Cause` per cause that the commit answers, then `Factoree-Run` with the run page URL. The
 * first publication of a pull request has `Factoree-Run` only. Git reads them, for example with
 * `git log --format='%(trailers:key=Factoree-Cause)'`, and so do a human and Sayso.
 *
 * The agent-run workflow imports this module, so it imports nothing at run time.
 */

export const CAUSE_TRAILER = "Factoree-Cause";
export const RUN_TRAILER = "Factoree-Run";

/** What one commit of a PR follow-up run or a bring-current run answers. */
export interface CommitCauseFacts {
  /** The review app findings the run kept and fixed. A legacy PR reviewer finding has no app slug. */
  findings: ReadonlyArray<{ key: string; author: string; appSlug?: string; label?: string }>;
  /** The human decisions that asked for a change. */
  decisions: ReadonlyArray<{ author: string }>;
  /** The names of the failed CI checks the run repaired. */
  ciChecks: readonly string[];
  /** A base update: `base-conflict` resolves a conflict, `bring-current` merges the base cleanly. */
  base: { kind: "base-conflict" | "bring-current"; branch: string } | null;
}

/** A trailer value is one line. Git ends a trailer at a newline, so any run of white space becomes one space. */
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** The app of a finding: its slug, or the bot login of a legacy PR reviewer finding without `[bot]`. */
const appOf = (finding: CommitCauseFacts["findings"][number]): string => (finding.appSlug ?? finding.author.replace(/\[bot\]$/i, "")).toLowerCase();

/**
 * The `Factoree-Cause` values of one commit, one per cause: `<review app slug> <finding ids>`, `ci
 * <check name>`, `human <login>`, `base-conflict <base>` or `bring-current <base>`. A finding id is
 * its label, such as `S-2`, or its key when it has none.
 */
export const commitCauses = (facts: CommitCauseFacts): string[] => {
  const byApp = new Map<string, string[]>();
  for (const finding of facts.findings) {
    const app = appOf(finding);
    const ids = byApp.get(app) ?? [];
    const id = oneLine(finding.label ?? finding.key);
    if (!ids.includes(id)) ids.push(id);
    byApp.set(app, ids);
  }
  const causes = [...byApp].map(([app, ids]) => `${app} ${ids.join(", ")}`);
  for (const check of facts.ciChecks) causes.push(`ci ${check}`);
  for (const author of new Set(facts.decisions.map((decision) => oneLine(decision.author)))) causes.push(`human ${author}`);
  if (facts.base !== null) causes.push(`${facts.base.kind} ${facts.base.branch}`);
  return [...new Set(causes.map(oneLine).filter((cause) => cause !== ""))];
};

/**
 * The message with its trailers as the last paragraph. The trailers follow a blank line, so git
 * parses them, and every line of the paragraph is a trailer. No cause and no run URL leave the
 * message as it is.
 */
export const withTrailers = (message: string, trailers: { causes: readonly string[]; runUrl: string | null }): string => {
  const lines = [
    ...trailers.causes.map((cause) => `${CAUSE_TRAILER}: ${oneLine(cause)}`),
    ...(trailers.runUrl === null || oneLine(trailers.runUrl) === "" ? [] : [`${RUN_TRAILER}: ${oneLine(trailers.runUrl)}`]),
  ];
  if (lines.length === 0) return message;
  return `${message.replace(/\s+$/, "")}\n\n${lines.join("\n")}\n`;
};

/** The `Factoree-Cause` values of a commit message: the trailer lines of its last paragraph. */
export const causesOfMessage = (message: string): string[] => {
  const paragraphs = message.replace(/\s+$/, "").split(/\n\s*\n/);
  const last = paragraphs[paragraphs.length - 1] ?? "";
  const prefix = `${CAUSE_TRAILER}:`;
  return last
    .split("\n")
    .filter((line) => line.startsWith(prefix))
    .map((line) => line.slice(prefix.length).trim());
};
