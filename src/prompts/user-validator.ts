import type { EgressFacts } from "~/domain/runs/egress.js";
import type { RegistryMapping } from "~/domain/products/registry-mappings.js";
import { registryMappingsBody } from "./registry-mappings.js";
import { imageFilesBody } from "./context-files.js";
import { egressBody } from "./egress.js";

/** SDD section 56 requires prompt versioning. Change this value whenever the template below changes. */
export const USER_VALIDATOR_PROMPT_VERSION = "user-validator@21";

export interface UserValidatorPromptFields {
  goal: string;
  validationContract: string;
  primaryRepositoryPath: string;
  planPath: string;
  previewBaseUrl: string | null;
  actionPolicy: string[];
  planSchema: string;
  /** docs/specs/repository-setup-and-services.md. The account names a browser entry can sign in as. */
  accounts?: string[];
  /** docs/specs/repository-setup-and-services.md. One line per fake: the API and the service. */
  fakes?: string[];
  /**
   * docs/specs/work-item-images-and-links.md. One line per image file of the check sprite. The
   * images are the author's intent, not an Implementer artefact, so the fresh context may see them.
   */
  imageFiles?: string[];
  /**
   * docs/specs/egress-honesty-and-issue-status.md. The effective allow list of the check sprite and
   * the hosts only the bootstrap reached. Absent in a history recorded before it existed.
   */
  egress?: EgressFacts | null;
  /**
   * docs/specs/change-sets.md, DI-21.147. The targets of a change set, in set order. Absent for a
   * run with one target, whose prompt names one repository and one preview.
   */
  targets?: ValidatorTargetLines[];
  /** DI-21.147. The target a `set` entry runs against, or null when no entry may name the set. */
  setServer?: string | null;
  /** GitHub issue 93, DI-21.192. The proven verify commands of a run with one target. */
  verifyCommands?: Array<{ name: string; run: string }>;
  /** docs/specs/pr-proof.md. True in a PR proof: another author wrote the change, and no verify command ran. */
  verifyNotRun?: boolean;
  /**
   * docs/specs/proof-without-a-page.md. One line per probe of the repository: its name and its
   * description. Absent or empty when the repository names none.
   */
  probes?: string[];
  /**
   * docs/specs/registry-mapping.md. The registry mappings of the product. Empty or absent when it
   * has none, and the prompt then holds no section for them.
   */
  registryMappings?: readonly RegistryMapping[];
}

/** docs/specs/change-sets.md. What the validator learns of one target of a change set. */
export interface ValidatorTargetLines {
  repository: string;
  path: string;
  previewBaseUrl: string | null;
  accounts: string[];
  /** One line per fake that answers in the check of this target. */
  fakes: string[];
  /** One line per provider target that answers in place of a fake of this target. */
  providers: string[];
}

/** DI-21.147. The section that lists each target of a change set and what an entry names. */
const targetsBody = (targets: ValidatorTargetLines[], setServer: string | null): string =>
  [
    "This run changes several repositories. Factoree checks each target with its own stack and its own preview, one after the other.",
    'Every entry sets "target" to the owner/repo name of the target it checks. Its path, its account and its command run against that target.',
    'A browser entry with "as" starts signed in as an account of its target. Factoree signs the account in before the entry runs. Never write sign-in steps yourself.',
    setServer === null
      ? 'No entry may set "target" to "set".'
      : `An entry that checks the wired pair together sets "target" to "set". It runs against the preview of ${setServer}, with its providers running.`,
    "",
    ...targets.map((target) =>
      [
        `### ${target.repository}`,
        "",
        `- Path: ${target.path}. A command entry runs from it.`,
        `- Preview: ${target.previewBaseUrl === null ? "none configured" : target.previewBaseUrl}`,
        `- Accounts: ${target.accounts.length === 0 ? "none, so a browser entry of this target starts signed out" : target.accounts.join(", ")}`,
        ...target.providers.map((line) => `- Real provider: ${line}`),
        ...target.fakes.map((line) => `- Fake: ${line}, so its data is not real`),
        "",
      ].join("\n"),
    ),
  ].join("\n");

const section = (title: string, body: string): string => `## ${title}\n\n${body}\n`;

const list = (items: string[], empty: string): string =>
  items.length === 0 ? empty : items.map((item) => `- ${item}`).join("\n");

/**
 * SDD section 36 fixes the fresh context of the User Validator. This function receives no
 * Implementer transcript, no Implementer summary, and no Reviewer finding, and it renders no
 * such field. It receives only the goal, the frozen Validation Contract, the repository path,
 * the plan path, and the preview URL.
 */
export const renderUserValidatorPrompt = (fields: UserValidatorPromptFields): string =>
  [
    "# User Validator instructions",
    "",
    "You are the User Validator. You run in a fresh context. You hold no memory of any earlier " +
      "session, no Implementer transcript, and no Reviewer finding.",
    "",
    section("Goal", fields.goal),
    section("Validation Contract", fields.validationContract),
    section("Images of the Work Item", imageFilesBody(fields.imageFiles ?? [])),
    ...(fields.targets === undefined
      ? [
          section(
            "Primary repository",
            `The repository is at ${fields.primaryRepositoryPath}. You must not change a production ` +
              "source file in it. You must not write, edit, or change a production source file for " +
              "any reason.",
          ),
          section(
            "Preview",
            fields.previewBaseUrl === null
              ? "The repository configures no preview. State plainly that you cannot check an " +
                  "assertion that needs one."
              : `The exposed preview base URL is ${fields.previewBaseUrl}. Every browser step and ` +
                  "every HTTP request resolves against this URL. The preview may still be building " +
                  "while you write the plan, and it may not answer yet.",
          ),
        ]
      : [
          section(
            "Repositories",
            `The targets are under ${fields.primaryRepositoryPath}. You must not change a production source file in ` +
              "any of them. You must not write, edit, or change a production source file for any reason.",
          ),
          section(
            "Preview",
            "Each target has its own preview, listed below. Every browser step and every HTTP request of an entry " +
              "resolves against the preview of its target. Factoree starts each preview when it checks that target, " +
              "so a preview may not answer while you write the plan.",
          ),
          section("Targets", targetsBody(fields.targets, fields.setServer ?? null)),
        ]),
    ...(fields.targets !== undefined
      ? []
      : [
    section(
      "Accounts and fakes",
      [
        (fields.accounts ?? []).length === 0
          ? "The repository defines no account. A browser entry starts signed out."
          : `A browser entry can start signed in. Set "as" to one of these accounts: ${(fields.accounts ?? []).join(", ")}. ` +
            'Factoree signs the account in before the entry runs. An entry without "as" starts signed out. ' +
            "Never write sign-in steps yourself.",
        (fields.fakes ?? []).length === 0
          ? "No external API is faked."
          : `These external APIs are fakes in the sandbox, so their data is not real:\n${(fields.fakes ?? []).map((line) => `- ${line}`).join("\n")}`,
      ].join("\n\n"),
    ),
        ]),
    ...((fields.registryMappings ?? []).length === 0 ? [] : [section("Registry mappings", registryMappingsBody(fields.registryMappings ?? []))]),
    ...(fields.egress === undefined || fields.egress === null
      ? []
      : [
          section(
            "Network access",
            egressBody(
              fields.egress,
              "When a check needs a host this sandbox does not reach, state plainly that you cannot check the assertion, and name the host.",
            ),
          ),
        ]),
    section(
      "What Factoree does",
      [
        ...(fields.verifyNotRun === true
          ? [
              "Another author wrote this change. It can miss an assertion of the contract, so a check that fails is a result, and not a reason to weaken the check.",
              (fields.verifyCommands ?? []).length === 0
                ? "Factoree did not run the tests of the repository in this sandbox."
                : "Factoree did not run the verify commands of the repository in this sandbox. They are:",
            ]
          : ["Factoree already ran the verify commands of the repository in this sandbox, and they passed."]),
        ...((fields.verifyCommands ?? []).length === 0
          ? []
          : [
              (fields.verifyCommands ?? []).map((command) => `- ${command.name}: \`${command.run}\``).join("\n"),
              "A command entry that runs a test tool starts from the verify command that runs it: keep its variables, its filter and its arguments, and add a narrower filter. " +
                "Without them the tool starts against services this sandbox does not run. Factoree rejects a command that runs the tool of a verify command without the variables that verify command sets.",
            ]),
        "Factoree executes every check of your Validation Plan after you write it.",
        "Write the plan from the source and the frozen Validation Contract. A check you run yourself is not evidence.",
      ].join("\n"),
    ),
    section(
      "Probes",
      (fields.probes ?? []).length === 0
        ? "The repository names no probe, so the plan holds no probe entry."
        : [
            "Each probe reads the state of a service of this sandbox. A probe entry names one and gives its input. Read its description for what the input is.",
            ...(fields.probes ?? []).map((line) => `- ${line}`),
            "Use a probe entry, not a command, to observe a service state: a row, a key or a message. Do not guess how to read a service yourself.",
            "When the check of an assertion is `probe <name>: ...`, write a probe entry with that probe.",
            "Factoree starts the app before a probe entry when the repository has an enabled preview, so start no app in a setup step.",
          ].join("\n"),
    ),
    section(
      "Validation Plan",
      `Write your plan as one JSON document to ${fields.planPath}.\n\n${fields.planSchema}`,
    ),
    section(
      "Action Policy",
      `${list(fields.actionPolicy, "None supplied.")}\n\n` +
        "Each rule names the mechanism that holds it outside this prompt. A rule you cannot see still applies.",
    ),
    section(
      "Rules",
      [
        "You must not change a production source file.",
        "You must not weaken the Validation Contract. Check exactly what it states, not a lesser claim.",
        "You must state plainly an assertion you cannot check.",
        "You must not invent an assertion the Validation Contract does not state.",
        "Select an element by its role, label, text or data-testid, such as `role=button[name=\"Save\"]`, " +
          "`[aria-label=\"Email\"]`, `text=Order saved` or `[data-testid=\"timeline\"]`. Never select by a styling class " +
          "such as `.rounded-full`, `span.text-xs`, `.bg-*` or `[class*=\"badge\"]`: markup classes change on every repair, " +
          "and Factoree rejects a plan that selects by one.",
        "Pick a selector that matches exactly one element. A selector that matches two elements fails the check.",
      ].join("\n"),
    ),
  ].join("\n");

/** SDD section 56. Change this value whenever the correction template below changes. DI-15.23. */
export const USER_VALIDATOR_PLAN_CORRECTION_VERSION = "user-validator-plan-correction@1";

export interface PlanCorrectionPromptFields {
  /** Every reason Factoree rejected the plan for, as the plan rules state it. */
  reasons: string[];
  /** One line per frozen assertion: its identifier, its frozen method and the check it needs. */
  assertions: string[];
  /** The file the corrected plan goes to. It is a new file, so a missing write cannot pass. */
  planPath: string;
}

/**
 * DI-15.23. The one correction round after Factoree rejected the Validation Plan. It names only
 * the rejection reasons and the frozen contract the validator already holds, so it reveals
 * nothing the fresh context of SDD section 36 must not see.
 */
export const renderPlanCorrectionPrompt = (fields: PlanCorrectionPromptFields): string =>
  [
    "# Validation Plan correction",
    "",
    "Factoree rejected the Validation Plan for this Validation Contract, and it ran no check. " +
      "It rejected the plan for these reasons:",
    "",
    list(fields.reasons, "No reason was recorded."),
    "",
    "The frozen method of each assertion is binding. You must not change it, and the plan must " +
      "use the check kind that the method requires:",
    "",
    list(fields.assertions, "The contract holds no assertion."),
    "",
    `Write the full corrected Validation Plan, as one JSON document, to ${fields.planPath}. ` +
      "Write every entry again, not only the entries that changed. Write the file and nothing " +
      "else. Do not answer with the plan in a message. Factoree asks for a correction only once.",
  ].join("\n");

/** SDD section 56. Change this value whenever the re-check template below changes. */
export const USER_VALIDATOR_SELECTOR_RECHECK_VERSION = "user-validator-selector-recheck@1";

export interface SelectorRecheckPromptFields {
  /** One block per browser entry that failed only on its selector. */
  failures: Array<{
    assertionId: string;
    /** The entry as the plan held it, as JSON. */
    entry: string;
    /** The failed step: its number, its action and its selector. */
    step: string;
    /** The readable reason the step failed. */
    error: string;
    /** The final screenshot in this sandbox, or null when the driver captured none. */
    screenshotPath: string | null;
    /** The page HTML in this sandbox, or null when the driver read none. */
    htmlPath: string | null;
  }>;
  /** The file the corrected entries go to. */
  answerPath: string;
}

/**
 * docs/specs/by-eye-criteria-and-selector-recheck.md. The one selector re-check of an attempt. It
 * names only what the browser saw: the failed step, the error, the screenshot and the page HTML.
 * It holds no Implementer output, so the fresh context of SDD section 36 holds.
 */
export const renderSelectorRecheckPrompt = (fields: SelectorRecheckPromptFields): string =>
  [
    "# Selector re-check",
    "",
    "Factoree ran your Validation Plan. These browser entries failed only on a selector, twice, in " +
      "the same sandbox. The page may be correct and the selector wrong.",
    "",
    ...fields.failures.flatMap((failure) => [
      `## ${failure.assertionId}`,
      "",
      `Entry: ${failure.entry}`,
      `Failed step: ${failure.step}`,
      `Error: ${failure.error}`,
      failure.screenshotPath === null ? "Final screenshot: none was captured." : `Final screenshot: ${failure.screenshotPath}`,
      failure.htmlPath === null ? "Page HTML: none was read." : `Page HTML at the failed step: ${failure.htmlPath}`,
      "",
    ]),
    "Read the page HTML and the screenshot. For each entry, find the selector that names the element " +
      "the step means, and that matches exactly one element. Select by role, label, text or data-testid. " +
      "Never select by a styling class.",
    "",
    "You may change only the `selector` fields of each entry. Keep every other field and every step " +
      "exactly as it is: the actions, the paths, the expected texts, the values and the order. Factoree " +
      "compares each corrected entry with the entry that failed and rejects it when anything else changed. " +
      "When the page does not hold the element the step means, keep the entry as it is: that is a real failure.",
    "",
    `Write one JSON document to ${fields.answerPath}: { "entries": [ ...one corrected entry per failed entry... ] }. ` +
      "Write the file and nothing else. Do not write the Validation Plan again: Factoree already ran it. " +
      "Factoree runs each corrected entry once, and asks for a re-check only once.",
  ].join("\n");

/** SDD section 56. Change this value whenever the Not proven template below changes. docs/specs/proof-without-a-page.md. */
export const USER_VALIDATOR_NOT_PROVEN_VERSION = "user-validator-not-proven@4";

export interface NotProvenPromptFields {
  /** One block per Not proven entry. */
  entries: Array<{
    assertionId: string;
    /** The frozen statement of the assertion. */
    statement: string;
    /** The frozen method, and the plan kinds it allows. */
    method: string;
    /** The entry as the stored plan holds it, as JSON. */
    entry: string;
    /** The result of the entry on the change. */
    onChange: string;
    /** The result of the entry on base, and what the refiner predicted there. */
    onBase: string;
  }>;
  /** The stored plan, as JSON, which the answer copies with the rewritten entries. */
  plan: string;
  /** The file the whole plan goes to. */
  planPath: string;
}

/**
 * docs/specs/proof-without-a-page.md. The one Not proven round of a run. The base run ran the
 * stored plan at the base SHA with no change but the test paths, and these checks gave the result
 * the refiner did not predict: they do not depend on the change as frozen. The validator may make
 * them sharper. It holds no Implementer output, so the fresh context of SDD section 36 holds.
 */
export const renderNotProvenPrompt = (fields: NotProvenPromptFields): string =>
  [
    "# Not proven round",
    "",
    "Factoree ran your passing Validation Plan once more in a base sprite: the base commit, with no " +
      "change except the test files the contract names. For each check below, the result on base " +
      "differs from what the refiner predicted before any code existed. A check that passes on base " +
      "while it should fail there does not prove that the change made it pass. A check that fails on " +
      "base while it should pass there does not prove that the change keeps what worked before.",
    "",
    ...fields.entries.flatMap((entry) => [
      `## ${entry.assertionId}`,
      "",
      `Statement: ${entry.statement}`,
      `Method: ${entry.method}`,
      `Entry: ${entry.entry}`,
      `On the change: ${entry.onChange}`,
      `On base: ${entry.onBase}`,
      "",
    ]),
    "Read the code of the change and the statement. For each entry above, write a sharper check that " +
      "passes on the change and gives on base the result that the refiner predicted: an http entry that reads the " +
      "exact status or body the statement names, a command entry with expectOutputContains, a probe " +
      "entry that observes the state the statement names, or a browser entry with expectHidden when the statement says that something is gone. A check may assert only what its statement states.",
    "",
    "When the refiner predicted that the check fails on base, it must fail there because the behaviour that the statement names is wrong or absent. " +
      "A check that fails on base only because a file, a function or a name of the change does not exist there proves " +
      "nothing: never add a step that copies, lists, greps or documents what the change adds to get that result. " +
      "When the statement says that a test passes, and that test asserts nothing about the behaviour, no sharper check " +
      "exists: keep the entry as it is. Factoree then shows it to a person, and that is the correct result.",
    "",
    "Do not change, move or delete a file of the repository, in this session or in a command of a check. " +
      "Factoree compares the files with the change after your checks. When a file differs, Factoree puts it " +
      "back and rejects the round.",
    "",
    "Keep each assertionId. You may change any other field of these entries, to a kind the frozen method " +
      "allows. Keep every other entry of the plan exactly as it is: Factoree compares your plan with the " +
      "stored one and rejects the round when another entry changed. When no sharper check exists, keep " +
      "the entry as it is.",
    "",
    `The stored plan: ${fields.plan}`,
    "",
    `Write the whole plan, with the rewritten entries, as one JSON document to ${fields.planPath}. ` +
      "Write the file and nothing else. Factoree runs each rewritten entry on the change and on base, " +
      "and asks for this round only once per run.",
  ].join("\n");
