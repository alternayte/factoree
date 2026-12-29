import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, errors, type Browser, type BrowserContext, type Page, type Request, type Route } from "playwright";
import type {
  BrowserArtifact,
  BrowserControlledRequest,
  BrowserDriver,
  BrowserNetworkEntry,
  BrowserRunResult,
  BrowserScenario,
  BrowserSelectorFailure,
  BrowserSignIn,
  BrowserSignInResult,
  BrowserStepResult,
} from "../../../domain/validation/browser-driver.js";
import { routeOf, type FaultSignal } from "../../../domain/validation/fault-signals.js";
import {
  HOLD_LIMIT_MS,
  isInteraction,
  stepSelectorOf,
  type BrowserStep,
  type FailRequestStatus,
} from "../../../domain/validation/validation-plan.js";
import { resolvePreviewUrl } from "../../../domain/validation/preview-url.js";
import { describeLimit } from "../../../domain/validation/browser-limits.js";
import { isCheckStep } from "../../../domain/validation/step-words.js";
import { BLANK_PAGE_SCRIPT, EvidenceCamera, now, VIEWPORT } from "./evidence-camera.js";

const MIN_STEP_TIMEOUT_MS = 1000;
/** GitHub issue 47. The wait between two reads of an expectText step. */
const EXPECT_TEXT_POLL_MS = 250;
/** DI-21.616. The least time a settling page gets, because an idle network says nothing about its timers. */
const SETTLE_FLOOR_MS = 500;
const FINAL_SCREENSHOT_TIMEOUT_MS = 30_000;

type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;

/**
 * Issue #44, DI-21.69. Whether the next click or fill waits for the page to take input. A goto or
 * a reload sets it, and the first click or fill after it clears it.
 */
interface ReadyState {
  pending: boolean;
  selector: string | undefined;
}

/**
 * Issue #44, DI-21.68. A step that ran out of its limit. Its message is the readable reason.
 * `locator` is true when the step's own locator timed out, not a page load or the ready wait.
 */
class StepTimeoutError extends Error {
  constructor(
    message: string,
    readonly limitMs: number,
    readonly selector: string | null,
    readonly locator = false,
  ) {
    super(message);
    this.name = "StepTimeoutError";
  }
}

/** Issue #44, DI-21.68. Turns a Playwright timeout into a sentence that the proof pack can show. */
const inTime = async <T>(call: Promise<T>, sentence: string, selector: string | null, limitMs: number): Promise<T> => {
  try {
    return await call;
  } catch (error) {
    if (error instanceof errors.TimeoutError) throw new StepTimeoutError(sentence, limitMs, selector, selector !== null);
    throw error;
  }
};

/** A Playwright strict-mode violation: the selector matched more than one element. */
const isStrictModeViolation = (error: unknown): boolean =>
  error instanceof Error && /strict mode violation/i.test(error.message);

/**
 * docs/specs/by-eye-criteria-and-selector-recheck.md. The selector-only failure of one failed step,
 * or null when the step failed for another reason.
 */
const selectorFailureOf = (step: BrowserStep, index: number, error: unknown): BrowserSelectorFailure | null => {
  if (step.action === "expectHidden") return null;
  if (!("selector" in step)) return null;
  if (isStrictModeViolation(error)) return { index, action: step.action, selector: step.selector, kind: "strict_mode" };
  if (error instanceof StepTimeoutError && error.locator) {
    return { index, action: step.action, selector: step.selector, kind: "timeout" };
  }
  return null;
};

/** A wait of at most `limitMs` that ends by `deadline`, and never less than the floor. */
const capped = (limitMs: number, deadline: number): number =>
  Math.max(MIN_STEP_TIMEOUT_MS, Math.min(limitMs, deadline - now()));

/** The selector a step acts on, or null. */
const selectorOf = stepSelectorOf;

/** Keep only the first line of a Playwright error. It drops stack noise from the assertion log. */
const redact = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n")[0] ?? message;
};

/**
 * Resolves one goto path against the preview base URL. The plan parser rejects a path that can
 * leave the preview origin. This control repeats the check at the moment of use, because a
 * defence in depth control must not trust the parser.
 */
export const resolveGotoUrl = (scenarioBaseUrl: string, requestedPath: string): string =>
  resolvePreviewUrl(scenarioBaseUrl, requestedPath);

/** The largest number of requests one step detail names. The step result keeps every one. */
const MAX_NAMED_REQUESTS = 10;

const describeRequests = (requests: BrowserControlledRequest[]): string => {
  const named = requests.slice(0, MAX_NAMED_REQUESTS).map((request) => {
    const how =
      request.effect === "held"
        ? request.autoReleased
          ? " (released by the hold limit)"
          : ""
        : ` (${request.failedWith === "network" ? "network error" : String(request.failedWith)})`;
    return `${request.method} ${request.url}${how}`;
  });
  const more = requests.length > MAX_NAMED_REQUESTS ? `, and ${requests.length - MAX_NAMED_REQUESTS} more` : "";
  return `${named.join(", ")}${more}`;
};

/**
 * docs/specs/browser-network-control.md. Holds or fails the requests of one page that match a URL
 * glob. It never invents a response body: a held request goes on to the real backend, and a
 * failed request gets an empty body or a network error.
 */
class NetworkControl {
  private holds: Array<{ pattern: string; handler: (route: Route) => Promise<void> }> = [];
  private readonly pending = new Set<() => void>();
  private readonly held = new Set<Request>();

  constructor(
    private readonly page: Page,
    private readonly holdLimitMs: number,
    /** Called with the method and the URL of each request before Factoree makes it fail. */
    private readonly onFail: (request: string) => void,
  ) {}

  async hold(pattern: string): Promise<BrowserControlledRequest[]> {
    const requests: BrowserControlledRequest[] = [];
    const handler = async (route: Route): Promise<void> => {
      const request = route.request();
      const record: BrowserControlledRequest = {
        method: request.method(),
        url: request.url(),
        effect: "held",
        autoReleased: false,
        failedWith: null,
      };
      requests.push(record);
      this.held.add(request);
      await new Promise<void>((resolve) => {
        const release = (): void => {
          clearTimeout(timer);
          this.pending.delete(release);
          resolve();
        };
        // A plan can never stall a run: a held request releases itself after the hold limit.
        const timer = setTimeout(() => {
          record.autoReleased = true;
          release();
        }, this.holdLimitMs);
        this.pending.add(release);
      });
      this.held.delete(request);
      // Fallback, not continue: a failRequest registered before this hold still applies.
      await route.fallback().catch(() => undefined);
    };
    await this.page.route(pattern, handler);
    this.holds.push({ pattern, handler });
    return requests;
  }

  /** True while a hold keeps the request from the backend. */
  readonly isHeld = (request: Request): boolean => this.held.has(request);

  /** Stops every hold, then lets each held request go on. Returns the number it released. */
  async release(): Promise<number> {
    const holds = this.holds;
    this.holds = [];
    for (const hold of holds) {
      await this.page.unroute(hold.pattern, hold.handler).catch(() => undefined);
    }
    const releases = [...this.pending];
    for (const release of releases) release();
    return releases.length;
  }

  async fail(pattern: string, status: FailRequestStatus): Promise<BrowserControlledRequest[]> {
    const requests: BrowserControlledRequest[] = [];
    await this.page.route(pattern, async (route) => {
      const request = route.request();
      requests.push({
        method: request.method(),
        url: request.url(),
        effect: "failed",
        autoReleased: false,
        failedWith: status,
      });
      this.onFail(`${request.method()} ${request.url()}`);
      if (status === "network") {
        await route.abort("failed").catch(() => undefined);
      } else {
        await route.fulfill({ status, body: "" }).catch(() => undefined);
      }
    });
    return requests;
  }
}

/**
 * Drives a real Chromium browser against an exposed preview URL. This
 * folder is the only place of the worker that imports Playwright. SDD section 14
 * keeps the provider SDK out of core workflow policy.
 */
export class PlaywrightBrowserDriver implements BrowserDriver {
  readonly name = "playwright";

  /** The hold limit is a constructor value only so that a driver test need not wait 30 seconds. */
  constructor(private readonly holdLimitMs: number = HOLD_LIMIT_MS) {}

  async run(scenario: BrowserScenario): Promise<BrowserRunResult> {
    const { signal } = scenario;
    // A function, not a narrowed property: the signal can fire during any await below.
    const aborted = (): boolean => signal?.aborted === true;
    // Issue #44, DI-21.71. A stop before the launch starts no browser.
    signal?.throwIfAborted();
    const tempDir = await mkdtemp(path.join(tmpdir(), "factoree-browser-"));
    let browser: Browser | undefined;
    let context: BrowserContext | undefined;
    let control: NetworkControl | undefined;
    // Issue #44, DI-21.71. A stop closes the browser, so the pending Playwright call rejects at once.
    const onAbort = (): void => {
      void browser?.close().catch(() => undefined);
    };

    const consoleLines: string[] = [];
    const network: BrowserNetworkEntry[] = [];
    const faults: FaultSignal[] = [];
    const caught: Array<Promise<void>> = [];
    const artifacts: BrowserArtifact[] = [];
    const steps: BrowserStepResult[] = [];
    let failureReason: string | null = null;
    let selectorFailure: BrowserSelectorFailure | null = null;
    let pageHtml: string | null = null;
    let blankPage: boolean | null = null;

    try {
      browser = await chromium.launch({ headless: true });
      signal?.addEventListener("abort", onAbort, { once: true });
      signal?.throwIfAborted();
      context = await browser.newContext({
        viewport: { ...VIEWPORT },
        // docs/specs/repository-setup-and-services.md. The cookies and the local storage of the
        // account the entry signs in as.
        ...(scenario.storageState === undefined
          ? {}
          : { storageState: JSON.parse(scenario.storageState) as StorageState }),
      });
      if (scenario.captureTrace) {
        await context.tracing.start({ screenshots: true, snapshots: true });
      }

      const page = await context.newPage();
      // DI-21.616. A host other than the preview says nothing about the app.
      const previewOrigin = new URL(scenario.baseUrl).origin;
      page.on("console", (message) => {
        consoleLines.push(`${message.type()}: ${message.text()}`);
        if (message.type() !== "error" || !page.url().startsWith(`${previewOrigin}/`)) return;
        // docs/specs/caught-crash.md. React, Vue and Angular write an error that they catch to the
        // console as an error object. A plain message is no crash. A page that is gone answers nothing.
        const route = routeOf(page.url());
        for (const argument of message.args()) {
          caught.push(
            argument
              .evaluate((value: unknown) => (value instanceof Error && typeof value.stack === "string" ? `${value.name}: ${value.message}` : null))
              .then((error) => {
                if (error !== null) faults.push({ kind: "caught_error", route, message: error });
              })
              .catch(() => undefined),
          );
        }
      });
      // DI-21.616. A step that Factoree makes fail says nothing about the app.
      const injected = new Set<string>();
      page.on("pageerror", (error) => {
        faults.push({ kind: "page_error", route: routeOf(page.url()), message: `${error.name}: ${error.message}` });
      });
      page.on("response", (response) => {
        const method = response.request().method();
        const url = response.url();
        const status = response.status();
        network.push({ method, url, status });
        if (status >= 500 && !injected.has(`${method} ${url}`) && url.startsWith(`${previewOrigin}/`)) {
          faults.push({ kind: "server_error", route: routeOf(url), method, status });
        }
      });
      // A request that fails as a network error has no response. A failRequest with `network`
      // makes one, and the network evidence must show it.
      page.on("requestfailed", (request) => {
        network.push({ method: request.method(), url: request.url(), status: null });
      });
      control = new NetworkControl(page, this.holdLimitMs, (request) => injected.add(request));
      const videoPath = path.join(tempDir, "video.webm");
      const camera = new EvidenceCamera(page, {
        videoPath: scenario.captureVideo ? videoPath : null,
        mark: scenario.markChecks !== false,
        isHeld: control.isHeld,
        warn: (message) => consoleLines.push(`driver: ${message}`),
      });
      const controlledSteps: Array<{ result: BrowserStepResult; url: string }> = [];

      // Issue #44, DI-21.68. Each step gets the fixed step limit, and no step runs past the
      // scenario limit. A share of the Run budget per step gave one step 8 minutes.
      // docs/specs/clear-visual-evidence.md. The waits of the camera do not count.
      const scenarioEnd = now() + scenario.timeoutMs;
      const ready: ReadyState = { pending: false, selector: scenario.readySelector };

      let stopped = false;
      let failedStep: BrowserStep | null = null;
      for (let index = 0; index < scenario.steps.length; index += 1) {
        const step = scenario.steps[index]!;
        if (stopped || aborted()) {
          steps.push({ index, action: step.action, passed: false, detail: "not run" });
          continue;
        }
        if (!isCheckStep(step) && step.action !== "screenshot") await camera.endOfState();
        const deadline = scenarioEnd + camera.spentMs;
        const leftMs = deadline - now();
        if (leftMs <= 0) {
          const message = `The scenario reached its limit of ${describeLimit(scenario.timeoutMs)} before this step.`;
          steps.push({ index, action: step.action, passed: false, detail: message });
          failureReason = message;
          stopped = true;
          continue;
        }
        const stepTimeoutMs = capped(scenario.stepTimeoutMs, deadline);
        scenario.onStep?.({ kind: "started", index, action: step.action, selector: selectorOf(step), limitMs: stepTimeoutMs });
        try {
          if (step.action === "holdRequest" || step.action === "failRequest") {
            const requests =
              step.action === "holdRequest"
                ? await control.hold(step.url)
                : await control.fail(step.url, step.status);
            const result: BrowserStepResult = { index, action: step.action, passed: true, detail: "", requests };
            steps.push(result);
            controlledSteps.push({ result, url: step.url });
            await camera.afterStep(step);
            continue;
          }
          if (step.action === "releaseRequests") {
            const released = await control.release();
            steps.push({
              index,
              action: step.action,
              passed: true,
              detail: `Released ${released} held ${released === 1 ? "request" : "requests"}.`,
            });
            await camera.afterStep(step);
            continue;
          }
          let detail: string;
          if (step.action === "screenshot") {
            const bytes = await inTime(
              camera.picture(stepTimeoutMs, scenario.steps.slice(index + 1)),
              `The screenshot "${step.name}" did not finish within ${describeLimit(stepTimeoutMs)}.`,
              null,
              stepTimeoutMs,
            );
            artifacts.push({ kind: "screenshot", name: step.name, contentType: "image/png", bytes });
            detail = `Captured a screenshot named "${step.name}".`;
          } else {
            detail = await this.runStep(page, step, scenario.baseUrl, stepTimeoutMs, ready, () => scenarioEnd + camera.spentMs, camera);
          }
          steps.push({ index, action: step.action, passed: true, detail });
          await camera.afterStep(step);
        } catch (error) {
          const message = redact(error);
          steps.push({ index, action: step.action, passed: false, detail: message });
          failureReason = message;
          stopped = true;
          failedStep = step;
          camera.failedAt(step);
          selectorFailure = aborted() ? null : selectorFailureOf(step, index, error);
          if (error instanceof StepTimeoutError && !aborted()) {
            scenario.onStep?.({ kind: "timed_out", index, action: step.action, selector: error.selector, limitMs: error.limitMs });
          }
        }
      }
      if (scenario.settleMs !== undefined && !aborted()) {
        await page.waitForLoadState("networkidle", { timeout: scenario.settleMs }).catch(() => undefined);
        await page.waitForTimeout(SETTLE_FLOOR_MS).catch(() => undefined);
      }
      await Promise.all(caught);
      // Issue #44, DI-21.71. A stopped scenario proves nothing, so it returns no result.
      signal?.throwIfAborted();

      // Rule 7: a failure while capturing the final screenshot must not mask
      // the real failure reason. The scenario result still returns.
      try {
        const finalScreenshotBytes = await camera.picture(FINAL_SCREENSHOT_TIMEOUT_MS, []);
        artifacts.push({
          kind: "screenshot",
          name: "final",
          contentType: "image/png",
          bytes: finalScreenshotBytes,
        });
      } catch (error) {
        consoleLines.push(`driver: failed to capture the final screenshot: ${redact(error)}`);
      }
      try {
        blankPage = (await page.evaluate<unknown>(BLANK_PAGE_SCRIPT)) === true;
      } catch (error) {
        consoleLines.push(`driver: failed to read whether the page is blank: ${redact(error)}`);
      }
      // docs/specs/by-eye-criteria-and-selector-recheck.md. The validator corrects a selector from
      // the real markup, so a selector-only failure keeps the page HTML.
      if (selectorFailure !== null) {
        try {
          pageHtml = await page.content();
        } catch (error) {
          consoleLines.push(`driver: failed to read the page HTML: ${redact(error)}`);
        }
      }

      // A hold lasts until a release step or the end of the scenario.
      await control.release();
      for (const { result, url } of controlledSteps) {
        const requests = result.requests ?? [];
        const verb = result.action === "holdRequest" ? "Held" : "Failed";
        result.detail =
          requests.length === 0
            ? `No request matched ${url}.`
            : `${verb} ${requests.length} ${requests.length === 1 ? "request" : "requests"} that match ${url}: ${describeRequests(requests)}.`;
      }

      if (scenario.captureTrace) {
        const tracePath = path.join(tempDir, "trace.zip");
        // Rule 4: a stop failure or a read failure must not reject run(). Every other capture
        // failure is caught here too. Record the loss and continue.
        try {
          await context.tracing.stop({ path: tracePath });
          const traceBytes = await readFile(tracePath);
          artifacts.push({
            kind: "trace",
            name: "trace",
            contentType: "application/zip",
            bytes: new Uint8Array(traceBytes),
          });
        } catch (error) {
          consoleLines.push(`driver: failed to read the trace file: ${redact(error)}`);
        }
      }

      if (scenario.captureVideo) {
        // Rule 4: a read failure must not reject run(). Record the loss and continue.
        try {
          await camera.finish(failedStep);
          artifacts.push({ kind: "video", name: "video", contentType: "video/webm", bytes: new Uint8Array(await readFile(videoPath)) });
        } catch (error) {
          consoleLines.push(`driver: failed to read the video file: ${redact(error)}`);
        }
      }
      signal?.throwIfAborted();

      return {
        passed: steps.every((step) => step.passed),
        steps,
        consoleLines,
        network,
        artifacts,
        failureReason,
        selectorFailure,
        pageHtml,
        blankPage,
        faults,
      };
    } finally {
      signal?.removeEventListener("abort", onAbort);
      await control?.release();
      await context?.close().catch(() => undefined);
      if (browser) {
        await browser.close().catch(() => undefined);
      }
      await rm(tempDir, { recursive: true, force: true });
    }
  }

  async signIn(input: BrowserSignIn): Promise<BrowserSignInResult> {
    const { signal } = input;
    signal?.throwIfAborted();
    const browser = await chromium.launch({ headless: true });
    const onAbort = (): void => {
      void browser.close().catch(() => undefined);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      signal?.throwIfAborted();
      const context = await browser.newContext();
      const page = await context.newPage();
      // DI-21.16. Each step gets what is left of the budget, not an equal share. The first fill on
      // a cold app waits for the first page load, and an equal share of 60 s over five steps gave
      // it 12 s: the anthology setup failed `fill #email` on a correct selector.
      // DI-21.68. The step limit of a browser check does not cap a sign-in step: the 60 s deadline
      // already bounds the whole sign-in, once per account per pass, and a cap brings back the
      // DI-21.16 failure on a cold first page load.
      const deadline = now() + input.timeoutMs;
      const ready: ReadyState = { pending: false, selector: input.readySelector };
      for (let index = 0; index < input.steps.length; index += 1) {
        const remainingMs = Math.max(MIN_STEP_TIMEOUT_MS, deadline - now());
        try {
          await this.runStep(page, input.steps[index]!, input.baseUrl, remainingMs, ready, () => deadline, null);
        } catch (error) {
          signal?.throwIfAborted();
          return { signedIn: false, failedStep: index + 1, reason: redact(error) };
        }
      }
      return { signedIn: true, storageState: JSON.stringify(await context.storageState()) };
    } finally {
      signal?.removeEventListener("abort", onAbort);
      await browser.close().catch(() => undefined);
    }
  }

  /**
   * Issue #44, DI-21.69. Waits until a loaded page takes input: the `load` event and network idle,
   * which only bound the wait, and the repository's ready selector, which fails the step.
   */
  private async waitUntilReady(page: Page, ready: ReadyState, stepTimeoutMs: number, deadline: number): Promise<void> {
    const settled = now() + stepTimeoutMs;
    await page.waitForLoadState("load", { timeout: stepTimeoutMs }).catch(() => undefined);
    await page
      .waitForLoadState("networkidle", { timeout: Math.max(MIN_STEP_TIMEOUT_MS, settled - now()) })
      .catch(() => undefined);
    if (ready.selector === undefined) return;
    const timeoutMs = capped(stepTimeoutMs, deadline);
    try {
      await page.locator(ready.selector).first().waitFor({ state: "visible", timeout: timeoutMs });
    } catch (error) {
      if (!(error instanceof errors.TimeoutError)) throw error;
      throw new StepTimeoutError(
        `The page never became ready: the preview.readySelector \`${ready.selector}\` never became visible within ${describeLimit(timeoutMs)}.`,
        timeoutMs,
        ready.selector,
      );
    }
  }

  private async runStep(
    page: Page,
    step: BrowserStep,
    baseUrl: string,
    timeoutMs: number,
    ready: ReadyState,
    /** The scenario deadline, or the sign-in deadline. No wait runs past it. */
    deadlineOf: () => number,
    /** Null for a sign-in, which leaves no evidence. */
    camera: EvidenceCamera | null,
  ): Promise<string> {
    if (isInteraction(step)) {
      if (ready.pending) {
        await this.waitUntilReady(page, ready, timeoutMs, deadlineOf());
        ready.pending = false;
        // The click or fill takes its own step limit, inside what is left of the deadline.
        timeoutMs = capped(timeoutMs, deadlineOf());
      }
      await camera?.beforeAction(step);
    }
    const deadline = deadlineOf();
    // Issue #44, DI-21.68. A timeout fails the step with a sentence the proof pack can show, not
    // the Playwright call log.
    const limit = describeLimit(timeoutMs);
    // A step that names a selector times out on its own locator.
    const timed = <T>(call: Promise<T>, sentence: string, selector: string | null): Promise<T> => inTime(call, sentence, selector, timeoutMs);
    switch (step.action) {
      case "goto": {
        const url = resolveGotoUrl(baseUrl, step.path);
        await timed(page.goto(url, { timeout: timeoutMs }), `The page \`${step.path}\` did not load within ${limit}.`, null);
        ready.pending = true;
        return `Opened ${step.path}.`;
      }
      case "click": {
        await timed(
          page.locator(step.selector).click({ timeout: timeoutMs }),
          `The selector \`${step.selector}\` never matched an element that takes a click within ${limit}.`,
          step.selector,
        );
        return `Clicked ${step.selector}.`;
      }
      case "fill": {
        await timed(
          page.locator(step.selector).fill(step.value, { timeout: timeoutMs }),
          `The selector \`${step.selector}\` never matched an editable element within ${limit}.`,
          step.selector,
        );
        return `Filled ${step.selector} with the given value.`;
      }
      case "press": {
        await timed(
          page.locator(step.selector).press(step.key, { timeout: timeoutMs }),
          `The selector \`${step.selector}\` never matched an element that takes a key within ${limit}.`,
          step.selector,
        );
        return `Pressed ${step.key} on ${step.selector}.`;
      }
      case "select": {
        await timed(
          page.locator(step.selector).selectOption(step.value, { timeout: timeoutMs }),
          `The selector \`${step.selector}\` never matched a select element with the option "${step.value}" within ${limit}.`,
          step.selector,
        );
        return `Selected "${step.value}" in ${step.selector}.`;
      }
      case "reload": {
        await timed(page.reload({ timeout: timeoutMs }), `The page did not reload within ${limit}.`, null);
        ready.pending = true;
        return "Reloaded the page.";
      }
      case "expectText": {
        const locator = page.locator(step.selector);
        const started = now();
        const end = Math.min(started + timeoutMs, deadline);
        // The element must contain the text. An exact match failed the FAC-47 footer, which
        // showed the version beside other text. A plan that needs exact text picks a selector
        // that holds only that text.
        const trimmedExpected = step.text.replace(/\s+/g, " ").trim();
        const read = async (): Promise<string> =>
          ((await timed(
            locator.textContent({ timeout: Math.max(1, end - now()) }),
            `The selector \`${step.selector}\` never matched within ${limit}.`,
            step.selector,
          )) ?? "")
            .replace(/\s+/g, " ")
            .trim();
        // GitHub issue 47, docs/specs/check-faults.md. The text of an asynchronous state appears
        // after the element does, so the step reads it again until it holds the text or the step
        // limit ends, as Playwright's toContainText does.
        let actual = await read();
        while (!actual.includes(trimmedExpected) && now() + EXPECT_TEXT_POLL_MS < end) {
          await page.waitForTimeout(EXPECT_TEXT_POLL_MS);
          actual = await read();
        }
        if (!actual.includes(trimmedExpected)) {
          throw new Error(
            `Expected ${step.selector} to contain text "${trimmedExpected}", but after ${describeLimit(now() - started)} it held "${actual}".`,
          );
        }
        return `Confirmed ${step.selector} holds the expected text.`;
      }
      case "expectVisible": {
        try {
          await timed(
            page.locator(step.selector).waitFor({ state: "visible", timeout: timeoutMs }),
            `The selector \`${step.selector}\` never became visible within ${limit}.`,
            step.selector,
          );
        } catch (error) {
          // A strict-mode violation keeps its own words: the selector matched more than one element.
          if (error instanceof StepTimeoutError || isStrictModeViolation(error)) throw error;
          throw new Error(`Expected ${step.selector} to be visible, but it was not.`);
        }
        return `Confirmed ${step.selector} is visible.`;
      }
      case "expectHidden": {
        // DI-21.698. One hidden match beside a visible one does not hide the visible one.
        const visible = page.locator(step.selector).filter({ visible: true });
        await visible
          .first()
          .waitFor({ state: "hidden", timeout: timeoutMs })
          .catch(async (error: unknown) => {
            if (page.isClosed() || (await visible.count()) === 0) throw error;
            throw new Error(`Expected ${step.selector} not to be shown, but it was still visible after ${limit}.`);
          });
        return `Confirmed ${step.selector} is not shown.`;
      }
      case "screenshot":
        throw new Error("The screenshot step runs through the camera, not runStep.");
      case "holdRequest":
      case "releaseRequests":
      case "failRequest":
        throw new Error(`The ${step.action} step runs through the network control, not runStep.`);
      default: {
        const exhaustive: never = step;
        throw new Error(`Unknown browser step action: ${JSON.stringify(exhaustive)}.`);
      }
    }
  }
}
