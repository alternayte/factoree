/**
 * docs/specs/self-retro.md. The outward scrub. A model wrote the prose after it read the data, so
 * its prose is checked, not trusted. Text that leaves the tenants it came from passes here. Each
 * removal leaves `[removed]`. Typed fields do not pass here: they hold no install data.
 */

export const REMOVED = "[removed]";

/** The shortest run of words shared with a source text that the scrub removes. */
export const SHARED_WORDS = 8;

/** A known name shorter than this is too common a word to remove everywhere. */
const MIN_NAME_LENGTH = 3;

export interface OutwardScrubInput {
  /** Run ids and work item keys, such as `FAC-12`. */
  identifiers: readonly string[];
  /** Repository, product, tenant, account and host names that the install knows. */
  names: readonly string[];
  /** The tickets, comments, transcripts and tool output of the cited runs. */
  sources: readonly string[];
  /** The retained-log redactor. Its marker becomes `[removed]` too. */
  redact: (text: string) => string;
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const WORD = /[\p{L}\p{N}_'-]+/gu;

const wordsOf = (text: string): Array<{ word: string; start: number; end: number }> =>
  [...text.matchAll(WORD)].map((match) => ({ word: match[0].toLowerCase(), start: match.index, end: match.index + match[0].length }));

const shingle = (words: readonly string[], at: number): string => words.slice(at, at + SHARED_WORDS).join(" ");

/** Every run of SHARED_WORDS words of the sources, once. */
export const sharedWordIndex = (sources: readonly string[]): Set<string> => {
  const index = new Set<string>();
  for (const source of sources) {
    const words = wordsOf(source).map((entry) => entry.word);
    for (let at = 0; at + SHARED_WORDS <= words.length; at += 1) index.add(shingle(words, at));
  }
  return index;
};

/** Replaces each maximal span of the text that a shared run of words covers with one `[removed]`. */
const removeSharedRuns = (text: string, index: ReadonlySet<string>): string => {
  if (index.size === 0) return text;
  const words = wordsOf(text);
  const list = words.map((entry) => entry.word);
  const covered = new Array<boolean>(words.length).fill(false);
  for (let at = 0; at + SHARED_WORDS <= words.length; at += 1) {
    if (index.has(shingle(list, at))) for (let offset = 0; offset < SHARED_WORDS; offset += 1) covered[at + offset] = true;
  }
  let output = "";
  let cursor = 0;
  for (let at = 0; at < words.length; at += 1) {
    if (!covered[at]) continue;
    let last = at;
    while (last + 1 < words.length && covered[last + 1]) last += 1;
    output += `${text.slice(cursor, words[at]!.start)}${REMOVED}`;
    cursor = words[last]!.end;
    at = last;
  }
  return output + text.slice(cursor);
};

const URL_PATTERN = /\bhttps?:\/\/[^\s<>()"'`]+/gi;
const UUID_PATTERN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

/**
 * Removes the shared runs of words first, while the words are still the model's, then URLs, ids,
 * known names and whatever the redactor matches.
 */
export const outwardScrub = (text: string, input: OutwardScrubInput, index: ReadonlySet<string> = sharedWordIndex(input.sources)): string => {
  let output = removeSharedRuns(text, index);
  output = output.replace(URL_PATTERN, REMOVED);
  output = output.replace(UUID_PATTERN, REMOVED);
  const terms = [...new Set([...input.identifiers, ...input.names].map((term) => term.trim()).filter((term) => term.length >= MIN_NAME_LENGTH))]
    // The longest first, so `acme/app` goes before `acme`.
    .sort((a, b) => b.length - a.length);
  for (const term of terms) {
    output = output.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(term)}(?![\\p{L}\\p{N}_])`, "giu"), REMOVED);
  }
  output = input.redact(output).replaceAll("[REDACTED]", REMOVED);
  // Two removals side by side read as one.
  return output.replace(/\[removed\](?:[\s/.:-]*\[removed\])+/g, REMOVED);
};

/** The count of removals in a scrubbed text, so the dialog can say how many it highlights. */
export const removalCount = (text: string): number => text.split(REMOVED).length - 1;
