/** A text as a reader sees it: no Markdown marks, link addresses, escapes or invisible characters. */
const flat = (text: string): string =>
  text
    .replace(/!?\[([^\]]*)\]\((?:<[^>]*>|[^()\s]*)\)/g, "$1")
    .replace(/\\(?=[^\w\s])|\\(?=_)/g, "")
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, "")
    .replace(/[*_`~]/g, "")
    .replace(/^[ \t]*(?:[->#+]+[ \t]+)+/gm, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** DI-21.717. True when a text holds the quote, whatever its line breaks and its Markdown are. */
export const holdsQuote = (text: string, wanted: string): boolean => flat(wanted) !== "" && flat(text).includes(flat(wanted));
