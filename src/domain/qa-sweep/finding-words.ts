import { describeStep, elementWords, isCheckStep } from "~/domain/validation/step-words.js";
import type { BrowserStep, HttpPlanRequest } from "~/domain/validation/validation-plan.js";
import { REPLAYS, type QaFindingRecord } from "./qa-sweep.js";

/** docs/specs/clear-visual-evidence.md. A finding as a person reads it. Plain text: a caller escapes it. */
export interface FindingWords {
  /** One line: is it a defect, and how sure is that. */
  verdict: string;
  /** What must happen. Null when no check states it. */
  expected: string | null;
  /** What happens instead. Null before a run of Factoree showed it. */
  actual: string | null;
  /** What a person does to see it, in order. Empty with no reproduction. */
  steps: string[];
}

type Finding = Pick<QaFindingRecord, "kind" | "entry" | "replays" | "result" | "verdict">;

const RUNS = String(REPLAYS);
const sentence = (text: string): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return `${flat.charAt(0).toUpperCase()}${flat.slice(1)}${/[.!?]$/.test(flat) ? "" : "."}`;
};
const stepsOf = (entry: Record<string, unknown>): BrowserStep[] => (Array.isArray(entry["steps"]) ? (entry["steps"] as BrowserStep[]) : []);
const requestsOf = (entry: Record<string, unknown>): HttpPlanRequest[] => {
  const single = entry["request"];
  const setup = Array.isArray(entry["setup"]) ? (entry["setup"] as HttpPlanRequest[]) : [];
  if (typeof single === "object" && single !== null) return [...setup, single as HttpPlanRequest];
  return Array.isArray(entry["requests"]) ? (entry["requests"] as HttpPlanRequest[]) : [];
};

const verdictOf = (finding: Finding): string => {
  const proof = `It failed the same way in ${RUNS} of ${RUNS} new sandboxes`;
  switch (finding.result) {
    case null:
      return `Not decided yet. Factoree repeats it in ${RUNS} new sandboxes, and ${String(finding.replays.length)} ended.`;
    case "proven":
      if (finding.verdict === "real") return `Real defect. ${proof}, and the refuter could not disprove it from the code.`;
      if (finding.verdict === "not_a_bug") return `Probably not a bug. ${proof}, but the refuter read the code and says that it is no bug.`;
      if (finding.verdict === "unsure") return `Probably a defect. ${proof}, and the refuter is not sure.`;
      return `Probably a defect. ${proof}. The refuter did not judge it yet.`;
    case "flaky":
      return `Flaky. It did not fail the same way in each of the ${RUNS} new sandboxes, so no check can prove a fix.`;
    case "step_failed": {
      const failed = finding.replays.filter((run) => run.result === "other");
      return `Not proven. A step failed in ${String(failed.length)} of ${RUNS} new sandboxes, and nothing shows that the app broke, so the step itself can be wrong. ${sentence((failed[0]?.reason ?? "").replace(/^The browser scenario for "[^"]*" failed: /, ""))}`;
    }
    case "not_reproduced":
      return `Not reproduced. None of the ${RUNS} new sandboxes showed it.`;
    case "not_checked":
      return "Not checked. Factoree could not run the steps, so nothing proves it.";
    case "shown":
      return "Look for yourself. The screenshot shows it, and no check can prove it.";
  }
};

const checkWords = (step: Extract<BrowserStep, { action: "expectText" | "expectVisible" | "expectHidden" }>): string => (describeStep(step, { values: true }) ?? "").replace(/^Check that /, "");

const expectedOf = ({ kind, entry }: Finding): string | null => {
  if (kind === "look" || entry === null) return null;
  if (entry.kind === "http") {
    const last = requestsOf(entry).at(-1);
    if (last === undefined) return null;
    const holds = last.expectBodyContains === null || last.expectBodyContains === undefined ? "" : ` and holds "${last.expectBodyContains}"`;
    return sentence(`${last.method} ${last.path} answers ${String(last.expectStatus)}${holds}`);
  }
  const last = stepsOf(entry).findLast(isCheckStep);
  if (kind === "expectation") return last === undefined ? null : sentence(checkWords(last));
  return sentence(`the page raises no error and no request answers 500 or more${last === undefined ? "" : `, and ${checkWords(last)}`}`);
};

/** The reason of a run without the words that only Factoree needs. */
const actualOf = ({ replays }: Finding): string | null => {
  const reason = replays.find((run) => run.result === "failed")?.reason;
  if (reason === undefined) return null;
  const told = reason.replace(/^The browser scenario for "[^"]*" failed: /, "");
  const text = /^Expected (.+?) to contain text "[\s\S]*", but after (.+?) it held "([\s\S]*)"\.?$/.exec(told);
  if (text !== null) return sentence(text[3]!.trim() === "" ? `${elementWords(text[1]!)} shows no text` : `${elementWords(text[1]!)} shows "${text[3]!.trim()}"`);
  const missing = /^The selector `(.+?)` never (?:became visible|matched) within (.+?)\.?$/.exec(told);
  if (missing !== null) return sentence(`${elementWords(missing[1]!)} did not appear within ${missing[2]!}`);
  return sentence(told);
};

const manualStepsOf = ({ entry }: Finding): string[] => {
  if (entry === null) return [];
  const account = entry["as"];
  const signIn = typeof account === "string" ? [`Sign in as the account "${account}"`] : [];
  if (entry.kind === "http") {
    return [...signIn, ...requestsOf(entry).map((request) => `Send ${request.method} ${request.path}${request.body === null || request.body === undefined || request.body === "" ? "" : ` with the body ${request.body}`}`)];
  }
  return [
    ...signIn,
    ...stepsOf(entry)
      .map((step) => (isCheckStep(step) ? `Look: ${checkWords(step)}` : describeStep(step, { values: true })))
      .filter((step): step is string => step !== null),
  ];
};

/** The words come from the check that Factoree ran, not from the agent, so the steps are the ones that failed. */
export const findingWords = (finding: Finding): FindingWords => ({
  verdict: verdictOf(finding),
  expected: expectedOf(finding),
  actual: actualOf(finding),
  steps: manualStepsOf(finding).map((step) => step.replace(/\s+/g, " ").trim()),
});
