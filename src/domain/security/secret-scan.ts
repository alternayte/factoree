import { CREDENTIAL_FORMATS } from "./credential-formats.js";

/**
 * docs/specs/secret-in-patch.md. Factoree refuses to publish a patch that adds a secret. The scan
 * reads the added lines of a patch and the new content of each binary file, on the worker. It looks
 * for every secret value Factoree holds for the run, and for every string in a known credential
 * format that the repository did not hold at the base SHA (or at the pull request head of a PR
 * follow-up run, whose work sprite starts from it). It refuses and never rewrites: DI-9.5
 * keeps the patch unredacted, because a rewritten patch does not apply and its hash does not match.
 */

/** One secret value Factoree holds for a run, with the name a finding gives it. */
export interface KnownSecret {
  name: string;
  value: string;
  /**
   * True for a value that is no leak when the repository already holds it, such as a test secret
   * whose value is committed (`DB_USER=postgres`). Absent or false for a credential that is never in
   * the repository legitimately: a minted GitHub token, a runner credential, a host credential.
   */
  heldIsExempt?: boolean;
}

/**
 * A known value shorter than this matches ordinary text. `registerProjectSecrets` warns below the
 * same length.
 */
export const MIN_KNOWN_SECRET_LENGTH = 8;

/** One secret in a patch. It names the place and the secret, never the value. */
export interface SecretHit {
  file: string;
  /** The line in the new file, or null for a binary file or a file name. */
  line: number | null;
  /** True when the secret is in the name of a new file, not in its content. */
  inPath?: boolean;
  kind: "known" | "format";
  /** The secret name for a known value, or the format name for a format hit. */
  name: string;
  /** A format hit only: the first 4 characters of the string. */
  start?: string;
}

/** The lines and the binary files a patch adds. */
export interface PatchAdditions {
  lines: Array<{ file: string; line: number; text: string }>;
  /** The binary files whose new content the patch carries. A deleted binary file is absent. */
  binaryFiles: string[];
  /** The path of each new file. The patch has no rename, so a moved file is a new file. */
  newFiles: string[];
}

/** The C-quoted path of a `diff --git` line, as `core.quotePath=true` writes it, without its quotes. */
const unquote = (quoted: string): string => {
  const bytes: number[] = [];
  const escapes: Record<string, number> = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, '"': 34, "\\": 92 };
  for (let index = 0; index < quoted.length; index += 1) {
    const char = quoted[index] ?? "";
    if (char !== "\\") {
      bytes.push(...Buffer.from(char, "utf8"));
      continue;
    }
    const octal = /^[0-7]{3}$/.exec(quoted.slice(index + 1, index + 4));
    if (octal !== null) {
      bytes.push(parseInt(octal[0], 8));
      index += 3;
    } else {
      const next = quoted[index + 1] ?? "";
      bytes.push(escapes[next] ?? next.charCodeAt(0));
      index += 1;
    }
  }
  return Buffer.from(bytes).toString("utf8");
};

/** The path of one `diff --git` line. The patch has no rename, so both paths are the same path. */
const pathOfDiffLine = (line: string): string => {
  const rest = line.slice("diff --git ".length);
  if (rest.startsWith('"')) {
    const length = (rest.length - 9) / 2;
    return Number.isInteger(length) && length > 0 ? unquote(rest.slice(3, 3 + length)) : rest;
  }
  const length = (rest.length - 5) / 2;
  return Number.isInteger(length) && length > 0 ? rest.slice(2, 2 + length) : rest;
};

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/**
 * Reads the added lines of a patch of `PATCH_DIFF_ARGS`, with the line number of each in the new
 * file. A removed line and a context line are not the run's defect, so the scan never reads them.
 */
export const additionsOfPatch = (patch: string): PatchAdditions => {
  const lines: PatchAdditions["lines"] = [];
  const binaryFiles: string[] = [];
  const newFiles: string[] = [];
  let file: string | null = null;
  let deleted = false;
  let inHunk = false;
  let newLine = 0;
  for (const raw of patch.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      file = pathOfDiffLine(raw);
      deleted = false;
      inHunk = false;
      continue;
    }
    if (file === null) continue;
    const hunk = HUNK.exec(raw);
    if (hunk !== null) {
      inHunk = true;
      newLine = Number.parseInt(hunk[1] ?? "0", 10);
      continue;
    }
    if (!inHunk) {
      if (raw.startsWith("deleted file mode")) deleted = true;
      if (raw.startsWith("new file mode")) newFiles.push(file);
      if ((raw === "GIT binary patch" || raw.startsWith("Binary files ")) && !deleted) binaryFiles.push(file);
      continue;
    }
    if (raw.startsWith("+")) {
      lines.push({ file, line: newLine, text: raw.slice(1) });
      newLine += 1;
    } else if (raw.startsWith(" ")) {
      newLine += 1;
    }
  }
  return { lines, binaryFiles: [...new Set(binaryFiles)], newFiles: [...new Set(newFiles)] };
};

/**
 * The base64 text of a value at one byte offset, without the characters that depend on the bytes
 * around it. An agent that encodes a `.env` line puts the value at any of the three offsets.
 */
const base64Fragment = (value: Buffer, offset: number): string => {
  const encoded = Buffer.concat([Buffer.alloc(offset), value]).toString("base64");
  const lead = offset === 0 ? 0 : offset === 1 ? 2 : 3;
  const end = Math.floor(((offset + value.length) * 8) / 6);
  return encoded.slice(lead, end);
};

/** The forms of one value the scan looks for: plain, URL-encoded, and base64 at each offset. */
export const formsOf = (value: string): string[] => {
  const bytes = Buffer.from(value, "utf8");
  const forms = new Set<string>([value, encodeURIComponent(value), base64Fragment(bytes, 0), base64Fragment(bytes, 1), base64Fragment(bytes, 2)]);
  return [...forms].filter((form) => form.length > 0);
};

interface Matcher {
  name: string;
  value: string;
  forms: string[];
  heldIsExempt: boolean;
}

const matchersOf = (known: readonly KnownSecret[]): Matcher[] => {
  const seen = new Set<string>();
  const matchers: Matcher[] = [];
  for (const secret of known) {
    if (secret.value.length < MIN_KNOWN_SECRET_LENGTH || seen.has(secret.value)) continue;
    seen.add(secret.value);
    matchers.push({ name: secret.name, value: secret.value, forms: formsOf(secret.value), heldIsExempt: secret.heldIsExempt === true });
  }
  return matchers;
};

/** The dependencies of one scan: where the binary content and the base come from. */
export interface SecretScanSources {
  /** The new bytes of one binary file of the patch. */
  readBinary: (file: string) => Promise<Buffer>;
  /**
   * The strings the repository holds at the base SHA, or at the pull request head of a PR follow-up
   * run. Only strings the patch already put in the place that answers reach it: a format string, or
   * the exact form of an exempt known value that the patch holds. No other known value leaves the worker.
   */
  baseHolds: (strings: string[]) => Promise<Set<string>>;
}

/** Scans one patch. The hits come back in patch order, one per secret per place. */
export const scanPatch = async (
  patch: Buffer,
  known: readonly KnownSecret[],
  sources: SecretScanSources,
): Promise<SecretHit[]> => {
  const matchers = matchersOf(known);
  const additions = additionsOfPatch(patch.toString("utf8"));
  const texts: Array<{ file: string; line: number | null; inPath: boolean; text: string }> = [
    ...additions.lines.map((entry) => ({ ...entry, inPath: false })),
    // A token in a file name reaches GitHub as the name.
    ...additions.newFiles.map((file) => ({ file, line: null, inPath: true, text: file })),
  ];
  for (const file of additions.binaryFiles) {
    // latin1 keeps one character per byte, so an ASCII secret in the bytes reads as itself.
    texts.push({ file, line: null, inPath: false, text: (await sources.readBinary(file)).toString("latin1") });
  }
  const hits: SecretHit[] = [];
  const keys = new Set<string>();
  const add = (hit: SecretHit, key: string): void => {
    if (keys.has(key)) return;
    keys.add(key);
    hits.push(hit);
  };
  const keyOf = (place: { file: string; line: number | null; inPath: boolean }, rest: string): string =>
    `${place.file}\0${String(place.line)}\0${String(place.inPath)}\0${rest}`;
  const placeOfText = (place: { file: string; line: number | null; inPath: boolean }) =>
    ({ file: place.file, line: place.line, ...(place.inPath ? { inPath: true } : {}) });
  /** A hit that stands unless the repository already holds `held`, the string the patch put there. */
  const candidates: Array<{ hit: SecretHit; key: string; held: string }> = [];
  for (const place of texts) {
    for (const matcher of matchers) {
      const form = matcher.forms.find((candidate) => place.text.includes(candidate));
      if (form === undefined) continue;
      const hit: SecretHit = { ...placeOfText(place), kind: "known", name: matcher.name };
      const key = keyOf(place, `known\0${matcher.name}`);
      if (matcher.heldIsExempt) candidates.push({ hit, key, held: form });
      else add(hit, key);
    }
    for (const format of CREDENTIAL_FORMATS) {
      for (const match of place.text.matchAll(new RegExp(format.pattern.source, "g"))) {
        const value = match[0];
        // A known value is a hit by its own name already.
        if (matchers.some((matcher) => value.includes(matcher.value) || matcher.value.includes(value))) continue;
        candidates.push({
          hit: { ...placeOfText(place), kind: "format", name: format.name, start: value.slice(0, 4) },
          key: keyOf(place, `format\0${value}`),
          held: value,
        });
      }
    }
  }
  if (candidates.length === 0) return hits;
  const held = await sources.baseHolds([...new Set(candidates.map((candidate) => candidate.held))]);
  for (const candidate of candidates) {
    if (!held.has(candidate.held)) add(candidate.hit, candidate.key);
  }
  return hits;
};

/**
 * The strings of `strings` that one `git grep -F -a -o -h` output holds. Each output line is a
 * match at the revision, so a string inside one is held there.
 */
export const heldIn = (strings: readonly string[], grepOutput: string): Set<string> => {
  const matches = grepOutput.split("\n").filter((line) => line !== "");
  return new Set(strings.filter((value) => matches.some((match) => match.includes(value))));
};

/** The patterns file of one batched `git grep -F -f`. A string with a line break cannot be a pattern. */
export const grepPatternsOf = (strings: readonly string[]): string[] => strings.filter((value) => !/[\r\n]/.test(value));

/** The text of a format-hit finding. The implementer cannot tell a fake key from a real one. */
export const FORMAT_HIT_ADVICE =
  "This string has the format of a real credential. Factoree does not push it. If the test needs a fake key, build it at runtime, " +
  "for example by joining its parts, and do not write it as one literal.";

const placeOf = (hit: SecretHit): string =>
  `${hit.file}${hit.inPath === true ? " (file name)" : hit.line === null ? " (binary file)" : `, line ${String(hit.line)}`}`;

/** One hit as a line a human reads: the place and the secret name, never the value. */
export const describeHit = (hit: SecretHit): string =>
  hit.kind === "known" ? `${placeOf(hit)}: the secret ${hit.name}` : `${placeOf(hit)}: credential format ${hit.name} (starts "${hit.start ?? ""}")`;

/** One hit as a repair finding of the implementer. */
export const findingOfHit = (hit: SecretHit): string =>
  hit.kind === "known"
    ? `${placeOf(hit)} holds the value of the secret ${hit.name}. Factoree does not push a secret it holds. ` +
      "Remove the value from the change, and read it from the environment at runtime if the code needs it."
    : `${placeOf(hit)} holds a string in credential format ${hit.name} (starts "${hit.start ?? ""}"). ${FORMAT_HIT_ADVICE}`;

export { SECRET_IN_PATCH_TYPE } from "./secret-in-patch-type.js";

/** A patch that holds a secret. The message names each place and secret, never a value. */
export class SecretInPatchError extends Error {
  constructor(readonly hits: SecretHit[]) {
    super(`Secrets in the patch: ${hits.map(describeHit).join("; ")}.`);
    this.name = "SecretInPatchError";
  }
}
