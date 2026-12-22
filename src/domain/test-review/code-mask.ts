/**
 * docs/specs/test-review.md. A simple lexer that hides comments and strings, so a fault never lands in
 * one. It knows comment and quote marks only, never the grammar of a language. Pure.
 */

/** The character that takes the place of each character of a string. A character of a comment becomes a space. */
export const MASKED = "\u0000";

interface Syntax {
  /** Starts a comment that ends with the line. */
  line: readonly string[];
  block: ReadonlyArray<readonly [string, string]>;
  /** `'` opens a string. False where it can be a lifetime or a type variable: only `'x'` and `'\n'` are then literals. */
  singleQuotes: boolean;
  tripleQuotes: boolean;
  /** A backtick opens a string that can span lines. */
  backticks: boolean;
  regexLiterals: boolean;
}

const C_LIKE: Syntax = { line: ["//"], block: [["/*", "*/"]], singleQuotes: true, tripleQuotes: false, backticks: false, regexLiterals: false };
const SCRIPT: Syntax = { ...C_LIKE, backticks: true, regexLiterals: true };
const JVM: Syntax = { ...C_LIKE, tripleQuotes: true };

const SYNTAX: Record<string, Syntax> = {
  ts: SCRIPT, tsx: SCRIPT, js: SCRIPT, jsx: SCRIPT, mjs: SCRIPT, cjs: SCRIPT, mts: SCRIPT, cts: SCRIPT,
  go: { ...C_LIKE, backticks: true },
  java: JVM, kt: JVM, kts: JVM, scala: JVM, swift: JVM, dart: JVM, cs: JVM, groovy: JVM,
  c: C_LIKE, h: C_LIKE, cc: C_LIKE, cpp: C_LIKE, hpp: C_LIKE,
  rs: { ...C_LIKE, singleQuotes: false },
  fs: { ...C_LIKE, block: [["(*", "*)"]], singleQuotes: false, tripleQuotes: true },
  php: { ...C_LIKE, line: ["//", "#"] },
  py: { line: ["#"], block: [], singleQuotes: true, tripleQuotes: true, backticks: false, regexLiterals: false },
  rb: { line: ["#"], block: [["=begin", "=end"]], singleQuotes: true, tripleQuotes: false, backticks: true, regexLiterals: true },
};

export const extensionOf = (path: string): string => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
};

/** True for a file whose comments and strings the lexer can tell. A fault goes into no other file. */
export const canMask = (path: string): boolean => SYNTAX[extensionOf(path)] !== undefined;

/** What can stand before a `/` that opens a regular expression. After a value, `/` divides. */
const REGEX_BEFORE = /(^|[(,=:[!&|?{};+\-*%<>~^]|\breturn|\btypeof|\bcase|\bin|\bof)\s*$/;

/**
 * The content with each character of a string replaced by `MASKED` and each character of a comment by a
 * space. Line breaks stay, so offsets and line numbers match the content. Quotes and comment marks are
 * hidden too.
 */
export const maskCode = (path: string, content: string): string => {
  const extension = extensionOf(path);
  const syntax = SYNTAX[extension];
  if (syntax === undefined) return content.replace(/[^\r\n]/g, MASKED);
  const out = content.split("");
  const hide = (from: number, to: number, by = MASKED): void => {
    for (let at = from; at < to; at += 1) if (out[at] !== "\n" && out[at] !== "\r") out[at] = by;
  };
  const endOfLine = (from: number): number => {
    const end = content.indexOf("\n", from);
    return end === -1 ? content.length : end;
  };
  /** The offset after the closing mark, or after the line when a one-line string does not close. */
  const closeOf = (from: number, mark: string, options: { escapes: boolean; doubled?: boolean; multiline: boolean }): number => {
    const limit = options.multiline ? content.length : endOfLine(from);
    let at = from;
    while (at < limit) {
      if (options.escapes && content[at] === "\\") {
        at += 2;
        continue;
      }
      if (content.startsWith(mark, at)) {
        if (options.doubled === true && content.startsWith(mark, at + mark.length)) {
          at += 2 * mark.length;
          continue;
        }
        return at + mark.length;
      }
      at += 1;
    }
    return limit;
  };

  let at = 0;
  while (at < content.length) {
    const block = syntax.block.find(([open]) => content.startsWith(open, at));
    if (block !== undefined) {
      const end = content.indexOf(block[1], at + block[0].length);
      const stop = end === -1 ? content.length : end + block[1].length;
      hide(at, stop, " ");
      at = stop;
      continue;
    }
    if (syntax.line.some((mark) => content.startsWith(mark, at))) {
      const stop = endOfLine(at);
      hide(at, stop, " ");
      at = stop;
      continue;
    }
    const char = content[at]!;
    let stop = -1;
    if (char === '"' || (char === "'" && syntax.singleQuotes)) {
      const triple = char.repeat(3);
      // Rust: r"..." and r#"..."#. C#: @"..." doubles its quotes and has no escape.
      const rust = extension === "rs" ? /r(#*)$/.exec(content.slice(Math.max(0, at - 12), at)) : null;
      const verbatim = extension === "cs" && char === '"' && /@\$?$/.test(content.slice(Math.max(0, at - 2), at));
      if (rust !== null) stop = closeOf(at + 1, `"${rust[1]!}`, { escapes: false, multiline: true });
      else if (verbatim) stop = closeOf(at + 1, '"', { escapes: false, doubled: true, multiline: true });
      else if (syntax.tripleQuotes && content.startsWith(triple, at)) stop = closeOf(at + 3, triple, { escapes: extension === "py", multiline: true });
      else stop = closeOf(at + 1, char, { escapes: true, multiline: extension === "rs" || extension === "php" });
    } else if (char === "'") {
      const literal = /^'(\\[^\r\n]{1,9}?|[^\\'\r\n])'/.exec(content.slice(at, at + 12));
      if (literal !== null) stop = at + literal[0].length;
    } else if (char === "`" && syntax.backticks) {
      stop = closeOf(at + 1, "`", { escapes: extension !== "go", multiline: true });
    } else if (char === "/" && syntax.regexLiterals && REGEX_BEFORE.test(out.slice(Math.max(0, content.lastIndexOf("\n", at - 1) + 1), at).join(""))) {
      const literal = /^\/(?:[^/\\[\r\n]|\\[^\r\n]|\[(?:[^\]\\\r\n]|\\[^\r\n])*\])+\/[a-z]*/.exec(content.slice(at, endOfLine(at)));
      if (literal !== null) stop = at + literal[0].length;
    }
    if (stop === -1) {
      at += 1;
      continue;
    }
    hide(at, stop);
    at = stop;
  }
  return out.join("");
};
