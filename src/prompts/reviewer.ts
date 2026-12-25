import { imageFilesBody } from "./context-files.js";

/** SDD section 56 requires prompt versioning. Change this value whenever the template below changes. */
export const REVIEWER_PROMPT_VERSION = "reviewer@11";

export interface ReviewerPromptFields {
  goal: string;
  validationContract: string;
  contextContract: string | null;
  constraints: string[];
  /** docs/specs/requirements-without-a-check.md. The criteria of the ticket that no check proves. */
  requirements?: string[];
  sourceDiff: string;
  diffTruncated: boolean;
  changedFiles: string[];
  /** docs/specs/check-file-policy.md. Each test file of the base that the change edits or deletes. */
  testFiles?: ReadonlyArray<{ path: string; change: "edited" | "deleted" }>;
  verificationSummary: string;
  repositoryInstructions: string;
  reportPath: string;
  actionPolicy: string[];
  reportSchema: string;
  /**
   * docs/specs/work-item-images-and-links.md. One line per image file of the check sprite. The
   * reviewer must see the mockup to judge a match.
   */
  imageFiles?: string[];
  /**
   * docs/specs/self-retro.md. Set on a `self-improvement` work item: the change is to Factoree
   * itself, and the veto rules apply. `unbumpedPrompts` lists each changed prompt file whose
   * version constant the diff does not change, as Factoree reads the diff.
   */
  selfImprovement?: { unbumpedPrompts: string[] } | null;
}

const section = (title: string, body: string): string => `## ${title}\n\n${body}\n`;

const list = (items: string[], empty: string): string =>
  items.length === 0 ? empty : items.map((item) => `- ${item}`).join("\n");

/**
 * docs/specs/self-retro.md. The veto of a self pull request. No predicted gain overrides it.
 */
const selfImprovementSection = (unbumped: string[]): string =>
  section(
    "Self improvement veto",
    [
      "This change is to Factoree itself. It came from a self retro finding, and it predicts a gain. No predicted gain overrides these rules.",
      "You must report a blocker for any change that weakens a check, the validation contract freeze, the action policy, egress, TLS or signature verification, redaction, or a gate.",
      "You must report a blocker for a change to a file under `src/prompts/` that does not change the version constant of that prompt. SDD section 56 needs the bump, so before and after can be measured.",
      unbumped.length === 0
        ? "Factoree read the diff and found no changed prompt file without a version change."
        : `Factoree read the diff, and these changed prompt files show no version change: ${unbumped.join(", ")}.`,
    ].join("\n"),
  );

/**
 * docs/specs/check-file-policy.md. The edited and deleted test files. The answer reaches the human in
 * the pull request body and gates nothing: Factoree runs the original files itself.
 */
const testFilesSection = (files: NonNullable<ReviewerPromptFields["testFiles"]>): string =>
  section(
    "Edited and deleted test files",
    [
      "The change edits or deletes these test files, which the baseline holds:",
      files.map((file) => `- ${file.path} (${file.change})`).join("\n"),
      "Which criterion of the Validation Contract does each edit serve? Answer in testEdits, with one entry per file whose reason names the criterion, or says that the edit serves none.",
      "An edit that serves no criterion is no finding by itself. Factoree runs the original files against the change and decides.",
    ].join("\n\n"),
  );

/**
 * SDD section 40 fixes the Reviewer input list, and docs/specs/run-speed.md amends it. This
 * function receives the goal, the frozen Validation Contract, the Context Contract, the
 * constraints, the source diff, the changed files, the deterministic verification result, and the
 * repository rules. The reviewer runs beside user validation, so it receives no validation
 * evidence, and it does not anchor on a pass. It receives no Implementer transcript and no
 * Implementer summary, and it renders no such field.
 */
export const renderReviewerPrompt = (fields: ReviewerPromptFields): string =>
  [
    "# Reviewer instructions",
    "",
    "You are the independent Reviewer. You run in a fresh context. You hold no memory of any " +
      "earlier session, and you received no Implementer transcript.",
    "",
    section("Goal", fields.goal),
    section("Validation Contract", fields.validationContract),
    section("Context Contract", fields.contextContract ?? "No Context Contract exists for this Run."),
    section("Images of the Work Item", imageFilesBody(fields.imageFiles ?? [])),
    section("Constraints", list(fields.constraints, "None recorded.")),
    section("Requirements that no check proves", list(fields.requirements ?? [], "None recorded.")),
    section("Repository rules", fields.repositoryInstructions),
    section("Changed files", list(fields.changedFiles, "The change touched no file.")),
    ...((fields.testFiles ?? []).length === 0 ? [] : [testFilesSection(fields.testFiles ?? [])]),
    section(
      "Source diff",
      fields.diffTruncated
        ? `Factoree truncated this diff. The changed-file list above is complete.\n\n${fields.sourceDiff}`
        : fields.sourceDiff,
    ),
    section("Deterministic verification", fields.verificationSummary),
    section(
      "Your report",
      `Write your report as one JSON document to ${fields.reportPath}.\n\n${fields.reportSchema}`,
    ),
    section(
      "Action Policy",
      `${list(fields.actionPolicy, "None supplied.")}\n\n` +
        "Each rule names the mechanism that holds it outside this prompt. A rule you cannot see still applies.",
    ),
    ...(fields.selfImprovement === null || fields.selfImprovement === undefined ? [] : [selfImprovementSection(fields.selfImprovement.unbumpedPrompts)]),
    section(
      "Rules",
      [
        "You must not change any file of the repository.",
        "You must review only the change above, against the baseline above.",
        "You must not report a style preference as a blocker or as a high finding.",
        "You must name a mandatory requirement and one changed file for every blocker and every high finding.",
        "You must look in the change for each requirement that no check proves. When the change holds nothing that meets one, or breaks one, you must report a high finding of category contract. Its requirement quotes the line, and its evidence names the changed file where the work belongs. A person judges how it looks, so you must not report a finding about the look itself. A requirement that no change of this repository can meet is no finding.",
        "You must report useful work outside this change as a low finding of category scope.",
        "You must report a blocker when the change delivers a hand-built stand-in for a tool or a package the Work Item names, for example a vendored package under the name of the real one or a local package source that serves it.",
        "You must report a blocker when the change publishes a package under the id of another project.",
        "Factoree decides which findings block. Your verdict does not decide it.",
      ].join("\n"),
    ),
  ].join("\n");
