import type { ActionPolicy } from "~/domain/policy/action-policy.js";
import type { RegistryMapping } from "~/domain/products/registry-mappings.js";
import type { EgressFacts } from "~/domain/runs/egress.js";
import { guardAgainstForbiddenMaterial } from "~/domain/runs/implementer-input.js";
import {
  USER_VALIDATOR_PLAN_CORRECTION_VERSION,
  USER_VALIDATOR_PROMPT_VERSION,
  USER_VALIDATOR_SELECTOR_RECHECK_VERSION,
  USER_VALIDATOR_NOT_PROVEN_VERSION,
  renderNotProvenPrompt,
  type NotProvenPromptFields,
  renderPlanCorrectionPrompt,
  renderSelectorRecheckPrompt,
  renderUserValidatorPrompt,
  type SelectorRecheckPromptFields,
  type ValidatorTargetLines,
} from "~/prompts/user-validator.js";
import type { ValidationAssertion } from "~/domain/validation/validation-contract.js";
import { planKindForMethod } from "~/domain/validation/validation-plan.js";

export interface BuildUserValidatorInput {
  goal: string;
  validationContract: string;
  primaryRepositoryPath: string;
  planPath: string;
  previewBaseUrl: string | null;
  actionPolicy: ActionPolicy;
  /** Non-production Project test secrets only. See SDD section 30. */
  projectTestSecrets: Record<string, string>;
  /** docs/specs/repository-setup-and-services.md. The account names of the config. */
  accounts?: string[];
  /** docs/specs/repository-setup-and-services.md. The fakes of the running stack. */
  fakes?: ReadonlyArray<{ service: string; name: string }>;
  /** docs/specs/work-item-images-and-links.md. One line per image file of the check sprite. */
  imageFiles?: string[];
  /** docs/specs/egress-honesty-and-issue-status.md. The allow list facts of the check sprite. */
  egress?: EgressFacts | null;
  /** docs/specs/change-sets.md, DI-21.147. The targets of a change set. Absent for one target. */
  targets?: ValidatorTargetLines[];
  /** DI-21.147. The target a `set` entry runs against, or null. */
  setServer?: string | null;
  /** GitHub issue 93, DI-21.192. The proven verify commands of a run with one target. */
  verifyCommands?: ReadonlyArray<{ name: string; run: string }>;
  /** docs/specs/pr-proof.md. True when Factoree did not run the verify commands in this sandbox. */
  verifyNotRun?: boolean;
  /** docs/specs/proof-without-a-page.md. The probes of the repository, each with its description. */
  probes?: ReadonlyArray<{ name: string; description: string }>;
  /**
   * docs/specs/registry-mapping.md. The registry mappings of the product. Empty or absent when it
   * has none, and the prompt then holds no section for them.
   */
  registryMappings?: readonly RegistryMapping[];
}

export interface UserValidatorInput {
  prompt: string;
  promptVersion: string;
  environment: Record<string, string>;
}

/** docs/specs/qa-sweep.md. The two entry kinds that need the running app and no command: `http` and `browser`. */
export const PAGE_ENTRY_RULES: readonly string[] = [
  'An "http" entry: { "assertionId": string, "kind": "http", "requests": [request, ...], "as"?: string, "poll"?: { "timeoutSeconds": number, "intervalSeconds": number } }. Each request is { "method": "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD", "path": string, "headers": { string: string }, "body": string | null, "expectStatus": number, "expectBodyContains": string | null }.',
  "An http entry holds 1 to 5 requests, sent in order. Each request before the last is a setup request, such as the POST that creates what the check reads, and must answer its expectStatus. The last request is the check.",
  'The requests of an http entry are anonymous, and one request does not get the cookies that another one receives. "as" names an account, and each request then sends the cookies of its sign-in. An endpoint that needs a sign-in needs "as". Never write a cookie or a token into a header. When the app keeps its sign-in outside cookies, use a browser entry.',
  'With "poll", Factoree sends the check again every intervalSeconds (at least 1) until its status and body match, or timeoutSeconds (at most 120) ends. Use it for a criterion that names a wait, such as "once the round trip completes".',
  "expectBodyContains holds the value the criterion names, not a serialisation detail it does not name.",
  'A selector names an element by its role, label, text or data-testid, never by a styling class.',
  'A "browser" entry: { "assertionId": string, "kind": "browser", "steps": [...] }. The first step is a goto. Only holdRequest and failRequest steps may come before it, so they match the requests the page makes on load. An optional "as": string names the account the entry starts signed in as. Each step is exactly one of:',
  '- { "action": "goto", "path": "/" } with a path relative to the preview',
  '- { "action": "click", "selector": string }',
  '- { "action": "fill", "selector": string, "value": string }',
  '- { "action": "press", "selector": string, "key": string } presses a key on the element, such as "Enter", "Escape" or "Control+S"',
  '- { "action": "select", "selector": string, "value": string } selects the option of a select element with that value or that label',
  '- { "action": "reload" }',
  '- { "action": "expectText", "selector": string, "text": string } passes when the element contains the text. It waits up to the step limit for the text to appear, so an asynchronous state needs no extra wait',
  '- { "action": "expectVisible", "selector": string } waits up to the step limit for the element to become visible',
  '- { "action": "expectHidden", "selector": string } passes when no visible element matches, and waits up to the step limit for the element to go. An expectText or expectVisible step on the same page must come before it. A statement that something is removed or is not shown needs this step: a check of the rest of the page also passes when the thing is still there',
  '- { "action": "screenshot", "name": string }',
  '- { "action": "holdRequest", "url": "**/api/configs" } holds each request of the page whose URL matches the glob until a releaseRequests step, or for at most 30 seconds. A glob may name any host, such as "https://api.example.com/v1/**" or "**/graphql". It matches the URL only, never the body. An expectText, expectVisible or screenshot step must follow before the release',
  '- { "action": "releaseRequests" } lets every held request go on to the backend',
  '- { "action": "failRequest", "url": "**/api/configs", "status": 500 } answers each matching request with that status (400 to 599) and an empty body, or with a network error when "status" is "network"',
  'To check a loading state, use holdRequest. To check an error state, use failRequest. A url is a glob with * and **, never a regular expression. No step can invent a response body.',
];

/**
 * Describes the JSON shape `renderUserValidatorPrompt` asks the validator to write. It names every
 * field, because a step kind alone leaves the model to guess them. The FAC-40 live run wrote
 * `{ "type": "goto", "url": "/" }`, and the parser refused every step. The example parses with
 * `parseValidationPlan`, and a unit test holds that.
 */
export const PLAN_SCHEMA = [
  'The document is one JSON object: { "version": 1, "entries": [...] }.',
  "Each entry names the assertionId of one Validation Contract assertion, and one kind.",
  ...PAGE_ENTRY_RULES,
  'A "command" entry: { "assertionId": string, "kind": "command", "command": { "run": string, "expectExitCode": number, "expectOutputContains"?: string }, "setup"?: [{ "command": string }, ...], "poll"?: { "timeoutSeconds": number, "intervalSeconds": number } }. Use it for a test or a command assertion.',
  "A command check passes only when the exit code equals expectExitCode and the output, stdout and stderr together, holds expectOutputContains. Set expectOutputContains to the text the criterion names, so a tool that prints an error and exits 0 does not pass.",
  "For a test runner, set expectOutputContains to a text that the runner prints only when at least one test ran and passed, such as its summary line. Never copy the test name or the filter from the command: many runners print no name of a passed test, and some print the filter when no test matches it. Never expect a number of tests, such as \"pass 1\": some runners, such as `node --test`, count each test file as a test, also when no test in it matches the filter. When a runner prints the name of each passed test, run the test file without a name filter and expect the test name.",
  'Each "setup" command (at most 4) runs once, in order, before the check, and must exit 0. With "poll", Factoree runs the check again every intervalSeconds (at least 1) until both match, or timeoutSeconds (at most 120) ends.',
  'A "probe" entry: { "assertionId": string, "kind": "probe", "probe": string, "input": string, "expectOutputContains": string, "setup"?: [step, ...], "poll"?: { "timeoutSeconds": number, "intervalSeconds": number } }. It runs the named probe of the repository with "input" in $FACTOREE_PROBE_INPUT, as a command entry with expectExitCode 0. Each setup step (at most 4) is an http request as above or { "command": string }. Use it for a test or a command assertion that observes the state of a service: trigger with the setup steps, wait with "poll", observe with the probe. Name only a probe the Probes section lists.',
  "Each expect step asserts only the state that its criterion names. A step for a criterion about filters does not also assert a row status the criterion does not mention.",
  "Cover every automated assertion of the Validation Contract with exactly one entry. Write no other key.",
  "",
  `Example: ${JSON.stringify({
    version: 1,
    entries: [
      {
        assertionId: "VAL-UI-001",
        kind: "browser",
        steps: [
          { action: "goto", path: "/" },
          { action: "expectText", selector: "footer", text: "v0.1.0" },
          { action: "screenshot", name: "footer" },
        ],
      },
      { assertionId: "VAL-TEST-001", kind: "command", command: { run: "npm test", expectExitCode: 0 } },
    ],
  })}`,
].join("\n");

/** docs/specs/change-sets.md, DI-21.147. The rule a change set adds to the plan schema. */
const SET_PLAN_SCHEMA_RULE =
  'In this change set every entry also holds "target": the owner/repo name of the target it checks, or "set" where the Targets section allows it. ' +
  'For example: { "assertionId": "VAL-UI-001", "kind": "browser", "target": "acme/web", "steps": [...] }.';

/**
 * SDD section 34 mirrors this builder for the User Validator. It assembles the fresh-context
 * prompt and rejects forbidden material through the one shared guard.
 */
export const buildUserValidatorInput = (input: BuildUserValidatorInput): UserValidatorInput => {
  guardAgainstForbiddenMaterial(input.projectTestSecrets);

  return {
    prompt: renderUserValidatorPrompt({
      goal: input.goal,
      validationContract: input.validationContract,
      primaryRepositoryPath: input.primaryRepositoryPath,
      planPath: input.planPath,
      previewBaseUrl: input.previewBaseUrl,
      actionPolicy: input.actionPolicy.describe(),
      planSchema: input.targets === undefined ? PLAN_SCHEMA : `${PLAN_SCHEMA}\n\n${SET_PLAN_SCHEMA_RULE}`,
      accounts: input.accounts ?? [],
      fakes: (input.fakes ?? []).map((fake) => `${fake.name}, answered by the compose service "${fake.service}"`),
      imageFiles: input.imageFiles ?? [],
      egress: input.egress ?? null,
      ...(input.targets === undefined ? {} : { targets: input.targets, setServer: input.setServer ?? null }),
      ...((input.verifyCommands ?? []).length === 0 ? {} : { verifyCommands: [...(input.verifyCommands ?? [])] }),
      ...(input.verifyNotRun === true ? { verifyNotRun: true } : {}),
      probes: (input.probes ?? []).map((probe) => `${probe.name}: ${probe.description}`),
      registryMappings: input.registryMappings ?? [],
    }),
    promptVersion: USER_VALIDATOR_PROMPT_VERSION,
    environment: { ...input.projectTestSecrets },
  };
};

export interface BuildPlanCorrectionInput {
  /** Every reason Factoree rejected the first plan for, already redacted. */
  reasons: string[];
  /** The assertions of the frozen contract. The validator already holds them. */
  assertions: ReadonlyArray<Pick<ValidationAssertion, "id" | "method">>;
  planPath: string;
}

export interface PlanCorrection {
  prompt: string;
  promptVersion: string;
}

/**
 * DI-15.23. The correction message of the one correction round. A resumed session receives it
 * alone. A fresh session receives it after the normal prompt, so its prompt version names both.
 */
export const buildPlanCorrection = (input: BuildPlanCorrectionInput): PlanCorrection => ({
  prompt: renderPlanCorrectionPrompt({
    reasons: input.reasons,
    assertions: input.assertions.map((assertion) => {
      const kind = planKindForMethod(assertion.method);
      return kind === null
        ? `${assertion.id}: frozen method "${assertion.method}". No automated check can answer it, so the plan holds no entry for it.`
        : `${assertion.id}: frozen method "${assertion.method}". Its entry must be a "${kind}" check.`;
    }),
    planPath: input.planPath,
  }),
  promptVersion: USER_VALIDATOR_PLAN_CORRECTION_VERSION,
});

/**
 * docs/specs/by-eye-criteria-and-selector-recheck.md. The message of the one selector re-check of
 * an attempt. A resumed session receives it alone. A fresh session receives it after the normal
 * prompt, so its prompt version names both.
 */
export const buildSelectorRecheck = (fields: SelectorRecheckPromptFields): PlanCorrection => ({
  prompt: renderSelectorRecheckPrompt(fields),
  promptVersion: USER_VALIDATOR_SELECTOR_RECHECK_VERSION,
});

/**
 * docs/specs/proof-without-a-page.md. The message of the one Not proven round of a run. A fresh
 * session receives it after the normal prompt, so its prompt version names both.
 */
export const buildNotProvenRound = (fields: NotProvenPromptFields): PlanCorrection => ({
  prompt: renderNotProvenPrompt(fields),
  promptVersion: USER_VALIDATOR_NOT_PROVEN_VERSION,
});
