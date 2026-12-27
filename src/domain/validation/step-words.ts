import type { BrowserStep } from "./validation-plan.js";

const ROLE_WORDS: Record<string, string> = {
  textbox: "field",
  searchbox: "field",
  combobox: "field",
  spinbutton: "field",
  img: "image",
  listitem: "list item",
  menuitem: "menu item",
  columnheader: "column header",
};
const TAG_WORDS: Record<string, string> = {
  a: "link",
  button: "button",
  input: "field",
  textarea: "field",
  select: "field",
  img: "image",
  ul: "list",
  ol: "list",
  li: "list item",
  table: "table",
  tr: "row",
  td: "cell",
  form: "form",
  footer: "footer",
  header: "header",
  nav: "navigation",
  main: "main part of the page",
  body: "page",
  dialog: "dialog",
};
const NAMING_ATTRIBUTES = ["aria-label", "placeholder", "alt", "title", "name", "data-testid", "data-test", "id"];
const HEADING = /^h[1-6]$/;

const unquoted = (text: string): string => text.trim().replace(/^(["'])(.*)\1[is]?$/, "$2").replace(/\\(["'])/g, "$1");
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** The last part of a selector chain that names an element. `nth=0` and `visible=true` name none. */
const lastPart = (selector: string): string => {
  const parts = selector.split(/\s*>>\s*/).filter((part) => !/^(nth|visible|has|has-text)\s*=/.test(part));
  return (parts.at(-1) ?? selector).trim();
};

/**
 * docs/specs/clear-visual-evidence.md. The element of a Playwright selector in the words of a
 * person: `role=button[name="Save"]` is `the button "Save"`. A selector that names nothing a person
 * sees stays as it is.
 */
export const elementWords = (selector: string, field = false): string => {
  const part = lastPart(selector);
  const kindOf = (word: string | undefined): string => word ?? (field ? "field" : "element");

  const role = /^(?:internal:)?role=([a-z]+)/i.exec(part);
  if (role !== null) {
    const kind = role[1]!.toLowerCase();
    const word = ROLE_WORDS[kind] ?? kind;
    const name = /\[name\s*=\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\/.*\/)[is]?\]/.exec(part)?.[1];
    return name === undefined ? `the ${word}` : `the ${word} "${oneLine(unquoted(name))}"`;
  }
  const label = /^(?:internal:)?label=(.+)$/i.exec(part);
  if (label !== null) return `the field "${oneLine(unquoted(label[1]!))}"`;
  const text = /^(?:internal:)?text=(.+)$/i.exec(part);
  if (text !== null) return `${field ? "the field " : ""}"${oneLine(unquoted(text[1]!))}"`;

  // The last compound of a CSS selector: `form#x button.y` is about the button.
  const css = part.replace(/^css=/, "").split(/[\s>+~]+(?![^[(]*[\])])/).at(-1) ?? part;
  const tag = /^[a-z][a-z0-9-]*/i.exec(css)?.[0].toLowerCase();
  const word = tag === undefined ? undefined : HEADING.test(tag) ? "heading" : TAG_WORDS[tag];
  const holds = /:(?:has-text|text|text-is)\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*\)/.exec(css)?.[1];
  if (holds !== undefined) return word === undefined ? `"${oneLine(unquoted(holds))}"` : `the ${word} "${oneLine(unquoted(holds))}"`;
  for (const attribute of NAMING_ATTRIBUTES) {
    const value = new RegExp(`\\[${attribute}\\s*[*^$]?=\\s*("[^"]*"|'[^']*'|[^\\]]+)\\]`).exec(css)?.[1];
    if (value !== undefined) return `the ${kindOf(word)} "${oneLine(unquoted(value))}"`;
  }
  const id = /#([\w-]+)/.exec(css)?.[1];
  if (id !== undefined) return `the ${kindOf(word)} "${id}"`;
  if (word !== undefined && css.toLowerCase() === tag) return `the ${word}`;
  return `the ${kindOf(undefined)} ${oneLine(selector)}`;
};

/**
 * docs/specs/clear-visual-evidence.md. One browser step as a person does it, or null for a step that
 * a person does not do. `values: false` leaves out the typed text, which can be a password.
 */
export const describeStep = (step: BrowserStep, options: { values: boolean }): string | null => {
  switch (step.action) {
    case "goto":
      return `Open ${step.path}`;
    case "reload":
      return "Reload the page";
    case "click":
      return `Click ${elementWords(step.selector)}`;
    case "fill": {
      const element = elementWords(step.selector, true);
      if (step.value === "") return `Clear ${element}`;
      return options.values ? `Type "${step.value}" into ${element}` : `Type into ${element}`;
    }
    case "press":
      return `Press ${step.key} on ${elementWords(step.selector)}`;
    case "select":
      return `Select "${step.value}" in ${elementWords(step.selector, true)}`;
    case "expectText": {
      const element = elementWords(step.selector);
      const text = `"${oneLine(step.text)}"`;
      // The selector of a button often holds the text that the check looks for.
      return `Check that ${element} ${element.endsWith(text) ? "is visible" : `shows ${text}`}`;
    }
    case "expectVisible":
      return `Check that ${elementWords(step.selector)} is visible`;
    case "expectHidden":
      return `Check that ${elementWords(step.selector)} is not shown`;
    case "holdRequest":
      return `Hold each request to ${step.url}`;
    case "releaseRequests":
      return "Let the held requests go on";
    case "failRequest":
      return `Make each request to ${step.url} fail with ${step.status === "network" ? "a network error" : `the status ${String(step.status)}`}`;
    case "screenshot":
      return null;
  }
};

/** True for a step that only looks at the page. */
export const isCheckStep = (step: BrowserStep): step is Extract<BrowserStep, { action: "expectText" | "expectVisible" | "expectHidden" }> =>
  step.action === "expectText" || step.action === "expectVisible" || step.action === "expectHidden";
