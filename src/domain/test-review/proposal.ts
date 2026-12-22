import { z } from "zod";
import { isTestFile } from "~/domain/validation/original-tests.js";
import { PROPOSAL_KINDS, type NewTestProposal, type ReportCommand } from "./test-review.js";

/** docs/specs/test-review.md. What the agent of a test review returns, as data. A claim until Factoree runs it. */

export const MAX_PROPOSALS = 8;
/** The largest patch of one proposal. The Linear issue holds it as reference. */
export const MAX_PATCH_BYTES = 64 * 1024;

const COMMAND = z.string().trim().min(1).max(4_000);
/** A path inside the repository, or inside the output folder. */
const RELATIVE_PATH = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((path) => !path.startsWith("/") && !path.startsWith("-") && !/[\0\n\r\\]/.test(path) && !path.split("/").includes(".."), "must be a relative path with no `..`");

export const reportFileSchema = z.object({ run: COMMAND, report: RELATIVE_PATH });

export const reportCommandOf = (raw: unknown): ReportCommand | { problem: string } => {
  const parsed = reportFileSchema.safeParse(raw);
  return parsed.success ? { ...parsed.data, source: "agent" } : { problem: parsed.error.issues[0]?.message ?? "invalid" };
};

const proposalSchema = z.object({
  kind: z.enum(PROPOSAL_KINDS),
  title: z.string().trim().min(1).max(200),
  reason: z.string().trim().min(1).max(6_000),
  patchFile: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/, "must be a file name in the output folder"),
  candidateCommand: z.object({ run: COMMAND, coverageReport: RELATIVE_PATH.nullable().default(null) }).nullable().default(null),
  narrowCommand: COMMAND.nullable().default(null),
  sourceFiles: z.array(RELATIVE_PATH).max(100).default([]),
});

export const proposalsFileSchema = z.object({ proposals: z.array(z.unknown()) });

/** A proposal with the name of its patch file, or why Factoree refuses it. */
export const readProposal = (raw: unknown): { proposal: Omit<NewTestProposal, "patch" | "dropReason">; patchFile: string } | { title: string; problem: string } => {
  const parsed = proposalSchema.safeParse(raw);
  if (!parsed.success) {
    const title = raw !== null && typeof raw === "object" && typeof (raw as { title?: unknown }).title === "string" ? (raw as { title: string }).title.slice(0, 200) : "(no title)";
    const issue = parsed.error.issues[0];
    return { title, problem: `${issue?.path.join(".") ?? ""}: ${issue?.message ?? "invalid"}` };
  }
  const { kind, title, reason, patchFile, candidateCommand, narrowCommand, sourceFiles } = parsed.data;
  return {
    patchFile,
    proposal: {
      kind,
      title,
      reason,
      commands: kind === "removal" ? { candidates: candidateCommand, narrow: narrowCommand, sourceFiles: [...new Set(sourceFiles)].sort() } : null,
    },
  };
};

/** Why the changed files refuse a proposal, or null. Factoree reads them from git, never from the agent. */
export const changedFilesProblem = (kind: NewTestProposal["kind"], changedFiles: readonly string[]): string | null => {
  if (changedFiles.length === 0) return "The patch changes no file.";
  // The measured command comes from this folder at the base, so a change there is measured nowhere.
  const configuration = changedFiles.filter((path) => path.startsWith(".factoree/"));
  if (configuration.length > 0) return `The patch changes the Factoree configuration: ${configuration.join(", ")}.`;
  if (kind === "speed_up") return null;
  const others = changedFiles.filter((path) => !isTestFile(path, []));
  return others.length === 0 ? null : `A removal may change test files only, and the patch changes ${others.slice(0, 10).join(", ")}.`;
};
