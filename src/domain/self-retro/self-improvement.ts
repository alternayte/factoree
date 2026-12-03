import type { CitedLine, Prediction } from "./self-finding.js";
import { predictionSentence } from "./self-finding.js";

/**
 * docs/specs/self-retro.md. A self finding becomes a Linear issue in the Factoree product's team
 * with the label `self-improvement`. The label caps the run at L2 in every product (DI-21.436), so
 * the self pull request is a draft, and a human merges it.
 */
export const SELF_IMPROVEMENT_LABEL = "self-improvement";
export { LOCKED_RISK_CAPS } from "~/domain/refinement/risk.js";

/** The prediction block of the issue. The publication reads it back into the pull request body. */
export const PREDICTION_START = "<!-- factoree-self-prediction -->";
export const PREDICTION_END = "<!-- /factoree-self-prediction -->";

/** True when the labels hold `self-improvement`, in any case. */
export const isSelfImprovement = (labels: readonly string[]): boolean => labels.some((label) => label.trim().toLowerCase() === SELF_IMPROVEMENT_LABEL);

/** The text of the issue that "Create issue" makes from a self finding, from its scrubbed prose. */
export const selfIssueText = (finding: {
  title: string;
  cause: string;
  change: string;
  kind: string;
  failureClass: string;
  fingerprint: string;
  prediction: Prediction;
  citedLines: readonly CitedLine[];
  protectedCore: boolean;
  factoreeVersion: string;
  factoreeCommit: string;
  /** The page links of the cited runs that belong to the Factoree product's tenant. */
  runLinks: readonly string[];
  selfRetroUrl: string;
}): { title: string; description: string } => {
  const lines = [
    `Proposed by a Factoree self retro: ${finding.selfRetroUrl}`,
    "",
    `Kind: ${finding.kind}. Failure class: \`${finding.failureClass}\`. Fingerprint: \`${finding.fingerprint}\`. Seen on Factoree ${finding.factoreeVersion} (${finding.factoreeCommit}).`,
    "",
    "## Cause",
    "",
    finding.cause,
    "",
    "## Change",
    "",
    finding.change,
    "",
    "## Prediction",
    "",
    PREDICTION_START,
    predictionSentence(finding.prediction),
    PREDICTION_END,
    "",
    "## Cited lines",
    "",
    ...finding.citedLines.map((line) => `- \`${line.path}:${line.line}\`: \`${line.text.trim().slice(0, 300)}\``),
  ];
  if (finding.runLinks.length > 0) lines.push("", "## Runs", "", ...finding.runLinks.map((link) => `- ${link}`));
  if (finding.protectedCore) {
    lines.push(
      "",
      "## Protected core",
      "",
      "A cited path is in the protected core (`src/domain/self-retro/protected-paths.ts`). Factoree refuses a self pull request that changes it, so a human makes this change. Factoree did not delegate this issue.",
    );
  }
  return { title: finding.title, description: lines.join("\n") };
};

/** The prediction sentence of an issue description, or null when it holds no prediction block. */
export const predictionOfDescription = (description: string): string | null => {
  const start = description.indexOf(PREDICTION_START);
  const end = description.indexOf(PREDICTION_END, start + PREDICTION_START.length);
  if (start < 0 || end < 0) return null;
  const text = description.slice(start + PREDICTION_START.length, end).trim();
  return text === "" ? null : text;
};

/** The directory of the agent prompts. A change there changes what Factoree tells its agents. */
export const PROMPT_DIRECTORY = "src/prompts/";

/** The diff of each changed prompt file of a unified patch, in patch order. */
export const promptDiffsOf = (patch: string): Array<{ path: string; diff: string }> => {
  const parts = patch.split(/^(?=diff --git )/m);
  const diffs: Array<{ path: string; diff: string }> = [];
  for (const part of parts) {
    const header = /^diff --git a\/(\S+) b\/(\S+)/.exec(part);
    if (header === null) continue;
    const path = header[2]!;
    if (path.startsWith(PROMPT_DIRECTORY)) diffs.push({ path, diff: part.trimEnd() });
  }
  return diffs;
};

/** GitHub refuses a body over 65,536 characters, so the section keeps room for the rest of the body. */
export const MAX_SELF_SECTION_CHARS = 40_000;

/**
 * docs/specs/self-retro.md. The section of a self pull request body, below the owned block: the
 * prediction word for word and the full diff of each changed prompt. A diff that does not fit says
 * so and names its file.
 */
export const SELF_SECTION_START = "<!-- factoree:self-improvement -->";
export const SELF_SECTION_END = "<!-- /factoree:self-improvement -->";

/**
 * DI-21.443. The body with the self improvement section replaced, or added below the rest. Each
 * verified push to a self pull request writes it again from the cumulative diff.
 */
export const withSelfSection = (existing: string | null, section: string): string => {
  const current = existing ?? "";
  const start = current.indexOf(SELF_SECTION_START);
  const end = start < 0 ? -1 : current.indexOf(SELF_SECTION_END, start);
  if (start < 0 || end < 0) return current.trim() === "" ? section : `${current.trimEnd()}\n\n${section}`;
  return `${current.slice(0, start)}${section}${current.slice(end + SELF_SECTION_END.length)}`;
};

export const selfPullRequestSection = (prediction: string | null, diffs: ReadonlyArray<{ path: string; diff: string }>): string => {
  const lines = [
    SELF_SECTION_START,
    "## Self improvement",
    "",
    "This pull request changes Factoree itself. It is a draft, and a human merges it.",
    "",
    "### Prediction",
    "",
    prediction ?? "The issue holds no prediction.",
  ];
  if (diffs.length > 0) {
    lines.push("", "### Prompt changes", "");
    let used = lines.join("\n").length;
    for (const entry of diffs) {
      const block = ["<details open>", `<summary><code>${entry.path}</code></summary>`, "", "```diff", entry.diff.replace(/```/g, "ʼʼʼ"), "```", "</details>", ""].join("\n");
      if (used + block.length > MAX_SELF_SECTION_CHARS) {
        lines.push(`- \`${entry.path}\`: the diff does not fit in the body. Read it under Files changed.`);
        continue;
      }
      lines.push(block);
      used += block.length;
    }
  }
  lines.push(SELF_SECTION_END);
  return lines.join("\n");
};

/** A prompt file declares its version as `*_PROMPT_VERSION`. Any other file under src/prompts/ is a helper. */
const PROMPT_VERSION_DECLARATION = /\b[A-Z][A-Z0-9_]*_PROMPT_VERSION\s*=/;

const changesVersion = (diff: string): boolean =>
  diff.split("\n").some((line) => /^[+-](?![+-])/.test(line) && PROMPT_VERSION_DECLARATION.test(line));

/** The prompt files under src/prompts/ that import a file, by its relative `./<name>.js` path. */
const importersOf = (path: string, files: ReadonlyMap<string, string>): string[] => {
  const name = path.slice(PROMPT_DIRECTORY.length).replace(/\.ts$/, "");
  const pattern = new RegExp(`from\\s+["']\\./${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.js["']`);
  return [...files.entries()].filter(([other, text]) => other !== path && pattern.test(text)).map(([other]) => other);
};

/**
 * docs/specs/self-retro.md, SDD section 56, DI-21.443. The prompts a self pull request changes with no
 * version bump. `files` holds every file under src/prompts/ at the reviewed tree. A changed prompt
 * file must change its own `*_PROMPT_VERSION` line. A changed helper, a file with no such
 * declaration, needs a bump in each prompt that imports it, through other helpers too. The reviewer
 * reads the result as a fact beside its own reading.
 */
export const unbumpedPromptFiles = (diff: string, files: ReadonlyMap<string, string>): string[] => {
  const changed = new Map(promptDiffsOf(diff).map((entry) => [entry.path, entry.diff]));
  const isPrompt = (path: string): boolean => PROMPT_VERSION_DECLARATION.test(files.get(path) ?? changed.get(path) ?? "");
  const bumped = (path: string): boolean => changesVersion(changed.get(path) ?? "");
  // One line per prompt: a prompt that changed itself is named once, before any helper it imports.
  const problems = new Map<string, string>();
  for (const path of changed.keys()) {
    if (isPrompt(path) && !bumped(path)) problems.set(path, path);
  }
  for (const path of changed.keys()) {
    if (isPrompt(path)) continue;
    // A helper: walk its importers until each path reaches a prompt.
    const seen = new Set<string>([path]);
    const queue = importersOf(path, files);
    while (queue.length > 0) {
      const next = queue.shift()!;
      if (seen.has(next)) continue;
      seen.add(next);
      if (isPrompt(next)) {
        if (!bumped(next) && !problems.has(next)) problems.set(next, `${next} (it imports the changed ${path})`);
      } else {
        queue.push(...importersOf(next, files));
      }
    }
  }
  return [...problems.values()];
};
