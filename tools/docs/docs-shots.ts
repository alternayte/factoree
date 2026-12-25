// `just docs-shots [name...]`: takes the screenshots of the docs site from an invented company.
// It starts an install of its own, fills it, drives the UI and removes all of it again.
//
//   just docs-shots                  every shot
//   just docs-shots runs-list        only the named shots
//   just docs-shots --list           each name with what the picture shows
import { DEMO_NOW } from "./clock.js";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Browser } from "./browser.js";
import { takeShots } from "./capture.js";
import { seedDemo } from "./seed/index.js";
import { SHOTS } from "./shots.js";
import { startStack, type Stack } from "./stack.js";

const FOLDER = fileURLToPath(new URL("../../site/src/assets/shots/", import.meta.url));
const ROUTES = fileURLToPath(new URL("../../ui/src/routes/", import.meta.url));
/** The longest alt text of the site (site/README.md). */
const MAX_ALT = 155;
/** The browsers that work at the same time. */
const BROWSERS = 4;

/** The addresses of the pages of the UI. A route with no component, such as "/", only redirects. */
const pagesOfUi = (): string[] =>
  readdirSync(ROUTES, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".tsx"))
    .flatMap((file) => {
      const source = readFileSync(join(ROUTES, file), "utf8");
      const id = /createFileRoute\("([^"]+)"\)/.exec(source)?.[1];
      if (id === undefined || id === "/_app" || !/\bcomponent:/.test(source)) return [];
      // The router ignores "_app" and the "_" at the end of a part.
      return [id.replace(/^\/_app/, "").replaceAll(/_(?=\/|$)/g, "").replace(/(?<=.)\/$/, "")];
    });

/** What is wrong with the catalog. Every page of the UI has a shot, and every sentence fits an alt text. */
const problemsOfCatalog = (): string[] => {
  const names = SHOTS.map((shot) => shot.name);
  const pages = pagesOfUi();
  return [
    ...pages.filter((page) => !SHOTS.some((shot) => shot.route === page)).map((page) => `no shot shows the page ${page}`),
    ...SHOTS.filter((shot) => !pages.includes(shot.route)).map((shot) => `${shot.name} names the page ${shot.route}, which the UI does not have`),
    ...names.filter((name, index) => names.indexOf(name) !== index).map((name) => `two shots have the name ${name}`),
    ...SHOTS.filter((shot) => shot.shows.length > MAX_ALT).map((shot) => `the sentence of ${shot.name} has ${shot.shows.length} characters, and the limit is ${MAX_ALT}`),
  ];
};

const main = async (names: readonly string[]): Promise<number> => {
  const problems = [...problemsOfCatalog(), ...names.filter((name) => !name.startsWith("--") && !SHOTS.some((shot) => shot.name === name)).map((name) => `no shot has the name ${name}`)];
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    return 1;
  }
  if (names.includes("--list")) {
    for (const shot of SHOTS) console.log(`${shot.name}\n    ${shot.shows}`);
    return 0;
  }

  // A signal can come while one of them starts, so the stop waits for the start and then ends it.
  let starting: Promise<Stack> | null = null;
  let opening: Promise<Browser>[] = [];
  const stop = async (): Promise<void> => {
    await Promise.all(opening.map(async (browser) => (await browser.catch(() => null))?.close()));
    await (await starting?.catch(() => null))?.stop();
  };
  let stopped = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      if (stopped) return;
      stopped = true;
      void stop().finally(() => process.exit(130));
    });
  }
  try {
    const stack = await (starting = startStack());
    const demo = await seedDemo(stack);
    await Promise.all([stack.startApi(stack.demo), stack.startApi(stack.fresh)]);
    await mkdir(FOLDER, { recursive: true });
    const chosen = names.length === 0 ? SHOTS : SHOTS.filter((shot) => names.includes(shot.name));
    // A shot that changes the install for every page, and puts it back after, works alone at the end.
    const shared = chosen.filter((shot) => shot.after === undefined);
    opening = Array.from({ length: Math.min(BROWSERS, Math.max(1, shared.length)) }, (_, place) => Browser.start(place));
    const browsers = await Promise.all(opening);
    const failures = (await Promise.all(browsers.map((browser, place) => takeShots(browser, stack, demo, shared.filter((_, index) => index % browsers.length === place), FOLDER)))).flat();
    failures.push(...(await takeShots(browsers[0]!, stack, demo, chosen.filter((shot) => shot.after !== undefined), FOLDER)));
    if (names.length === 0) {
      // A picture that left the catalog leaves the site too. The folder live/ holds pictures of a real run.
      for (const file of readdirSync(FOLDER)) if (file.endsWith(".png") && !SHOTS.some((shot) => `${shot.name}.png` === file)) rmSync(join(FOLDER, file));
    }
    if (failures.length > 0) console.error(`\n${failures.length} failed:\n${failures.join("\n")}`);
    return failures.length === 0 ? 0 : 1;
  } finally {
    await stop();
  }
};

// The first import stops the clock, and the seed imports nothing before it.
if (Date.now() !== DEMO_NOW.getTime()) throw new Error("the clock of the demo does not stand still");
process.exitCode = await main(process.argv.slice(2));
