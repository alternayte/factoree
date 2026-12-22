/**
 * Reads the element tags of a report, for the coverage and the test reports. No XML library: the
 * readers need the tags and their attributes only, and a report comes from repository code.
 */

export interface XmlTag {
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
export const xmlTags = function* (content: string): Generator<XmlTag> {
  const stripped = content
    // One pass: the construct that starts first wins, so `<!--` in the CDATA of a log starts no comment.
    .replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>/g, "")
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
export const xmlRoot = (content: string): XmlTag | null => {
  if (!content.trimStart().startsWith("<")) return null;
  for (const tag of xmlTags(content)) return tag.closing ? null : tag;
  return null;
};
