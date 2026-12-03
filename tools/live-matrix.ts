/**
 * docs/specs/live-matrix.md, DI-21.394, DI-21.395. Reads docs/build/live-matrix.md, the one list of
 * the live lines of every spec and their state.
 *
 *   check      fails when the matrix is malformed, misses a spec, or holds a `passed` row whose spec
 *              blob is not the blob of the spec file now. `checks/live-matrix.sh` runs it.
 *   gen        writes the preview features: ui/src/generated/preview-features.json and the
 *              "Preview features" list of README.md. `npm run gen` runs it.
 *   gen-check  fails when either output differs from what `gen` writes. `checks/gen-check.sh` runs it.
 *
 * Plain Node with no import of `src`, so it runs with `node --experimental-strip-types` before a build.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MATRIX = "docs/build/live-matrix.md";
const SPECS = "docs/specs";
const PREVIEW_JSON = "ui/src/generated/preview-features.json";
const README = "README.md";
const README_START = "<!-- preview-features:start -->";
const README_END = "<!-- preview-features:end -->";

/** The scenarios of `just live`, in the order `just live` runs them. tests/live/scenarios.ts holds the code. */
export const SCENARIOS = [
  "drain-upgrade",
  "first-run",
  "setup-fresh",
  "pr-follow-up",
  "bring-current",
  "change-set",
  "l4-merge-deploy",
] as const;

export type RowState = "passed" | "not run" | "blocked external";
const STATES: readonly string[] = ["passed", "not run", "blocked external"];

export interface MatrixRow {
  line: number;
  text: string;
  state: RowState;
  mode: "auto" | "by hand";
  scenario: string;
  date: string;
  release: string;
  runOrPullRequest: string;
  specBlob: string;
  /** The line of the matrix file, for a message. */
  at: number;
}

export interface MatrixSection {
  slug: string;
  built: boolean;
  rows: MatrixRow[];
  at: number;
}

/** The git blob hash of a file, as `git hash-object` prints it. */
export const blobHash = (content: Buffer): string =>
  createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");

export const specBlob = (slug: string): string => blobHash(readFileSync(join(ROOT, SPECS, `${slug}.md`)));

/** The items of the "How I know it works" list of one spec, in order. */
export const howIKnowLines = (slug: string): string[] => {
  const lines = readFileSync(join(ROOT, SPECS, `${slug}.md`), "utf8").split("\n");
  const items: string[] = [];
  let inside = false;
  for (const line of lines) {
    if (line.startsWith("## How I know it works")) {
      inside = true;
      continue;
    }
    if (inside && line.startsWith("## ")) break;
    if (inside && line.startsWith("- ")) items.push(line.slice(2));
  }
  return items;
};

export const specSlugs = (): string[] =>
  readdirSync(join(ROOT, SPECS))
    .filter((name) => name.endsWith(".md"))
    .map((name) => name.slice(0, -3))
    .sort();

/** The cells of one table row. An escaped `\|` stays inside its cell. */
const cellsOf = (line: string): string[] =>
  line
    .replace(/\\\|/g, "\u0000")
    .split("|")
    .slice(1, -1)
    .map((cell) => cell.replace(/\u0000/g, "|").trim());

export interface ParsedMatrix {
  sections: MatrixSection[];
  problems: string[];
}

export const parseMatrix = (text: string): ParsedMatrix => {
  const sections: MatrixSection[] = [];
  const problems: string[] = [];
  const lines = text.split("\n");
  let current: MatrixSection | null = null;
  lines.forEach((line, index) => {
    const at = index + 1;
    const heading = /^## (\S+)$/.exec(line);
    if (heading !== null) {
      current = { slug: heading[1] ?? "", built: true, rows: [], at };
      sections.push(current);
      return;
    }
    if (current === null) return;
    if (line === "Not built.") {
      current.built = false;
      return;
    }
    if (!line.startsWith("|") || line.startsWith("| # |") || line.startsWith("|---")) return;
    const cells = cellsOf(line);
    if (cells.length !== 9) {
      problems.push(`${MATRIX}:${at}: a row has ${cells.length} cells, not 9.`);
      return;
    }
    const [number, rowText, state, mode, scenario, date, release, run, blob] = cells as [
      string, string, string, string, string, string, string, string, string,
    ];
    const lineNumber = Number.parseInt(number, 10);
    if (!/^\d+$/.test(number)) problems.push(`${MATRIX}:${at}: "${number}" is not a line number.`);
    if (!STATES.includes(state)) problems.push(`${MATRIX}:${at}: the state "${state}" is not passed, not run or blocked external.`);
    if (mode !== "auto" && mode !== "by hand") problems.push(`${MATRIX}:${at}: the mode "${mode}" is not auto or by hand.`);
    if (mode === "auto" && !(SCENARIOS as readonly string[]).includes(scenario)) {
      problems.push(`${MATRIX}:${at}: an auto row names the scenario "${scenario}", which \`just live\` does not run.`);
    }
    if (mode === "by hand" && scenario !== "") problems.push(`${MATRIX}:${at}: a by hand row names a scenario.`);
    current.rows.push({
      line: lineNumber,
      text: rowText,
      state: state as RowState,
      mode: mode === "auto" ? "auto" : "by hand",
      scenario,
      date,
      release,
      runOrPullRequest: run,
      specBlob: blob,
      at,
    });
  });
  return { sections, problems };
};

/** Every reason the matrix does not hold. An empty list means it holds. */
export const checkMatrix = (text: string): string[] => {
  const { sections, problems } = parseMatrix(text);
  const slugs = specSlugs();
  const seen = new Set<string>();
  for (const section of sections) {
    if (seen.has(section.slug)) problems.push(`${MATRIX}:${section.at}: the section ${section.slug} appears twice.`);
    seen.add(section.slug);
    if (!existsSync(join(ROOT, SPECS, `${section.slug}.md`))) {
      problems.push(`${MATRIX}:${section.at}: no file ${SPECS}/${section.slug}.md exists for this section.`);
      continue;
    }
    const lineCount = howIKnowLines(section.slug).length;
    const blob = specBlob(section.slug);
    const numbers = new Set<number>();
    for (const row of section.rows) {
      if (numbers.has(row.line)) problems.push(`${MATRIX}:${row.at}: line ${row.line} of ${section.slug} has two rows.`);
      numbers.add(row.line);
      if (row.line < 1 || row.line > lineCount) {
        problems.push(`${MATRIX}:${row.at}: ${SPECS}/${section.slug}.md has no "How I know it works" line ${row.line}.`);
      }
      if (row.state !== "passed") {
        if (row.date !== "" || row.release !== "" || row.runOrPullRequest !== "" || row.specBlob !== "") {
          problems.push(`${MATRIX}:${row.at}: a row that is not passed keeps the date, release, run and spec blob empty.`);
        }
        continue;
      }
      if (row.date === "" || row.release === "" || row.runOrPullRequest === "") {
        problems.push(`${MATRIX}:${row.at}: a passed row names its date, release, and run or pull request.`);
      }
      if (row.specBlob !== blob) {
        problems.push(
          `${MATRIX}:${row.at}: ${SPECS}/${section.slug}.md changed since the pass of line ${row.line} ` +
            `(blob ${row.specBlob || "none"}, now ${blob}). Set the row to \`not run\` and clear its pass columns.`,
        );
      }
    }
  }
  for (const slug of slugs) {
    if (!seen.has(slug)) problems.push(`${MATRIX}: ${SPECS}/${slug}.md has no section. Add "## ${slug}" with a row per live line.`);
  }
  return problems;
};

export interface PreviewFeature {
  slug: string;
  title: string;
}

/** The built features with a row that is not `passed`, in slug order. */
export const previewFeatures = (text: string): PreviewFeature[] =>
  parseMatrix(text)
    .sections.filter((section) => section.built && section.rows.some((row) => row.state !== "passed"))
    .map((section) => ({ slug: section.slug, title: specTitle(section.slug) }))
    .sort((a, b) => a.slug.localeCompare(b.slug));

const specTitle = (slug: string): string => {
  const first = readFileSync(join(ROOT, SPECS, `${slug}.md`), "utf8").split("\n")[0] ?? "";
  return first.replace(/^#\s+/, "").trim();
};

const previewJson = (features: PreviewFeature[]): string =>
  `${JSON.stringify(Object.fromEntries(features.map((feature) => [feature.slug, feature.title])), null, 2)}\n`;

const readmeWith = (readme: string, features: PreviewFeature[]): string => {
  const start = readme.indexOf(README_START);
  const end = readme.indexOf(README_END);
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`${README} has no ${README_START} … ${README_END} block.`);
  }
  const list = features.map((feature) => `- \`${feature.slug}\`: [${feature.title}](${SPECS}/${feature.slug}.md)`).join("\n");
  return `${readme.slice(0, start + README_START.length)}\n${list}\n${readme.slice(end)}`;
};

const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const readIfPresent = (path: string): string => (existsSync(join(ROOT, path)) ? read(path) : "");

const main = (command: string | undefined): number => {
  const matrix = read(MATRIX);
  if (command === "check") {
    const problems = checkMatrix(matrix);
    if (problems.length > 0) {
      for (const problem of problems) process.stderr.write(`checks/live-matrix.sh: ${problem}\n`);
      return 1;
    }
    process.stdout.write("checks/live-matrix.sh: every spec has a section, and every passed row matches its spec.\n");
    return 0;
  }
  const features = previewFeatures(matrix);
  const json = previewJson(features);
  const readme = readmeWith(read(README), features);
  if (command === "gen") {
    writeFileSync(join(ROOT, PREVIEW_JSON), json);
    writeFileSync(join(ROOT, README), readme);
    process.stdout.write(`${features.length} preview features written to ${PREVIEW_JSON} and ${README}.\n`);
    return 0;
  }
  if (command === "gen-check") {
    const stale = [
      ...(readIfPresent(PREVIEW_JSON) === json ? [] : [PREVIEW_JSON]),
      ...(read(README) === readme ? [] : [`the "Preview features" list of ${README}`]),
    ];
    if (stale.length > 0) {
      process.stderr.write(`${stale.join(" and ")} differ from ${MATRIX}. Run: npm run gen\n`);
      return 1;
    }
    process.stdout.write("The preview features are current.\n");
    return 0;
  }
  process.stderr.write("usage: tools/live-matrix.ts check | gen | gen-check\n");
  return 2;
};

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv[2]);
}
