import type { ActionPolicy } from "~/domain/policy/action-policy.js";
import { guardAgainstForbiddenMaterial } from "~/domain/runs/implementer-input.js";
import { REVIEW_REPORT_SCHEMA_TEXT } from "~/domain/review/review-report.js";
import { REVIEWER_PROMPT_VERSION, renderReviewerPrompt } from "~/prompts/reviewer.js";
import { unbumpedPromptFiles } from "~/domain/self-retro/self-improvement.js";

/**
 * SDD section 40 and SDD section 43. Exactly the fixed review baseline, plus the change under
 * review. No field can carry an Implementer transcript or an Implementer summary, which is the
 * strongest form of the SDD section 40 rule.
 */
export interface BuildReviewerInput {
  goal: string;
  validationContract: string;
  contextContract: string | null;
  constraints: string[];
  /** docs/specs/requirements-without-a-check.md. The criteria that no check proves. */
  requirements?: string[];
  sourceDiff: string;
  diffTruncated: boolean;
  changedFiles: string[];
  /** docs/specs/check-file-policy.md. Each test file of the base that the change edits or deletes. */
  testFiles?: ReadonlyArray<{ path: string; change: "edited" | "deleted" }>;
  verificationSummary: string;
  repositoryInstructions: string;
  reportPath: string;
  actionPolicy: ActionPolicy;
  /** Non-production Project test secrets only. See SDD section 30. */
  projectTestSecrets: Record<string, string>;
  /** docs/specs/work-item-images-and-links.md. One line per image file of the check sprite. */
  imageFiles?: string[];
  /** docs/specs/self-retro.md. True for a `self-improvement` work item. */
  selfImprovement?: boolean;
  /** DI-21.443. Every file under src/prompts/ of the reviewed tree, read only for such a work item. */
  promptFiles?: ReadonlyMap<string, string>;
}

export interface ReviewerInput {
  prompt: string;
  promptVersion: string;
  environment: Record<string, string>;
}

export const buildReviewerInput = (input: BuildReviewerInput): ReviewerInput => {
  guardAgainstForbiddenMaterial(input.projectTestSecrets);

  return {
    prompt: renderReviewerPrompt({
      goal: input.goal,
      validationContract: input.validationContract,
      contextContract: input.contextContract,
      constraints: input.constraints,
      requirements: input.requirements ?? [],
      sourceDiff: input.sourceDiff,
      diffTruncated: input.diffTruncated,
      changedFiles: input.changedFiles,
      testFiles: input.testFiles ?? [],
      verificationSummary: input.verificationSummary,
      repositoryInstructions: input.repositoryInstructions,
      reportPath: input.reportPath,
      actionPolicy: input.actionPolicy.describe(),
      reportSchema: REVIEW_REPORT_SCHEMA_TEXT,
      imageFiles: input.imageFiles ?? [],
      selfImprovement: input.selfImprovement === true ? { unbumpedPrompts: unbumpedPromptFiles(input.sourceDiff, input.promptFiles ?? new Map()) } : null,
    }),
    promptVersion: REVIEWER_PROMPT_VERSION,
    environment: { ...input.projectTestSecrets },
  };
};
