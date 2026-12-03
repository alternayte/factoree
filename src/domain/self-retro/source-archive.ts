import { gunzipSync } from "node:zlib";

/**
 * docs/specs/self-retro.md, DI-21.433. The source archive of the running build: a gzipped ustar
 * file that deploy/docker/Dockerfile writes from the build context, so it matches the image commit.
 * The worker reads it to check each cited `path:line`, and the session gets the same bytes.
 */
export interface SourceArchive {
  /** The text of one line, 1-based, or null when the file or the line does not exist. */
  lineAt(path: string, line: number): string | null;
  paths(): string[];
}

const BLOCK = 512;

const text = (bytes: Buffer, start: number, length: number): string => {
  const slice = bytes.subarray(start, start + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end < 0 ? slice.length : end).toString("utf8");
};

const octal = (bytes: Buffer, start: number, length: number): number => {
  const value = text(bytes, start, length).trim();
  return value === "" ? 0 : Number.parseInt(value, 8);
};

/** The pax `path` record of an extended header, if it holds one. */
const paxPath = (body: Buffer): string | null => {
  const records = body.toString("utf8");
  for (const match of records.matchAll(/\d+ path=([^\n]*)\n/g)) return match[1] ?? null;
  return null;
};

/** Reads every regular file of a gzipped tar. GNU long names and pax paths are read. */
export const readSourceArchive = (gzipped: Buffer): SourceArchive => {
  const bytes = gunzipSync(gzipped);
  const files = new Map<string, string[]>();
  let offset = 0;
  let longName: string | null = null;
  while (offset + BLOCK <= bytes.length) {
    const header = bytes.subarray(offset, offset + BLOCK);
    if (header.every((byte) => byte === 0)) break;
    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] ?? 48);
    const prefix = text(header, 345, 155);
    const name = text(header, 0, 100);
    const body = bytes.subarray(offset + BLOCK, offset + BLOCK + size);
    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    if (type === "L") {
      longName = body.toString("utf8").replace(/\0+$/, "");
      continue;
    }
    if (type === "x") {
      longName = paxPath(body) ?? longName;
      continue;
    }
    const path = (longName ?? (prefix === "" ? name : `${prefix}/${name}`)).replace(/^\.\//, "");
    longName = null;
    if (type !== "0" && type !== "\0") continue;
    files.set(path, body.toString("utf8").split("\n"));
  }
  return {
    lineAt(path, line) {
      const lines = files.get(path.replace(/^\.\//, ""));
      if (lines === undefined || !Number.isInteger(line) || line < 1 || line > lines.length) return null;
      // A file that ends with a newline has no line after it.
      if (line === lines.length && lines[line - 1] === "") return null;
      return lines[line - 1] ?? null;
    },
    paths: () => [...files.keys()].sort(),
  };
};

/** The commits of the build, newest first, from the list the release workflow writes. */
export const parseBuildCommits = (content: string): string[] =>
  content
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^[0-9a-f]{7,40}$/.test(line));
