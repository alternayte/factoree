/**
 * docs/specs/hidden-ticket-text.md. A person who reads a ticket in Linear or on GitHub does not see
 * an HTML comment or an invisible character, and an agent does. Factoree removes both before any
 * agent reads the text, and it tells the human what it removed. This module is pure, so the
 * workflow bundle may import it.
 */

/** What Factoree removed from one text. `origin` names the text, such as "the description". */
export interface HiddenText {
  origin: string;
  /** The text of each removed comment, on one line and cut to 200 characters. At most 5. */
  comments: string[];
  /** Every removed comment, also one that `comments` leaves out. */
  commentCount: number;
  characterCount: number;
}

const MAX_SHOWN_COMMENTS = 5;
const MAX_SHOWN_CHARACTERS = 200;

/**
 * The marks that Factoree itself writes into an issue or a pull request body, and reads back. Each
 * one is a fixed text, so none of them can carry an instruction.
 */
const OWN_MARK = /^<!-- (?:\/?factoree(?::body|:self-improvement|-self-prediction)|factoree-self-retro fingerprint=[0-9a-f]+ version=[0-9A-Za-z.+-]+) -->$/;
/** A link reference definition that leads nowhere, which markdown writers use as a comment. */
const REFERENCE_COMMENT = /^[ \t]{0,3}\[[^\]\n]+\]:[ \t]*(?:#|<#?>)[ \t]+(?:"[^\n]*"|'[^\n]*'|\([^\n]*\))$/;
const FENCE = /^[ \t]{0,3}(`{3,}(?=[^`]*$)|~{3,})/;

/** The three flags that Unicode spells with tag characters: England, Scotland and Wales. */
const TAG_FLAGS = ["gbeng", "gbsct", "gbwls"].map(
  (region) => `\u{1F3F4}${[...region].map((letter) => String.fromCodePoint(0xe0000 + letter.charCodeAt(0))).join("")}\u{E007F}`,
);

/**
 * A character that shows nothing: a control character other than tab and line end, a soft hyphen, a
 * zero-width or direction character, a Hangul filler, a tag character and a variation selector.
 */
const INVISIBLE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u0084\u0086-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF0-\uFFFB\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]/u;
const JOINER = /[\u200C\u200D]/;
const EMOJI_PART = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F]/u;
/** The scripts that write a joiner between two letters. */
const JOINING_LETTER =
  /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Mongolian}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}]/u;

/** True for an invisible character that its neighbours need: in an emoji, or in a script that joins letters. */
const belongs = (character: string, before: string, after: string): boolean => {
  if (JOINER.test(character)) {
    if (JOINING_LETTER.test(before)) return !INVISIBLE.test(after);
    return character === "\u200D" && EMOJI_PART.test(before) && EMOJI_PART.test(after) && after !== "\uFE0F";
  }
  // One selector directly after an emoji or a keycap base picks its picture.
  if (character !== "\uFE0F" && character !== "\uFE0E") return false;
  return /[0-9#*]/.test(before) ? after === "\u20E3" : /[\p{Emoji}\u2000-\u3299]/u.test(before) && !INVISIBLE.test(before);
};

const withoutInvisible = (text: string): { text: string; count: number } => {
  if (!INVISIBLE.test(text)) return { text, count: 0 };
  const characters = [...text];
  let kept = "";
  let count = 0;
  for (let index = 0; index < characters.length; index += 1) {
    const character = characters[index] ?? "";
    if (character === "\u{1F3F4}") {
      const flag = TAG_FLAGS.find((candidate) => characters.slice(index, index + 7).join("") === candidate);
      if (flag !== undefined) {
        kept += flag;
        index += 6;
        continue;
      }
    }
    if (INVISIBLE.test(character) && !belongs(character, characters[index - 1] ?? "", characters[index + 1] ?? "")) count += 1;
    else kept += character;
  }
  return { text: kept, count };
};

const shown = (comment: string): string => {
  const flat = comment.replace(/^\s*<!--/, "").replace(/-->$|^-?>$/, "").replace(/\s+/g, " ").trim();
  return flat.length <= MAX_SHOWN_CHARACTERS ? flat : `${flat.slice(0, MAX_SHOWN_CHARACTERS)}…`;
};

/** The first value of the ascending list that is `from` or more, or null. */
const nextFrom = (positions: readonly number[], from: number): number | null => {
  let low = 0;
  let high = positions.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((positions[middle] ?? 0) < from) low = middle + 1;
    else high = middle;
  }
  return positions[low] ?? null;
};

/**
 * Takes the comments out of a markdown text. A reader sees a comment inside a fenced block or a code
 * span, so it stays there. A comment that starts a line and never closes hides the rest of the text,
 * as CommonMark says. One pass with an index per mark, so a hostile text of many marks costs no more
 * than a long one.
 */
const withoutComments = (text: string): { text: string; comments: string[] } => {
  if (!text.includes("<!--") && !text.includes("]:")) return { text, comments: [] };
  const ticks = new Map<number, number[]>();
  for (const run of text.matchAll(/`+/g)) {
    const positions = ticks.get(run[0].length);
    if (positions === undefined) ticks.set(run[0].length, [run.index]);
    else positions.push(run.index);
  }
  const blankLines = [...text.matchAll(/\n(?=[ \t\r]*\n)/g)].map((match) => match.index);
  const comments: string[] = [];
  let kept = "";
  let index = 0;
  /** Where the text that is not copied yet starts. */
  let from = 0;
  const drop = (end: number, comment: string): void => {
    kept += text.slice(from, index);
    comments.push(shown(comment));
    index = end;
    from = end;
  };
  const special = /`+|<!--|\n/g;
  let lineStart = true;
  /** Where the current line starts. */
  let lineAt = 0;
  let unclosed = false;
  while (index < text.length) {
    if (lineStart) {
      lineStart = false;
      lineAt = index;
      const newline = text.indexOf("\n", index);
      const end = newline === -1 ? text.length : newline;
      const line = text.slice(index, end);
      const fence = FENCE.exec(line)?.[1];
      if (fence !== undefined) {
        // The block ends at a line of the same mark, at least as long, or at the end of the text.
        let at = end;
        while (at < text.length) {
          const next = text.indexOf("\n", at + 1);
          const stop = next === -1 ? text.length : next;
          const candidate = text.slice(at + 1, stop).trim();
          at = stop;
          if (candidate.length >= fence.length && candidate === (fence[0] ?? "").repeat(candidate.length)) break;
        }
        index = at;
        continue;
      }
      if (REFERENCE_COMMENT.test(line.trimEnd())) {
        drop(end, line);
        continue;
      }
    }
    special.lastIndex = index;
    const mark = special.exec(text);
    if (mark === null) break;
    index = mark.index;
    if (mark[0] === "\n") {
      index += 1;
      lineStart = true;
    } else if (mark[0] === "<!--") {
      // `<!-->` and `<!--->` are whole comments, so the search starts inside the mark.
      const close = unclosed ? -1 : text.indexOf("-->", index + 2);
      if (close !== -1) {
        const comment = text.slice(index, close + 3);
        if (OWN_MARK.test(comment)) index = close + 3;
        else drop(close + 3, comment);
      } else {
        // No later comment closes either.
        unclosed = true;
        if (index - lineAt <= 3 && text.slice(lineAt, index).trim() === "") drop(text.length, text.slice(index));
        else index += 4;
      }
    } else {
      const length = mark[0].length;
      const close = nextFrom(ticks.get(length) ?? [], index + length);
      const blank = nextFrom(blankLines, index);
      index = close !== null && (blank === null || close < blank) ? close + length : index + length;
    }
  }
  return { text: kept + text.slice(from), comments };
};

/**
 * The text as a reader sees it, and what Factoree removed, or null when it removed nothing. The
 * invisible characters go first, so none of them can break the marks of a comment. A title is plain
 * text: a reader sees a comment in it, so only its invisible characters go.
 */
export const removeHiddenText = (origin: string, text: string, form: "markdown" | "plain" = "markdown"): { text: string; hidden: HiddenText | null } => {
  const visible = withoutInvisible(text);
  const result = form === "plain" ? { text: visible.text, comments: [] } : withoutComments(visible.text);
  if (result.comments.length === 0 && visible.count === 0) return { text, hidden: null };
  return {
    text: result.text,
    hidden: {
      origin,
      comments: result.comments.filter((comment) => comment !== "").slice(0, MAX_SHOWN_COMMENTS),
      commentCount: result.comments.length,
      characterCount: visible.count,
    },
  };
};

/** The title and the description of an issue, as a reader sees them. */
export const visibleIssueText = (title: string, description: string): { title: string; description: string; hidden: HiddenText[] } => {
  const heading = removeHiddenText("the title", title, "plain");
  const body = removeHiddenText("the description", description);
  return { title: heading.text, description: body.text, hidden: [heading.hidden, body.hidden].filter((hidden) => hidden !== null) };
};

const counted = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/**
 * One line per text. The proof pack takes the counts only, because the pull request body repeats it
 * and a review agent reads that. The context post in Linear also shows the text of each comment, in
 * a code span, so a person can judge it there (`withText`).
 */
export const hiddenTextLines = (hidden: HiddenText[], withText: boolean): string[] =>
  hidden.map((entry) => {
    const parts = [
      ...(entry.commentCount === 0 ? [] : [counted(entry.commentCount, "hidden comment", "hidden comments")]),
      ...(entry.characterCount === 0 ? [] : [counted(entry.characterCount, "invisible character", "invisible characters")]),
    ];
    const removed = `Factoree removed ${parts.join(" and ")} from ${entry.origin} before an agent read it.`;
    if (entry.comments.length === 0) return removed;
    if (!withText) return `${removed} The context post of this run in Linear shows the text.`;
    const text = entry.comments.map((comment) => `\`${comment.replaceAll("`", "'")}\``).join(", ");
    return `${removed} The text: ${text}.`;
  });
