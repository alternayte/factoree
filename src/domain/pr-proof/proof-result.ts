import { ALREADY_HELD, BASE_OUTCOME_WORDS, proofLabelOf, type BaseOutcome } from "~/domain/validation/base-run.js";
import type { OnBase } from "~/domain/validation/validation-contract.js";
import type { AssertionResult } from "~/domain/validation/validation-result.js";
import type { FrozenRemarks, PrProofConclusion } from "./pr-proof.js";

/** docs/specs/pr-proof.md. The result of one criterion of a PR proof. */
export type CriterionLabel = "Proven" | "Holds" | "Failed" | "Not in this pull request" | "Not proven" | "Not checked" | "Unclear" | "Needs a person";

export interface CriterionResult {
  statement: string;
  label: CriterionLabel;
  /** What the check saw on the old code and on the new code. Empty when no check ran. */
  oldCode: string;
  newCode: string;
  /** Why the criterion has this label, when the two sides do not say it. */
  reason: string;
  /** What a person does to see it again. */
  steps: string[];
  evidence: Array<{ label: string; url: string }>;
}

/** What Factoree stored of one check. */
export interface CheckedCriterion {
  statement: string;
  onBase: OnBase | undefined;
  base: { outcome: BaseOutcome; reason: string } | undefined;
  change: { result: AssertionResult; reason: string };
  steps: string[];
  evidence: CriterionResult["evidence"];
}

export interface PrProofReport {
  criteria: CriterionResult[];
  /** The existing test files that the pull request edits or deletes, and what their original versions show. */
  testFiles: { files: string[]; weakened: Array<{ files: string[]; reason: string }> };
  notes: string[];
}

const sentence = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * The label of one check. A check that fails on both sides of a pull request that does a part of the
 * issue belongs to another pull request. Without a result on the old code nobody knows that, so such a
 * check is not "Failed".
 */
export const criterionOf = (check: CheckedCriterion, whole: boolean): CriterionResult => {
  const { statement, steps, evidence, base, change, onBase } = check;
  // A build that fails says nothing about the criterion on the old code.
  const failedOnBase = base?.outcome === "fails_on_base";
  const sides = {
    statement,
    steps,
    evidence,
    oldCode: base === undefined ? "not run" : BASE_OUTCOME_WORDS[base.outcome].replace("on base", "").replace("base ", "").trim(),
    newCode: change.result === "PASS" ? "passes" : change.result === "FAIL" ? "fails" : change.result === "UNSTABLE" ? "unstable" : "not run",
  };
  const reason = sentence(change.reason);
  if (change.result === "FAIL") {
    if (whole || base?.outcome === "passes_on_base") return { ...sides, label: "Failed", reason };
    if (failedOnBase) return { ...sides, label: "Not in this pull request", reason };
    return { ...sides, label: "Not checked", reason: `The check fails on the new code. The check gave no result on the old code, so Factoree cannot tell whether this pull request had to change it. ${reason}` };
  }
  if (change.result !== "PASS") return { ...sides, label: "Not checked", reason };
  const label = proofLabelOf(onBase, base?.outcome, change.result);
  if (label === "Proven" || label === "Holds") return { ...sides, label, reason: "" };
  if (label === "Not proven") {
    return { ...sides, label, reason: onBase === "fails" ? `The check also passes on the old code: ${ALREADY_HELD}.` : "The check fails on the old code, where it had to pass." };
  }
  if (onBase === undefined && base !== undefined && base.outcome !== "base_did_not_run") {
    return { ...sides, label: "Not checked", reason: "The check passes on the new code. Nobody predicted its result on the old code, so it proves nothing." };
  }
  return { ...sides, label: "Not checked", reason: `The check passes on the new code. It gave no result on the old code${base === undefined ? "" : `: ${sentence(base.reason)}`}` };
};

const without = (statement: string, label: CriterionLabel, reason: string, evidence: CriterionResult["evidence"] = []): CriterionResult => ({
  statement,
  label,
  reason,
  evidence,
  oldCode: "",
  newCode: "",
  steps: [],
});

/** The criteria that no check proves. `pictures` holds the screenshot of each page that a person judges. */
export const criteriaWithoutCheck = (remarks: FrozenRemarks, pictures: ReadonlyMap<string, string>): CriterionResult[] => [
  ...remarks.forYourEye.map((item) => {
    const url = pictures.get(item.id);
    return without(item.statement, "Needs a person", `A person judges this by eye on the page ${item.route}.`, url === undefined ? [] : [{ label: "screenshot", url }]);
  }),
  // The refiner lists a criterion for the eye of a person among the unchecked ones too.
  ...remarks.unchecked.filter((statement) => !remarks.forYourEye.some((item) => item.statement === statement)).map((statement) => without(statement, "Needs a person", "No check can prove this.")),
  ...remarks.unclear.map((fact) => without(fact.quote, "Unclear", fact.question)),
];

/** The result of the GitHub check and its one-line title. Only a failed criterion can turn it red. */
export const conclusionOf = (criteria: readonly CriterionResult[], failsCheck: boolean): { conclusion: PrProofConclusion; title: string } => {
  const count = (label: CriterionLabel): number => criteria.filter((criterion) => criterion.label === label).length;
  const proven = count("Proven") + count("Holds");
  const total = criteria.length;
  const others = (["Failed", "Not in this pull request", "Not proven", "Not checked", "Unclear", "Needs a person"] as const)
    .filter((label) => count(label) > 0)
    .map((label) => `${String(count(label))} ${label.charAt(0).toLowerCase()}${label.slice(1)}`);
  if (total === 0) return { conclusion: "neutral", title: "No requirements found" };
  const title = `${String(proven)} of ${String(total)} ${total === 1 ? "requirement" : "requirements"} proven${others.length === 0 ? "" : `: ${others.join(", ")}`}`;
  return { conclusion: proven === total ? "success" : failsCheck && count("Failed") > 0 ? "failure" : "neutral", title };
};
