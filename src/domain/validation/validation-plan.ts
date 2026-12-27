import { z } from "zod";
import { verifyEnvironmentProblem, type VerifyCommandText } from "~/domain/validation/verify-command-rule.js";
import type { ValidationContract, ValidationMethod } from "~/domain/validation/validation-contract.js";
import { isPreviewRelativePath } from "~/domain/validation/preview-url.js";

export type PlanEntryKind = "http" | "browser" | "command" | "probe";

export interface HttpPlanRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";
  /** Begins with `/`. It is joined to the exposed preview base URL. */
  path: string;
  headers: Record<string, string>;
  body: string | null;
  expectStatus: number;
  expectBodyContains: string | null;
}

/**
 * docs/specs/check-faults.md, GitHub issue 48. The poll of the check request: Factoree sends it
 * again until its status and body match, or the timeout ends.
 */
export interface HttpPoll {
  timeoutSeconds: number;
  intervalSeconds: number;
}

/** docs/specs/check-faults.md. The most requests one http entry holds, setup requests included. */
export const HTTP_ENTRY_MAX_REQUESTS = 5;
export const HTTP_POLL_MAX_SECONDS = 120;

export type BrowserStep =
  | { action: "goto"; path: string }
  | { action: "click"; selector: string }
  | { action: "fill"; selector: string; value: string }
  /** docs/specs/qa-sweep.md. Presses a key, such as `Enter` or `Control+S`, on the element. */
  | { action: "press"; selector: string; key: string }
  /** docs/specs/qa-sweep.md. Selects the option of a select element with this value or this label. */
  | { action: "select"; selector: string; value: string }
  | { action: "reload" }
  | { action: "expectText"; selector: string; text: string }
  | { action: "expectVisible"; selector: string }
  /** DI-21.698. Passes when no visible element matches. A check of what the page shows comes before it. */
  | { action: "expectHidden"; selector: string }
  | { action: "screenshot"; name: string }
  | { action: "holdRequest"; url: string }
  | { action: "releaseRequests" }
  | { action: "failRequest"; url: string; status: FailRequestStatus };

/**
 * docs/specs/browser-network-control.md. An HTTP error status, or `network` for a request that
 * fails as a network error. DI-20.01: a status below 400 is no failure, and a 2xx with an empty
 * body would be a made-up response.
 */
export type FailRequestStatus = number | "network";

/** docs/specs/browser-network-control.md. A held request releases itself after this time. */
export const HOLD_LIMIT_MS = 30_000;

/** The steps that check the page. A hold must be followed by one of them before its release. */
const CHECK_ACTIONS: ReadonlySet<BrowserStep["action"]> = new Set(["expectText", "expectVisible", "expectHidden", "screenshot"]);

/**
 * docs/specs/browser-network-control.md. The reason a request URL pattern is refused, or null for
 * a URL glob. A glob begins with `*` or names an http or https URL. A character that only a
 * regular expression needs is refused, so a reviewer reads the pattern at a glance. DI-20.01.
 */
export const requestGlobProblem = (url: string): string | null => {
  if (!/^(\*|https?:\/\/)/.test(url)) {
    return "must be a URL glob that begins with *, http:// or https://, such as **/api/configs";
  }
  if (/[\^$\\()|[\]+\s]/.test(url)) {
    return "is a regular expression or holds a character a URL glob does not use. Use * and ** only";
  }
  return null;
};

/** The selector a browser step acts on, or null for a step with none. */
export const stepSelectorOf = (step: BrowserStep): string | null => ("selector" in step ? step.selector : null);

/** True for a step that acts on the page as a person does. */
export const isInteraction = (step: BrowserStep): boolean =>
  step.action === "click" || step.action === "fill" || step.action === "press" || step.action === "select";

/** Skips a quoted string that starts at `start`, and returns the index after its closing quote. */
const skipQuoted = (text: string, start: number): number => {
  const quote = text[start];
  let index = start + 1;
  while (index < text.length && text[index] !== quote) index += text[index] === "\\" ? 2 : 1;
  return index + 1;
};

/** Splits a Playwright selector chain on `>>`, outside quotes and brackets. */
const chainParts = (selector: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let index = 0;
  while (index < selector.length) {
    const char = selector[index]!;
    if (char === '"' || char === "'") {
      index = skipQuoted(selector, index);
      continue;
    }
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "[" || char === "(") depth += 1;
    if (char === "]" || char === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && selector.startsWith(">>", index)) {
      parts.push(selector.slice(start, index));
      index += 2;
      start = index;
      continue;
    }
    index += 1;
  }
  parts.push(selector.slice(start));
  return parts;
};

const CLASS_NAME_START = /[A-Za-z_\-\\\u00a0-\uffff]/;

/** True when a CSS selector holds a class selector (`.name`) or a `class` attribute selector. */
const cssHoldsClass = (css: string): boolean => {
  let index = 0;
  while (index < css.length) {
    const char = css[index]!;
    if (char === '"' || char === "'") {
      index = skipQuoted(css, index);
      continue;
    }
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "[") {
      const name = /^\s*(?:[\w-]*\|)?([\w-]+)/.exec(css.slice(index + 1));
      if (name?.[1]?.toLowerCase() === "class") return true;
      // The value of an attribute selector is no selector, so a dot in it is no class.
      index += 1;
      while (index < css.length && css[index] !== "]") {
        index = css[index] === '"' || css[index] === "'" ? skipQuoted(css, index) : index + 1;
      }
      index += 1;
      continue;
    }
    if (char === "." && CLASS_NAME_START.test(css[index + 1] ?? "")) return true;
    index += 1;
  }
  return false;
};

/**
 * docs/specs/by-eye-criteria-and-selector-recheck.md. True when a Playwright selector selects by a
 * styling class: a CSS class selector (`.name`), a `class` attribute selector, or an XPath
 * `@class`. A text, role, label or test id engine part holds no CSS, so its text is never read as
 * a class.
 */
export const selectsByClass = (selector: string): boolean =>
  chainParts(selector).some((raw) => {
    const part = raw.trim();
    const engine = /^([A-Za-z][\w-]*(?::[\w-]+)?)\s*=/.exec(part);
    if (engine !== null) {
      const name = engine[1]!.toLowerCase();
      const body = part.slice(engine[0].length);
      if (name === "css") return cssHoldsClass(body);
      if (name === "xpath") return /@class\b/.test(body);
      return false;
    }
    if (part.startsWith("//") || part.startsWith("..")) return /@class\b/.test(part);
    if (part.startsWith('"') || part.startsWith("'")) return false;
    return cssHoldsClass(part);
  });

/** The reason the plan rules give for a step that selects by a styling class. */
export const classSelectorReason = (assertionId: string, stepNumber: number, selector: string): string =>
  `The Validation Plan browser entry for "${assertionId}" selects \`${selector}\` at step ${String(stepNumber)} by a ` +
  "styling class. Select by role, label, text or data-testid instead, such as " +
  '`role=button[name="Save"]`, `[aria-label="Email"]`, `text=Order saved` or `[data-testid="timeline"]`: ' +
  "markup classes change on every repair.";

export interface CommandPlanEntry {
  run: string;
  expectExitCode: number;
  /**
   * docs/specs/proof-without-a-page.md. A text the output, stdout and stderr together, must hold.
   * Absent in a plan of an older run, which checks the exit code alone.
   */
  expectOutputContains?: string | undefined;
}

/** docs/specs/proof-without-a-page.md. A setup command of a command or probe entry. It must exit 0. */
export interface CommandSetupStep {
  command: string;
}

/** docs/specs/proof-without-a-page.md. A setup step of a probe entry: an http request or a command. */
export type ProbeSetupStep = HttpPlanRequest | CommandSetupStep;

export const isCommandSetupStep = (step: ProbeSetupStep): step is CommandSetupStep => "command" in step;

/** docs/specs/proof-without-a-page.md. The most setup steps one command or probe entry holds. */
export const COMMAND_SETUP_MAX_STEPS = 4;

/** docs/specs/proof-without-a-page.md. The environment variable a probe reads its input from. */
export const PROBE_INPUT_VARIABLE = "FACTOREE_PROBE_INPUT";

/**
 * docs/specs/change-sets.md, DI-21.147. The target an entry of a change set runs against: the
 * `owner/repo` name of one target, or `set` for the wired group of the run. Absent for one target.
 */
type EntryTarget = { target?: string | undefined };

/**
 * docs/specs/qa-sweep.md, DI-21.616. True for the check of a fault: a browser or http entry that
 * fails when the app breaks, and an http entry that takes each status below 500. Only a frozen check
 * holds it.
 */
type FaultEntry = { failOnFault?: true | undefined };

export type ValidationPlanEntry =
  | ({
      assertionId: string;
      kind: "http";
      /** The check request: the last request of the entry. */
      request: HttpPlanRequest;
      /** docs/specs/check-faults.md. The setup requests, in order, before the check. Absent when none. */
      setup?: HttpPlanRequest[] | undefined;
      poll?: HttpPoll | undefined;
      /** DI-21.708. The account whose cookies each request of the entry sends. */
      as?: string | undefined;
    } & EntryTarget & FaultEntry)
  | ({
      assertionId: string;
      kind: "browser";
      steps: BrowserStep[];
      /** docs/specs/repository-setup-and-services.md. The account the entry starts signed in as. */
      as?: string | undefined;
    } & EntryTarget & FaultEntry)
  | ({
      assertionId: string;
      kind: "command";
      command: CommandPlanEntry;
      /** docs/specs/proof-without-a-page.md. Commands that run once, in order, before the check. */
      setup?: CommandSetupStep[] | undefined;
      /** docs/specs/proof-without-a-page.md. Runs the check again until it matches or the timeout ends. */
      poll?: HttpPoll | undefined;
    } & EntryTarget)
  | ({
      assertionId: string;
      kind: "probe";
      /** The name of a probe of `.factoree/config.yaml`. */
      probe: string;
      /** The value of $FACTOREE_PROBE_INPUT. */
      input: string;
      expectOutputContains: string;
      setup?: ProbeSetupStep[] | undefined;
      poll?: HttpPoll | undefined;
    } & EntryTarget);

/** docs/specs/change-sets.md, DI-21.147. The value of `target` that names the wired group of the run. */
export const SET_TARGET = "set";

/**
 * docs/specs/change-sets.md, DI-21.147. What an entry of a change set may name. Each target lists
 * its accounts. `setServer` is the target a `set` entry runs against, or null when no entry may
 * name the set.
 */
export interface PlanTargetRules {
  targets: ReadonlyArray<{ repository: string; accounts: readonly string[] }>;
  setServer: string | null;
}

/** The target an entry runs against, in its canonical case, or null when it names none of them. */
export const servedTargetOf = (target: string | undefined, rules: PlanTargetRules): string | null => {
  if (target === undefined) return null;
  if (target.trim().toLowerCase() === SET_TARGET) return rules.setServer;
  return rules.targets.find((candidate) => candidate.repository.toLowerCase() === target.trim().toLowerCase())?.repository ?? null;
};

export interface ValidationPlan {
  version: 1;
  entries: ValidationPlanEntry[];
}

export class ValidationPlanInvalidError extends Error {
  /**
   * Every reason Factoree rejected the plan for, in plan order. The message joins them. DI-15.23:
   * the correction prompt names each one, so one correction round can repair them all.
   */
  readonly reasons: string[];

  constructor(reasons: string | string[]) {
    const list = typeof reasons === "string" ? [reasons] : reasons;
    super(list.join(" "));
    this.name = "ValidationPlanInvalidError";
    this.reasons = list;
  }
}

/** The plan entry kind one frozen method needs, or null when the method needs none. */
export const planKindForMethod = (method: ValidationMethod): PlanEntryKind | null => {
  switch (method) {
    case "http":
      return "http";
    case "browser":
      return "browser";
    case "command":
    case "test":
      // docs/specs/proof-without-a-page.md. A probe entry also serves these methods.
      return "command";
    case "code_review":
    case "manual":
      return null;
  }
};

const httpRequestSchema = z
  .object({
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]),
    path: z.string().min(1),
    headers: z.record(z.string(), z.string()),
    body: z.string().nullable(),
    expectStatus: z.number().int(),
    expectBodyContains: z.string().nullable(),
  })
  .strict();

/**
 * docs/specs/repository-setup-and-services.md. The steps an account signs in with: the page steps
 * of a plan, without network control and without a screenshot.
 */
export const signInStepSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("goto"), path: z.string().min(1) }).strict(),
  z.object({ action: z.literal("click"), selector: z.string().min(1) }).strict(),
  z.object({ action: z.literal("fill"), selector: z.string().min(1), value: z.string() }).strict(),
  z.object({ action: z.literal("reload") }).strict(),
  z.object({ action: z.literal("expectText"), selector: z.string().min(1), text: z.string() }).strict(),
  z.object({ action: z.literal("expectVisible"), selector: z.string().min(1) }).strict(),
]);

/** The step that proves an account is signed in. */
export const signedInCheckSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("expectText"), selector: z.string().min(1), text: z.string() }).strict(),
  z.object({ action: z.literal("expectVisible"), selector: z.string().min(1) }).strict(),
]);

const browserStepSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("goto"), path: z.string().min(1) }).strict(),
  z.object({ action: z.literal("click"), selector: z.string().min(1) }).strict(),
  z
    .object({ action: z.literal("fill"), selector: z.string().min(1), value: z.string() })
    .strict(),
  z.object({ action: z.literal("press"), selector: z.string().min(1), key: z.string().min(1).max(40) }).strict(),
  z.object({ action: z.literal("select"), selector: z.string().min(1), value: z.string() }).strict(),
  z.object({ action: z.literal("reload") }).strict(),
  z
    .object({ action: z.literal("expectText"), selector: z.string().min(1), text: z.string() })
    .strict(),
  z.object({ action: z.literal("expectVisible"), selector: z.string().min(1) }).strict(),
  z.object({ action: z.literal("expectHidden"), selector: z.string().min(1) }).strict(),
  z.object({ action: z.literal("screenshot"), name: z.string().min(1) }).strict(),
  z.object({ action: z.literal("holdRequest"), url: z.string().min(1) }).strict(),
  z.object({ action: z.literal("releaseRequests") }).strict(),
  z
    .object({
      action: z.literal("failRequest"),
      url: z.string().min(1),
      status: z.union([z.number().int().min(400).max(599), z.literal("network")]),
    })
    .strict(),
]);

const commandPlanEntrySchema = z
  .object({ run: z.string().min(1), expectExitCode: z.number().int(), expectOutputContains: z.string().min(1).optional() })
  .strict();

const commandSetupStepSchema = z.object({ command: z.string().min(1) }).strict();

const httpPollSchema = z
  .object({ timeoutSeconds: z.number().int().min(1).max(HTTP_POLL_MAX_SECONDS), intervalSeconds: z.number().int().min(1).max(HTTP_POLL_MAX_SECONDS) })
  .strict();

/**
 * docs/specs/check-faults.md. An http entry with `requests`, 1 to 5 of them, of which the last is
 * the check; or the older shape with one `request`. Both parse to the check request and its setup.
 */
const httpPlanEntrySchema = z
  .object({
    assertionId: z.string().min(1),
    kind: z.literal("http"),
    request: httpRequestSchema.optional(),
    requests: z.array(httpRequestSchema).min(1).max(HTTP_ENTRY_MAX_REQUESTS).optional(),
    // The parsed shape keeps the setup requests here, so a stored plan parses again.
    setup: z.array(httpRequestSchema).max(HTTP_ENTRY_MAX_REQUESTS - 1).optional(),
    poll: httpPollSchema.optional(),
    as: z.string().min(1).optional(),
    target: z.string().min(1).optional(),
    failOnFault: z.literal(true).optional(),
  })
  .strict()
  .superRefine((entry, context) => {
    if ((entry.request === undefined) === (entry.requests === undefined)) {
      context.addIssue({ code: "custom", message: 'an http entry holds exactly one of "request" or "requests"' });
    }
    if (entry.requests !== undefined && entry.setup !== undefined) {
      context.addIssue({ code: "custom", message: 'an http entry with "requests" holds no "setup"' });
    }
  })
;

type ParsedHttpEntry = z.infer<typeof httpPlanEntrySchema>;

/** docs/specs/check-faults.md. The check request is the last request; the ones before it are the setup. */
const normalizeHttpEntry = ({ request, requests, setup: stored, poll, ...rest }: ParsedHttpEntry): ValidationPlanEntry => {
  const all = requests ?? [...(stored ?? []), request!];
  const setup = all.slice(0, -1);
  return {
    ...rest,
    request: all.at(-1)!,
    ...(setup.length === 0 ? {} : { setup }),
    ...(poll === undefined ? {} : { poll }),
  };
};

const planEntrySchema = z.discriminatedUnion("kind", [
  httpPlanEntrySchema,
  z
    .object({
      assertionId: z.string().min(1),
      kind: z.literal("browser"),
      steps: z.array(browserStepSchema),
      as: z.string().min(1).optional(),
      target: z.string().min(1).optional(),
      failOnFault: z.literal(true).optional(),
    })
    .strict(),
  z
    .object({
      assertionId: z.string().min(1),
      kind: z.literal("command"),
      command: commandPlanEntrySchema,
      setup: z.array(commandSetupStepSchema).max(COMMAND_SETUP_MAX_STEPS).optional(),
      poll: httpPollSchema.optional(),
      target: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      assertionId: z.string().min(1),
      kind: z.literal("probe"),
      probe: z.string().min(1),
      input: z.string(),
      expectOutputContains: z.string().min(1),
      setup: z.array(z.union([commandSetupStepSchema, httpRequestSchema])).max(COMMAND_SETUP_MAX_STEPS).optional(),
      poll: httpPollSchema.optional(),
      target: z.string().min(1).optional(),
    })
    .strict(),
]);

const planSchema = z
  .object({
    version: z.literal(1),
    entries: z.array(planEntrySchema),
  })
  .strict();

const describeIssue = (issue: z.core.$ZodIssue): string => {
  const path = issue.path.length === 0 ? "the document" : issue.path.join(".");
  const keys = issue.code === "unrecognized_keys" ? ` (${issue.keys.join(", ")})` : "";
  return `${path}: ${issue.message}${keys}`;
};

const fail = (message: string): never => {
  throw new ValidationPlanInvalidError(message);
};

/**
 * DI-21.688. The reasons to send a valid plan back once, before any check runs: a test check that
 * expects a text of its own command, such as the test name in the filter. The rule reads the plan
 * alone. A plan that keeps the text after the correction still runs.
 */
export const copiedOutputReasons = (plan: ValidationPlan, contract: ValidationContract): string[] => {
  const tests = new Set(contract.assertions.filter((assertion) => assertion.method === "test").map((assertion) => assertion.id));
  return plan.entries.flatMap((entry) => {
    if (entry.kind !== "command" || !tests.has(entry.assertionId)) return [];
    const expected = entry.command.expectOutputContains;
    if (expected === undefined || !entry.command.run.includes(expected)) return [];
    return [
      `The Validation Plan entry for "${entry.assertionId}" expects the output "${expected}", which it copied from its own command. ` +
        "Many test runners print no name of a passed test, and some print the filter when no test matches it. " +
        "Expect a text that the runner prints only when at least one test ran and passed, such as its summary line.",
    ];
  });
};

/**
 * Parses the plan text the fresh validator session wrote and checks it against the frozen
 * contract. SDD section 25: the plan may add steps and may never change the contract.
 */
export const parseValidationPlan = (
  text: string,
  contract: ValidationContract,
  /** docs/specs/repository-setup-and-services.md. The account names the config defines. */
  accounts: readonly string[] = [],
  /**
   * docs/specs/change-sets.md, DI-21.147. The targets of a change set. Each entry then names its
   * target, and `as` names an account of that target. Absent for a run with one target.
   */
  rules?: PlanTargetRules,
  /**
   * GitHub issue 93, DI-21.192. The verify commands of a run with one target. A command entry that
   * runs the tool of one must set the variables it sets. Absent or empty: no such rule.
   */
  verifyCommands: readonly VerifyCommandText[] = [],
  /** docs/specs/proof-without-a-page.md. The probe names the repository defines. */
  probes: readonly string[] = [],
): ValidationPlan => {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch (error) {
    fail(`The Validation Plan is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }

  const parsed = planSchema.safeParse(document);
  if (!parsed.success) {
    const detail = parsed.error.issues.map(describeIssue).join("; ");
    return fail(`The Validation Plan does not match the plan schema: ${detail}`);
  }

  const plan: ValidationPlan = {
    ...parsed.data,
    entries: parsed.data.entries.map((entry) => (entry.kind === "http" ? normalizeHttpEntry(entry) : entry)),
  };
  const assertionsById = new Map(contract.assertions.map((assertion) => [assertion.id, assertion]));
  const seen = new Set<string>();
  // DI-15.23. Every entry is checked, and every reason is kept, so the validator learns all of
  // them at once. The rules are those of SDD section 25, unchanged.
  const reasons: string[] = [];

  for (const entry of plan.entries) {
    const assertion = assertionsById.get(entry.assertionId);
    if (assertion === undefined) {
      reasons.push(
        `The Validation Plan holds an entry for "${entry.assertionId}", which names no ` +
          "assertion of the frozen Validation Contract.",
      );
      continue;
    }

    if (seen.has(entry.assertionId)) {
      reasons.push(`The Validation Plan holds more than one entry for "${entry.assertionId}".`);
    }
    seen.add(entry.assertionId);

    const requiredKind = planKindForMethod(assertion.method);
    if (requiredKind === null) {
      reasons.push(
        `The Validation Plan holds an entry for "${entry.assertionId}", whose frozen method ` +
          `"${assertion.method}" cannot be automated. The plan cannot claim to automate a ` +
          "manual or a code_review assertion.",
      );
      continue;
    }
    if (entry.kind !== requiredKind && !(entry.kind === "probe" && requiredKind === "command")) {
      reasons.push(
        `The Validation Plan entry for "${entry.assertionId}" is a "${entry.kind}" check, but ` +
          `the frozen method "${assertion.method}" requires a "${requiredKind}" check.`,
      );
    }

    // DI-21.147. In a change set an entry names its target, and signs in as an account of it.
    let entryAccounts = accounts;
    if (rules !== undefined) {
      const served = servedTargetOf(entry.target, rules);
      const names = rules.targets.map((target) => target.repository);
      if (served === null) {
        reasons.push(
          entry.target === undefined
            ? `The Validation Plan entry for "${entry.assertionId}" names no target. Set "target" to one of: ${[...names, ...(rules.setServer === null ? [] : [SET_TARGET])].join(", ")}.`
            : entry.target.trim().toLowerCase() === SET_TARGET
              ? `The Validation Plan entry for "${entry.assertionId}" names the set, but this run has no wired pair that a set entry can run against. Name one target: ${names.join(", ")}.`
              : `The Validation Plan entry for "${entry.assertionId}" names the target "${entry.target}", which is not a target of this run. The targets are: ${names.join(", ")}.`,
        );
      }
      entryAccounts = rules.targets.find((target) => target.repository === served)?.accounts ?? [];
    }

    // DI-21.616. A page error in another part of the page must not change the result of a normal check.
    if ("failOnFault" in entry && entry.failOnFault === true && assertion.check === undefined) {
      reasons.push(`The Validation Plan entry for "${entry.assertionId}" holds failOnFault, which only Factoree sets.`);
    }

    if ((entry.kind === "browser" || entry.kind === "http") && entry.as !== undefined && !entryAccounts.includes(entry.as)) {
      reasons.push(
        `The Validation Plan ${entry.kind} entry for "${entry.assertionId}" signs in as "${entry.as}", which ` +
          (entryAccounts.length === 0
            ? "is not an account. The repository defines no account, so leave out as."
            : `is not an account. The accounts are: ${entryAccounts.join(", ")}.`),
      );
    }

    if (entry.kind === "browser") {
      // docs/specs/browser-network-control.md. A holdRequest or a failRequest may come before the
      // first goto, because a request the page makes on load must be matched before it starts.
      const first = entry.steps.find((step) => step.action !== "holdRequest" && step.action !== "failRequest");
      if (entry.steps.length === 0) {
        reasons.push(`The Validation Plan browser entry for "${entry.assertionId}" holds no step.`);
      } else if (first?.action !== "goto") {
        reasons.push(
          `The Validation Plan browser entry for "${entry.assertionId}" must begin with a ` +
            "goto step. Only holdRequest and failRequest steps may come before it.",
        );
      }
      const hasExpectation = entry.steps.some((step) => step.action.startsWith("expect"));
      if (entry.steps.length > 0 && !hasExpectation && entry.failOnFault !== true) {
        reasons.push(
          `The Validation Plan browser entry for "${entry.assertionId}" asserts nothing. It ` +
            "must hold at least one step whose action begins with expect.",
        );
      }
      // docs/specs/browser-network-control.md. A request pattern is a URL glob, and a hold must be
      // checked before its release, because a hold that checks nothing proves nothing.
      entry.steps.forEach((step, index) => {
        if (step.action !== "holdRequest" && step.action !== "failRequest") return;
        const problem = requestGlobProblem(step.url);
        if (problem !== null) {
          reasons.push(
            `The Validation Plan browser entry for "${entry.assertionId}" holds the ${step.action} url ` +
              `"${step.url}", which ${problem}.`,
          );
        }
        if (step.action !== "holdRequest") return;
        let checked = false;
        for (const later of entry.steps.slice(index + 1)) {
          if (later.action === "releaseRequests") break;
          if (CHECK_ACTIONS.has(later.action)) {
            checked = true;
            break;
          }
        }
        if (!checked) {
          reasons.push(
            `The Validation Plan browser entry for "${entry.assertionId}" holds "${step.url}" at step ` +
              `${index + 1}, but no expectText, expectVisible, expectHidden or screenshot step follows before the ` +
              "release. A hold that checks nothing proves nothing.",
          );
        }
      });
      // DI-21.698. A page that is not there yet holds no element, so an expectHidden proves nothing
      // before a check of what the page shows.
      let shown = false;
      entry.steps.forEach((step, index) => {
        if (step.action === "goto" || step.action === "reload") shown = false;
        if (step.action === "expectText" || step.action === "expectVisible") shown = true;
        if (step.action === "expectHidden" && !shown) {
          reasons.push(
            `The Validation Plan browser entry for "${entry.assertionId}" holds expectHidden at step ${index + 1}, but no ` +
              "expectText or expectVisible step comes before it on that page. A page that did not load yet also hides the element.",
          );
        }
      });
      // docs/specs/by-eye-criteria-and-selector-recheck.md. A styling class changes on every
      // repair, so a check that selects by one fails on markup, not on behaviour.
      entry.steps.forEach((step, index) => {
        const selector = stepSelectorOf(step);
        if (selector !== null && selectsByClass(selector)) {
          reasons.push(classSelectorReason(entry.assertionId, index + 1, selector));
        }
      });
      // A goto path resolves against the exposed preview base URL. A protocol-relative path
      // replaces the origin, so an assertion can drive a foreign host and still report PASS.
      for (const step of entry.steps) {
        if (step.action === "goto" && !isPreviewRelativePath(step.path)) {
          reasons.push(
            `The Validation Plan browser entry for "${entry.assertionId}" holds the goto path ` +
              `"${step.path}", which is not a relative preview path. A path must begin with a ` +
              "single slash, and the character after that slash must be neither a slash nor a " +
              "backslash.",
          );
        }
      }
    }

    // docs/specs/proof-without-a-page.md. A probe entry names a probe the repository defines.
    if (entry.kind === "probe" && !probes.includes(entry.probe)) {
      reasons.push(
        `The Validation Plan probe entry for "${entry.assertionId}" names the probe "${entry.probe}", which ` +
          (probes.length === 0
            ? "is not a probe. The repository defines no probe, so use a command entry."
            : `is not a probe. The probes are: ${probes.join(", ")}.`),
      );
    }
    const requests =
      entry.kind === "http"
        ? [...(entry.setup ?? []), entry.request]
        : entry.kind === "probe"
          ? (entry.setup ?? []).filter((step): step is HttpPlanRequest => !isCommandSetupStep(step))
          : [];
    for (const request of requests) {
      if (isPreviewRelativePath(request.path)) continue;
      reasons.push(
        `The Validation Plan http entry for "${entry.assertionId}" holds the path ` +
          `"${request.path}", which is not a relative preview path. A path must begin ` +
          "with a single slash, and the character after that slash must be neither a slash nor " +
          "a backslash.",
      );
    }
  }

  // DI-21.192. A change set has commands of several targets, each with its own environment.
  if (rules === undefined) {
    for (const entry of plan.entries) {
      if (entry.kind !== "command") continue;
      // DI-21.615. No agent wrote a frozen check, so none can correct it.
      if (assertionsById.get(entry.assertionId)?.check !== undefined) continue;
      const problem = verifyEnvironmentProblem(entry.assertionId, entry.command.run, verifyCommands);
      if (problem !== null) reasons.push(problem);
    }
  }

  if (reasons.length > 0) throw new ValidationPlanInvalidError(reasons);

  return plan;
};

/** A browser entry of a parsed plan. */
export type BrowserPlanEntry = Extract<ValidationPlanEntry, { kind: "browser" }>;

/** The entry with every selector blanked, so two entries compare on everything else. */
const withoutSelectors = (entry: BrowserPlanEntry): string =>
  JSON.stringify({
    ...entry,
    steps: entry.steps.map((step) => (stepSelectorOf(step) === null ? step : { ...step, selector: "" })),
  });

/**
 * docs/specs/by-eye-criteria-and-selector-recheck.md. Checks the corrected entry of a selector
 * re-check against the entry that failed. It may change only `selector` fields, and it must change
 * at least one: a re-check must not weaken what the check asserts. A new selector follows the plan
 * rule on styling classes.
 */
export const checkSelectorCorrection = (
  original: BrowserPlanEntry,
  candidate: unknown,
): { entry: BrowserPlanEntry } | { problem: string } => {
  const parsed = planEntrySchema.safeParse(candidate);
  if (!parsed.success) {
    return { problem: `the corrected entry does not match the plan schema: ${parsed.error.issues.map(describeIssue).join("; ")}` };
  }
  const entry = parsed.data;
  if (entry.kind !== "browser") return { problem: `the corrected entry is a "${entry.kind}" check, not a "browser" check` };
  // The original passed the same schema, so both serialise their keys in one order.
  const baseline = planEntrySchema.parse(original) as BrowserPlanEntry;
  if (withoutSelectors(entry) !== withoutSelectors(baseline)) {
    return { problem: "the corrected entry changes more than its selector fields" };
  }
  if (JSON.stringify(entry) === JSON.stringify(baseline)) {
    return { problem: "the corrected entry changes no selector" };
  }
  const classStep = entry.steps.findIndex((step) => {
    const selector = stepSelectorOf(step);
    return selector !== null && selectsByClass(selector);
  });
  if (classStep !== -1) {
    return { problem: classSelectorReason(entry.assertionId, classStep + 1, stepSelectorOf(entry.steps[classStep]!)!) };
  }
  return { entry };
};

/** A JSON text of a value with sorted object keys and no undefined field, so two entries compare on content. */
const canonicalJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`);
  return `{${entries.join(",")}}`;
};

/** The rules the plan of a Not proven round is parsed with, as `parseValidationPlan` takes them. */
export interface PlanParseRules {
  accounts: readonly string[];
  rules?: PlanTargetRules | undefined;
  verifyCommands: readonly VerifyCommandText[];
  probes: readonly string[];
}

/**
 * docs/specs/proof-without-a-page.md. Checks the plan the validator wrote in the one Not proven
 * round against the stored plan. The round may rewrite only the Not proven entries: each keeps its
 * `assertionId`, may change any other field to a kind the frozen method allows, and every other
 * entry must stay as stored. At least one Not proven entry must change. It answers the merged plan
 * and the rewritten entries, or the problem Factoree rejected the round for.
 */
export const checkNotProvenRewrite = (
  stored: ValidationPlan,
  candidateText: string,
  contract: ValidationContract,
  notProven: readonly string[],
  rules: PlanParseRules,
): { plan: ValidationPlan; rewritten: ValidationPlanEntry[] } | { problem: string } => {
  let candidate: ValidationPlan;
  try {
    candidate = parseValidationPlan(candidateText, contract, rules.accounts, rules.rules, rules.verifyCommands, rules.probes);
  } catch (error) {
    if (error instanceof ValidationPlanInvalidError) return { problem: error.message };
    throw error;
  }
  const open = new Set(notProven);
  const before = new Map(stored.entries.map((entry) => [entry.assertionId, entry]));
  const after = new Map(candidate.entries.map((entry) => [entry.assertionId, entry]));
  const changedOthers: string[] = [];
  for (const [id, entry] of before) {
    if (open.has(id)) continue;
    const next = after.get(id);
    if (next === undefined || canonicalJson(next) !== canonicalJson(entry)) changedOthers.push(id);
  }
  for (const id of after.keys()) {
    if (!before.has(id) && !open.has(id)) changedOthers.push(id);
  }
  if (changedOthers.length > 0) {
    return {
      problem:
        `the plan changes ${changedOthers.map((id) => `"${id}"`).join(", ")}, which ${changedOthers.length === 1 ? "is" : "are"} not Not proven. ` +
        "The round may rewrite only the Not proven entries, because every other check already proved its criterion",
    };
  }
  const missing = notProven.filter((id) => !after.has(id));
  if (missing.length > 0) {
    return { problem: `the plan holds no entry for ${missing.map((id) => `"${id}"`).join(", ")}. Keep each assertionId` };
  }
  const rewritten = notProven
    .map((id) => after.get(id)!)
    .filter((entry) => {
      const old = before.get(entry.assertionId);
      return old === undefined || canonicalJson(old) !== canonicalJson(entry);
    });
  if (rewritten.length === 0) return { problem: "the plan rewrites no Not proven entry" };
  return { plan: { ...stored, entries: stored.entries.map((entry) => after.get(entry.assertionId) ?? entry) }, rewritten };
};
