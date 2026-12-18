import { createHash } from "node:crypto";

/** docs/specs/openspec.md. The folder of the Factoree schema in a repository. Factoree owns it. */
export const FACTOREE_SCHEMA_DIRECTORY = "openspec/schemas/factoree";

/** The schema name a Factoree change sets in its `.openspec.yaml`. */
export const FACTOREE_SCHEMA_NAME = "factoree";

/** The writing rules of a spec delta. The refiner prompt, the schema and the limit check state the same numbers. */
export const SPEC_LIMITS = {
  statementWords: 25,
  stepWords: 20,
  steps: 5,
  scenarios: 4,
  nameWords: 10,
  whyWords: 25,
  purposeMinCharacters: 50,
  purposeMaxWords: 40,
} as const;

/**
 * docs/specs/openspec.md. Words that carry no fact. A spec text that holds one goes back to the
 * refiner. The refiner prompt version changes with this list.
 */
export const FILLER_WORDS = [
  "robust",
  "seamless",
  "seamlessly",
  "comprehensive",
  "leverage",
  "leverages",
  "ensure that",
  "ensures that",
  "in order to",
  "various",
  "appropriate",
  "appropriately",
  "properly",
  "effectively",
  "efficiently",
  "user-friendly",
  "intuitive",
  "best practices",
  "state-of-the-art",
  "cutting-edge",
  "streamline",
  "streamlined",
  "holistic",
  "utilize",
  "utilizes",
  "facilitate",
  "facilitates",
  "enhance",
  "enhanced",
  "etc",
] as const;

const WRITING_RULES = [
  "Write ASD-STE100 prose: one statement per sentence, active voice, present tense, simple words.",
  `A requirement statement is one sentence with SHALL or MUST, at most ${String(SPEC_LIMITS.statementWords)} words.`,
  `A scenario has at most ${String(SPEC_LIMITS.steps)} steps. Each step is one line of at most ${String(SPEC_LIMITS.stepWords)} words that starts with GIVEN, WHEN, THEN or AND.`,
  "Each scenario has a WHEN or GIVEN step and a THEN step.",
  `A requirement has at most ${String(SPEC_LIMITS.scenarios)} scenarios.`,
  "No step repeats the requirement statement.",
  `Do not use these words: ${FILLER_WORDS.join(", ")}.`,
];

const SCHEMA_YAML = [
  "name: factoree",
  "version: 1",
  "description: A lean change. A proposal and spec deltas, and nothing else.",
  "artifacts:",
  "  - id: proposal",
  "    generates: proposal.md",
  "    description: The work item, why the change exists, and the requirement names it changes.",
  "    template: proposal.md",
  "    instruction: |",
  "      Name the work item and its link. Write one Why sentence. List each requirement the change adds, modifies or removes, per capability.",
  `      Write the Why sentence in at most ${String(SPEC_LIMITS.whyWords)} words. Write no other prose.`,
  "    requires: []",
  "  - id: specs",
  "    generates: \"specs/**/*.md\"",
  "    description: The spec deltas of the change.",
  "    template: spec.md",
  "    instruction: |",
  ...WRITING_RULES.map((rule) => `      ${rule}`),
  "      A new capability starts with a Purpose section of one or two sentences.",
  "      A MODIFIED requirement holds the whole requirement, with every scenario it keeps.",
  "    requires:",
  "      - proposal",
  "  - id: design",
  "    generates: design.md",
  "    description: The design record. Optional.",
  "    template: design.md",
  "    instruction: |",
  "      Write design.md only when a decision, a non-goal or a risk needs a record. Otherwise write none.",
  "      Use only these sections, and omit an empty one: Context, Goals / Non-Goals, Decisions, Risks / Trade-offs.",
  "      Context lists the contracts, ADRs and specs the change follows. Each Decisions line says what was decided and why.",
  "      Each section holds at most 10 bullet lines. Write each line as one sentence.",
  ...[WRITING_RULES[0] ?? "", WRITING_RULES.at(-1) ?? ""].map((rule) => `      ${rule}`),
  "      Do not restate the proposal or the specs.",
  "    requires:",
  "      - proposal",
  "apply:",
  "  requires: [specs]",
  "  instruction: Build the requirements of the spec deltas.",
  "",
].join("\n");

const PROPOSAL_TEMPLATE = ["# <ISSUE KEY> <title>", "", "Work item: <link>", "", "## Why", "", "<one sentence>", "", "## Requirements", "", "- `<capability>`: added \"<requirement>\"", ""].join("\n");

const DESIGN_TEMPLATE = [
  "# Design",
  "",
  "## Context",
  "",
  "- <owner/repo path@sha> (<authority>)",
  "",
  "## Goals / Non-Goals",
  "",
  "- Goal: <goal>",
  "- Non-goal: <what the change does not do>",
  "",
  "## Decisions",
  "",
  "- <what was decided>, because <why>.",
  "",
  "## Risks / Trade-offs",
  "",
  "- <risk>",
  "",
].join("\n");

const SPEC_TEMPLATE = [
  "## ADDED Requirements",
  "",
  "### Requirement: <name>",
  "The system SHALL <one behaviour>.",
  "",
  "#### Scenario: <name>",
  "- **WHEN** <trigger>",
  "- **THEN** <outcome>",
  "",
].join("\n");

/**
 * docs/specs/openspec.md. The files of the Factoree schema that this release ships, by path from the
 * repository root. A setup run writes them, and a run compares a repository's copy with them.
 */
export const FACTOREE_SCHEMA_FILES: Readonly<Record<string, string>> = {
  [`${FACTOREE_SCHEMA_DIRECTORY}/schema.yaml`]: SCHEMA_YAML,
  [`${FACTOREE_SCHEMA_DIRECTORY}/templates/proposal.md`]: PROPOSAL_TEMPLATE,
  [`${FACTOREE_SCHEMA_DIRECTORY}/templates/spec.md`]: SPEC_TEMPLATE,
  [`${FACTOREE_SCHEMA_DIRECTORY}/templates/design.md`]: DESIGN_TEMPLATE,
};

/** The `openspec/config.yaml` a setup run proposes when the repository has none. */
export const OPENSPEC_CONFIG_YAML = [
  "# docs: https://github.com/Fission-AI/OpenSpec",
  "# Factoree writes its own changes with the factoree schema. Add `context` and `rules`",
  "# (rules.specs, rules.proposal) here: Factoree's refiner follows them.",
  "schema: factoree",
  "",
].join("\n");

/** The empty folders an OpenSpec repository holds. Git keeps a folder only with a file in it. */
export const OPENSPEC_KEEP_FILES = ["openspec/specs/.gitkeep", "openspec/changes/archive/.gitkeep"] as const;

/** The SHA-256 of a set of files by path, in path order. Equal sets give equal digests. */
export const digestOfFiles = (files: Readonly<Record<string, string>>): string => {
  const hash = createHash("sha256");
  for (const path of Object.keys(files).sort()) {
    hash.update(path);
    hash.update("\0");
    hash.update(files[path] ?? "");
    hash.update("\0");
  }
  return hash.digest("hex");
};

/** The digest of the shipped Factoree schema. */
export const FACTOREE_SCHEMA_DIGEST = digestOfFiles(FACTOREE_SCHEMA_FILES);
