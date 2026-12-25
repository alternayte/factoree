import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** docs/specs/docs-site.md. The Markdown of the generated reference pages. */

export const ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const readRepositoryFile = (path: string): string => readFileSync(join(ROOT, path), "utf8");

export interface Page {
  slug: string;
  title: string;
  description: string;
  body: string;
}

/** A row of a table. A cell must not break the row, so its pipes are escaped and its lines are joined. */
const row = (cells: readonly string[]): string => `| ${cells.map((cell) => cell.replaceAll("|", "\\|").replaceAll(/\s*\n\s*/g, " ")).join(" | ")} |`;

export const table = (head: readonly string[], rows: ReadonlyArray<readonly string[]>): string =>
  [row(head), `|${head.map(() => "---").join("|")}|`, ...rows.map(row)].join("\n");

export const code = (value: string): string => `\`${value}\``;
export const fence = (language: string, text: string): string => `\`\`\`${language}\n${text.trimEnd()}\n\`\`\``;
export const list = (items: readonly string[]): string => items.map((item) => `- ${item}`).join("\n");
export const steps = (items: readonly string[]): string => items.map((item, index) => `${String(index + 1)}. ${item}`).join("\n");
export const blocks = (...parts: ReadonlyArray<string | null>): string => parts.filter((part) => part !== null && part !== "").join("\n\n");

/** Escapes the characters of plain text that Markdown or MDX reads as markup. Code spans stay as they are. */
export const plain = (text: string): string =>
  text
    .split(/(`[^`]*`)/)
    .map((part) => (part.startsWith("`") ? part : part.replaceAll("<", "&lt;").replaceAll("{", "&#123;").replaceAll("*", "\\*")))
    .join("");

const preview = JSON.parse(readRepositoryFile("ui/src/generated/preview-features.json")) as Record<string, string>;

/** "Preview" for a feature that did not pass its live test yet. The generated list decides, never the text. */
export const previewNote = (slug: string | undefined): string => {
  if (slug === undefined) return "";
  if (!existsSync(join(ROOT, "docs/specs", `${slug}.md`))) throw new Error(`no spec has the slug "${slug}"`);
  return slug in preview ? " **Preview.**" : "";
};

export const renderPage = (page: Page, order: number): string =>
  `---
title: ${page.title}
description: ${JSON.stringify(page.description)}
generated: true
editUrl: false
sidebar:
  order: ${String(order)}
---

${page.body.trimEnd()}
`;
