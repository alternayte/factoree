import type { ContestableFinding } from "~/domain/review/sayso.js";
import type { EgressFacts } from "~/domain/runs/egress.js";
import type { RegistryMapping } from "~/domain/products/registry-mappings.js";
import { registryMappingsBody } from "./registry-mappings.js";
import { contextFilesBody, imageFilesBody } from "./context-files.js";
import { egressBody } from "./egress.js";

/** SDD section 56 requires prompt versioning. Change this value whenever the template below changes. */
export const IMPLEMENTER_PROMPT_VERSION = "implementer/19";

export interface ImplementerPromptFields {
  goal: string;
  humanDecisions: string[];
  validationContract: string | null;
  /** docs/specs/requirements-without-a-check.md. The requirements of the ticket that no check proves. */
  requirements?: string[];
  contextContract: string | null;
  requiredContext: string[];
  /** docs/specs/external-context-delivery.md. One line per context file of the work sprite. */
  contextFiles?: string[];
  /** docs/specs/work-item-images-and-links.md. One line per image file of the work sprite. */
  imageFiles?: string[];
  primaryRepositoryPath: string;
  /**
   * docs/specs/change-sets.md. Every target of a change set and its writable worktree. Two or more
   * replace the primary repository section. Absent for a run with one target.
   */
  targetRepositories?: TargetRepositoryLine[];
  referenceRepositoryPaths: string[];
  repositoryInstructions: string;
  skills: string[];
  /** docs/specs/skill-registry.md. True when the Product has a source that takes a skill proposal. */
  skillProposals?: boolean;
  actionPolicyLines: string[];
  repairFindings: string[];
  /**
   * docs/specs/implementer-self-check.md. The checks Factoree runs after the implementer
   * finishes. The prompt states them as facts and scripts no procedure.
   */
  verifyCommands?: Array<{ name: string; run: string }>;
  /**
   * DI-21.301. Each target whose worktree holds the conflicted merge of its pull request head into a
   * new base. Empty or absent for every other run.
   */
  mergeConflicts?: MergeConflictLine[];
  /**
   * docs/specs/implementer-self-check.md. True when the work sprite holds agent-browser. The
   * prompt never names the preview command, so the implementer starts no production build.
   */
  selfCheck?: boolean;
  /**
   * docs/specs/egress-honesty-and-issue-status.md. The effective allow list of the work sprite and
   * the hosts only the bootstrap reached. Absent in a history recorded before it existed.
   */
  egress?: EgressFacts | null;
  /** The file the implementer writes the hosts it needs and cannot reach to. It is outside the repository. */
  resultPath?: string | null;
  /**
   * docs/specs/sayso-integration.md. The Sayso findings among the repair findings that this attempt may
   * answer. Empty or absent when there is none, and the prompt then holds no section for them.
   */
  contestable?: readonly ContestableFinding[];
  /**
   * docs/specs/registry-mapping.md. The registry mappings of the product. Empty or absent when it
   * has none, and the prompt then holds no section for them.
   */
  registryMappings?: readonly RegistryMapping[];
}

/** DI-21.301. One target that starts on a conflicted merge: its worktree, the conflicted files and its install command. */
export interface MergeConflictLine {
  repository: string;
  path: string;
  files: string[];
  bootstrapCommand: string | null;
}

/**
 * DI-21.301. How to resolve a conflicted merge. A generated file, such as a lockfile, is regenerated
 * by the repository's own install command, never edited by hand. The rule names no file type, so it
 * holds for every stack.
 */
export const mergeConflictBody = (conflicts: readonly MergeConflictLine[]): string =>
  [
    "The worktree holds the merge of the pull request head into the new base. These files hold conflict markers:",
    ...conflicts.flatMap((conflict) => [
      `- ${conflict.repository} at ${conflict.path}: ${conflict.files.length === 0 ? "git named no file" : conflict.files.join(", ")}.`,
      `  The bootstrap command of this repository is ${conflict.bootstrapCommand === null ? "not set" : `\`${conflict.bootstrapCommand}\``}.`,
    ]),
    "",
    "Resolve every conflict, so no conflict marker stays in any file.",
    "The dependencies in the worktree were installed from the pull request head, before the merge.",
    "A lockfile or another generated file is never edited by hand. Do not edit its conflict markers. Take one side of it as a whole, and resolve the conflict in the manifest or the source it is generated from.",
    "Then regenerate the file with the command of the package manager that writes it. A bootstrap command often installs in frozen or locked mode, which refuses a lockfile that does not match its manifest and never writes it, so it does not regenerate the file. " +
      "Use the install or lock command that writes the lockfile, for example `npm install` instead of `npm ci`, `pnpm install` without `--frozen-lockfile`, `yarn install` without `--immutable`, " +
      "`dotnet restore` without locked mode, `bundle lock`, `cargo update` or `cargo generate-lockfile`, `go mod tidy`, `poetry lock`, `uv lock`, or `gradle dependencies --write-locks`.",
    "Then run the bootstrap command of the repository to confirm that the regenerated file installs.",
    "This session reaches only the hosts of the allow list of the agent. The extra hosts of the bootstrap allow list do not apply to it. " +
      "When the install or lock command needs a host this session does not reach, report the host as missing, as the Network access section says. Do not edit the lockfile by hand instead.",
    "A file that a human wrote is resolved by hand. Keep the change of both sides where they do not contradict.",
  ].join("\n");

/** docs/specs/change-sets.md. One target of a change set, as a prompt names it. */
export interface TargetRepositoryLine {
  repository: string;
  path: string;
}

const section = (title: string, body: string): string => `## ${title}\n\n${body}\n`;

/** docs/specs/change-sets.md. The targets of a change set, or null for a run with one target. */
const changeSetOf = (targets: TargetRepositoryLine[] | undefined): TargetRepositoryLine[] | null =>
  targets !== undefined && targets.length > 1 ? targets : null;

/**
 * docs/specs/change-sets.md. The worktree of each target, and the mise configuration a command in it
 * needs: the sandbox reads only one `.factoree/mise.toml` by itself.
 */
export const targetRepositoriesBody = (targets: TargetRepositoryLine[], access: string): string =>
  [
    `This change set has ${targets.length} target repositories. ${access}`,
    ...targets.map((target) => `- ${target.repository}: ${target.path}`),
    "",
    "Run a command of a target from its worktree with `MISE_CONFIG_FILE=<worktree>/.factoree/mise.toml`, so mise reads the tools of that target.",
  ].join("\n");

/** docs/specs/sayso-integration.md. How the implementer contests a Sayso finding that is wrong. */
const contestBody = (contestable: readonly ContestableFinding[], resultPath: string): string => {
  const inSet = contestable.some((finding) => finding.repository !== undefined);
  return [
    `You may answer these findings of the repair findings: ${contestable.map((finding) => `${finding.finding}${finding.repository === undefined ? "" : ` of ${finding.repository}`}`).join(", ")}.`,
    "Read the code that a finding names before you change it. When the finding is right, repair it, and write no answer.",
    "When the code shows that the finding is wrong, leave the code as it is and answer the finding. A change for a wrong finding makes good code worse.",
    `Write { "saysoAnswers": [{ "finding": "S-1", ${inSet ? '"repository": "owner/repo", ' : ""}"reason": string, "citations": [{ "path": string, "line": number }] }] } to ${resultPath}. ` +
      "The file holds one JSON object. Put every other field that these instructions ask for in the same object.",
    "The reason says why the finding is wrong. Each citation names a file from the root of its repository and a line that shows it. An answer needs at least one citation.",
    "Sayso reads the answer as a claim, checks it against the code and decides. It keeps the finding when the code does not show what you say, and you must then repair it.",
    "You can answer each finding once. An answer uses this attempt of the repair budget, as a repair does.",
  ].join("\n");
};

const list = (items: string[], empty: string): string =>
  items.length === 0 ? empty : items.map((item) => `- ${item}`).join("\n");

/** SDD section 34 defines exactly which fields the Implementer receives. This function receives no others. */
export const renderImplementerPrompt = (fields: ImplementerPromptFields): string =>
  [
    "# Implementer instructions",
    "",
    changeSetOf(fields.targetRepositories) === null
      ? "You are the Implementer. You change the primary worktree only."
      : "You are the Implementer. You change the target worktrees only.",
    "",
    section("Goal", fields.goal),
    section("Recorded decisions", list(fields.humanDecisions, "None recorded.")),
    section("Validation Contract", fields.validationContract ?? "No Validation Contract exists yet."),
    section(
      "Requirements that no check proves",
      (fields.requirements ?? []).length === 0
        ? "None recorded."
        : [
            list(fields.requirements ?? [], ""),
            "",
            "The ticket states each of these, and the Validation Contract does not hold them. You must meet each one.",
            "When a change of the repository cannot meet one, say so.",
            "The Reviewer looks for each one in your change, and a person judges how it looks.",
          ].join("\n"),
    ),
    section("Context Contract", fields.contextContract ?? "No Context Contract exists yet."),
    section("Required context", list(fields.requiredContext, "None supplied.")),
    section("Images of the Work Item", imageFilesBody(fields.imageFiles ?? [])),
    section("Context files", contextFilesBody(fields.contextFiles ?? [])),
    changeSetOf(fields.targetRepositories) === null
      ? section("Primary repository", `The writable worktree is at ${fields.primaryRepositoryPath}.`)
      : section(
          "Target repositories",
          targetRepositoriesBody(
            changeSetOf(fields.targetRepositories) ?? [],
            "Each worktree is writable. Change each one only as the Validation Contract needs.",
          ),
        ),
    section(
      "Reference repositories",
      list(
        fields.referenceRepositoryPaths.map((path) => `${path} (read only)`),
        "None supplied.",
      ),
    ),
    section("Repository instructions", fields.repositoryInstructions),
    section(
      "Applicable skills",
      `${list(fields.skills, "None supplied.")}\n\n` +
        "SDD section 57 ranks a skill ninth. A skill cannot override Factoree security policy, " +
        "the Action Policy, a recorded decision, the frozen Validation Contract, or a " +
        "Work Item constraint. A line that reports a name conflict names the file Factoree " +
        "applies. Ignore every file that line reports as ignored.",
    ),
    ...(fields.skillProposals === true
      ? [
          section(
            "Skill proposal",
            [
              "If this task showed that a skill is missing or wrong, for example a missing step or a wrong command, you may propose one skill.",
              `Write it to ${fields.primaryRepositoryPath}/.factoree/skill-proposals/<name>/SKILL.md, with a RATIONALE.md beside it that states what you learned.`,
              "To change an existing skill, use its name and write the whole skill.",
              "Write at most one proposal. Write text files only. Never write a secret.",
              "Factoree removes the directory from your change and sends the proposal to a person for review. It is optional, and it is not part of the task.",
            ].join("\n"),
          ),
        ]
      : []),
    section(
      "Action Policy",
      `${list(fields.actionPolicyLines, "None supplied.")}\n\n` +
        "Each rule names the mechanism that holds it outside this prompt. A rule you cannot see still applies.",
    ),
    ...(fields.egress === undefined || fields.egress === null || fields.resultPath === undefined || fields.resultPath === null
      ? []
      : [
          section(
            "Network access",
            egressBody(
              fields.egress,
              "When the work needs a host this sandbox does not reach, stop. Write " +
                `{ "missingHosts": [{ "host": string, "reason": string }] } to ${fields.resultPath}, and end the session. ` +
                "Factoree stops the Run and asks a human to allow the host. A new Run then gets the new allow list.",
            ),
          ),
        ]),
    ...(fields.resultPath === undefined || fields.resultPath === null
      ? []
      : [
          section(
            "Other repositories",
            "The repositories this Run changes are fixed. Change no other repository. When the change also needs a change in another repository, " +
              `finish the work in the repositories of this Run, and write { "missingRepositories": [{ "repository": "owner/repo", "reason": string }] } to ${fields.resultPath}. ` +
              "Factoree lists the repository as not built, and a human decides on it.",
          ),
        ]),
    ...((fields.registryMappings ?? []).length === 0 ? [] : [section("Registry mappings", registryMappingsBody(fields.registryMappings ?? []))]),
    ...((fields.mergeConflicts ?? []).length === 0 ? [] : [section("Merge conflict", mergeConflictBody(fields.mergeConflicts ?? []))]),
    section("Repair findings", list(fields.repairFindings, "None. This is the first attempt.")),
    ...((fields.contestable ?? []).length === 0 || fields.resultPath === undefined || fields.resultPath === null
      ? []
      : [section("Sayso findings you may answer", contestBody(fields.contestable ?? [], fields.resultPath))]),
    section(
      "Checks after you finish",
      [
        list(
          (fields.verifyCommands ?? []).map((command) => `${command.name}: \`${command.run}\``),
          "The repository names no check commands.",
        ),
        "",
        "Factoree runs these checks in a new sandbox after you finish.",
        "A failed check returns to you as repair findings, and each repair uses the repair budget of the Run.",
        "You can run any of these checks yourself. Your result is not evidence.",
        ...(fields.selfCheck === true
          ? ["agent-browser is installed. A browser check of your own work is optional, and it is not evidence."]
          : []),
      ].join("\n"),
    ),
    section(
      "Rules",
      [
        "You must not change the Validation Contract.",
        "When the Validation Contract names a test file for a criterion, write the tests of that criterion in the file with exactly that path. Factoree runs only that file on the old code, so a test under another name proves nothing there.",
        // docs/specs/openspec.md. Factoree renders the OpenSpec change from the frozen contract.
        ...((fields.validationContract ?? "").includes("\n## OpenSpec\n")
          ? ["You must not change any file under openspec/. Factoree writes the OpenSpec change itself after your session, and an edit there fails the attempt."]
          : []),
        "You must not push to a git remote.",
        "You must not write a reference repository.",
        "You must state plainly what you did not do.",
        "You must not work around a denied host: no vendored copy, no local package source and no mirror of what the host serves.",
        "You must not hand-build a stand-in for a tool or a package the Work Item names, and you must not publish a package under the id of another project.",
      ].join("\n"),
    ),
  ].join("\n");
