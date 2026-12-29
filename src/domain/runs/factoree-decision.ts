/**
 * docs/specs/own-proposals-and-parallel-runs.md. A determined proposal Factoree took without asking
 * a human. The reason is what lets a reviewer check it, so a decision never exists without one.
 */
export interface FactoreeDecision {
  /** What the decision settled. */
  kind: "target" | "criterion" | "dropped" | "not_built" | "visual_evidence" | "refiner" | "merge_order" | "commit_type" | "spec" | "answer";
  /** The decision as a verb phrase after "Factoree", for example "chose alternayte/c-dash". */
  statement: string;
  /** Why, as a clause after "because". */
  reason: string;
  /** docs/specs/missing-facts.md, DI-21.722. The question and the answer of a decision of kind "answer". */
  answered?: { question: string; answer: string };
}

/**
 * docs/specs/missing-facts.md, DI-21.722. A person's answer to a missing fact. It is stored with the
 * run, so the pull request names it, and each later run of the work item gets it.
 */
export const answerDecision = (fact: { question: string; answer: string }): FactoreeDecision => ({
  kind: "answer",
  statement: `took "${fact.answer.trim()}" as the answer to "${fact.question.trim()}"`,
  reason: "a person gave it in Linear",
  answered: { question: fact.question, answer: fact.answer },
});

/** The id of the question of a missing fact, before its number. */
export const MISSING_FACT_ID = "missing-fact-";

/** The answers of a stored run, as a later run of the same work item carries them. */
export const answeredFactsOf = (decisions: readonly FactoreeDecision[]): Array<{ questionId: string; question: string; answer: string }> =>
  decisions.flatMap(({ answered }) => (answered === undefined ? [] : [answered])).map((fact, index) => ({ questionId: `${MISSING_FACT_ID}${String(index + 1)}`, ...fact }));

/** The sentence a human reads, in Linear and in the proof pack. */
export const describeDecision = (decision: FactoreeDecision): string =>
  `Factoree ${decision.statement.trim().replace(/[.\s]+$/, "")}, because ${decision.reason.trim().replace(/[.\s]+$/, "")}.`;

const OUTSIDE_SET = "did not build the change to ";

/** DI-21.142. The implementer named a repository outside the frozen targets. The reason holds its own words. */
export const outsideSetDecision = (repository: string, why: string): FactoreeDecision => ({
  kind: "not_built",
  statement: `${OUTSIDE_SET}${repository}`,
  reason: `the targets froze with the Validation Contract, and a change to another repository is a new criterion${why === "" ? "" : `: ${why}`}`,
});

/**
 * docs/specs/benchmark.md. The decisions that Factoree took before the implementer started. The later ones
 * quote the implementer of the past run, so a trial never reads them.
 */
export const decisionsBeforeImplementation = (decisions: readonly FactoreeDecision[]): FactoreeDecision[] => decisions.filter((decision) => !decision.statement.startsWith(OUTSIDE_SET));
