import type { PrProofConclusion, PrProofTrigger, ProofIssue } from "./pr-proof.js";
import type { CriterionResult, PrProofReport } from "./proof-result.js";

/** docs/specs/pr-proof.md. The one GitHub check of a PR proof. */
export const PR_PROOF_CHECK_NAME = "Factoree proof";

/** What the check and the comment show of one proof. */
export type PrProofView =
  | { kind: "running"; headSha: string; issue: ProofIssue; trigger: PrProofTrigger }
  | { kind: "stopped"; headSha: string; reason: string }
  | { kind: "not_proven"; headSha: string; issue: ProofIssue | null; reason: string }
  | {
      kind: "finished";
      headSha: string;
      mergeBaseSha: string;
      issue: ProofIssue;
      issueEdited: boolean;
      conclusion: PrProofConclusion;
      title: string;
      report: PrProofReport;
    };

export interface ProofCheckView {
  status: "in_progress" | "completed";
  conclusion: PrProofConclusion | null;
  title: string;
  summary: string;
}

const MAX_TEXT = 600;
const MAX_COMMENT = 60_000;

const flat = (text: string, limit = MAX_TEXT): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= limit ? line : `${line.slice(0, limit - 1)}…`;
};
/** Text that came from an issue, a page or an agent: no HTML, no Markdown link or block, no mention and no cross-link of another issue. */
const safe = (text: string, limit?: number): string =>
  flat(text, limit)
    .replace(/^(?=[#>*+\-=~|]|\d+[.)]|```)/, "\u200b")
    .replace(/</g, "&lt;")
    .replace(/@(?=[A-Za-z0-9])/g, "@\u200b")
    .replace(/\](?=[([:])/g, "]\u200b")
    .replace(/#(?=\d)/g, "#\u200b");
const cell = (text: string, limit?: number): string => safe(text, limit).replace(/\|/g, "\\|");
const short = (sha: string): string => `\`${sha.slice(0, 7)}\``;
const utc = (iso: string): string => `${iso.slice(0, 16).replace("T", " ")} UTC`;
const linked = (text: string): string => safe(text, 200).replace(/[[\]]/g, "");

const issueLine = (issue: ProofIssue): string =>
  `Requirements: [${linked(`${issue.reference} ${issue.title}`)}](${issue.url}), written by ${safe(issue.author ?? "an unknown author", 100)}, last edited ${utc(issue.editedAt)}.` +
  (issue.whole ? "" : " This pull request says that it does a part of the issue.");

const evidenceCell = (criterion: CriterionResult): string => criterion.evidence.map(({ label, url }) => `[${linked(label)}](${url})`).join(" ");

const detailsOf = (criterion: CriterionResult): string[] => [
  `**${criterion.label}: ${safe(criterion.statement)}**`,
  "",
  ...(criterion.reason === "" ? [] : [safe(criterion.reason), ""]),
  ...(criterion.steps.length === 0 || (criterion.label !== "Failed" && criterion.label !== "Not in this pull request")
    ? []
    : ["To repeat it:", "", ...criterion.steps.map((step, index) => `${String(index + 1)}. ${safe(step)}`), ""]),
];

const reportLines = (view: Extract<PrProofView, { kind: "finished" }>): string[] => {
  const { criteria, testFiles, notes } = view.report;
  const open = criteria.filter((criterion) => criterion.label !== "Proven" && criterion.label !== "Holds");
  return [
    "| Result | Requirement | Old code | New code | Evidence |",
    "|---|---|---|---|---|",
    ...criteria.map((criterion) => `| ${criterion.label} | ${cell(criterion.statement, 300)} | ${criterion.oldCode} | ${criterion.newCode} | ${evidenceCell(criterion)} |`),
    "",
    ...(open.length === 0 ? [] : ["### What needs a look", "", ...open.flatMap(detailsOf)]),
    ...(testFiles.files.length === 0
      ? []
      : [
          "### Existing test files that this pull request edits or deletes",
          "",
          ...testFiles.files.map((file) => `- \`${file.replace(/`/g, "'")}\``),
          "",
          ...(testFiles.weakened.length === 0
            ? ["Factoree ran their original versions against the new code, and they pass."]
            : ["Factoree ran their original versions against the new code:", "", ...testFiles.weakened.map((item) => `- ${item.files.map((file) => `\`${file.replace(/`/g, "'")}\``).join(", ")}: ${safe(item.reason)}.`)]),
          "",
        ]),
    ...(notes.length === 0 ? [] : ["### Notes", "", ...notes.map((note) => `- ${safe(note)}`), ""]),
  ];
};

const bodyOf = (view: PrProofView, mention: string): { title: string; lines: string[] } => {
  const again = `Comment \`${mention} check\` to run it again.`;
  switch (view.kind) {
    case "running":
      return { title: "Factoree proves the requirements", lines: [issueLine(view.issue), "", `Factoree checks ${short(view.headSha)} now. This comment changes when the result is there.`] };
    case "stopped":
      return { title: "Stopped", lines: [`The proof of ${short(view.headSha)} stopped. ${view.reason}`] };
    case "not_proven":
      return { title: view.reason === NO_REQUIREMENTS ? NO_REQUIREMENTS_TITLE : "No result", lines: [...(view.issue === null ? [] : [issueLine(view.issue), ""]), `Commit ${short(view.headSha)}. ${safe(view.reason, 2_000)}`, "", again] };
    case "finished":
      return {
        title: view.title,
        lines: [
          issueLine(view.issue),
          ...(view.issueEdited ? ["", "The issue changed after the last proof, so Factoree froze new requirements."] : []),
          "",
          `New code ${short(view.headSha)}. Old code ${short(view.mergeBaseSha)}, the merge base.`,
          "",
          ...reportLines(view),
          again,
        ],
      };
  }
};

export const NO_REQUIREMENTS_TITLE = "No requirements found";
/** What the check says when the pull request links no issue. */
export const NO_REQUIREMENTS =
  "The pull request links no issue that Factoree can read. Write `Fixes #12`, `Part of #12` or a key such as `FAC-12` in its description, or put the key in its title or its branch name.";

/** The one comment of a pull request, which each proof writes again. */
export const proofComment = (view: PrProofView, mention: string): string => {
  const { title, lines } = bodyOf(view, mention);
  const text = [`## ${PR_PROOF_CHECK_NAME}: ${title}`, "", ...lines].join("\n").trim();
  return text.length <= MAX_COMMENT ? text : `${text.slice(0, MAX_COMMENT)}\n\nThe rest does not fit in a comment.`;
};

/** The GitHub check of one head. Only `finished` can be green or red. */
export const proofCheck = (view: PrProofView, mention: string): ProofCheckView => {
  const { title, lines } = bodyOf(view, mention);
  return {
    status: view.kind === "running" ? "in_progress" : "completed",
    conclusion: view.kind === "running" ? null : view.kind === "finished" ? view.conclusion : "neutral",
    title,
    summary: lines.join("\n").trim(),
  };
};
