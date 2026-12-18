import type { Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";
import type { FactoreeDecision } from "~/domain/runs/factoree-decision.js";
import { issueKeyOf } from "~/domain/publishing/pull-request-body.js";
import { modeOf, readOpenSpecState, type OpenSpecMode } from "./openspec-workspace.js";
import { changeNameOf, gateSpecChanges, type GatedSpecChanges, type SpecChangeProposal, type SpecFault } from "./spec-change.js";

/** docs/specs/openspec.md. What the refiner activity read of `openspec/` in one target, as JSON for a step fact. */
export interface OpenSpecFact {
  repository: string;
  path: string;
  mode: OpenSpecMode;
  /** True when the repository holds a Factoree schema that differs from the shipped one. */
  schemaChanged: boolean;
  specs: Record<string, string>;
  config: string | null;
  treeDigest: string;
}

/** Reads the OpenSpec state of each target of the run before the implementer starts. */
export const readOpenSpecFacts = async (
  sandbox: Sandbox,
  ref: SandboxRef,
  roots: ReadonlyArray<{ repository: string; path: string }>,
): Promise<OpenSpecFact[]> => {
  const facts: OpenSpecFact[] = [];
  for (const root of roots) {
    const state = await readOpenSpecState(sandbox, ref, root.path);
    facts.push({
      repository: root.repository,
      path: root.path,
      mode: modeOf(state),
      schemaChanged: state.schema === "changed",
      specs: Object.fromEntries(state.specs),
      config: state.config,
      treeDigest: state.treeDigest,
    });
  }
  return facts;
};

/** The facts a step stored, or none for a value that is not a list. */
export const parseOpenSpecFacts = (text: string): OpenSpecFact[] => {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? (value as OpenSpecFact[]) : [];
  } catch {
    return [];
  }
};

export interface OpenSpecGateMeta {
  runId: string;
  workItemTitle: string;
  workItemUrl: string | null;
  archiveDate: string;
}

/**
 * docs/specs/openspec.md. The spec gate of one proposal: the write-mode targets, the frozen
 * criterion of each proposal position, and the change name of the work item.
 */
export const gateOpenSpec = (
  proposals: SpecChangeProposal[],
  facts: OpenSpecFact[],
  frozenIds: ReadonlySet<string>,
  meta: OpenSpecGateMeta,
): GatedSpecChanges => {
  const key = issueKeyOf(meta.workItemUrl);
  return gateSpecChanges({
    proposals,
    repositories: facts
      .filter((fact) => fact.mode === "write")
      .map((fact) => ({ repository: fact.repository, specs: new Map(Object.entries(fact.specs)), treeDigest: fact.treeDigest })),
    criterionAt: (position) => {
      const id = `AC-R${String(position)}`;
      return frozenIds.has(id) ? id : null;
    },
    name: changeNameOf(key, meta.workItemTitle, `run-${meta.runId.slice(0, 8)}`),
    title: `${key ?? "Run"} ${meta.workItemTitle}`.trim(),
    workItemUrl: meta.workItemUrl,
    archiveDate: meta.archiveDate,
  });
};

/** docs/specs/openspec.md. A requirement or capability that did not freeze reaches the human as a decision. */
export const specFaultDecisions = (faults: SpecFault[]): FactoreeDecision[] => {
  const seen = new Set<string>();
  const decisions: FactoreeDecision[] = [];
  for (const fault of faults) {
    const what =
      fault.requirement !== null
        ? `the spec requirement "${fault.requirement}" of ${fault.repository}`
        : fault.capability !== null
          ? `the spec capability "${fault.capability}" of ${fault.repository}`
          : `the Why sentence of the spec change of ${fault.repository}, and used the work item title`;
    if (seen.has(what)) continue;
    seen.add(what);
    decisions.push({
      kind: "spec",
      statement: fault.requirement === null && fault.capability === null ? `replaced ${what}` : `did not write ${what}`,
      reason: fault.problem.replace(/\.$/, ""),
    });
  }
  return decisions;
};
