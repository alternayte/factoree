import type { FaultSignal } from "./fault-signals.js";
import type { BrowserStep } from "./validation-plan.js";

/**
 * A browser scenario for one validation run. SDD section 37 fixes the
 * order: start preview, wait for readiness, expose the service, execute
 * Playwright, capture required evidence. This type feeds step 4.
 */
export interface BrowserScenario {
  /** The exposed preview URL. Every `goto` path is resolved against it. */
  baseUrl: string;
  steps: BrowserStep[];
  /** SDD section 37. The driver records these only when the frozen assertion requires them. */
  captureVideo: boolean;
  captureTrace: boolean;
  /**
   * docs/specs/clear-visual-evidence.md. False: no screenshot outlines a checked element, because the
   * scenario checks nothing. Absent: each one does.
   */
  markChecks?: boolean | undefined;
  /** Issue #44, DI-21.68. The limit of the whole scenario. A step never runs past it. */
  timeoutMs: number;
  /** Issue #44, DI-21.68. The limit of one step. */
  stepTimeoutMs: number;
  /**
   * Issue #44, DI-21.69. `preview.readySelector` of the repository. After a page load, the first
   * click or fill waits until it is visible, for an app whose handlers attach after the markup.
   */
  readySelector?: string | undefined;
  /** Issue #44, DI-21.71. A stop closes the browser, and `run` rejects with the abort reason. */
  signal?: AbortSignal | undefined;
  /** Issue #44, DI-21.70. Called when a step starts and when a step times out, for the worker log. */
  onStep?: ((event: BrowserStepEvent) => void) | undefined;
  /**
   * docs/specs/repository-setup-and-services.md. The browser state of a signed-in account, as the
   * driver's `signIn` returned it. The scenario then starts signed in. Absent starts anonymous.
   */
  storageState?: string | undefined;
  /**
   * docs/specs/qa-sweep.md, DI-21.616. How long the page may go on after its last step, so an error
   * that the last step caused is recorded. Absent: the scenario ends at once.
   */
  settleMs?: number | undefined;
}

/** docs/specs/repository-setup-and-services.md. One sign-in of one account. */
export interface BrowserSignIn {
  baseUrl: string;
  steps: BrowserStep[];
  /** DI-21.16. One deadline for every step, not a share per step. */
  timeoutMs: number;
  /** Issue #44, DI-21.69. As in `BrowserScenario`. */
  readySelector?: string | undefined;
  /** Issue #44, DI-21.71. As in `BrowserScenario`. */
  signal?: AbortSignal | undefined;
}

/** Issue #44, DI-21.70. One step event of a running scenario. */
export interface BrowserStepEvent {
  kind: "started" | "timed_out";
  /** Counts from 0, as `BrowserStepResult.index`. */
  index: number;
  action: string;
  /** The selector of a click, fill, expectText or expectVisible step, or the ready selector. Null otherwise. */
  selector: string | null;
  /** The time the step had, in milliseconds. */
  limitMs: number;
}

export type BrowserSignInResult =
  | { signedIn: true; storageState: string }
  /** `failedStep` counts from 1. The check step is the step after the last sign-in step. */
  | { signedIn: false; failedStep: number; reason: string };

/**
 * docs/specs/browser-network-control.md. One request a holdRequest or a failRequest step
 * affected, so the proof shows which call the step changed.
 */
export interface BrowserControlledRequest {
  method: string;
  url: string;
  effect: "held" | "failed";
  /** For a held request: true when the hold limit released it, not a releaseRequests step. */
  autoReleased: boolean;
  /** For a failed request: the HTTP status it got, or `network`. Null for a held request. */
  failedWith: number | "network" | null;
}

export interface BrowserStepResult {
  index: number;
  action: string;
  passed: boolean;
  /** One readable line. It becomes the assertion log. */
  detail: string;
  /** The requests a holdRequest or a failRequest step affected. Absent for every other step. */
  requests?: BrowserControlledRequest[];
}

export interface BrowserArtifact {
  kind: "screenshot" | "video" | "trace";
  name: string;
  contentType: string;
  bytes: Uint8Array;
}

export interface BrowserNetworkEntry {
  method: string;
  url: string;
  status: number | null;
}

/**
 * docs/specs/by-eye-criteria-and-selector-recheck.md. A step that failed only on its selector: a
 * Playwright strict-mode violation, or a locator timeout on `click`, `fill`, `press`, `select`,
 * `expectVisible` or `expectText`. The wait for `preview.readySelector` is no such failure.
 */
export interface BrowserSelectorFailure {
  /** Counts from 0, as `BrowserStepResult.index`. */
  index: number;
  action: "click" | "fill" | "press" | "select" | "expectVisible" | "expectText";
  selector: string;
  kind: "strict_mode" | "timeout";
}

export interface BrowserRunResult {
  passed: boolean;
  steps: BrowserStepResult[];
  consoleLines: string[];
  network: BrowserNetworkEntry[];
  artifacts: BrowserArtifact[];
  /** Null when every step passed. */
  failureReason: string | null;
  /** Set when the scenario failed only on a selector. Absent or null otherwise. */
  selectorFailure?: BrowserSelectorFailure | null;
  /**
   * The page HTML at the end of a scenario that failed only on a selector, so the validator can
   * correct the selector from the real markup. Absent or null otherwise.
   */
  pageHtml?: string | null;
  /**
   * True when the final page shows no text and no image, canvas, svg or video with a size, as a
   * single-page app shows when its data or its script failed. Absent or null when the driver could
   * not read the page.
   */
  blankPage?: boolean | null;
  /**
   * docs/specs/qa-sweep.md, DI-21.616. The page errors and the responses of 500 or more, in order.
   * They change no step result.
   */
  faults?: FaultSignal[];
}

/**
 * The port for a browser assertion. An adapter drives a real browser
 * against the exposed preview URL and returns the evidence SDD section 37
 * allows. Core workflow policy depends on this port only, never on a
 * provider SDK.
 */
export interface BrowserDriver {
  readonly name: string;
  run(scenario: BrowserScenario): Promise<BrowserRunResult>;
  /** Runs the sign-in steps in a fresh browser and returns its storage state. */
  signIn(input: BrowserSignIn): Promise<BrowserSignInResult>;
}
