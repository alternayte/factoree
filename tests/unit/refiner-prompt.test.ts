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

  it("keeps work whose base already holds the behaviour as a regression test", () => {
    expect(prompt).toContain(
      "When the base already holds the required behaviour, set `onBase` to `passes` and keep the work as a regression test: the check passes on both.",
    );
    expect(prompt).toContain("Do not freeze a check that passes on the base as proof of behaviour the ticket says is missing.");
  });

  it("states that a base result differing from onBase proves nothing and turns the pull request into a draft", () => {
    expect(prompt).toContain(
      "a check whose base result differs from `onBase` proves nothing and turns the pull request into a draft.",
    );
  });

  it("bumps the prompt version above refiner@26", () => {
    const match = /^refiner@(\d+)$/.exec(REFINER_PROMPT_VERSION);
    expect(match).not.toBeNull();
    expect(Number(match?.[1])).toBeGreaterThan(26);
  });
});
