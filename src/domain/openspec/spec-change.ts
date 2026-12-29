import { z } from "zod";
import { FACTOREE_SCHEMA_NAME, FILLER_WORDS, SPEC_LIMITS } from "./factoree-schema.js";
import { describeDecision, type FactoreeDecision } from "~/domain/runs/factoree-decision.js";
import type { AuthorityClass } from "~/domain/context/authority.js";

/**
 * docs/specs/openspec.md. One scenario of a frozen spec delta. `body` is the Markdown under its
 * heading. `criterion` names the frozen criterion it proves, or is null for a scenario the delta
 * keeps unchanged from the base spec.
 */
export interface SpecScenario {
  name: string;
  body: string;
  criterion: string | null;
}

export interface SpecRequirement {
  name: string;
  statement: string;
  scenarios: SpecScenario[];
}

export interface SpecRemoval {
  name: string;
  reason: string;
  migration: string;
}

/** The spec delta of one capability: the requirements a change adds, modifies or removes. */
export interface CapabilityDelta {
  /** The path under `openspec/specs/`, such as `billing` or `identity/sign-in`. */
  capability: string;
  /** The Purpose of a new capability. Null for a capability the base spec holds. */
  purpose: string | null;
  added: SpecRequirement[];
  modified: SpecRequirement[];
  removed: SpecRemoval[];
  /** True when the delta removes every requirement of the capability, so archive deletes its spec. */
  retire: boolean;
}

/**
 * docs/specs/openspec.md. The OpenSpec change of one repository of a run, frozen with the
 * validation contract. Factoree renders and archives it. No agent writes it.
 */
export interface OpenSpecChange {
  /** The repository slug, such as `acme/app`. */
  repository: string;
  /** The change folder name, `<issue key>-<slug>`. */
  name: string;
  /** The heading of `proposal.md`: the issue key and the work item title. */
  title: string;
  workItemUrl: string | null;
  why: string;
  /** Empty for a run with no behaviour change: the change sets `skip_specs: true`. */
  capabilities: CapabilityDelta[];
  /** The SHA-256 of `openspec/` in the work sprite before the implementer, so an implementer edit shows. */
  treeDigest: string;
  /** The UTC date the change froze, `YYYY-MM-DD`. The archive folder carries it in every capture. */
  archiveDate: string;
  /**
   * docs/specs/openspec-design-record.md. The design record, rendered as `design.md`. Absent when
   * the run decided nothing beyond the proposal, and in a change frozen before it existed.
   */
  design?: DesignRecord;
}

/** docs/specs/openspec-design-record.md. The lines of each section of a design record, frozen with the contract. */
export interface DesignRecord {
  context: string[];
  goals: string[];
  nonGoals: string[];
  decisions: string[];
  risks: string[];
}

// ---------------------------------------------------------------------------------------------
// The refiner proposal.

const scenarioProposalSchema = z
  .object({
    name: z.string().min(1),
    steps: z.array(z.string().min(1)).min(1).max(20),
    // The 1-based position of the criterion in the proposal's `criteria` list.
    criterion: z.number().int().min(1),
  })
  .strict();

const requirementProposalSchema = z
  .object({ name: z.string().min(1), statement: z.string().min(1), scenarios: z.array(scenarioProposalSchema).max(20) })
  .strict();

/** docs/specs/openspec.md. The `specChanges` entry of a refiner proposal. Data, never files. */
export const specChangeProposalSchema = z
  .object({
    repository: z.string().min(1),
    why: z.string().min(1),
    capabilities: z
      .array(
        z
          .object({
            capability: z.string().min(1),
            purpose: z.string().nullable().default(null),
            added: z.array(requirementProposalSchema).max(20).default([]),
            modified: z
              .array(requirementProposalSchema.extend({ keep: z.array(z.string().min(1)).max(20).default([]) }).strict())
              .max(20)
              .default([]),
            removed: z
              .array(z.object({ name: z.string().min(1), reason: z.string().min(1), migration: z.string().min(1) }).strict())
              .max(20)
              .default([]),
          })
          .strict(),
      )
      .max(20)
      .default([]),
  })
  .strict();

export type SpecChangeProposal = z.infer<typeof specChangeProposalSchema>;

/** The schema text of the `specChanges` field, for the refiner prompt. */
export const SPEC_CHANGES_SCHEMA_LINE =
  '  "specChanges": [{ "repository": string, "why": string, "capabilities": [{ "capability": string, "purpose": string | null, ' +
  '"added": [{ "name": string, "statement": string, "scenarios": [{ "name": string, "steps": [string], "criterion": number }] }], ' +
  '"modified": [{ "name": string, "statement": string, "keep": [string], "scenarios": [{ "name": string, "steps": [string], "criterion": number }] }], ' +
  '"removed": [{ "name": string, "reason": string, "migration": string }] }] }]';

// ---------------------------------------------------------------------------------------------
// Spec Markdown.

export interface ParsedRequirement {
  name: string;
  /** The text between the requirement heading and its first scenario. */
  statement: string;
  scenarios: Array<{ name: string; body: string }>;
}

const REQUIREMENT_HEADING = /^###\s+Requirement:\s*(.+?)\s*$/;
const SCENARIO_HEADING = /^####\s+Scenario:\s*(.+?)\s*$/;

/** The requirements of a main spec or a delta section, in order. */
export const parseRequirements = (markdown: string): ParsedRequirement[] => {
  const requirements: ParsedRequirement[] = [];
  let requirement: ParsedRequirement | null = null;
  let scenario: { name: string; lines: string[] } | null = null;
  let statement: string[] = [];
  const closeScenario = () => {
    if (requirement !== null && scenario !== null) requirement.scenarios.push({ name: scenario.name, body: scenario.lines.join("\n").trim() });
    scenario = null;
  };
  const closeRequirement = () => {
    closeScenario();
    if (requirement !== null) {
      if (requirement.statement === "") requirement.statement = statement.join("\n").trim();
      requirements.push(requirement);
    }
    requirement = null;
    statement = [];
  };
  for (const line of markdown.split("\n")) {
    const requirementMatch = REQUIREMENT_HEADING.exec(line);
    if (requirementMatch !== null) {
      closeRequirement();
      requirement = { name: requirementMatch[1] ?? "", statement: "", scenarios: [] };
      continue;
    }
    if (/^#{1,3}\s/.test(line)) {
      closeRequirement();
      continue;
    }
    const scenarioMatch = SCENARIO_HEADING.exec(line);
    if (scenarioMatch !== null && requirement !== null) {
      if (scenario === null && requirement.scenarios.length === 0) {
        requirement.statement = statement.join("\n").trim();
      }
      closeScenario();
      scenario = { name: scenarioMatch[1] ?? "", lines: [] };
      continue;
    }
    if (scenario !== null) (scenario as { lines: string[] }).lines.push(line);
    else if (requirement !== null) statement.push(line);
  }
  closeRequirement();
  return requirements;
};

/** OpenSpec matches requirement names without regard to case or surrounding white space. */
export const sameName = (left: string, right: string): boolean =>
  left.trim().replace(/\s+/g, " ").toLowerCase() === right.trim().replace(/\s+/g, " ").toLowerCase();

// ---------------------------------------------------------------------------------------------
// Limits.

const words = (text: string): string[] => text.trim().split(/\s+/).filter((word) => word !== "");

const sentences = (text: string): number => text.trim().split(/(?<=[.!?])\s+/).filter((part) => part.trim() !== "").length;

const STEP = /^(GIVEN|WHEN|THEN|AND)\s+(.+)$/i;

const fillerIn = (text: string): string[] => {
  const lower = text.toLowerCase();
  return FILLER_WORDS.filter((filler) => new RegExp(`(^|[^a-z-])${filler.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z-]|$)`).test(lower));
};

const contentWords = (text: string): string[] =>
  words(text.toLowerCase().replace(/[^a-z0-9\s-]/g, " ")).filter((word) => !["the", "a", "an", "shall", "must", "system", "is", "to", "of"].includes(word));

/** True when a step says what the statement says. */
const repeats = (step: string, statement: string): boolean => {
  const said = new Set(contentWords(statement));
  if (said.size < 4) return false;
  const stepWords = new Set(contentWords(step));
  let shared = 0;
  for (const word of said) if (stepWords.has(word)) shared += 1;
  return shared / said.size >= 0.8;
};

const CAPABILITY_PATH = /^[a-z0-9]+(-[a-z0-9]+)*(\/[a-z0-9]+(-[a-z0-9]+)*)*$/;

/** The faults of one text field against the shared rules: no filler word. */
const fillerFaults = (where: string, text: string): string[] =>
  fillerIn(text).map((filler) => `${where} uses the filler word "${filler}".`);

/** The faults of a name: at most the name word limit, one line, no filler. */
const nameFaults = (where: string, name: string): string[] => [
  ...(words(name).length > SPEC_LIMITS.nameWords ? [`${where} has ${String(words(name).length)} words. The limit is ${String(SPEC_LIMITS.nameWords)}.`] : []),
  ...(name.includes("\n") ? [`${where} is more than one line.`] : []),
  ...fillerFaults(where, name),
];

/** The faults of a requirement statement. */
export const statementFaults = (where: string, statement: string): string[] => {
  const faults: string[] = [];
  const count = words(statement).length;
  if (count > SPEC_LIMITS.statementWords) faults.push(`${where} has ${String(count)} words. The limit is ${String(SPEC_LIMITS.statementWords)}.`);
  if (sentences(statement) > 1 || statement.includes("\n")) faults.push(`${where} is more than one sentence.`);
  if (!/\b(SHALL|MUST)\b/.test(statement)) faults.push(`${where} states no SHALL or MUST.`);
  return [...faults, ...fillerFaults(where, statement)];
};

/** The faults of the steps of one new scenario. */
export const stepFaults = (where: string, steps: string[], statement: string): string[] => {
  const faults: string[] = [];
  if (steps.length > SPEC_LIMITS.steps) faults.push(`${where} has ${String(steps.length)} steps. The limit is ${String(SPEC_LIMITS.steps)}.`);
  const keywords = new Set<string>();
  steps.forEach((step, index) => {
    const at = `${where} step ${String(index + 1)}`;
    const match = STEP.exec(step.trim());
    if (step.includes("\n")) faults.push(`${at} is more than one line.`);
    if (match === null) {
      faults.push(`${at} does not start with GIVEN, WHEN, THEN or AND.`);
      return;
    }
    keywords.add((match[1] ?? "").toUpperCase());
    const text = match[2] ?? "";
    if (words(text).length > SPEC_LIMITS.stepWords) faults.push(`${at} has ${String(words(text).length)} words. The limit is ${String(SPEC_LIMITS.stepWords)}.`);
    if (repeats(text, statement)) faults.push(`${at} repeats the requirement statement.`);
    faults.push(...fillerFaults(at, text));
  });
  if (!keywords.has("WHEN") && !keywords.has("GIVEN")) faults.push(`${where} has no WHEN or GIVEN step.`);
  if (!keywords.has("THEN")) faults.push(`${where} has no THEN step.`);
  return faults;
};

/** The faults of the Why sentence of a change. */
export const whyFaults = (where: string, why: string): string[] => [
  ...(words(why).length > SPEC_LIMITS.whyWords ? [`${where} has ${String(words(why).length)} words. The limit is ${String(SPEC_LIMITS.whyWords)}.`] : []),
  ...(sentences(why) > 1 || why.includes("\n") ? [`${where} is more than one sentence.`] : []),
  ...fillerFaults(where, why),
];

const purposeFaults = (where: string, purpose: string): string[] => [
  ...(purpose.trim().length < SPEC_LIMITS.purposeMinCharacters
    ? [`${where} has ${String(purpose.trim().length)} characters. OpenSpec needs at least ${String(SPEC_LIMITS.purposeMinCharacters)}.`]
    : []),
  ...(words(purpose).length > SPEC_LIMITS.purposeMaxWords ? [`${where} has ${String(words(purpose).length)} words. The limit is ${String(SPEC_LIMITS.purposeMaxWords)}.`] : []),
  ...(sentences(purpose) > 2 ? [`${where} is more than two sentences.`] : []),
  ...fillerFaults(where, purpose),
];

/** Renders the steps of a new scenario as OpenSpec Markdown. */
export const scenarioBodyOf = (steps: string[]): string =>
  steps
    .map((step) => {
      const match = STEP.exec(step.trim());
      return match === null ? `- ${step.trim()}` : `- **${(match[1] ?? "").toUpperCase()}** ${(match[2] ?? "").trim()}`;
    })
    .join("\n");

// ---------------------------------------------------------------------------------------------
// The gate.

/** What the gate knows about one OpenSpec repository of the run. */
export interface SpecRepository {
  repository: string;
  /** The main spec Markdown of each capability the base holds, by capability path. */
  specs: ReadonlyMap<string, string>;
  treeDigest: string;
}

/** One requirement or capability the gate did not freeze, and why. */
export interface SpecFault {
  repository: string;
  capability: string | null;
  requirement: string | null;
  problem: string;
}

export interface GatedSpecChanges {
  changes: OpenSpecChange[];
  /** Every fault. A non-empty list goes back to the refiner once, then drops what it names. */
  faults: SpecFault[];
}

export interface SpecGateInput {
  proposals: SpecChangeProposal[];
  /** The OpenSpec repositories of the run that hold the Factoree schema. */
  repositories: SpecRepository[];
  /** The frozen criterion identifier of each proposal criterion position, or null for one that does not freeze. */
  criterionAt: (position: number) => string | null;
  name: string;
  title: string;
  workItemUrl: string | null;
  archiveDate: string;
}

/**
 * docs/specs/openspec.md. The deterministic gate of the refiner's spec deltas. A requirement freezes
 * only when it follows the writing limits, cites frozen criteria, and matches the base spec. Each
 * OpenSpec repository gets one change, with `skip_specs` when nothing freezes for it.
 */
export const gateSpecChanges = (input: SpecGateInput): GatedSpecChanges => {
  const faults: SpecFault[] = [];
  const changes: OpenSpecChange[] = [];
  for (const repository of input.repositories) {
    const proposal = input.proposals.find((candidate) => candidate.repository.trim().toLowerCase() === repository.repository.toLowerCase());
    const fault = (capability: string | null, requirement: string | null, problem: string) =>
      faults.push({ repository: repository.repository, capability, requirement, problem });
    let why = proposal?.why.trim() ?? "";
    const whyProblems = why === "" ? [] : whyFaults("The Why sentence", why);
    for (const problem of whyProblems) fault(null, null, problem);
    if (why === "" || whyProblems.length > 0) why = input.title;
    const capabilities: CapabilityDelta[] = [];
    const seenCapabilities = new Set<string>();
    for (const capability of proposal?.capabilities ?? []) {
      const path = capability.capability.trim().replace(/^openspec\/specs\//, "").replace(/\/spec\.md$/, "").replace(/\/+$/, "");
      if (!CAPABILITY_PATH.test(path)) {
        fault(path, null, `The capability "${path}" is not a kebab-case path under openspec/specs.`);
        continue;
      }
      if (seenCapabilities.has(path)) {
        fault(path, null, `The capability "${path}" is listed twice. List it once.`);
        continue;
      }
      seenCapabilities.add(path);
      const base = repository.specs.get(path) ?? null;
      const existing = base === null ? [] : parseRequirements(base);
      const find = (name: string) => existing.find((candidate) => sameName(candidate.name, name)) ?? null;
      let purpose: string | null = null;
      if (base === null) {
        const problems = capability.purpose === null || capability.purpose.trim() === "" ? ["A new capability needs a Purpose."] : purposeFaults("The Purpose", capability.purpose);
        if (problems.length > 0) {
          for (const problem of problems) fault(path, null, problem);
          continue;
        }
        purpose = (capability.purpose ?? "").trim();
      }
      const scenariosOf = (
        where: string,
        statement: string,
        proposed: SpecChangeProposal["capabilities"][number]["added"][number]["scenarios"],
      ): { problems: string[]; scenarios: SpecScenario[] } => {
        const problems: string[] = [];
        const scenarios: SpecScenario[] = [];
        for (const scenario of proposed) {
          const at = `${where}, scenario "${scenario.name.trim()}"`;
          const criterion = input.criterionAt(scenario.criterion);
          const own = [...nameFaults(`The name of ${at}`, scenario.name.trim()), ...stepFaults(at, scenario.steps, statement)];
          if (criterion === null) own.push(`${at} cites criterion ${String(scenario.criterion)}, which does not freeze. Cite a frozen criterion.`);
          problems.push(...own);
          if (own.length === 0) scenarios.push({ name: scenario.name.trim(), body: scenarioBodyOf(scenario.steps), criterion });
        }
        return { problems, scenarios };
      };
      const requirementOf = (
        kind: "added" | "modified",
        proposed: SpecChangeProposal["capabilities"][number]["added"][number] & { keep?: string[] },
      ): SpecRequirement | null => {
        const name = proposed.name.trim();
        const statement = proposed.statement.trim();
        const where = `The requirement "${name}"`;
        const problems = [...nameFaults(`The name of ${where}`, name), ...statementFaults(where, statement)];
        const current = find(name);
        if (kind === "added" && current !== null) problems.push(`${where} already exists in ${path}. Put it under "modified".`);
        if (kind === "modified" && current === null) problems.push(`${where} does not exist in ${path}. Put it under "added".`);
        const kept: SpecScenario[] = [];
        for (const keep of proposed.keep ?? []) {
          const scenario = current?.scenarios.find((candidate) => sameName(candidate.name, keep)) ?? null;
          if (scenario === null) problems.push(`${where} keeps the scenario "${keep}", which it does not hold.`);
          else kept.push({ name: scenario.name, body: scenario.body, criterion: null });
        }
        const fresh = scenariosOf(where, statement, proposed.scenarios);
        problems.push(...fresh.problems);
        // DI-21.718. OpenSpec refuses a modified requirement without each scenario name of the base spec.
        const names = new Set([...kept.map((scenario) => scenario.name), ...proposed.scenarios.map((scenario) => scenario.name.trim())]);
        for (const scenario of kind === "modified" ? (current?.scenarios ?? []) : []) {
          if (names.has(scenario.name)) continue;
          problems.push(
            `${where} drops the scenario "${scenario.name}". Name it in \`keep\`, or give a new scenario that same name to replace it. ` +
              "When it no longer holds under that name, put the requirement under `removed` and add one with a new name.",
          );
        }
        const scenarios = fresh.scenarios;
        if (scenarios.length === 0 && problems.length === 0) problems.push(`${where} has no new scenario. Each added or modified requirement needs one that cites a frozen criterion.`);
        const total = proposed.scenarios.length + (proposed.keep ?? []).length;
        if (total > SPEC_LIMITS.scenarios) problems.push(`${where} has ${String(total)} scenarios. The limit is ${String(SPEC_LIMITS.scenarios)}.`);
        if (problems.length > 0) {
          for (const problem of problems) fault(path, name, problem);
          return null;
        }
        return { name, statement, scenarios: [...kept, ...scenarios] };
      };
      const added = capability.added.map((requirement) => requirementOf("added", requirement)).filter((value): value is SpecRequirement => value !== null);
      const modified = capability.modified.map((requirement) => requirementOf("modified", requirement)).filter((value): value is SpecRequirement => value !== null);
      const removed: SpecRemoval[] = [];
      for (const removal of capability.removed) {
        const name = removal.name.trim();
        const where = `The removal of "${name}"`;
        const problems = [
          ...(find(name) === null ? [`${where} names a requirement ${path} does not hold.`] : []),
          ...(sentences(removal.reason) > 1 ? [`${where} gives more than one reason sentence.`] : []),
          ...fillerFaults(`${where} reason`, removal.reason),
          ...fillerFaults(`${where} migration`, removal.migration),
        ];
        if (problems.length > 0) {
          for (const problem of problems) fault(path, name, problem);
          continue;
        }
        removed.push({ name, reason: removal.reason.trim(), migration: removal.migration.trim() });
      }
      if (added.length + modified.length + removed.length === 0) continue;
      const retire = existing.length > 0 && added.length === 0 && existing.every((requirement) => removed.some((removal) => sameName(removal.name, requirement.name)));
      capabilities.push({ capability: path, purpose, added, modified, removed, retire });
    }
    changes.push({
      repository: repository.repository,
      name: input.name,
      title: input.title,
      workItemUrl: input.workItemUrl,
      why,
      capabilities,
      treeDigest: repository.treeDigest,
      archiveDate: input.archiveDate,
    });
  }
  return { changes, faults };
};

/** The fault list the refiner reads in its one correction round. */
export const describeSpecFaults = (faults: SpecFault[]): string[] =>
  faults.map((fault) => `${fault.repository}${fault.capability === null ? "" : ` ${fault.capability}`}: ${fault.problem}`);

// ---------------------------------------------------------------------------------------------
// Names.

/** docs/specs/openspec.md. The change name: the lower-case issue key and a slug of the title. */
export const changeNameOf = (issueKey: string | null, title: string, fallback: string): string => {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((word) => word !== "")
    .slice(0, 6)
    .join("-")
    .slice(0, 48)
    .replace(/-+$/, "");
  const key = (issueKey ?? fallback).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug === "" ? key : `${key}-${slug}`;
};

// ---------------------------------------------------------------------------------------------
// Rendering.

/** One requirement block of a delta file, in its section. */
export interface DeltaBlock {
  section: "ADDED" | "MODIFIED" | "REMOVED";
  name: string;
  text: string;
}

/** The parts of one delta file: the Purpose of a new capability and the requirement blocks. */
export interface DeltaFile {
  purpose: string | null;
  blocks: DeltaBlock[];
}

const requirementText = (requirement: SpecRequirement): string =>
  [
    `### Requirement: ${requirement.name}`,
    requirement.statement,
    ...requirement.scenarios.flatMap((scenario) => ["", `#### Scenario: ${scenario.name}`, scenario.body]),
  ].join("\n");

/** The delta file parts of one capability delta. */
export const deltaFileOf = (delta: CapabilityDelta): DeltaFile => ({
  purpose: delta.purpose,
  blocks: [
    ...delta.added.map((requirement): DeltaBlock => ({ section: "ADDED", name: requirement.name, text: requirementText(requirement) })),
    ...delta.modified.map((requirement): DeltaBlock => ({ section: "MODIFIED", name: requirement.name, text: requirementText(requirement) })),
    ...delta.removed.map(
      (removal): DeltaBlock => ({
        section: "REMOVED",
        name: removal.name,
        text: [`### Requirement: ${removal.name}`, `**Reason**: ${removal.reason}`, `**Migration**: ${removal.migration}`].join("\n"),
      }),
    ),
  ],
});

const SECTION_HEADING = /^##\s+(ADDED|MODIFIED|REMOVED|RENAMED)\s+Requirements\s*$/;

/** Reads a delta file back into its parts. A follow-up run merges an earlier change with its own. */
export const parseDeltaFile = (markdown: string): DeltaFile => {
  let purpose: string | null = null;
  const blocks: DeltaBlock[] = [];
  let section: DeltaBlock["section"] | "PURPOSE" | null = null;
  let current: { name: string; lines: string[] } | null = null;
  const purposeLines: string[] = [];
  const close = () => {
    if (current !== null && section !== null && section !== "PURPOSE") blocks.push({ section, name: current.name, text: current.lines.join("\n").trim() });
    current = null;
  };
  for (const line of markdown.split("\n")) {
    const heading = SECTION_HEADING.exec(line);
    if (heading !== null) {
      close();
      section = heading[1] === "RENAMED" ? null : (heading[1] as DeltaBlock["section"]);
      continue;
    }
    if (/^##\s+Purpose\s*$/.test(line)) {
      close();
      section = "PURPOSE";
      continue;
    }
    if (/^#{1,2}\s/.test(line)) {
      close();
      section = null;
      continue;
    }
    const requirement = REQUIREMENT_HEADING.exec(line);
    if (requirement !== null && section !== null && section !== "PURPOSE") {
      close();
      current = { name: requirement[1] ?? "", lines: [line] };
      continue;
    }
    if (section === "PURPOSE") purposeLines.push(line);
    else if (current !== null) (current as { lines: string[] }).lines.push(line);
  }
  close();
  const text = purposeLines.join("\n").trim();
  if (text !== "") purpose = text;
  return { purpose, blocks };
};

/**
 * Merges an earlier delta file of a pull request with a later one. Both apply to the same base spec,
 * so a later block of a requirement the earlier change added stays an addition: a later MODIFIED
 * keeps the section ADDED with the new text, and a later REMOVED drops the addition. Any other
 * later block replaces the earlier block of the same requirement.
 */
export const mergeDeltaFiles = (earlier: DeltaFile, later: DeltaFile): DeltaFile => {
  const blocks: DeltaBlock[] = earlier.blocks.filter((block) => !later.blocks.some((candidate) => sameName(candidate.name, block.name)));
  for (const block of later.blocks) {
    const previous = earlier.blocks.find((candidate) => sameName(candidate.name, block.name));
    if (previous?.section === "ADDED") {
      if (block.section === "REMOVED") continue;
      blocks.push({ ...block, section: "ADDED" });
      continue;
    }
    blocks.push(block);
  }
  return { purpose: later.purpose ?? earlier.purpose, blocks };
};

/** The Markdown of one delta file. */
export const formatDeltaFile = (file: DeltaFile): string => {
  const parts: string[] = [];
  if (file.purpose !== null) parts.push(`## Purpose\n\n${file.purpose}`);
  for (const section of ["ADDED", "MODIFIED", "REMOVED"] as const) {
    const blocks = file.blocks.filter((block) => block.section === section);
    if (blocks.length > 0) parts.push([`## ${section} Requirements`, ...blocks.map((block) => block.text)].join("\n\n"));
  }
  return `${parts.join("\n\n")}\n`;
};

/** The files of a change, by path under its change folder. */
export interface RenderedChange {
  files: Record<string, string>;
  /** The capability paths whose main spec the archive writes. */
  capabilities: string[];
}

/**
 * docs/specs/openspec.md. Renders a change from frozen data. `earlier` holds the delta files of an
 * earlier change of the same pull request, by capability path, which a PR follow-up run merges.
 */
export const renderChange = (change: OpenSpecChange, earlier: ReadonlyMap<string, DeltaFile> = new Map(), earlierDesign: DesignFile | null = null): RenderedChange => {
  const files = new Map<string, DeltaFile>(earlier);
  const retire = new Set<string>();
  for (const delta of change.capabilities) {
    const previous = files.get(delta.capability);
    const own = deltaFileOf(delta);
    files.set(delta.capability, previous === undefined ? own : mergeDeltaFiles(previous, own));
    if (delta.retire) retire.add(delta.capability);
  }
  const capabilities = [...files.keys()].sort();
  const requirementLines = capabilities.flatMap((capability) =>
    (files.get(capability)?.blocks ?? []).map((block) => `- \`${capability}\`: ${block.section.toLowerCase()} "${block.name}"`),
  );
  const proposal = [
    `# ${change.title.replace(/\s+/g, " ").trim()}`,
    "",
    ...(change.workItemUrl === null ? [] : [`Work item: ${change.workItemUrl}`, ""]),
    "## Why",
    "",
    change.why.replace(/\s+/g, " ").trim(),
    "",
    ...(requirementLines.length === 0 ? [] : ["## Requirements", "", ...requirementLines, ""]),
  ].join("\n");
  const metadata = [
    `schema: ${FACTOREE_SCHEMA_NAME}`,
    ...(capabilities.length === 0 ? ["skip_specs: true"] : []),
    ...(retire.size > 0 ? ["retire_capabilities: true"] : []),
    "",
  ].join("\n");
  const rendered: Record<string, string> = { ".openspec.yaml": metadata, "proposal.md": proposal };
  for (const capability of capabilities) rendered[`specs/${capability}/spec.md`] = formatDeltaFile(files.get(capability) ?? { purpose: null, blocks: [] });
  // docs/specs/openspec-design-record.md. Only a run that decided something beyond the proposal writes one.
  const own = change.design === undefined ? null : designFileOf(change.design);
  const design = earlierDesign === null ? own : own === null ? earlierDesign : mergeDesignFiles(earlierDesign, own);
  if (design !== null && design.size > 0) rendered["design.md"] = formatDesignFile(design);
  return { files: rendered, capabilities };
};

/** The scenarios of a change with the criterion each one proves, for the proof pack. */
export const scenarioCitationsOf = (change: OpenSpecChange): Array<{ capability: string; requirement: string; scenario: string; criterion: string }> =>
  change.capabilities.flatMap((delta) =>
    [...delta.added, ...delta.modified].flatMap((requirement) =>
      requirement.scenarios.flatMap((scenario) =>
        scenario.criterion === null ? [] : [{ capability: delta.capability, requirement: requirement.name, scenario: scenario.name, criterion: scenario.criterion }],
      ),
    ),
  );

// ---------------------------------------------------------------------------------------------
// The design record. docs/specs/openspec-design-record.md.

/** The most lines of one list, and the most characters of one line. */
export const DESIGN_LIMITS = { lines: 10, characters: 300 } as const;

/** The context classes with authority to decide. Source files and plain documentation are noise in a record. */
const DESIGN_AUTHORITY: ReadonlySet<AuthorityClass> = new Set<AuthorityClass>(["machine_readable_contract", "accepted_adr", "architecture_documentation"]);

/** The decision kinds of each section. A commit type is mechanical, so it records nothing a reader needs. */
const NON_GOAL_KINDS: ReadonlySet<FactoreeDecision["kind"]> = new Set<FactoreeDecision["kind"]>(["not_built"]);
const RISK_KINDS: ReadonlySet<FactoreeDecision["kind"]> = new Set<FactoreeDecision["kind"]>(["visual_evidence", "dropped", "spec"]);
const SKIPPED_KINDS: ReadonlySet<FactoreeDecision["kind"]> = new Set<FactoreeDecision["kind"]>(["commit_type"]);

const oneLine = (text: string): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= DESIGN_LIMITS.characters ? flat : `${flat.slice(0, DESIGN_LIMITS.characters - 1)}…`;
};

const MORE = /^and \d+ more$/;

/** Each line once, at most the line limit, with a last "and <n> more" line for what the cut drops. */
const capped = (lines: string[]): string[] => {
  const unique = [...new Set(lines.map(oneLine).filter((line) => line !== "" && !MORE.test(line)))];
  return unique.length <= DESIGN_LIMITS.lines ? unique : [...unique.slice(0, DESIGN_LIMITS.lines), `and ${String(unique.length - DESIGN_LIMITS.lines)} more`];
};

export interface DesignInput {
  goal: string;
  /** The frozen context items of the change's own repository. */
  contextItems: ReadonlyArray<{ authority: AuthorityClass; repository: string | null; path: string | null; sha: string | null; ref: string }>;
  /** Each decision Factoree took before the contract froze. */
  decisions: ReadonlyArray<FactoreeDecision>;
}

/**
 * docs/specs/openspec-design-record.md. The design record of a run from frozen data, or null when
 * the run decided nothing beyond the proposal: no context item with authority, no non-goal, no
 * decision and no risk.
 */
export const designRecordOf = (input: DesignInput): DesignRecord | null => {
  const context = capped(
    input.contextItems
      .filter((item) => DESIGN_AUTHORITY.has(item.authority))
      .map((item) =>
        item.repository !== null && item.path !== null
          ? `${item.repository} ${item.path}${item.sha === null ? "" : `@${item.sha.slice(0, 7)}`} (${item.authority})`
          : `${item.ref} (${item.authority})`,
      ),
  );
  const kept = input.decisions.filter((decision) => !SKIPPED_KINDS.has(decision.kind));
  const nonGoals = capped(
    kept.filter((decision) => NON_GOAL_KINDS.has(decision.kind)).map((decision) => /^did not build "(.*)"$/s.exec(decision.statement.trim())?.[1] ?? decision.statement),
  );
  const risks = capped(kept.filter((decision) => RISK_KINDS.has(decision.kind)).map(describeDecision));
  const decisions = capped(kept.filter((decision) => !NON_GOAL_KINDS.has(decision.kind) && !RISK_KINDS.has(decision.kind)).map(describeDecision));
  if (context.length + nonGoals.length + risks.length + decisions.length === 0) return null;
  return { context, goals: input.goal.trim() === "" ? [] : [oneLine(input.goal)], nonGoals, decisions, risks };
};

const DESIGN_SECTIONS: Array<{ heading: string; lines: (record: DesignRecord) => string[] }> = [
  { heading: "Context", lines: (record) => record.context },
  { heading: "Goals / Non-Goals", lines: (record) => [...record.goals.map((line) => `Goal: ${line}`), ...record.nonGoals.map((line) => `Non-goal: ${line}`)] },
  { heading: "Decisions", lines: (record) => record.decisions },
  { heading: "Risks / Trade-offs", lines: (record) => record.risks },
];

/** The sections of a design file, each a list of bullet lines. */
export type DesignFile = Map<string, string[]>;

export const designFileOf = (record: DesignRecord): DesignFile =>
  new Map(DESIGN_SECTIONS.map((section) => [section.heading, section.lines(record)] as [string, string[]]).filter(([, lines]) => lines.length > 0));

/** Reads a rendered design file back into its sections. A follow-up run merges an earlier one. */
export const parseDesignFile = (markdown: string): DesignFile => {
  const file: DesignFile = new Map();
  let current: string[] | null = null;
  for (const line of markdown.split("\n")) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading !== null) {
      current = [];
      file.set(heading[1] ?? "", current);
      continue;
    }
    const bullet = /^-\s+(.+)$/.exec(line);
    if (bullet !== null && current !== null) current.push(bullet[1] ?? "");
  }
  return file;
};

/** The context line of an item without its SHA, so a newer SHA of the same file replaces the older line. */
const contextKey = (line: string): string => line.replace(/@[0-9a-f]{7}(?= \()/, "");

/**
 * Merges an earlier design file with a later one, per section, and cuts each list again. The later
 * goal replaces the earlier goal, a context file keeps its newest SHA, and every other line keeps
 * the earlier lines first, each line once.
 */
export const mergeDesignFiles = (earlier: DesignFile, later: DesignFile): DesignFile => {
  const merged: DesignFile = new Map();
  for (const heading of [...new Set([...DESIGN_SECTIONS.map((section) => section.heading), ...earlier.keys(), ...later.keys()])]) {
    const before = (earlier.get(heading) ?? []).filter((line) => !MORE.test(line));
    const after = (later.get(heading) ?? []).filter((line) => !MORE.test(line));
    let lines: string[];
    if (heading === "Goals / Non-Goals") {
      const goals = after.filter((line) => line.startsWith("Goal: "));
      const nonGoals = [...before, ...after].filter((line) => !line.startsWith("Goal: "));
      lines = [...(goals.length > 0 ? goals : before.filter((line) => line.startsWith("Goal: "))), ...capped(nonGoals)];
    } else if (heading === "Context") {
      const byFile = new Map<string, string>();
      for (const line of [...before, ...after]) byFile.set(contextKey(line), line);
      lines = capped([...byFile.values()]);
    } else {
      lines = capped([...before, ...after]);
    }
    if (lines.length > 0) merged.set(heading, lines);
  }
  return merged;
};

export const formatDesignFile = (file: DesignFile): string =>
  `${["# Design", ...[...file.entries()].map(([heading, lines]) => `## ${heading}\n\n${lines.map((line) => `- ${line}`).join("\n")}`)].join("\n\n")}\n`;
