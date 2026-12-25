import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { glossaryPage } from "./glossary-page.js";
import { limitsPage } from "./limits-page.js";
import { ROOT, renderPage } from "./markdown.js";
import { commandsPage, environmentPage, helmPage, hostsPage, metricsPage, permissionsPage } from "./operate-pages.js";
import { endReasonsPage, runStatesPage } from "./run-pages.js";
import { configPage, installSettingsPage, productSettingsPage } from "./settings-pages.js";

/**
 * docs/specs/docs-site.md. Writes the reference pages of the docs site from the code, or checks them:
 * `reference.ts gen | gen-check`. `npm run gen` and `checks/gen-check.sh` run it.
 */
const DIRECTORY = "site/src/content/docs/reference";
const GENERATED = /^generated: true$/m;
/** A reader has no checkout, so a page never names a decision, a design section or a spec. */
const INTERNAL = /\bDI-\d|\bSDD\b|docs\/(specs|build)\b/;

/** The pages in the order of the sidebar. */
const pages = [
  configPage(),
  endReasonsPage(),
  runStatesPage(),
  environmentPage(),
  productSettingsPage(),
  installSettingsPage(),
  limitsPage(),
  commandsPage(),
  helmPage(),
  permissionsPage(),
  await metricsPage(),
  hostsPage(),
  glossaryPage(),
];

const files = new Map(pages.map((page, index) => [`${page.slug}.md`, renderPage(page, index + 1)]));
for (const [name, text] of files) {
  const internal = INTERNAL.exec(text);
  if (internal !== null) throw new Error(`${name} names "${internal[0]}", which a reader cannot open`);
}

const directory = join(ROOT, DIRECTORY);
const current = (name: string): string | null => (existsSync(join(directory, name)) ? readFileSync(join(directory, name), "utf8") : null);
/** A generated page that no generator writes now. A page that a person wrote stays. */
const orphans = existsSync(directory)
  ? readdirSync(directory).filter((name) => name.endsWith(".md") && !files.has(name) && GENERATED.test(current(name) ?? ""))
  : [];

const command = process.argv[2];
if (command === "gen") {
  mkdirSync(directory, { recursive: true });
  for (const [name, text] of files) writeFileSync(join(directory, name), text);
  for (const name of orphans) rmSync(join(directory, name));
  process.stdout.write(`${String(files.size)} reference pages written to ${DIRECTORY}.\n`);
} else if (command === "gen-check") {
  const stale = [...[...files].filter(([name, text]) => current(name) !== text).map(([name]) => name), ...orphans];
  if (stale.length > 0) {
    process.stderr.write(`${DIRECTORY} is stale: ${stale.join(", ")}. Run: npm run gen\n`);
    process.exitCode = 1;
  } else process.stdout.write("The reference pages are current.\n");
} else {
  process.stderr.write("usage: tools/docs/reference.ts gen | gen-check\n");
  process.exitCode = 2;
}
