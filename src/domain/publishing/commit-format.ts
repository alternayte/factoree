import { posix } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { issueKeyOf } from "./pull-request-body.js";

/**
 * docs/specs/commit-format.md. The format of the pull request title and of each commit subject that
 * Factoree writes. The repository sets it in the `commits` key of `.factoree/config.yaml`. Factoree
 * builds every subject itself, so an agent never writes one.
 */

import { COMMIT_TYPES, type CommitType } from "./commit-types.js";

export { COMMIT_TYPES, type CommitType };

export const COMMIT_PLACEHOLDERS = ["type", "scope", "title", "key"] as const;

/** The subject of a repository without the key: the work item title, then the Linear key. */
export const DEFAULT_SUBJECT = "{title} ({key})";
/** The cap of a subject that sets no `maxLength`, as DI-21.218 fixed it for the title. */
export const DEFAULT_MAX_LENGTH = 120;

const PLACEHOLDER = /\{([^{}]*)\}/g;

/** The fault of a template, or null when it is valid. */
export const templateFaultOf = (template: string): string | null => {
  const names = [...template.matchAll(PLACEHOLDER)].map((match) => match[1] ?? "");
  const unknown = names.filter((name) => !(COMMIT_PLACEHOLDERS as readonly string[]).includes(name));
  if (unknown.length > 0) {
    return `names the unknown placeholder ${unknown.map((name) => `{${name}}`).join(", ")}. The placeholders are ${COMMIT_PLACEHOLDERS.map((name) => `{${name}}`).join(", ")}`;
  }
  if (!names.includes("title")) return "has no {title}";
  if (names.filter((name) => name === "title").length > 1) return "names {title} more than once";
  if (/[\r\n]/.test(template)) return "holds a line break";
  return null;
};

const SCOPE_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

/** The `commits` key of `.factoree/config.yaml`. */
export const commitsSchema = z
  .object({
    subject: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .superRefine((value, context) => {
        const fault = templateFaultOf(value);
        if (fault !== null) context.addIssue({ code: "custom", message: `the subject template ${fault}` });
      }),
    types: z.partialRecord(z.enum(COMMIT_TYPES), z.string().trim().min(1).max(40)).default({}),
    maxLength: z.number().int().min(40).max(200).default(DEFAULT_MAX_LENGTH),
    scopes: z
      .record(z.string().trim().min(1).max(200), z.string().trim().min(1).max(40).regex(SCOPE_NAME, "must be letters, digits, dot, underscore, slash or hyphen"))
      .default({}),
  })
  .strict();

export type CommitFormat = z.infer<typeof commitsSchema>;

/** True when the format asks for a change type, so the refiner proposes one. */
export const wantsCommitType = (format: CommitFormat | null): boolean => format !== null && format.subject.includes("{type}");

/**
 * The one scope of the changed files, or null. A file matches the first glob that holds it. The scope
 * is set only when every changed file matches and all of them give the same scope.
 */
export const scopeOf = (scopes: Readonly<Record<string, string>>, changedFiles: readonly string[]): string | null => {
  const globs = Object.entries(scopes);
  if (globs.length === 0 || changedFiles.length === 0) return null;
  let found: string | null = null;
  for (const file of changedFiles) {
    const path = file.replace(/^\.\//, "");
    const scope = globs.find(([glob]) => posix.matchesGlob(path, glob))?.[1];
    if (scope === undefined) return null;
    if (found !== null && found !== scope) return null;
    found = scope;
  }
  return found;
};

/** What one subject says. */
export interface SubjectFacts {
  /** The frozen type, or null when the run froze none. A template with `{type}` then falls back to the default subject. */
  type: CommitType | null;
  /** True when the reviewer cited a breaking change in this repository. */
  breaking: boolean;
  workItemTitle: string;
  workItemUrl: string | null;
  /** The changed files of this repository, which pick the scope. */
  changedFiles: readonly string[];
  /** Text after the subject that the cap keeps, such as " (contract revision 2)". */
  suffix?: string;
}

const TITLE_MARK = "\u0000";
const TYPE_MARK = "\u0001";

/**
 * Conventional commits put the breaking mark after the type and its scope: `feat(api)!: ...`. A
 * template with no type takes no mark, and the `BREAKING CHANGE:` paragraph still marks the commit.
 */
const markBreaking = (frame: string, breaking: boolean): string => {
  const at = frame.indexOf(TYPE_MARK);
  if (!breaking || at < 0) return frame;
  let end = at + TYPE_MARK.length;
  if (frame[end] === "(") {
    const close = frame.indexOf(")", end);
    if (close > 0) end = close + 1;
  }
  return `${frame.slice(0, end)}!${frame.slice(end)}`;
};

/** Drops an empty pair of brackets that a missing scope or key leaves, and the space it leaves. */
const collapse = (text: string): string =>
  text
    .replace(/\(\s*\)|\[\s*\]/g, "")
    .replace(/ {2,}/g, " ")
    .replace(/\s+([:,])/g, "$1")
    .trim();

/**
 * docs/specs/commit-format.md. The subject of a title or a commit. A repository without the key gets
 * the default subject. The cap cuts the work item title first, with an ellipsis.
 */
export const renderSubject = (format: CommitFormat | null, facts: SubjectFacts): string => {
  const template = format === null || (facts.type === null && format.subject.includes("{type}")) ? DEFAULT_SUBJECT : format.subject;
  const maxLength = format?.maxLength ?? DEFAULT_MAX_LENGTH;
  const typeText = facts.type === null ? "" : (format?.types[facts.type] ?? facts.type);
  const scope = format === null ? null : scopeOf(format.scopes, facts.changedFiles);
  const values: Record<string, string> = {
    type: template.includes("{type}") ? TYPE_MARK : "",
    scope: scope ?? "",
    key: issueKeyOf(facts.workItemUrl) ?? "",
    title: TITLE_MARK,
  };
  const frame = markBreaking(collapse(template.replace(PLACEHOLDER, (_, name: string) => values[name] ?? "")), facts.breaking).replace(TYPE_MARK, typeText);
  const suffix = facts.suffix ?? "";
  const room = Math.max(1, maxLength - (frame.length - TITLE_MARK.length) - suffix.length);
  const title = facts.workItemTitle.trim().replace(/\s+/g, " ");
  const cut = title.length <= room ? title : `${title.slice(0, Math.max(0, room - 1))}…`;
  return frame.replace(TITLE_MARK, cut) + suffix;
};

/**
 * The paragraph that marks a breaking change for release-please and semantic-release. It goes after
 * the body and before the trailers, so git still reads the trailers as the last paragraph.
 */
export const breakingParagraph = (reasons: readonly string[]): string | null => {
  const text = reasons.map((reason) => reason.trim().replace(/\s+/g, " ")).filter((reason) => reason !== "").join(" ");
  return reasons.length === 0 ? null : `BREAKING CHANGE: ${text === "" ? "the reviewer marked a breaking change" : text}`;
};

/** A cited breaking change of the reviewer, as the review gate kept it. */
export interface BreakingChange {
  path: string;
  startLine: number | null;
  endLine: number | null;
  reason: string;
}

/**
 * docs/specs/commit-format.md. The breaking changes of one repository. A change set names each file
 * as `<repository>/<file>`, and a run with one target names the file alone.
 */
export const breakingOf = (
  breaking: readonly BreakingChange[] | undefined,
  repositorySlug: string,
  changedFiles: readonly string[],
): BreakingChange[] => {
  const files = new Set(changedFiles.map((file) => file.replace(/^\.\//, "")));
  const prefix = `${repositorySlug}/`;
  return (breaking ?? []).filter((entry) => {
    const path = entry.path.replace(/^\.\//, "");
    return files.has(path) || (path.startsWith(prefix) && files.has(path.slice(prefix.length)));
  });
};

/**
 * docs/specs/commit-format.md. The subject of a commit that starts no release: a setup, a skill
 * proposal or a bring-current merge. A format that names a type gets `chore`. Any other format keeps
 * the plain title.
 */
export const choreSubjectOf = (format: CommitFormat | null, title: string): string =>
  format === null || !format.subject.includes("{type}")
    ? title
    : renderSubject(format, { type: "chore", breaking: false, workItemTitle: title, workItemUrl: null, changedFiles: [] });

/**
 * The `commits` key of a config text, or null when the text holds none or it does not parse. It reads
 * only this key, so a repository whose config Factoree does not run, such as a skills repository,
 * still sets its format.
 */
export const commitFormatOfText = (text: string): CommitFormat | null => {
  try {
    const document: unknown = parseYaml(text);
    if (document === null || typeof document !== "object" || !("commits" in document)) return null;
    const parsed = commitsSchema.nullable().safeParse((document).commits);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};
