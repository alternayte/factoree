import { blocks, plain, readRepositoryFile, type Page } from "./markdown.js";

/** The words of a definition that a reader without the source does not need. A phrase that is gone fails. */
const LEFT_OUT = new Map([["sandbox image", " that sandbox/Dockerfile builds"]]);

/** The terms of a spec that nobody has built. They stay out while the live matrix says "Not built." for it. */
const UNBUILT = new Map([
  ["cursor-cloud-agent-runner", ["cloud runner", "unenforced egress"]],
  ["setup-exam", ["setup exam", "answer sheet", "exam pass"]],
  ["pr-proof", ["PR proof"]],
]);

const unbuiltTerms = (): Set<string> => {
  const sections = readRepositoryFile("docs/build/live-matrix.md").split(/^## /m);
  return new Set(
    [...UNBUILT].flatMap(([slug, terms]) => (sections.some((part) => part.startsWith(`${slug}\n`) && /^Not built\.$/m.test(part)) ? terms : [])),
  );
};

const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** Lists of two or more terms that share one definition. */
const SHARED = new Set(["implementer, user validator, reviewer", "provider and consumer"]);

export const glossaryPage = (): Page => {
  const section = readRepositoryFile("AGENTS.md").split(/^## /m).find((part) => part.startsWith("Domain words\n"));
  if (section === undefined) throw new Error('AGENTS.md has no "## Domain words" section');
  const lines = section.split("\n").slice(1).filter((line) => line.trim() !== "");
  const unbuilt = unbuiltTerms();
  const entries = lines.flatMap((line) => {
    const match = /^- ([^:]+): (.+)$/.exec(line);
    if (match === null) throw new Error(`this line of the domain words is no "- term: definition": ${line}`);
    const name = match[1]!;
    if (unbuilt.has(name)) return [];
    let definition = match[2]!.replace(/\s*Avoid: .*$/, "").trim();
    const phrase = LEFT_OUT.get(name);
    if (phrase !== undefined) {
      if (!definition.includes(phrase)) throw new Error(`the definition of "${name}" no longer holds "${phrase}"`);
      definition = definition.replace(phrase, "");
    }
    if (!SHARED.has(name)) return [{ term: name, text: capital(definition) }];
    return name.split(/, | and /).map((term) => ({ term, text: `${capital(name)}: ${definition}` }));
  });
  entries.sort((a, b) => a.term.localeCompare(b.term, "en", { sensitivity: "base" }));
  return {
    slug: "glossary",
    title: "Glossary",
    description: "The words that Factoree uses in its UI, its messages and these pages, in alphabetical order.",
    body: blocks(...entries.flatMap(({ term, text }) => [`### ${capital(term)}`, plain(text)])),
  };
};
