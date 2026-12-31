import { withFrozenCriterion } from "~/domain/refinement/frozen-criterion.js";
import { withFrozenChecks, type FrozenCheck } from "~/domain/validation/frozen-check.js";
import { describeSignal, signatureOf, withoutValues, type FaultSignal } from "~/domain/validation/fault-signals.js";
import { buildValidationContract, type ValidationCriterion } from "~/domain/validation/validation-contract-builder.js";
import type { OnBase, ValidationContract } from "~/domain/validation/validation-contract.js";
import type { AssertionOutcome } from "~/domain/validation/validation-result.js";
import { isDelegable, REPLAYS, type FindingKind, type FindingResult, type QaFindingRecord } from "./qa-sweep.js";

/** One run of a reproduction in its own new sandbox. */
export interface ReplayRun {
  /** `other`: the check failed, and not in a way that shows the finding. `unstable`: it failed and then passed in one sandbox. */
  result: "failed" | "passed" | "other" | "unstable" | "blocked";
  /** What failed, equal for the same defect in two runs. Empty unless the check showed the finding. */
  signatures: string[];
  reason: string;
}

type Steps = Array<Record<string, unknown>>;
const recordsOf = (value: unknown): Steps => (Array.isArray(value) ? (value as Steps) : []);
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const requestsOf = (entry: Record<string, unknown>): Steps => {
  const single = entry["request"];
  return typeof single === "object" && single !== null ? [single as Record<string, unknown>] : recordsOf(entry["requests"]);
};

/** The path that an entry looks at: its last page before `end`, or its last request. */
export const routeOfEntry = (entry: Record<string, unknown>, end = Number.POSITIVE_INFINITY): string => {
  const path = entry["kind"] === "http" ? text(requestsOf(entry).at(-1)?.["path"]) : text(recordsOf(entry["steps"]).filter((step, index) => step["action"] === "goto" && index <= end).at(-1)?.["path"]);
  return (path === "" ? "/" : path).split(/[?#]/)[0] || "/";
};

/** The order in which a signal names a fault: the strongest one first. */
const STRENGTH: Record<FaultSignal["kind"], number> = { crash: 0, page_error: 1, server_error: 2, caught_error: 3 };

const failedStepOf = (outcome: AssertionOutcome): Record<string, unknown> | undefined =>
  recordsOf(outcome.artifacts.find((artifact) => artifact.kind === "assertion-log")?.metadata["steps"]).find((step) => step["passed"] === false);
const planStepOf = (entry: Record<string, unknown>, failed: Record<string, unknown>): { index: number; step: Record<string, unknown> } => {
  const index = typeof failed["index"] === "number" ? failed["index"] : 0;
  return { index, step: recordsOf(entry["steps"])[index] ?? {} };
};

/**
 * docs/specs/caught-crash.md. The app caught its own crash and shows an error page. It needs both
 * signs: the error in the console and the step that failed. Null without one of them.
 */
const caughtCrash = (entry: Record<string, unknown>, outcome: AssertionOutcome, faults: readonly FaultSignal[]): Pick<ReplayRun, "signatures" | "reason"> | null => {
  const failed = failedStepOf(outcome);
  if (faults.length === 0 || failed === undefined) return null;
  const { step } = planStepOf(entry, failed);
  const at = `${text(failed["action"])} ${withoutValues(text(step["selector"]))}`.trim();
  return { signatures: [...new Set(faults.map((fault) => `${signatureOf(fault)}, ${at}`))], reason: [...new Set(faults.map(describeSignal))].join(" ") };
};

/** The expectation that a check broke, or null when it failed before it could look. */
const expectationSignature = (entry: Record<string, unknown>, outcome: AssertionOutcome): string | null => {
  if (entry["kind"] === "http") {
    const observed = outcome.artifacts.find((artifact) => artifact.kind === "request-response")?.metadata;
    if (typeof observed?.["status"] !== "number") return null;
    const status = observed["status"] === observed["expectStatus"] ? "body" : String(observed["status"]);
    return `expectation ${text(observed["method"])} ${withoutValues(routeOfEntry(entry))} ${status}`;
  }
  const failed = failedStepOf(outcome);
  if (failed === undefined || !text(failed["action"]).startsWith("expect")) return null;
  // DI-21.734. The selector matched two elements, so the check looked at neither and fails after a fix too.
  if (/strict mode violation/i.test(text(failed["detail"]))) return null;
  const { index, step } = planStepOf(entry, failed);
  return `expectation ${withoutValues(routeOfEntry(entry, index))} ${text(failed["action"])} ${withoutValues(text(step["selector"]))} ${withoutValues(text(failed["detail"]))}`.trim();
};

/**
 * docs/specs/qa-sweep.md, "Prove". What one outcome shows. A `fault` needs a sign that the app broke:
 * a step that only fails can be a wrong step. An `expectation` needs a failed expectation, or a
 * response of 500 or more (DI-21.713), which comes first in its signatures.
 */
export const replayOf = (kind: Exclude<FindingKind, "look">, entry: Record<string, unknown>, outcome: AssertionOutcome): ReplayRun => {
  const { reason } = outcome;
  if (outcome.result === "PASS") return { result: "passed", signatures: [], reason };
  if (outcome.result === "UNSTABLE") return { result: "unstable", signatures: [], reason };
  if (outcome.result !== "FAIL") return { result: "blocked", signatures: [], reason };
  if (kind === "fault") {
    const signs = [...(outcome.faults ?? [])].sort((left, right) => STRENGTH[left.kind] - STRENGTH[right.kind]);
    const faults = signs.filter((fault) => fault.kind !== "caught_error");
    if (faults.length === 0) {
      const crash = caughtCrash(entry, outcome, signs);
      return crash === null ? { result: "other", signatures: [], reason } : { result: "failed", ...crash };
    }
    return { result: "failed", signatures: [...new Set(faults.map((fault) => signatureOf(fault)))], reason: [...new Set(faults.map(describeSignal))].join(" ") };
  }
  const errors = (outcome.faults ?? []).filter((fault) => fault.kind === "server_error");
  const expectation = expectationSignature(entry, outcome);
  const signatures = [...new Set([...errors.map((fault) => signatureOf(fault)), ...(expectation === null ? [] : [expectation])])];
  if (signatures.length === 0) return { result: "other", signatures, reason };
  // The reason of an http check names the status already.
  const answers = entry["kind"] === "http" ? [] : [...new Set(errors.map(describeSignal))];
  return { result: "failed", signatures, reason: [reason, ...answers].join(" ") };
};

/** The signature of a finding that no run showed, from what the explorer wrote. */
const claimSignature = (entry: Record<string, unknown>): string => {
  const last = entry["kind"] === "http" ? requestsOf(entry).at(-1) : recordsOf(entry["steps"]).filter((step) => step["action"] !== "screenshot").at(-1);
  return withoutValues(`claim ${routeOfEntry(entry)} ${text(last?.["method"] ?? last?.["action"])} ${text(last?.["selector"])}`);
};

/** What the runs of a finding decide. `kind` is set when they show that the app broke, whatever the explorer called it. */
export interface SettledFinding {
  result: FindingResult;
  signature: string;
  kind?: "fault";
}

const isServerError = (signature: string): boolean => signature.startsWith("server_error ");

/** The result of the runs, or null while a run is missing. */
export const judgeReplays = (entry: Record<string, unknown>, runs: readonly ReplayRun[]): SettledFinding | null => {
  const signature = runs.flatMap((run) => run.signatures)[0] ?? claimSignature(entry);
  if (runs.some((run) => run.result === "blocked")) return { result: "not_checked", signature };
  if (runs.length < REPLAYS) return null;
  const [first, ...others] = runs;
  const same = first!.signatures.find((candidate) => others.every((run) => run.signatures.includes(candidate)));
  if (same !== undefined) return { result: "proven", signature: same, ...(isServerError(same) ? { kind: "fault" as const } : {}) };
  if (runs.some((run) => run.result === "failed" || run.result === "unstable")) return { result: "flaky", signature };
  return { result: runs.some((run) => run.result === "other") ? "step_failed" : "not_reproduced", signature };
};

/**
 * docs/specs/qa-finding-recheck.md. What the runs of a re-check decide, or null while a run is missing.
 * `still`: each run failed with the signature of the finding. `fixed`: each run passed.
 */
export const judgeRecheck = (
  entry: Record<string, unknown>,
  signature: string | null,
  runs: readonly ReplayRun[],
): { kind: "still" } | { kind: "fixed" } | { kind: "blocked"; reason: string } | { kind: "changed"; settled: SettledFinding } | null => {
  const blocked = runs.find((run) => run.result === "blocked");
  if (blocked !== undefined) return { kind: "blocked", reason: blocked.reason };
  const settled = judgeReplays(entry, runs);
  if (settled === null) return null;
  if (signature !== null && runs.every((run) => run.signatures.includes(signature))) return { kind: "still" };
  return runs.every((run) => run.result === "passed") ? { kind: "fixed" } : { kind: "changed", settled };
};

/** A look has no reproduction, so its place on the page names it. */
export const lookSignature = (route: string, element: string): string => withoutValues(`look ${route.split(/[?#]/)[0] || "/"} ${element.toLowerCase()}`);

/** The one line of an issue that the frozen reproduction proves. Refinement replaces it with the criterion. */
export const QA_REPRODUCTION_STATEMENT = "The check that showed this defect passes with the change.";

/** The check of a finding. Only the check of a fault fails when the app breaks. */
export const checkOfFinding = (finding: Pick<QaFindingRecord, "kind" | "entry" | "repositoryFullName">): FrozenCheck => {
  if (finding.entry === null) throw new Error("this finding holds no reproduction");
  return { repository: finding.repositoryFullName, entry: finding.kind === "fault" ? { ...finding.entry, failOnFault: true } : finding.entry, testFile: null };
};

/** docs/specs/qa-sweep.md. The reproduction as an acceptance criterion with a base prediction. */
export const findingCriterion = (finding: Pick<QaFindingRecord, "kind" | "entry" | "repositoryFullName">, onBase: OnBase): ValidationCriterion => {
  const check = checkOfFinding(finding);
  const route = routeOfEntry(check.entry);
  return {
    id: "AC-Q1",
    statement: `The check that showed this defect at ${route} passes with the change.`,
    source: `QA sweep: failed the same way in ${String(REPLAYS)} new sandboxes`,
    method: check.entry.kind === "http" ? "http" : "browser",
    target: check.entry.kind === "http" ? `${text(requestsOf(check.entry).at(-1)?.["method"])} ${route}`.trim() : route,
    onBase,
    check,
  };
};

/** The finding behind the issue of a run. `merged`: a pull request of the issue merged, so the base can hold the fix. */
export interface RunFindings {
  ofRun(runId: string): Promise<{ finding: QaFindingRecord; merged: boolean } | null>;
}

/** The criteria of a run for a proven finding: the check that showed it, in place of its line in the issue. */
export const withFindingCriterion = (accepted: readonly ValidationCriterion[], quotes: ReadonlyArray<string | null>, { finding, merged }: { finding: QaFindingRecord; merged: boolean }): ValidationCriterion[] =>
  isDelegable(finding) ? withFrozenCriterion(accepted, quotes, QA_REPRODUCTION_STATEMENT, findingCriterion(finding, merged ? "passes" : "fails")) : [...accepted];

/** The contract and the plan of one run of a reproduction. */
export const replayPlan = (finding: Pick<QaFindingRecord, "kind" | "entry" | "repositoryFullName">, runId: string): { contract: ValidationContract; planText: string } => {
  const { contract } = buildValidationContract({ runId, workItem: "QA finding", goal: "Repeat a finding of a QA sweep.", acceptanceCriteria: [findingCriterion(finding, "fails")], humanAssertions: [] });
  return { contract, planText: withFrozenChecks(JSON.stringify({ version: 1, entries: [] }), contract) };
};
