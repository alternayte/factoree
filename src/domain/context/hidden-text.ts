import { parse, postprocess, preprocess } from "micromark";

/**
 * docs/specs/hidden-ticket-text.md. A person who reads a ticket in Linear or on GitHub does not see
 * an HTML comment or an invisible character, and an agent does. Factoree removes both before any
 * agent reads the text, and it tells the human what it removed. A CommonMark parser decides what is
 * hidden, because the rules for code, lists and blocks decide it.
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
 * The marks that Factoree itself writes into an issue or a pull request body. Each one is a fixed
 * text, so none of them can carry an instruction.
 */
const OWN_MARKS = new Set(
  ["factoree:body", "factoree:self-improvement", "factoree-self-prediction"].flatMap((name) => [`<!-- ${name} -->`, `<!-- /${name} -->`]),
);
/**
 * The most work the parser gets, as the marks that can open a comment times the length. It reads to
 * the end of the paragraph for each mark that never closes, so a hostile text of 60 KB costs it 10
 * seconds. A text over the limit loses every comment, also one in code.
 */
const MAX_PARSE_WORK = 50_000_000;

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

/** The HTML forms that a page never shows: a comment, a processing instruction, CDATA and a declaration. */
const UNSEEN = /<!--|<\?|<!\[CDATA\[|<![A-Za-z]/g;
const closeOf = (open: string): string => (open === "<!--" ? "-->" : open === "<?" ? "?>" : open === "<![CDATA[" ? "]]>" : ">");

interface Range {
  start: number;
  end: number;
}

/**
 * Where the unseen forms of the given raw HTML pieces stand. One that does not close in its piece runs
 * to the next piece that closes it, or to the end of the text, as a browser reads it. A piece that
 * starts with the form is the exception: the markdown block ends there.
 */
const unseenIn = (text: string, pieces: Range[]): Range[] => {
  const ranges: Range[] = [];
  let open: { start: number; close: string } | null = null;
  for (const piece of pieces) {
    let at = piece.start;
    if (open !== null) {
      const close = text.indexOf(open.close, at);
      if (close === -1 || close + open.close.length > piece.end) continue;
      at = close + open.close.length;
      ranges.push({ start: open.start, end: at });
      open = null;
    }
    const html = text.slice(piece.start, piece.end);
    UNSEEN.lastIndex = at - piece.start;
    for (let mark = UNSEEN.exec(html); mark !== null; mark = UNSEEN.exec(html)) {
      const start = piece.start + mark.index;
      const close = closeOf(mark[0]);
      // `<!-->` and `<!--->` are whole comments, so the search starts inside the mark.
      const found = html.indexOf(close, mark.index + 2);
      if (found === -1) {
        if (html.slice(0, mark.index).trim() === "") ranges.push({ start, end: piece.end });
        else open = { start, close };
        break;
      }
      UNSEEN.lastIndex = found + close.length;
      ranges.push({ start, end: piece.start + found + close.length });
    }
  }
  if (open !== null) ranges.push({ start: open.start, end: text.length });
  return ranges.filter((range) => !OWN_MARKS.has(text.slice(range.start, range.end)));
};

/** The label and the target of a link reference definition. */
const DEFINITION = /^\[((?:\\.|[^\]\\])+)\]:\s*(<[^>\n]*>|\S+)/;

/**
 * The definitions that a reader does not see: one that leads nowhere, which markdown writers use as a
 * comment, and one whose label no link of the text names.
 */
const unseenDefinitions = (text: string, definitions: Range[]): Range[] => {
  if (definitions.length === 0) return [];
  const labelOf = (label: string): string => label.trim().replace(/\s+/g, " ").toLowerCase();
  const named = new Map<string, number>();
  for (const match of text.matchAll(/\[((?:\\.|[^[\]\\])+)\]/g)) {
    const label = labelOf(match[1] ?? "");
    named.set(label, (named.get(label) ?? 0) + 1);
  }
  return definitions.filter((range) => {
    const match = DEFINITION.exec(text.slice(range.start, range.end));
    if (match === null) return false;
    return ["#", "<>", "<#>"].includes(match[2] ?? "") || (named.get(labelOf(match[1] ?? "")) ?? 0) <= 1;
  });
};

/** Takes the text that markdown hides out of a markdown text. A comment in code stays, because it shows. */
const withoutComments = (text: string): { text: string; comments: string[] } => {
  const marks = text.match(/<[!?]/g)?.length ?? 0;
  if (marks === 0 && !text.includes("]:")) return { text, comments: [] };
  let hidden: Range[];
  if (marks * text.length > MAX_PARSE_WORK) {
    hidden = unseenIn(text, [{ start: 0, end: text.length }]);
  } else {
    const events = postprocess(parse().document().write(preprocess()(text, undefined, true)));
    const pieces = { html: [] as Range[], definitions: [] as Range[] };
    for (const [kind, token] of events) {
      if (kind !== "enter") continue;
      const range = { start: token.start.offset, end: token.end.offset };
      if (token.type === "htmlFlow" || token.type === "htmlText") pieces.html.push(range);
      else if (token.type === "definition") pieces.definitions.push(range);
    }
    hidden = [...unseenIn(text, pieces.html), ...unseenDefinitions(text, pieces.definitions)].sort((one, other) => one.start - other.start);
  }
  let kept = "";
  let from = 0;
  const comments: string[] = [];
  for (const range of hidden) {
    // A comment that runs over several blocks can hold a definition.
    if (range.start < from) continue;
    kept += text.slice(from, range.start);
    comments.push(shown(text.slice(range.start, range.end)));
    from = range.end;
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
