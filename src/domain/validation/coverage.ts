/**
 * docs/specs/proof-without-a-page.md, Coverage. Reads a coverage report in one of four formats,
 * detected from the content, and gives the share of the patch's added lines that the tests ran.
 * Pure: no I/O and no XML library. The number gates nothing, so a report Factoree cannot read
 * gives "not supported" and never a guess.
 */

export type CoverageFormat = "lcov" | "cobertura" | "go" | "jacoco";

/** One file of a report. The path is as the report writes it, normalised: JaCoCo gives package/sourcefile, Go gives import path/file. */
export interface CoverageFile {
  path: string;
  executable: number[];
  covered: number[];
}

export interface CoverageReport {
  format: CoverageFormat;
  files: CoverageFile[];
}

export type CoverageSummary =
  | { kind: "measured"; covered: number; executable: number; missingFiles: string[] }
  | { kind: "unsupported" }
  | { kind: "did_not_run"; reason: string };

/** Strips a leading "./" and turns backslashes into slashes. Suffix matching handles absolute paths. */
const normalisePath = (path: string): string => {
  let result = path.trim().replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  while (result.startsWith("./")) result = result.slice(2);
  return result;
};

/** Collects the line sets per path, so a path that shows twice merges. */
class FileLines {
  private readonly files = new Map<string, { executable: Set<number>; covered: Set<number> }>();

  add(path: string, line: number, covered: boolean): void {
    if (!Number.isInteger(line) || line < 1) return;
    const key = normalisePath(path);
    if (key === "") return;
    const entry = this.files.get(key) ?? { executable: new Set<number>(), covered: new Set<number>() };
    entry.executable.add(line);
    if (covered) entry.covered.add(line);
    this.files.set(key, entry);
  }

  /** Registers a file that holds no line, so it still counts as present in the report. */
  touch(path: string): void {
    const key = normalisePath(path);
    if (key !== "" && !this.files.has(key)) this.files.set(key, { executable: new Set(), covered: new Set() });
  }

  toFiles(): CoverageFile[] {
    const ascending = (a: number, b: number): number => a - b;
    return [...this.files.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([path, entry]) => ({ path, executable: [...entry.executable].sort(ascending), covered: [...entry.covered].sort(ascending) }));
  }
}

// lcov: `SF:<path>` opens a record, `DA:<line>,<count>[,<checksum>]` names an executable line, `end_of_record` closes it.
const parseLcov = (content: string): CoverageReport => {
  const lines = new FileLines();
  let current: string | null = null;
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("SF:")) {
      current = line.slice(3);
      lines.touch(current);
    } else if (line === "end_of_record") {
      current = null;
    } else if (current !== null && line.startsWith("DA:")) {
      const [lineNumber, count] = line.slice(3).split(",");
      const hits = Number(count);
      lines.add(current, Number(lineNumber), Number.isFinite(hits) && hits > 0);
    }
  }
  return { format: "lcov", files: lines.toFiles() };
};

// Go coverprofile: `mode: set|count|atomic`, then `<path>:<startLine>.<col>,<endLine>.<col> <numStmts> <count>`.
// Each line of a block is executable, and covered when any block over it ran.
const GO_BLOCK = /^(.+):(\d+)\.(\d+),(\d+)\.(\d+)\s+(\d+)\s+(\d+)$/;
const parseGo = (content: string): CoverageReport => {
  const lines = new FileLines();
  for (const raw of content.split(/\r?\n/).slice(1)) {
    const match = GO_BLOCK.exec(raw.trim());
    if (match === null) continue;
    const path = match[1]!;
    const start = Number(match[2]);
    const end = Number(match[4]);
    const statements = Number(match[6]);
    const count = Number(match[7]);
    lines.touch(path);
    if (statements === 0 || end < start) continue;
    for (let line = start; line <= end; line += 1) lines.add(path, line, count > 0);
  }
  return { format: "go", files: lines.toFiles() };
};

interface XmlTag {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  attributes: Map<string, string>;
}

const decodeEntities = (text: string): string =>
  text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (whole, entity: string) => {
    if (entity === "amp") return "&";
    if (entity === "lt") return "<";
    if (entity === "gt") return ">";
    if (entity === "quot") return '"';
    if (entity === "apos") return "'";
    const code = entity.startsWith("#x") ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
    return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

const ATTRIBUTE = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const TAG = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;

/**
 * The element tags of an XML text, in order. Comments, CDATA, processing instructions and the
 * doctype go first, so no markup inside them reads as a tag. Text content is not needed.
 */
const xmlTags = function* (content: string): Generator<XmlTag> {
  const stripped = content
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "")
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!DOCTYPE[^>[]*(?:\[[\s\S]*?\])?\s*>/gi, "");
  for (const match of stripped.matchAll(TAG)) {
    const attributes = new Map<string, string>();
    for (const attribute of (match[3] ?? "").matchAll(ATTRIBUTE)) {
      attributes.set(attribute[1]!, decodeEntities(attribute[2] ?? attribute[3] ?? ""));
    }
    yield { name: match[2]!, closing: match[1] === "/", selfClosing: match[4] === "/", attributes };
  }
};

/** The root element of an XML text, or null when the text is not XML. */
const xmlRoot = (content: string): XmlTag | null => {
  if (!content.trimStart().startsWith("<")) return null;
  for (const tag of xmlTags(content)) return tag.closing ? null : tag;
  return null;
};

// Cobertura: `<class filename="...">` holds `<line number="N" hits="H"/>`. The lines under
// `<methods>` repeat the class lines, and the sets merge them. The filename may be relative to a
// `<source>`; it is kept as written, and the suffix match finds the repository path.
const parseCobertura = (content: string): CoverageReport => {
  const lines = new FileLines();
  let current: string | null = null;
  for (const tag of xmlTags(content)) {
    if (tag.name === "class") {
      if (tag.closing) {
        current = null;
        continue;
      }
      const filename = tag.attributes.get("filename");
      if (filename === undefined) continue;
      lines.touch(filename);
      current = tag.selfClosing ? null : filename;
    } else if (tag.name === "line" && !tag.closing && current !== null) {
      const hits = Number(tag.attributes.get("hits"));
      lines.add(current, Number(tag.attributes.get("number")), Number.isFinite(hits) && hits > 0);
    }
  }
  return { format: "cobertura", files: lines.toFiles() };
};

// JaCoCo: `<package name="a/b">` holds `<sourcefile name="X.java">`, which holds
// `<line nr mi ci mb cb/>`. A line is executable when it has instructions, covered when one ran.
const parseJacoco = (content: string): CoverageReport => {
  const lines = new FileLines();
  let packageName = "";
  let current: string | null = null;
  for (const tag of xmlTags(content)) {
    if (tag.name === "package") {
      packageName = tag.closing || tag.selfClosing ? "" : (tag.attributes.get("name") ?? "");
    } else if (tag.name === "sourcefile") {
      if (tag.closing) {
        current = null;
        continue;
      }
      const name = tag.attributes.get("name");
      if (name === undefined) continue;
      const path = packageName === "" ? name : `${packageName}/${name}`;
      lines.touch(path);
      current = tag.selfClosing ? null : path;
    } else if (tag.name === "line" && !tag.closing && current !== null) {
      const missed = Number(tag.attributes.get("mi") ?? "0");
      const covered = Number(tag.attributes.get("ci") ?? "0");
      if (!Number.isFinite(missed) || !Number.isFinite(covered) || missed + covered <= 0) continue;
      lines.add(current, Number(tag.attributes.get("nr")), covered > 0);
    }
  }
  return { format: "jacoco", files: lines.toFiles() };
};

/** Detects the format from the content and parses it; null when the format is not one of the four (e.g. Clover). */
export const parseCoverageReport = (content: string): CoverageReport | null => {
  const text = content.replace(/^﻿/, "");
  const firstLine = text.trimStart().split(/\r?\n/, 1)[0]?.trim() ?? "";
  if (/^mode:\s*(set|count|atomic)$/.test(firstLine)) return parseGo(text.trimStart());
  const root = xmlRoot(text);
  if (root !== null) {
    // A Clover report also has a `coverage` root, with `clover` and no `line-rate`.
    if (root.name === "coverage" && root.attributes.has("line-rate")) return parseCobertura(text);
    if (root.name === "report" && /<sourcefile[\s>/]/.test(text)) return parseJacoco(text);
    return null;
  }
  if (/^\s*SF:/m.test(text)) return parseLcov(text);
  return null;
};

/** Reads a C-style quoted git path: `"b/caf\303\251.ts"`. Octal escapes are UTF-8 bytes. */
const unquoteGitPath = (quoted: string): string => {
  const bytes: number[] = [];
  const inner = quoted.slice(1, -1);
  const SIMPLE: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 };
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index]!;
    if (char !== "\\") {
      bytes.push(...Buffer.from(char, "utf8"));
      continue;
    }
    const next = inner[index + 1] ?? "";
    const octal = /^[0-7]{3}/.exec(inner.slice(index + 1));
    if (octal !== null) {
      bytes.push(Number.parseInt(octal[0], 8));
      index += 3;
    } else {
      bytes.push(SIMPLE[next] ?? next.charCodeAt(0));
      index += 1;
    }
  }
  return Buffer.from(bytes).toString("utf8");
};

/** The repository path of a `+++ ` line, or null for /dev/null. Strips the `b/` prefix. */
const newPathOf = (header: string): string | null => {
  let path = header.slice(4).replace(/\t.*$/, "");
  if (path.startsWith('"') && path.endsWith('"') && path.length >= 2) path = unquoteGitPath(path);
  else path = path.trimEnd();
  if (path === "/dev/null") return null;
  return path.startsWith("b/") ? path.slice(2) : path;
};

const HUNK = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** The new-file line numbers each file of a unified git diff adds (`+` lines), by repository path (b/ side). Deleted files add none. Handles any context size, binary hunks (skip), quoted paths, /dev/null. */
export const addedLinesOfPatch = (patchText: string): Map<string, number[]> => {
  const added = new Map<string, number[]>();
  let file: string | null = null;
  let oldLeft = 0;
  let newLeft = 0;
  let newLine = 0;
  for (const line of patchText.split("\n").map((text) => text.replace(/\r$/, ""))) {
    if (oldLeft > 0 || newLeft > 0) {
      // Inside a hunk the counts of its header say where it ends, so a removed line that reads
      // like "--- x" is still a removed line.
      const marker = line[0] ?? " ";
      if (marker === "\\") continue;
      if (marker === "+") {
        if (file !== null) {
          const lines = added.get(file) ?? [];
          lines.push(newLine);
          added.set(file, lines);
        }
        newLine += 1;
        newLeft -= 1;
      } else if (marker === "-") {
        oldLeft -= 1;
      } else {
        newLine += 1;
        newLeft -= 1;
        oldLeft -= 1;
      }
      continue;
    }
    if (line.startsWith("diff --git ")) {
      file = null;
      continue;
    }
    if (line.startsWith("+++ ")) {
      file = newPathOf(line);
      continue;
    }
    const hunk = HUNK.exec(line);
    if (hunk !== null) {
      oldLeft = hunk[1] === undefined ? 1 : Number(hunk[1]);
      newLine = Number(hunk[2]);
      newLeft = hunk[3] === undefined ? 1 : Number(hunk[3]);
    }
  }
  return added;
};

/**
 * The source-code file extensions. A changed file with one of them and with added lines that no
 * report file maps to is named in the proof pack line. A short fixed list, not a language table:
 * it decides only which missing files are worth a name, never a number.
 */
const SOURCE_EXTENSIONS = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "go", "rs", "java", "kt", "kts", "scala", "cs", "fs", "vb",
  "rb", "php", "swift", "c", "h", "cc", "cpp", "hpp", "ex", "exs", "dart",
]);

const isSourceFile = (path: string): boolean => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 && SOURCE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
};

const segmentsOf = (path: string): string[] => normalisePath(path).split("/").filter((segment) => segment !== "" && segment !== ".");

/** The count of equal trailing segments of two paths. */
const commonSuffix = (a: readonly string[], b: readonly string[]): number => {
  let count = 0;
  while (count < a.length && count < b.length && a[a.length - 1 - count] === b[b.length - 1 - count]) count += 1;
  return count;
};

/**
 * Maps each changed file of `added` to the one report file whose path is a suffix of its path, or
 * whose path it is a suffix of, with the most equal trailing segments. A match on the file name
 * alone counts only when one whole path is that name: `src/a/index.ts` never takes the data of
 * `src/b/index.ts`. No match, or two report files with the same longest match, leaves the changed
 * file out (DI-21.344). covered = added lines the report marks run; executable = added lines the
 * report marks executable. missingFiles = changed source files with added lines that no report
 * file maps to, sorted.
 */
export const summarizeCoverage = (
  report: CoverageReport,
  added: ReadonlyMap<string, readonly number[]>,
): Extract<CoverageSummary, { kind: "measured" }> => {
  const reportFiles = report.files.map((file) => ({ file, segments: segmentsOf(file.path) }));
  const mapped = new Map<string, { executable: Set<number>; covered: Set<number> }>();
  const chosen: Array<{ path: string; reportPath: string; length: number; files: CoverageFile[] }> = [];
  for (const path of added.keys()) {
    const segments = segmentsOf(path);
    let best = 0;
    let matches: CoverageFile[] = [];
    for (const candidate of reportFiles) {
      const length = commonSuffix(segments, candidate.segments);
      // One whole path must be a suffix of the other.
      if (length === 0 || length < Math.min(segments.length, candidate.segments.length)) continue;
      if (length > best) {
        best = length;
        matches = [candidate.file];
      } else if (length === best) {
        matches.push(candidate.file);
      }
    }
    // The same report path twice is one file; two different paths are a tie.
    const distinct = new Set(matches.map((file) => normalisePath(file.path)));
    if (matches.length === 0 || distinct.size > 1) continue;
    chosen.push({ path, reportPath: [...distinct][0]!, length: best, files: matches });
  }
  // A report file that two changed files match equally is a tie too: it maps to neither.
  for (const choice of chosen) {
    const rivals = chosen.filter((other) => other.reportPath === choice.reportPath && other.length === choice.length);
    if (rivals.length > 1) continue;
    const entry = { executable: new Set<number>(), covered: new Set<number>() };
    for (const file of choice.files) {
      for (const line of file.executable) entry.executable.add(line);
      for (const line of file.covered) entry.covered.add(line);
    }
    mapped.set(choice.path, entry);
  }
  let covered = 0;
  let executable = 0;
  const missingFiles: string[] = [];
  for (const [path, lines] of added) {
    if (lines.length === 0) continue;
    const entry = mapped.get(path);
    if (entry === undefined) {
      if (isSourceFile(path)) missingFiles.push(path);
      continue;
    }
    for (const line of new Set(lines)) {
      if (!entry.executable.has(line)) continue;
      executable += 1;
      if (entry.covered.has(line)) covered += 1;
    }
  }
  missingFiles.sort();
  return { kind: "measured", covered, executable, missingFiles };
};

/** The proof pack line: "Coverage of added lines: 34 of 40 (85%)." plus " The report holds no data for: a.ts, b.ts." when missing; "Coverage of added lines: none of the added lines is executable." when executable is 0; "Coverage format not supported." ; "Coverage did not run: <reason>." */
export const coverageLine = (summary: CoverageSummary): string => {
  if (summary.kind === "unsupported") return "Coverage format not supported.";
  if (summary.kind === "did_not_run") return `Coverage did not run: ${summary.reason.trim().replace(/\.+$/, "")}.`;
  const missing = summary.missingFiles.length === 0 ? "" : ` The report holds no data for: ${summary.missingFiles.join(", ")}.`;
  if (summary.executable === 0) return `Coverage of added lines: none of the added lines is executable.${missing}`;
  // Rounded down, so 100% shows only when every executable added line ran.
  const share = Math.floor((summary.covered * 100) / summary.executable);
  return `Coverage of added lines: ${String(summary.covered)} of ${String(summary.executable)} (${String(share)}%).${missing}`;
};
