// Drives one headless Chrome through agent-browser: opens a page, waits until it holds real content,
// and takes a crop of it at twice the screen size.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEMO_NOW } from "./clock.js";
import { loadSharp } from "./sharp.js";
import { PUBLIC_URL } from "./stack.js";

const SESSION = "factoree-shots";
/** The window of a page with its sidebar, of a dialog and of the factory floor. */
export const WIDTH = 1280;
/** The window of a page with no sidebar. The text column of the site has 720 pixels, so the text stays readable. */
export const PAGE_WIDTH = 800;
const HEIGHT = 860;
const SCALE = 2;
const MAX_HEIGHT = 3_900;
/** Above this size a picture gets fewer colours. */
const MAX_BYTES = 400 * 1024;

/**
 * Stops the clock of the page at the demo "now", as clock.ts does for the API, and gives every date the
 * form of one country. Chrome on macOS takes the locale of the system, and no flag changes it. It also
 * names the type of an intercepted answer, which agent-browser sends with no header.
 */
const INIT = `(() => {
  const now = ${DEMO_NOW.getTime()};
  const Real = Date;
  globalThis.Date = new Proxy(Real, {
    construct: (target, args, newTarget) => Reflect.construct(target, args.length === 0 ? [now] : args, newTarget),
    apply: () => new Real(now).toString(),
    get: (target, key) => (key === "now" ? () => now : Reflect.get(target, key)),
  });
  const load = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    const response = await load(...args);
    if (response.status !== 200 || response.headers.has("content-type")) return response;
    return new Response(await response.text(), { headers: { "content-type": "application/json" } });
  };
  const locale = "en-GB";
  Object.defineProperty(Navigator.prototype, "language", { get: () => locale });
  Object.defineProperty(Navigator.prototype, "languages", { get: () => [locale] });
  for (const [prototype, names] of [[Real.prototype, ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"]], [Number.prototype, ["toLocaleString"]]]) {
    for (const name of names) {
      const original = prototype[name];
      prototype[name] = function (locales, options) { return original.call(this, locales ?? locale, options); };
    }
  }
  for (const name of ["DateTimeFormat", "NumberFormat", "RelativeTimeFormat"]) {
    Intl[name] = new Proxy(Intl[name], {
      construct: (target, [locales, options], newTarget) => Reflect.construct(target, [locales ?? locale, options], newTarget),
      apply: (target, self, [locales, options]) => new target(locales ?? locale, options),
    });
  }
})();`;

/**
 * The page side of the tool. A locator is a CSS selector, or one of the prefixes below, and \` >> \`
 * looks inside the element before it.
 */
const PAGE = `(() => {
  if (window.__shots) return;
  const text = (element) => (element.innerText ?? element.textContent ?? "").replace(/\\s+/g, " ").trim();
  const visible = (element) => element.getClientRects().length > 0;
  const kinds = {
section: (root, name) => [...root.querySelectorAll("section h2, section h3")].find((h) => text(h).startsWith(name))?.closest("section"),
    button: (root, name) => [...root.querySelectorAll("button, a, summary, [role=button]")].filter(visible).find((b) => text(b) === name || b.getAttribute("aria-label") === name),
    row: (root, name) => [...root.querySelectorAll("tr, li")].filter(visible).find((r) => text(r).includes(name)),
    field: (root, name) => { const label = [...root.querySelectorAll("label")].filter(visible).find((l) => l.textContent.trim().startsWith(name)); return label && (label.control ?? label); },
    text: (root, name) => { const all = [...root.querySelectorAll("*")].filter((e) => visible(e) && text(e).startsWith(name)); return all.at(-1); },
    alert: (root, name) => [...root.querySelectorAll("[role=alert], [role=status]")].filter(visible).find((e) => text(e).startsWith(name)),
  };
  const find = (locator) => locator.split(" >> ").reduce((root, part) => {
    if (!root) return null;
    const colon = part.indexOf(":");
    const kind = colon > 0 && Object.hasOwn(kinds, part.slice(0, colon)) ? part.slice(0, colon) : null;
    return kind ? kinds[kind](root, part.slice(colon + 1)) : [...root.querySelectorAll(part)].find(visible);
  }, document);
  const need = (locator) => { const found = find(locator); if (!found) throw new Error("no element for " + locator); return found; };
  const sheet = new CSSStyleSheet();
  sheet.replaceSync("*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; } html { scrollbar-width: none; } dialog::backdrop { background: var(--canvas) !important; }");
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  const bare = new CSSStyleSheet();
  bare.replaceSync("[data-sidebar] { display: block !important; } [data-sidebar] > aside { position: fixed !important; left: -4000px !important; } main { padding: 20px 24px !important; }");
  window.__shots = {
    find, need,
    /** Takes the sidebar away. A reader finds the page by its name in the text. */
    withoutSidebar: () => { if (!document.adoptedStyleSheets.includes(bare)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, bare]; },
    /** Hides the sections beside the crop, because some of them stand closer than its padding. */
    isolate: (locators) => {
      const kept = locators.map(need);
      for (const other of document.querySelectorAll("section, [role=alert], [role=status]")) {
        if (!kept.some((element) => element.contains(other) || other.contains(element))) other.style.visibility = "hidden";
      }
    },
    ready: () => document.fonts.status === "loaded" && document.querySelector(".skeleton, [aria-busy=true]") === null && document.querySelector("main, #root")?.innerText.length > 40,
    box: (locators) => {
      const boxes = locators.map((locator) => need(locator).getBoundingClientRect());
      const left = Math.min(...boxes.map((b) => b.left)), top = Math.min(...boxes.map((b) => b.top));
      const right = Math.max(...boxes.map((b) => b.right)), bottom = Math.max(...boxes.map((b) => b.bottom));
      return { left, top, right, bottom };
    },
    /** The page builds an example from its own address. A reader opens Factoree at its public address. */
    showPublicAddress: () => {
      const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) texts.currentNode.data = texts.currentNode.data.replaceAll(location.origin, ${JSON.stringify(PUBLIC_URL)});
    },
    /**
     * The numbered markers, in the cyan of ui/DESIGN.md. A marker never covers a text: a field has it at
     * the right end of its label row, a section in its top right corner, a button at its right side.
     */
    mark: (locators) => {
      const host = document.querySelector("dialog[open]") ?? document.body;
      locators.forEach((locator, index) => {
        const element = need(locator);
        const box = element.getBoundingClientRect();
        const [left, top] = element.matches("input, select, textarea") ? [box.right - 22, box.top - 27]
          : element.matches("section") ? [box.right - 34, box.top + 10]
          : [box.right + 8, box.top + box.height / 2 - 11];
        const dot = document.createElement("div");
        dot.textContent = String(index + 1);
        Object.assign(dot.style, { position: "fixed", zIndex: "2147483647", left: left + "px", top: top + "px", width: "22px", height: "22px", borderRadius: "11px", background: "#00e5ff", color: "#04141a", font: "600 12px/22px 'Geist Mono', ui-monospace, monospace", textAlign: "center" });
        host.append(dot);
      });
    },
  };
})();`;

const callIn = (session: string, args: string[], input?: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = spawn("agent-browser", ["--session", session, ...args], { env: { ...process.env, TZ: "UTC", LANG: "en_US.UTF-8", LANGUAGE: "en_US" } });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("error", reject);
    // The first call starts a daemon that keeps the pipes open, so the end of the process counts, not of the pipes.
    child.on("exit", (code) => setTimeout(() => (code === 0 ? resolve(output) : reject(new Error(`agent-browser ${args.join(" ").slice(0, 200)}: ${output.trim()}`))), 5));
    child.stdin.end(input);
  });

export class Browser {
  private width = WIDTH;
  private height = HEIGHT;

  private sidebar = true;

  private constructor(
    private readonly folder: string,
    private readonly call: (args: string[], input?: string) => Promise<string>,
  ) {}

  /** Several browsers can work at the same time, each with its own place. */
  static async start(place: number): Promise<Browser> {
    const call = (args: string[], input?: string) => callIn(`${SESSION}-${String(place)}`, args, input);
    const folder = await mkdtemp(join(tmpdir(), "factoree-docs-shots-"));
    await writeFile(join(folder, "init.js"), INIT);
    await call(["close"]).catch(() => undefined);
    // The daemon of the session before can still be on its way out.
    const start = () => call(["--init-script", join(folder, "init.js"), "--args", "--force-color-profile=srgb", "open", "about:blank"]);
    await start().catch(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      await start();
    });
    await call(["set", "media", "dark", "reduced-motion"]);
    return new Browser(folder, call);
  }

  async close(): Promise<void> {
    await this.call(["close"]).catch(() => undefined);
    await rm(this.folder, { recursive: true, force: true });
  }

  async cookie(name: string, value: string, url: string): Promise<void> {
    await this.call(["cookies", "set", name, value, "--url", url, "--httpOnly", "--secure"]);
  }

  async clearCookies(): Promise<void> {
    await this.call(["cookies", "clear"]);
  }

  /** Runs a script in the page and gives its JSON value. */
  async run<T>(script: string): Promise<T> {
    const output = await this.call(["eval", "--stdin"], `(async () => { ${PAGE}\n${script} })()`);
    return JSON.parse(output) as T;
  }

  /** Answers one request of the page itself, for a call that needs an outside service. */
  async answer(url: string, body: unknown): Promise<void> {
    await this.call(["network", "route", url, "--body", JSON.stringify(body)]);
  }

  async forgetAnswers(): Promise<void> {
    await this.call(["network", "unroute"]).catch(() => undefined);
  }

  async resize(height: number): Promise<void> {
    this.height = height;
    await this.call(["set", "viewport", String(this.width), String(height), String(SCALE)]);
  }

  async open(url: string, options: { sidebar: boolean; width: number }): Promise<void> {
    this.width = options.width;
    this.sidebar = options.sidebar;
    await this.resize(HEIGHT);
    await this.call(["open", url]);
    await this.settle();
  }

  async reload(): Promise<void> {
    await this.call(["reload"]);
    await this.settle();
  }

  /** Waits until no skeleton shows and the page stays the same for two looks. */
  async settle(): Promise<void> {
    let before = "";
    for (let attempt = 0; attempt < 120; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 120));
      const now = await this.run<string>(`${this.sidebar ? "" : "window.__shots.withoutSidebar();"} return window.__shots.ready() ? document.body.innerText.length + ":" + document.documentElement.scrollHeight : "";`).catch(() => "");
      if (now !== "" && now === before) return;
      before = now;
    }
    throw new Error(`the page did not settle: ${await this.run<string>(`return location.pathname + " " + document.body.innerText.slice(0, 400);`)}`);
  }

  async click(locator: string): Promise<void> {
    await this.run(`window.__shots.need(${JSON.stringify(locator)}).click(); return true;`);
    await this.settle();
  }

  /** Sets a field the way React sees it. */
  async fill(locator: string, value: string): Promise<void> {
    await this.run(`const field = window.__shots.need(${JSON.stringify(locator)});
      const proto = field instanceof HTMLSelectElement ? HTMLSelectElement : field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
      Object.getOwnPropertyDescriptor(proto.prototype, "value").set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event("input", { bubbles: true })); field.dispatchEvent(new Event("change", { bubbles: true })); return true;`);
    await this.settle();
  }

  /**
   * A picture of the elements with some space around them, or of the whole screen. The window grows
   * first, so nothing scrolls. Chrome paints nothing below about 4,000 pixels, so a crop scrolls to
   * its place in a window of its own height and not of the height of the page.
   */
  async shoot(options: { crop: readonly string[] | null; marks: readonly string[]; end: string | null; columns: number | null; height: number | null; padding: number; grow: boolean }): Promise<Buffer> {
    const { crop, marks, padding } = options;
    if (options.grow) {
      const wanted =
        crop === null
          ? (options.height ?? (await this.run<number>(`const main = document.querySelector("main"); return Math.ceil(Math.max(${this.height}, document.documentElement.scrollHeight, main ? main.scrollHeight : 0));`)))
          : // The room below the crop keeps it clear of the save bar at the bottom of the window.
            Math.max(this.height, await this.run<number>(`const box = window.__shots.box(${JSON.stringify(crop)}); return Math.ceil(box.bottom - box.top + 160);`));
      if (wanted !== this.height) {
        await this.resize(Math.min(wanted, MAX_HEIGHT));
        await this.settle();
      }
    }
    const box = await this.run<{ left: number; top: number; right: number; bottom: number }>(`
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      scrollTo(0, 0);
      window.__shots.showPublicAddress();
      ${crop === null || !options.grow ? "" : `scrollTo(0, Math.max(0, window.__shots.box(${JSON.stringify(crop)}).top - ${padding}));`}
      ${crop === null ? "" : `window.__shots.isolate(${JSON.stringify(crop)});`}
      window.__shots.mark(${JSON.stringify(marks)});
      const screen = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
      ${crop === null ? "return screen;" : `const box = window.__shots.box(${JSON.stringify(crop)});
      return { left: Math.max(0, box.left - ${padding}), top: Math.max(0, box.top - ${padding}), right: Math.min(innerWidth, box.right + ${padding}), bottom: Math.min(innerHeight, box.bottom + ${padding}) };`}`);
    if (options.end !== null) box.bottom = Math.min(box.bottom, await this.run<number>(`const last = window.__shots.need(${JSON.stringify(options.end)}); return last.getBoundingClientRect().bottom + (last.matches("tr, li") ? 0 : ${padding});`));
    if (options.columns !== null) box.right = await this.run<number>(`return window.__shots.need(${JSON.stringify(`${crop?.at(-1) ?? "main"}`)}).querySelector("tr").children[${options.columns - 1}].getBoundingClientRect().right;`);
    const path = join(this.folder, "shot.png");
    await this.call(["screenshot", path]);
    const bottom = options.height === null ? box.bottom : Math.min(box.bottom, box.top + options.height);
    const region = {
      left: Math.round(box.left * SCALE),
      top: Math.round(box.top * SCALE),
      width: Math.round((box.right - box.left) * SCALE),
      height: Math.round((bottom - box.top) * SCALE),
    };
    const sharp = loadSharp();
    const raw = await readFile(path);
    for (const colours of [256, 128, 64]) {
      const image = await sharp(raw).extract(region).png({ palette: true, colours, compressionLevel: 9, effort: 10, dither: 0 }).toBuffer();
      if (image.byteLength <= MAX_BYTES || colours === 64) return image;
    }
    throw new Error("unreachable");
  }
}
