import { z } from "zod";

/** SDD section 41 lists exactly these severities. No other value is allowed. */
export const REVIEW_SEVERITIES = ["blocker", "high", "medium", "low"] as const;

export type ReviewSeverity = (typeof REVIEW_SEVERITIES)[number];

/** SDD section 41. Only these severities can block a change. */
export const BLOCKING_SEVERITIES: ReadonlySet<ReviewSeverity> = new Set(["blocker", "high"]);

/**
 * The closed category list. SDD section 41 shows `correctness` and says style preferences do not
 * block, so the list must hold a `style` value the blocking rules can recognise. A closed list
 * also keeps a Reviewer from inventing a category that no rule covers.
 */
export const REVIEW_CATEGORIES = [
  "correctness",
  "security",
  "contract",
  "reliability",
  "performance",
  "maintainability",
  "style",
  "scope",
] as const;

export type ReviewCategory = (typeof REVIEW_CATEGORIES)[number];

/** SDD section 41. One reported finding. */
export interface ReviewFinding {
  id: string;
  severity: ReviewSeverity;
  category: ReviewCategory;
  /** The mandatory requirement or rule the finding names. */
  requirement: string;
  /** The specific evidence, for example `src/auth.ts:84`. */
  evidence: string;
  description: string;
}

/** SDD section 41. The whole Reviewer output. */
export interface ReviewReport {
  version: 1;
  /** The agent claim. It is recorded and it never decides. See DI-8.2. */
  verdict: "pass" | "fail";
  /**
   * docs/specs/proof-pack-and-visual-evidence.md. What the change does, in two or three plain
   * sentences. The Proof Pack shows it, labelled as the Reviewer's description. It decides nothing.
   */
  changeDescription: string;
  /**
   * docs/specs/pr-body-for-humans.md, DI-21.219. The reading guide of the pull request body: changed
   * files in review order, the core first and glue and tests last, each with one reason. It is a
   * guide and never evidence, so a report without it is still valid.
   */
  whereToLook: ReviewGuideEntry[];
  /**
   * docs/specs/commit-format.md. Each change to a public interface that breaks its callers, with the
   * changed file and lines. Factoree keeps only an entry whose path the change touched. It marks the
   * commit subject, and it never decides the review.
   */
  breaking: ReviewGuideEntry[];
  /**
   * docs/specs/check-file-policy.md. For each edited or deleted test file, the criterion the edit
   * serves. A human reads it, and it gates nothing, so no entry can reject the report.
   */
  testEdits: ReviewTestEdit[];
  findings: ReviewFinding[];
}

/** The reviewer's answer for one edited or deleted test file. */
export interface ReviewTestEdit {
  path: string;
  reason: string;
}

/** One entry of the reviewer's reading guide. */
export interface ReviewGuideEntry {
  path: string;
  startLine: number | null;
  endLine: number | null;
  reason: string;
}

/** The most entries the guide holds. */
export const MAX_GUIDE_ENTRIES = 8;

/** The most test edits a report keeps. The rest is cut after the parse. */
export const MAX_TEST_EDITS = 50;

export class ReviewReportInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReviewReportInvalidError";
  }
}

/** The Proof Pack shows the description in full, so it stays short. */
export const MAX_CHANGE_DESCRIPTION_CHARACTERS = 600;

const nonBlank = z.string().refine((value) => value.trim() !== "", "must not be blank");

const findingSchema = z
  .object({
    id: nonBlank,
    severity: z.enum(REVIEW_SEVERITIES),
    category: z.enum(REVIEW_CATEGORIES),
    requirement: z.string(),
    evidence: nonBlank,
    description: nonBlank,
  })
  .strict()
  // DI-21.737. A finding that cannot block needs no requirement, and its blank one must not cost the verdict.
  .refine((finding) => finding.requirement.trim() !== "" || !BLOCKING_SEVERITIES.has(finding.severity), { path: ["requirement"], message: "must not be blank" })
  .transform((finding) => (finding.requirement.trim() === "" ? { ...finding, requirement: "none named" } : finding));

const testEditSchema = z.object({ path: nonBlank, reason: nonBlank });

const reportSchema = z
  .object({
    version: z.literal(1),
    verdict: z.enum(["pass", "fail"]),
    // GitHub issue 142. No length limit here: a long description is cut after the parse, because
    // display text must never cost the verdict.
    changeDescription: z.string().refine((value) => value.trim() !== "", "must not be blank"),
    whereToLook: z
      .array(
        z
          .object({
            path: nonBlank,
            startLine: z.number().int().positive().nullable(),
            endLine: z.number().int().positive().nullable(),
            reason: nonBlank,
          })
          .strict(),
      )
      .max(MAX_GUIDE_ENTRIES)
      .default([]),
    breaking: z
      .array(
        z
          .object({
            path: nonBlank,
            startLine: z.number().int().positive().nullable(),
            endLine: z.number().int().positive().nullable(),
            reason: nonBlank,
          })
          .strict(),
      )
      .max(MAX_GUIDE_ENTRIES)
      .default([]),
    // docs/specs/check-file-policy.md. No limit and no rejection here: display text must never cost the verdict.
    testEdits: z.array(z.unknown()).catch([]).default([]),
    findings: z.array(findingSchema),
  })
  .strict();

const describeIssue = (issue: z.core.$ZodIssue): string => {
  const path = issue.path.length === 0 ? "the document" : issue.path.join(".");
  const keys = issue.code === "unrecognized_keys" ? ` (${issue.keys.join(", ")})` : "";
  return `${path}: ${issue.message}${keys}`;
};

const fail = (message: string): never => {
  throw new ReviewReportInvalidError(message);
};

/** The prompt text that describes the shape above. SDD section 41 fixes it. */
export const REVIEW_REPORT_SCHEMA_TEXT = [
  'The document is one JSON object: { "version": 1, "verdict": "pass" | "fail", "changeDescription": string, "whereToLook": [...], "breaking": [...], "testEdits": [...], "findings": [...] }.',
  `changeDescription says what the change does for a user and why, in two or three plain sentences and at most ${MAX_CHANGE_DESCRIPTION_CHARACTERS} characters. Name no hash and no file list. A human reviewer reads it first.`,
  `whereToLook is the reading guide for a human reviewer, at most ${String(MAX_GUIDE_ENTRIES)} entries, in the order the human should read them: the core change first, then the code that calls it, and glue code, configuration and tests last.`,
  'Each whereToLook entry holds exactly: path (one changed file), startLine and endLine (the lines that matter in the new file, or null for the whole file), and reason (one plain sentence: what to check there and why).',
  "Leave out a file whose change is mechanical, such as a rename or a generated file.",
  "breaking lists each change that breaks an existing caller of a public interface: a removed or renamed export, endpoint, command, flag or config key, a changed signature, a changed response shape, or a changed default that callers rely on. " +
    "Each entry holds exactly path (the changed file), startLine and endLine (the lines in the new file, or null), and reason (one plain sentence: what breaks for a caller). " +
    "Leave breaking empty when no caller outside the change must change. An addition, an internal change and a fix that keeps the interface are not breaking.",
  "testEdits answers for each edited or deleted test file that Factoree lists above, one entry per file. Each entry holds exactly path and reason (one plain sentence: the criterion the edit serves, or that it serves none). Leave it empty when Factoree lists no such file.",
  "Each finding holds exactly these fields: id, severity, category, requirement, evidence, description.",
  `severity is one of: ${REVIEW_SEVERITIES.join(", ")}.`,
  `category is one of: ${REVIEW_CATEGORIES.join(", ")}.`,
  "requirement names the mandatory requirement or rule the change breaks. Use the assertion " +
    "identifier of the Validation Contract when the finding breaks an assertion.",
  "evidence names one changed file, and a line where you can give one, for example src/auth.ts:84.",
  "description states one concrete defect in plain words.",
  "Write no other key. Write no comment.",
].join("\n");

/**
 * GitHub issue 142, DI-21.240. Cuts a description over the limit after its last sentence end within
 * the limit: ".", "!" or "?" followed by white space or the end of the text. With no sentence end, it
 * cuts hard at the limit.
 */
export const trimChangeDescription = (text: string): string => {
  if (text.length <= MAX_CHANGE_DESCRIPTION_CHARACTERS) return text;
  for (let index = MAX_CHANGE_DESCRIPTION_CHARACTERS - 1; index >= 0; index -= 1) {
    const character = text[index];
    if (character !== "." && character !== "!" && character !== "?") continue;
    const next = text[index + 1];
    if (next === undefined || /\s/.test(next)) {
      const kept = text.slice(0, index + 1);
      if (kept.trim() !== "") return kept;
    }
  }
  return text.slice(0, MAX_CHANGE_DESCRIPTION_CHARACTERS);
};

/** A parsed report, and the length of its description before the cut, or null when nothing was cut. */
export interface ParsedReviewReport extends ReviewReport {
  changeDescriptionTrimmedFrom: number | null;
}

/** Parses the report text one fresh Reviewer session wrote. It decides nothing. */
export const parseReviewReport = (text: string): ParsedReviewReport => {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch (error) {
    fail(
      `The review report is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const parsed = reportSchema.safeParse(document);
  if (!parsed.success) {
    const detail = parsed.error.issues.map(describeIssue).join("; ");
    return fail(`The review report does not match the report schema: ${detail}`);
  }

  const report = parsed.data;
  const seen = new Set<string>();
  for (const finding of report.findings) {
    if (seen.has(finding.id)) {
      fail(`The review report holds more than one finding with the identifier "${finding.id}".`);
    }
    seen.add(finding.id);
  }

  const description = trimChangeDescription(report.changeDescription);
  return {
    ...report,
    testEdits: report.testEdits.flatMap((entry) => {
      const edit = testEditSchema.safeParse(entry);
      return edit.success ? [edit.data] : [];
    }),
    changeDescription: description,
    changeDescriptionTrimmedFrom: description === report.changeDescription ? null : report.changeDescription.length,
  };
};

/**
 * DI-21.219. The guide entries whose path is a changed file, in the reviewer's order. An entry that
 * names any other file points a human at code the change did not touch, so Factoree drops it. A
 * line range with its end before its start keeps only its start.
 */
export const guideOfChangedFiles = (guide: readonly ReviewGuideEntry[], changedFiles: readonly string[]): ReviewGuideEntry[] => {
  const changed = new Set(changedFiles.map((file) => file.replace(/^\.\//, "")));
  const seen = new Set<string>();
  const kept: ReviewGuideEntry[] = [];
  for (const entry of guide) {
    const path = entry.path.trim().replace(/^\.\//, "");
    if (!changed.has(path)) continue;
    const key = `${path}:${String(entry.startLine)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const endLine = entry.startLine !== null && entry.endLine !== null && entry.endLine < entry.startLine ? null : entry.endLine;
    kept.push({ path, startLine: entry.startLine, endLine: entry.startLine === null ? null : endLine, reason: entry.reason });
  }
  return kept.slice(0, MAX_GUIDE_ENTRIES);
};

/** docs/specs/check-file-policy.md. One answer per test file that Factoree listed, in the order of the list. */
export const testEditsOf = (edits: readonly ReviewTestEdit[], testFiles: readonly string[]): ReviewTestEdit[] => {
  const answers = new Map(edits.map((edit) => [edit.path.trim().replace(/^\.\//, ""), edit.reason.trim()]));
  return testFiles
    .flatMap((path) => {
      const reason = answers.get(path);
      return reason === undefined ? [] : [{ path, reason }];
    })
    .slice(0, MAX_TEST_EDITS);
};
