import { z } from "zod";
import { VERDICTS } from "./qa-sweep.js";

/** docs/specs/qa-sweep.md. What each agent role of a sweep writes. Factoree checks every part of it. */

export const MAX_AREAS = 40;
export const MAX_FINDINGS = 10;
export const MAX_REFUTER_CITATIONS = 10;
const MAX_STEPS = 60;

/** A path inside the repository, with no parent segment. */
const repositoryPath = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .transform((path) => path.replace(/^\.?\/+/, "").replace(/\/+$/, ""))
  .refine((path) => path !== "" && !path.split("/").includes(".."), "name a path inside the repository");

const areaSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    purpose: z.string().trim().min(1).max(600),
    routes: z.array(z.string().trim().startsWith("/").max(200)).max(30),
    sourcePaths: z.array(repositoryPath).min(1).max(40),
  })
  .strict();
export type MappedArea = z.infer<typeof areaSchema>;

const mapSchema = z.object({ areas: z.array(areaSchema).min(1).max(MAX_AREAS) }).strict();

const findingFields = {
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(4_000),
};
const entrySchema = z.looseObject({
  kind: z.enum(["http", "browser"]),
  steps: z.array(z.unknown()).max(MAX_STEPS).optional(),
});
const quote = z.string().trim().min(10).max(1_000);
const sourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("goal"), quote }).strict(),
  z.object({ kind: z.literal("doc"), path: repositoryPath, quote }).strict(),
  z.object({ kind: z.literal("issue"), identifier: z.string().trim().regex(/^[A-Za-z][A-Za-z0-9]*-\d+$/).max(40), quote }).strict(),
]);
export type ClaimedSource = z.infer<typeof sourceSchema>;

const findingSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("fault"), ...findingFields, entry: entrySchema }).strict(),
  z.object({ kind: z.literal("expectation"), ...findingFields, source: sourceSchema, entry: entrySchema }).strict(),
  z
    .object({
      kind: z.literal("look"),
      ...findingFields,
      route: z.string().trim().startsWith("/").max(300),
      element: z.string().trim().min(1).max(200),
      /** A PNG file beside the finding. */
      screenshot: z.string().regex(/^[\w-]+\.png$/),
    })
    .strict(),
]);
export type ExplorerFinding = z.infer<typeof findingSchema>;

const verdictSchema = z
  .object({
    verdict: z.enum(VERDICTS),
    reason: z.string().trim().min(1).max(4_000),
    citations: z.array(z.object({ file: repositoryPath, line: z.number().int().positive() }).strict()).max(MAX_REFUTER_CITATIONS),
  })
  .strict();
export type RefuterResult = z.infer<typeof verdictSchema>;

const parse = <T>(schema: z.ZodType<T>, text: string, what: string): { value: T } | { problem: string } => {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return { problem: `${what} is not JSON.` };
  }
  const parsed = schema.safeParse(document);
  if (parsed.success) return { value: parsed.data };
  const issue = parsed.error.issues[0]!;
  return { problem: `${what} does not match its schema: ${issue.path.join(".") || "the document"}: ${issue.message}` };
};

export const parseAreas = (text: string): { value: MappedArea[] } | { problem: string } => {
  const parsed = parse(mapSchema, text, "The list of the mapper");
  if ("problem" in parsed) return parsed;
  const names = new Set<string>();
  // Two areas of one name are one area, and the higher rank wins.
  return { value: parsed.value.areas.filter((area) => !names.has(area.name.toLowerCase()) && names.add(area.name.toLowerCase())) };
};
export const parseFinding = (text: string): { value: ExplorerFinding } | { problem: string } => parse(findingSchema, text, "A finding");
export const parseVerdict = (text: string): { value: RefuterResult } | { problem: string } => parse(verdictSchema, text, "The answer of the refuter");

/** True when `path` is one of the files, or a folder that holds one of them. */
const existsIn = (path: string, files: readonly string[]): boolean => files.some((file) => file === path || file.startsWith(`${path}/`));

/** docs/specs/qa-sweep.md. An agent claim is never evidence: an area keeps only the source paths that exist, and one with none goes. */
export const withExistingPaths = (areas: readonly MappedArea[], files: readonly string[]): MappedArea[] =>
  areas.flatMap((area) => {
    const sourcePaths = area.sourcePaths.filter((path) => existsIn(path, files));
    return sourcePaths.length === 0 ? [] : [{ ...area, sourcePaths }];
  });

/** True when one of the changed files belongs to an area. */
export const isAreaChanged = (sourcePaths: readonly string[], changedFiles: readonly string[]): boolean => sourcePaths.some((path) => existsIn(path, changedFiles));

const flat = (text: string): string => text.toLowerCase().replace(/[\s*_`>#-]+/g, " ").trim();
/** True when a text holds the quote, whatever its line breaks and its Markdown marks are. */
export const holdsQuote = (text: string, wanted: string): boolean => flat(wanted) !== "" && flat(text).includes(flat(wanted));

/**
 * DI-21.711. The paths of the repository that a cited doc can mean, the literal one first. The explorer
 * reads the docs in a copy, so it can name a file by its place in that copy.
 */
export const docPathsOf = (cited: string, docsDirectory: string): string[] => {
  const path = cited.replace(/^\/+/, "");
  const folder = docsDirectory.replace(/^\/+|\/+$/g, "");
  const inCopy = [folder, folder.split("/").at(-1)!].filter((start) => path.startsWith(`${start}/`)).map((start) => path.slice(start.length + 1));
  return [...new Set([path, ...inCopy])];
};
