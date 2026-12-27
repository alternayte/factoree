import type { Page, Request } from "playwright";
import { describeStep, isCheckStep } from "../../../domain/validation/step-words.js";
import type { BrowserStep } from "../../../domain/validation/validation-plan.js";

/** docs/specs/clear-visual-evidence.md. The limits of the waits and the holds, in milliseconds. */
const STILL_LIMIT_MS = 5_000;
/** The wait when a check follows, which a message that disappears must still meet. */
const STILL_LIMIT_BEFORE_CHECK_MS = 1_500;
const QUIET_MS = 400;
const POLL_MS = 80;
/** The longest wait for the animation that brings a checked element in. */
const ANIMATION_LIMIT_MS = 1_000;
/** A request that is open longer than this is a stream or a long poll. */
const LONG_REQUEST_MS = 5_000;
const BUDGET_MS = 30_000;
const BLANK_LIMIT_MS = 2_000;
const ACTION_HOLD_MS = 600;
const CHECK_HOLD_MS = 800;
const PLAIN_HOLD_MS = 500;
const FAILED_HOLD_MS = 1_500;
const MAX_SHOWN_CHECKS = 8;
const MAX_LABEL = 90;
/** An outline around most of the page points at nothing. */
const MAX_OUTLINED_SHARE = 0.6;

/** The size of the browser window and of the video. */
export const VIEWPORT = { width: 1280, height: 720 } as const;

/** A clock that a change of the system time does not move. */
export const now = (): number => Math.round(performance.now());

const STREAMS: ReadonlySet<string> = new Set(["websocket", "eventsource", "ping", "media"]);

// Strings, so the worker build needs no DOM types. Playwright calls a function with its argument and
// only reads the value of a string, so a script that takes an argument becomes a function.
type PageFunction = (...input: never[]) => unknown;
// eslint-disable-next-line @typescript-eslint/no-implied-eval -- The source is a constant of this file, and it runs in the page only.
const pageFunction = (source: string): PageFunction => (new Function(`return ${source}`) as () => PageFunction)();

/**
 * True when the page shows no text and no sized image, canvas, svg or video. An error page or a
 * loading text is not blank.
 */
export const BLANK_PAGE_SCRIPT = `(() => {
  const body = document.body;
  if (!body) return true;
  if ((body.innerText || "").trim().length > 0) return false;
  for (const element of document.querySelectorAll("img, canvas, svg, video, iframe, object, embed")) {
    const box = element.getBoundingClientRect();
    if (box.width > 1 && box.height > 1) return false;
  }
  return true;
})()`;

/** Whether the page is loaded, whether an animation that ends still runs, and what the page shows. */
const STATE_SCRIPT = `(() => {
  const inView = (element) => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth;
  };
  const loaded =
    document.readyState === "complete" &&
    (!document.fonts || document.fonts.status === "loaded") &&
    ![...document.images].some((image) => !image.complete && inView(image)) &&
    ![...document.querySelectorAll('[aria-busy="true"]')].some(inView);
  const moving = document.getAnimations().some((animation) => {
    if (animation.playState !== "running" || !animation.effect) return false;
    return Number.isFinite(animation.effect.getComputedTiming().endTime);
  });
  const text = document.body ? document.body.innerText : "";
  const loading = text.split("\\n").some((line) => /^(loading|please wait)\\b[^.!?]{0,30}(\\.{1,3}|\\u2026)?$/i.test(line.trim()));
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) hash = (hash * 31 + text.charCodeAt(index)) | 0;
  const root = document.documentElement;
  return { loaded, loading, moving, shows: [text.length, hash, document.getElementsByTagName("*").length, root.scrollHeight, scrollX, scrollY].join(":") };
})()`;

/**
 * The box of an element in the window, or null when it shows nothing there. With a text, the box of
 * the smallest element that holds the text. With \`scroll\`, an element outside the window moves to
 * its middle first.
 */
const BOX_SCRIPT = pageFunction(`(element, { text, scroll }) => {
  if (window.top !== window) return null;
  const words = (node) => (node.textContent || "").replace(/\\s+/g, " ");
  let target = element;
  while (text) {
    const inner = [...target.children].find((child) => words(child).includes(text) && child.getClientRects().length > 0);
    if (!inner) break;
    target = inner;
  }
  const measure = () => {
    const whole = target.getBoundingClientRect();
    if (!text) return whole;
    // The text of a block is shorter than the block.
    const range = document.createRange();
    range.selectNodeContents(target);
    const words = range.getBoundingClientRect();
    return words.width > 0 && words.height > 0 && words.width <= whole.width && words.height <= whole.height ? words : whole;
  };
  let box = measure();
  const outside = () => box.top < 0 || box.left < 0 || box.bottom > innerHeight || box.right > innerWidth;
  if (scroll && outside()) {
    target.scrollIntoView({ block: box.height > innerHeight ? "start" : "center", inline: "nearest", behavior: "instant" });
    box = measure();
  }
  const shown = target.checkVisibility ? target.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true;
  if (!shown || box.width === 0 || box.height === 0 || box.bottom <= 0 || box.right <= 0 || box.top >= innerHeight || box.left >= innerWidth) return null;
  return { x: box.x, y: box.y, width: box.width, height: box.height };
}`);

/**
 * Draws the outline, the pointer and the label over the page. It sets each style through the object
 * model, which a content security policy allows, and lies in the top layer, over an open dialog.
 */
const DRAW_SCRIPT = pageFunction(`({ box, pointer, label, failed }) => {
  const host = document.createElement("div");
  host.setAttribute("data-factoree-mark", "");
  host.setAttribute("popover", "manual");
  host.setAttribute("aria-hidden", "true");
  const styles = { position: "fixed", inset: "0", width: "100vw", height: "100vh", "max-width": "none", "max-height": "none", margin: "0", padding: "0", border: "0", background: "transparent", overflow: "hidden", "pointer-events": "none", display: "block", opacity: "1", transform: "none", "z-index": "2147483647" };
  for (const [name, value] of Object.entries(styles)) host.style.setProperty(name, value, "important");
  const shape = (name, attributes, parent) => {
    const element = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
    parent.appendChild(element);
    return element;
  };
  const svg = shape("svg", { width: innerWidth, height: innerHeight, viewBox: "0 0 " + innerWidth + " " + innerHeight }, host.attachShadow({ mode: "closed" }));
  if (box) {
    // An element at the edge of the window loses that side of its outline, because a line inside the
    // window would cover its first letter. One that fills the window or leaves it keeps all sides.
    const side = (from, length, limit) => {
      const inside = length < limit * 0.9 && from >= 0 && from + length <= limit;
      return inside ? [from - 5, from + length + 5] : [Math.max(2, from - 5), Math.min(limit - 2, from + length + 5)];
    };
    const [left, right] = side(box.x, box.width, innerWidth), [top, bottom] = side(box.y, box.height, innerHeight);
    const place = { x: left, y: top, width: right - left, height: bottom - top, rx: 6, fill: "none" };
    shape("rect", { ...place, stroke: "#ffffff", "stroke-width": 5, "stroke-opacity": 0.85 }, svg);
    shape("rect", { ...place, stroke: "#e5341d", "stroke-width": 3 }, svg);
  }
  if (box && pointer) {
    const x = Math.min(innerWidth - 24, Math.max(0, box.x + box.width / 2)), y = Math.min(innerHeight - 34, Math.max(0, box.y + box.height / 2));
    shape("path", { d: "M0 0 L0 26 L6 20 L10.5 31 L15 29 L10.5 18.5 L19 18.5 Z", transform: "translate(" + x + " " + y + ")", fill: "#111111", stroke: "#ffffff", "stroke-width": 2, "stroke-linejoin": "round" }, svg);
  }
  document.documentElement.appendChild(host);
  try { host.showPopover(); } catch { /* An old page mode: the element is on top without it. */ }
  if (label) {
    // The label moves to the top when the element lies where the label would be.
    const atTop = box && box.y + box.height > innerHeight - 90 && box.y > 90;
    const y = atTop ? 20 : innerHeight - 64;
    const plate = shape("rect", { rx: 8, y, height: 44, fill: failed ? "#a81e0c" : "#111111", "fill-opacity": 0.94 }, svg);
    const text = shape("text", { x: innerWidth / 2, y: y + 29, "text-anchor": "middle", "font-family": "system-ui, -apple-system, 'Segoe UI', 'Liberation Sans', sans-serif", "font-size": 20, "font-weight": 600, fill: "#ffffff" }, svg);
    text.textContent = label;
    const width = Math.min(innerWidth - 16, text.getComputedTextLength() + 36);
    plate.setAttribute("width", String(width));
    plate.setAttribute("x", String((innerWidth - width) / 2));
  }
}`);
const ERASE_SCRIPT = `(() => { for (const mark of document.querySelectorAll("[data-factoree-mark]")) mark.remove(); })()`;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface PageState {
  loaded: boolean;
  /** The page says that it loads. */
  loading: boolean;
  moving: boolean;
  shows: string;
}
/** An element that a picture is about. */
interface Subject {
  selector: string;
  text: string | null;
}

/** An element that is not there cannot be marked, so an expectHidden step has no subject. */
const subjectOf = (step: BrowserStep): Subject | null =>
  "selector" in step && step.action !== "expectHidden" ? { selector: step.selector, text: step.action === "expectText" ? step.text.replace(/\s+/g, " ").trim() : null } : null;

/** A check of an element that the picture can mark. */
const isShownCheck = (step: BrowserStep): boolean => isCheckStep(step) && step.action !== "expectHidden";

const labelOf = (step: BrowserStep): string => {
  const label = (describeStep(step, { values: false }) ?? "").replace(/\s+/g, " ");
  return label.length <= MAX_LABEL ? label : `${label.slice(0, MAX_LABEL - 1)}…`;
};

/**
 * docs/specs/clear-visual-evidence.md. Takes the pictures and the video of one scenario. It waits
 * until the page is still, brings the checked element into view and marks it. It changes no result:
 * it swallows its own errors, except of a screenshot, and its waits end at a limit.
 */
export class EvidenceCamera {
  /** The time of the waits and the holds. The scenario limit does not count it. */
  spentMs = 0;
  private readonly open = new Map<Request, number>();
  /** The checks that passed since the last action, for a picture. */
  private lastCheck: BrowserStep | null = null;
  /** The steps that the video did not show yet. */
  private unshown: BrowserStep[] = [];
  /** The selector of the action that ran directly before. */
  private lastAction: string | null = null;
  private recording = false;
  /** The last picture, while no other step ran after it. */
  private lastPicture: { bytes: Uint8Array; shows: string } | null = null;

  constructor(
    private readonly page: Page,
    private readonly options: {
      /** Where the video goes, or null for none. */
      videoPath: string | null;
      /** False for a page that no check looks at. */
      mark: boolean;
      isHeld: (request: Request) => boolean;
      warn: (message: string) => void;
    },
  ) {
    page.on("request", (request) => {
      if (!STREAMS.has(request.resourceType())) this.open.set(request, now());
    });
    page.on("requestfinished", (request) => this.open.delete(request));
    page.on("requestfailed", (request) => this.open.delete(request));
  }

  /** Called before a click, a fill, a press or a select, when the page takes input. */
  async beforeAction(step: BrowserStep): Promise<void> {
    const subject = subjectOf(step);
    const repeated = subject !== null && subject.selector === this.lastAction;
    this.lastAction = subject?.selector ?? null;
    this.lastCheck = null;
    // Two actions on one element can be a double click, and a hold would make them two single ones.
    if (!this.recording || repeated) return;
    await this.spend(async () => {
      if (subject !== null) await this.page.locator(subject.selector).waitFor({ state: "visible", timeout: Math.min(BLANK_LIMIT_MS, this.leftMs()) });
      await this.show(step, { pointer: true, holdMs: ACTION_HOLD_MS });
    });
  }

  /** Called before each step that is no check and no screenshot: the checks of one state are over. */
  async endOfState(): Promise<void> {
    const steps = this.unshown;
    this.unshown = [];
    if (!this.recording || steps.length === 0) return;
    await this.spend(async () => {
      await this.still(STILL_LIMIT_BEFORE_CHECK_MS);
      for (const step of steps.slice(0, MAX_SHOWN_CHECKS)) await this.show(step, { pointer: false, holdMs: isCheckStep(step) ? CHECK_HOLD_MS : PLAIN_HOLD_MS });
    });
  }

  /** Called after each step that passed. */
  async afterStep(step: BrowserStep): Promise<void> {
    if (step.action !== "screenshot") this.lastPicture = null;
    if (isShownCheck(step)) this.lastCheck = step;
    if (step.action === "goto" || step.action === "reload") {
      this.lastCheck = null;
      this.lastAction = null;
      await this.startRecording();
    }
    if (step.action !== "click" && step.action !== "fill" && step.action !== "press" && step.action !== "select" && step.action !== "screenshot") this.unshown.push(step);
  }

  /**
   * One picture. `next` holds the steps after it: a check among them before the next action keeps the
   * wait short, and names the element when no check ran yet.
   */
  async picture(timeoutMs: number, next: readonly BrowserStep[]): Promise<Uint8Array> {
    const end = next.findIndex((step) => !isCheckStep(step) && step.action !== "screenshot");
    const following = (end < 0 ? next : next.slice(0, end)).find(isShownCheck) ?? null;
    const about = this.lastCheck ?? following;
    const subject = !this.options.mark || about === null ? null : subjectOf(about);
    const last = this.lastPicture;
    this.lastPicture = null;
    if (last !== null) {
      // The picture at the end often shows what a named one showed. A second one adds nothing.
      await this.spend(() => this.still(STILL_LIMIT_MS));
      if ((await this.state().catch(() => null))?.shows === last.shows) return last.bytes;
    }
    const shoot = async (box: Box | null): Promise<Uint8Array> => {
      if (box !== null) await this.draw({ box, pointer: false, label: null, failed: false });
      try {
        return await this.page.screenshot({ timeout: timeoutMs });
      } finally {
        await this.erase();
      }
    };

    let early: { bytes: Uint8Array; shows: string } | null = null;
    await this.spend(async () => {
      if (this.lastCheck === null && following !== null) await this.untilShown(following);
      if (subject !== null) {
        // The checked element can be a message that disappears, so the first picture waits for its
        // animation only.
        await this.boxOf(subject, true);
        const end_ = now() + Math.min(ANIMATION_LIMIT_MS, this.leftMs());
        while (now() < end_ && (await this.state()).moving) await this.page.waitForTimeout(POLL_MS);
        const box = await this.boxOf(subject, false);
        if (box !== null) {
          const { shows } = await this.state();
          early = { bytes: await shoot(box), shows };
          // The video shows the outline of the picture too, so it gets its label at once.
          if (this.recording && following === null && about !== null && this.unshown.includes(about)) {
            this.unshown = this.unshown.filter((step) => step !== about);
            await this.show(about, { pointer: false, holdMs: CHECK_HOLD_MS });
          }
        }
      }
      await this.still(following === null ? STILL_LIMIT_MS : STILL_LIMIT_BEFORE_CHECK_MS);
    });
    const first = early as { bytes: Uint8Array; shows: string } | null;
    const box = subject === null ? null : await this.boxOf(subject, false).catch(() => null);
    if (first !== null && (box === null || (await this.state().catch(() => null))?.shows === first.shows)) {
      if (following === null && box !== null) this.lastPicture = first;
      return first.bytes;
    }
    return await shoot(box);
  }

  /** Ends the video after the last step. `failed` is the step that failed, or null. */
  async finish(failed: BrowserStep | null): Promise<void> {
    if (!this.recording) return;
    await this.endOfState();
    await this.spend(async () => {
      if (failed === null) await this.page.waitForTimeout(PLAIN_HOLD_MS);
      else await this.show(failed, { pointer: false, holdMs: FAILED_HOLD_MS, failed: true });
    });
    this.recording = false;
    await this.page.screencast.stop();
  }

  /** The step that failed, so the last picture is about its element. */
  failedAt(step: BrowserStep): void {
    this.lastPicture = null;
    this.lastCheck = isCheckStep(step) ? step : null;
  }

  private leftMs(): number {
    return Math.max(0, BUDGET_MS - this.spentMs);
  }

  private async spend(work: () => Promise<void>): Promise<void> {
    if (this.leftMs() === 0) return;
    const started = now();
    try {
      await work();
    } catch {
      // The page moved on, or the element does not match. The step itself says what is wrong.
    } finally {
      await this.erase();
      this.spentMs += now() - started;
    }
  }

  private async startRecording(): Promise<void> {
    const { videoPath } = this.options;
    if (videoPath === null || this.recording) return;
    await this.spend(async () => {
      const end = now() + BLANK_LIMIT_MS;
      while (now() < end && (await this.page.evaluate<unknown>(BLANK_PAGE_SCRIPT)) === true) await this.page.waitForTimeout(POLL_MS);
    });
    try {
      await this.page.screencast.start({ path: videoPath, size: { ...VIEWPORT } });
      this.recording = true;
    } catch (error) {
      this.options.warn(`failed to start the video: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
    }
  }

  private state(): Promise<PageState> {
    return this.page.evaluate<PageState>(STATE_SCRIPT);
  }

  private holdsRequest(): boolean {
    return [...this.open.keys()].some((request) => this.options.isHeld(request));
  }

  private hasOpenRequest(): boolean {
    const at = now();
    for (const [request, since] of this.open) if (at - since < LONG_REQUEST_MS && !this.options.isHeld(request)) return true;
    return false;
  }

  /** Waits until the page is loaded and shows no change for the quiet time, or until the limit. */
  private async still(limitMs: number): Promise<void> {
    const end = now() + Math.min(limitMs, this.leftMs());
    let shows: string | null = null;
    let since = now();
    while (now() < end) {
      const state = await this.state();
      if (!state.loaded || (state.loading && !this.holdsRequest()) || state.moving || this.hasOpenRequest() || state.shows !== shows) {
        shows = state.shows;
        since = now();
      } else if (now() - since >= QUIET_MS) {
        return;
      }
      await this.page.waitForTimeout(POLL_MS);
    }
  }

  /** Waits for what a check that follows looks for. The check itself says whether it comes. */
  private async untilShown(step: BrowserStep): Promise<void> {
    const subject = subjectOf(step);
    if (subject === null) return;
    const locator = this.page.locator(subject.selector);
    await (subject.text === null ? locator : locator.filter({ hasText: subject.text }))
      .first()
      .waitFor({ state: "visible", timeout: Math.max(1, Math.min(STILL_LIMIT_BEFORE_CHECK_MS, this.leftMs())) })
      .catch(() => undefined);
  }

  /** The box of the one element of a subject. Null when none matches, more than one does, or it does not show. */
  private async boxOf(subject: Subject, scroll: boolean): Promise<Box | null> {
    const locator = this.page.locator(subject.selector);
    if ((await locator.count()) !== 1) return null;
    return await locator.evaluate<Box | null, { text: string | null; scroll: boolean }>(BOX_SCRIPT as never, { text: subject.text, scroll }, { timeout: ANIMATION_LIMIT_MS });
  }

  /** Shows one step in the video. A check whose element is gone is not shown. */
  private async show(step: BrowserStep, how: { pointer: boolean; holdMs: number; failed?: boolean }): Promise<void> {
    const subject = subjectOf(step);
    const box = subject === null ? null : await this.boxOf(subject, true);
    if (subject !== null && box === null && how.failed !== true) return;
    await this.draw({ box, pointer: how.pointer, label: `${how.failed === true ? "Failed: " : ""}${labelOf(step)}`, failed: how.failed === true });
    await this.page.waitForTimeout(Math.min(how.holdMs, this.leftMs()));
    await this.erase();
  }

  private async draw(mark: { box: Box | null; pointer: boolean; label: string | null; failed: boolean }): Promise<void> {
    const { box } = mark;
    const large = box !== null && !mark.pointer && box.width * box.height > VIEWPORT.width * VIEWPORT.height * MAX_OUTLINED_SHARE;
    await this.page.evaluate(DRAW_SCRIPT as never, { ...mark, box: large ? null : box });
  }

  private async erase(): Promise<void> {
    await this.page.evaluate(ERASE_SCRIPT).catch(() => undefined);
  }
}
