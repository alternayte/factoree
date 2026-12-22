import { createHash } from "node:crypto";
import { canMask, extensionOf, maskCode, MASKED } from "./code-mask.js";

/**
 * docs/specs/test-review.md, "Fault check". Small faults as text edits, so they work in every language
 * with no mutation tool. Pure: Factoree writes one fault at a time into the sandbox and takes it out.
 */

export const FAULT_KINDS = ["comparison", "condition", "statement", "constant"] as const;
export type FaultKind = (typeof FAULT_KINDS)[number];

export interface Fault {
  file: string;
  /** 1-based. */
  line: number;
  kind: FaultKind;
  /** The edit: `length` characters at `offset` of the file become `text`. */
  offset: number;
  length: number;
  text: string;
  /** The line before and after, trimmed, for the reader. */
  before: string;
  after: string;
}

export const faultKeyOf = (fault: Pick<Fault, "file" | "offset" | "kind">): string => `${fault.file}:${String(fault.offset)}:${fault.kind}`;

export const applyFault = (content: string, fault: Pick<Fault, "offset" | "length" | "text">): string =>
  content.slice(0, fault.offset) + fault.text + content.slice(fault.offset + fault.length);

const OPPOSITE: Record<string, string> = { "===": "!==", "!==": "===", "==": "!=", "!=": "==", "<": ">=", ">=": "<", ">": "<=", "<=": ">" };

/** `<` and `>` count only between spaces: elsewhere they can be a type argument, an arrow or a tag. */
const COMPARISON = /(?<![=!<>+\-*/%&|^~:?])(?:===|!==|==|!=)(?!=)|(?<=[\w)\]\u0000] )(?:<=|>=|<|>)(?= [\w("'\-\u0000!])/g;

const NUMBER = /(?<![\w.$#@])\d{1,15}(?:\.\d+)?(?![\w.])/g;
const BOOLEAN = /(?<![\w.$#@])(?:true|false|True|False)(?!\w)/g;
const OTHER_BOOLEAN: Record<string, string> = { true: "false", false: "true", True: "False", False: "True" };

/** A language whose statement ends with `;`. A line with none is part of an expression. */
const NEEDS_SEMICOLON = new Set(["java", "cs", "c", "h", "cc", "cpp", "hpp", "php", "rs", "dart"]);

/** A whole statement on one line: a call, or an assignment to something that exists. `name="x"` with no space is an attribute. */
const STATEMENT = /^(?:await\s+)?[A-Za-z_$@*](?:[\w$.[\]\u0000!?>-]|::)*(?:\s+(?:[-+*/%&|^]|<<|>>|\?\?|\|\||&&)?=(?![=>])|\s*(?:\+\+|--|\())/;
/** A word that starts a line that is no plain call or assignment. */
const NOT_A_STATEMENT =
  /^(?:return|throw|raise|if|else|elif|elsif|unless|for|foreach|while|until|switch|match|when|case|default|do|try|catch|finally|except|with|using|import|from|export|package|namespace|module|use|require|include|const|let|var|val|def|fun|func|fn|function|class|struct|enum|interface|type|trait|impl|public|private|protected|internal|static|final|abstract|override|async|yield|defer|go|goto|break|continue|assert|super|base|this|constructor|init|lock|end|new|delete|not|and|or)\b(?!\.)/;

const balanced = (text: string): boolean => {
  const open: string[] = [];
  const PAIR: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
  for (const char of text) {
    if (char === "(" || char === "[" || char === "{") open.push(char);
    else if (PAIR[char] !== undefined && open.pop() !== PAIR[char]) return false;
  }
  return open.length === 0;
};

/** The end of the condition that opens at `from`, or -1 when it does not close on the line. */
const closingParenthesis = (text: string, from: number): number => {
  let depth = 0;
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === "(") depth += 1;
    else if (text[at] === ")") {
      depth -= 1;
      if (depth === 0) return at;
    }
  }
  return -1;
};

/** The start and end of the condition of an `if` on the masked line, and how to negate it. */
const conditionOf = (extension: string, masked: string): { start: number; end: number; negate: (text: string) => string } | null => {
  const word = /^(\s*(?:\}\s*)?(?:else\s+)?)(if|elif|elsif)\b\s*/.exec(masked);
  if (word === null) return null;
  const start = word[0].length;
  let end: number;
  if (extension === "py") {
    const match = /:\s*$/.exec(masked);
    if (match === null) return null;
    end = match.index;
  } else if (extension === "rb") {
    if (/\bthen\b/.test(masked)) return null;
    end = masked.replace(/\s+$/, "").length;
  } else if (["go", "rs", "swift"].includes(extension)) {
    const match = /\s*\{\s*$/.exec(masked);
    if (match === null) return null;
    end = match.index;
  } else {
    if (masked[start] !== "(") return null;
    end = closingParenthesis(masked, start);
    if (end === -1) return null;
    // Inside the parentheses that the language needs.
    const inner = masked.slice(start + 1, end);
    return inner.trim() === "" || /;|\b(?:let|const|var|auto)\b/.test(inner) ? null : { start: start + 1, end, negate: (text) => `!(${text})` };
  }
  const inner = masked.slice(start, end);
  if (inner.trim() === "" || /;|:=|\b(?:let|var)\b/.test(inner) || !balanced(inner)) return null;
  return { start, end, negate: (text) => (extension === "py" ? `not (${text})` : `!(${text})`) };
};

const isOnlyComparison = (inner: string): boolean => (inner.match(COMPARISON) ?? []).length === 1 && !/&&|\|\||\band\b|\bor\b/.test(inner);

const orderOf = (fault: Fault): string => createHash("sha256").update(faultKeyOf(fault)).digest("hex");

/**
 * Every fault of one file in the given lines. The first fault of each line comes first, and the order
 * inside is a fixed shuffle, so a check of a few faults reads lines from the whole file, and a check
 * that starts again finds the same faults.
 */
export const faultsOf = (file: string, content: string, lines: ReadonlySet<number>): Fault[] => {
  // A file that is not UTF-8 text would not come back as it was.
  if (!canMask(file) || content.includes("\uFFFD") || content.includes(MASKED)) return [];
  const extension = extensionOf(file);
  const masked = maskCode(file, content);
  const faults: Fault[] = [];
  let offset = 0;
  let previous = "";
  const contentLines = content.split("\n");
  const maskedLines = masked.split("\n");
  for (const [index, raw] of contentLines.entries()) {
    const code = maskedLines[index]!.replace(/\r$/, "");
    const line = index + 1;
    const lineOffset = offset;
    offset += raw.length + 1;
    const visible = code.replaceAll(MASKED, "").trim();
    if (visible === "") continue;
    const before = previous;
    previous = visible;
    if (!lines.has(line)) continue;
    const text = raw.replace(/\r$/, "");
    const add = (kind: FaultKind, at: number, length: number, replacement: string): void => {
      faults.push({
        file,
        line,
        kind,
        offset: lineOffset + at,
        length,
        text: replacement,
        before: text.trim(),
        after: (text.slice(0, at) + replacement + text.slice(at + length)).trim(),
      });
    };

    for (const match of code.matchAll(COMPARISON)) add("comparison", match.index, match[0].length, OPPOSITE[match[0]]!);

    const condition = conditionOf(extension, code);
    // The negation of one comparison is the flipped comparison, and one fault must not count twice.
    if (condition !== null && !isOnlyComparison(code.slice(condition.start, condition.end))) {
      add("condition", condition.start, condition.end - condition.start, condition.negate(text.slice(condition.start, condition.end)));
    }

    const start = code.length - code.trimStart().length;
    const statement = code.trim();
    const next = maskedLines.slice(index + 1).map((entry) => entry.replaceAll(MASKED, "").trim()).find((entry) => entry !== "") ?? "";
    if (
      statement !== "" &&
      STATEMENT.test(statement) &&
      // A Python decorator, and a string that goes on in the next line.
      !(extension === "py" && statement.startsWith("@")) &&
      !(code.endsWith(MASKED) && (maskedLines[index + 1] ?? "").startsWith(MASKED)) &&
      !NOT_A_STATEMENT.test(statement) &&
      !statement.includes(":=") &&
      balanced(statement) &&
      !/[{,(&|+\\?:]$/.test(statement) &&
      (statement.endsWith(";") || !NEEDS_SEMICOLON.has(extension)) &&
      // The line is no part of the statement around it.
      (before === "" || /[;{}]$/.test(before) || (!NEEDS_SEMICOLON.has(extension) && !/[=,([&|+\-*/.\\?<>]$/.test(before))) &&
      (statement.endsWith(";") || !/^[.?&|+*/)\]]/.test(next))
    ) {
      add("statement", start, statement.length, extension === "py" ? "pass" : "");
    }

    for (const match of code.matchAll(NUMBER)) {
      const [whole, fraction] = match[0].split(".");
      add("constant", match.index, match[0].length, `${String(BigInt(whole!) + 1n)}${fraction === undefined ? "" : `.${fraction}`}`);
    }
    for (const match of code.matchAll(BOOLEAN)) add("constant", match.index, match[0].length, OTHER_BOOLEAN[match[0]]!);
  }
  const shuffled = faults.map((fault) => ({ fault, order: orderOf(fault) })).sort((a, b) => (a.order < b.order ? -1 : 1));
  const seen = new Set<number>();
  const first: Fault[] = [];
  const rest: Fault[] = [];
  for (const { fault } of shuffled) {
    (seen.has(fault.line) ? rest : first).push(fault);
    seen.add(fault.line);
  }
  return [...first, ...rest];
};

/**
 * The next fault to try. A file with no caught fault yet comes first, then the file with the fewest
 * tries, so 20 faults spread over the covered files. Null when no fault is left that can help.
 */
export const nextFaultOf = (
  pool: ReadonlyMap<string, readonly Fault[]>,
  tried: ReadonlySet<string>,
  caughtPerFile: ReadonlyMap<string, number>,
  needed: number,
): Fault | null => {
  const caught = [...caughtPerFile.values()].reduce((sum, count) => sum + count, 0);
  const candidates = [...pool.entries()]
    .map(([file, faults]) => ({ file, tried: faults.filter((fault) => tried.has(faultKeyOf(fault))).length, next: faults.find((fault) => !tried.has(faultKeyOf(fault))) }))
    .sort((a, b) => a.tried - b.tried || (a.file < b.file ? -1 : 1));
  const uncaught = candidates.filter((entry) => (caughtPerFile.get(entry.file) ?? 0) === 0);
  // A covered file that has no fault left and none caught can never reach one.
  if (uncaught.some((entry) => entry.next === undefined)) return null;
  if (uncaught.length > 0) return uncaught[0]!.next!;
  if (caught >= needed) return null;
  return candidates.find((entry) => entry.next !== undefined)?.next ?? null;
};
