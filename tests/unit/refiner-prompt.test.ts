import { describe, expect, it } from "vitest";
import { REFINER_PROMPT_VERSION, renderRefinerPrompt } from "~/prompts/refiner.js";

const prompt = renderRefinerPrompt({
  workItem: "The delivery retry is missing.",
  goal: "Retry a failed delivery.",
  statedCriteria: ["A failed delivery is retried."],
  contextContract: "None.",
  contextFiles: [],
  primaryRepositoryPath: "/workspace/primary",
  proposalPath: "/workspace/refinement/proposal.json",
  proposalSchema: "{}",
  criteriaLimit: 12,
  questionsLimit: 3,
  skills: [],
});

describe("refiner prompt onBase rule", () => {
  it("sets onBase from what the check gives on the base commit, not from the ticket", () => {
    expect(prompt).toContain("Read the base commit's code for each criterion");
    expect(prompt).toContain(
      "Set `onBase` for each criterion from what its check actually gives on the base commit, not from what the ticket calls the defect.",
    );
  });

  it("freezes work whose base already holds the behaviour as a regression test with passes, never fails", () => {
    expect(prompt).toContain(
      'When the base already holds the required behaviour, the criterion freezes with `onBase: "passes"` as a regression test, and never with `fails`: the check passes on both.',
    );
  });

  it("states that a base result differing from onBase proves nothing and needs a human", () => {
    expect(prompt).toContain(
      "a check whose base result differs from `onBase` proves nothing and needs a human.",
    );
    expect(prompt).not.toContain("turns the pull request into a draft");
  });

  it("bumps the prompt version above refiner@26", () => {
    const match = /^refiner@(\d+)$/.exec(REFINER_PROMPT_VERSION);
    expect(match).not.toBeNull();
    expect(Number(match?.[1])).toBeGreaterThan(26);
  });
});
