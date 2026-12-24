/**
 * docs/specs/own-proposals-and-parallel-runs.md. A determined proposal Factoree took without asking
 * a human. The reason is what lets a reviewer check it, so a decision never exists without one.
 */
export interface FactoreeDecision {
  /** What the decision settled. */
  kind: "target" | "criterion" | "dropped" | "not_built" | "visual_evidence" | "refiner" | "merge_order" | "commit_type" | "spec";
  /** The decision as a verb phrase after "Factoree", for example "chose alternayte/c-dash". */
  statement: string;
  /** Why, as a clause after "because". */
  reason: string;
}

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
