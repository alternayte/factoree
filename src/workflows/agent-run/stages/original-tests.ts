import { CancellationScope, patched } from "@temporalio/workflow";
import type { OriginalTestsTarget } from "~/activities/original-tests.activities.js";
import type { PrepareCheckSandboxActivityOutput } from "~/activities/sandbox.activities.js";
// The workflow bundler resolves a relative path only, so value imports do not use the `~/` alias.
import { isTestFile, testPathsIn, type WeakenedTests } from "../../../domain/validation/original-tests.js";
import { buildBaseRunActivities } from "../activities.js";
import { causeOf } from "../failures.js";
import { PATCH } from "../patches.js";
import { rethrowControl, type Run } from "../run.js";
import { stepBudget } from "./base-run.js";
import type { ReviewOutcome } from "./review.js";

/** The time the activity keeps after its last command, to put the result together. */
const RESULT_MARGIN_MS = 30_000;

/** The targets of a check sprite, each with its own commands, report and stack. */
const targetsOf = (sprite: PrepareCheckSandboxActivityOutput): OriginalTestsTarget[] => {
  const facts = sprite.checkedTargets ?? [];
  if (sprite.setCheck === undefined || facts.length === 0) {
    return [
      {
        repository: null,
        path: sprite.primaryPath,
        baseSha: sprite.baseSha,
        treeSha: sprite.treeSha,
        commands: sprite.verifyCommands,
        testReport: sprite.runtime.testReport ?? null,
        environment: {},
        services: null,
      },
    ];
  }
  return sprite.setCheck.targets.flatMap((target) => {
    const fact = facts.find((candidate) => candidate.repository === target.repository);
    if (fact === undefined) return [];
    return [
      {
        repository: target.repository,
        path: target.path,
        baseSha: fact.baseSha,
        treeSha: fact.treeSha,
        commands: target.verifyCommands,
        testReport: target.testReport ?? null,
        environment: target.environment,
        services: target.services,
      },
    ];
  });
};

/**
 * docs/specs/check-file-policy.md. One original tests run in a check sprite that is no source of
 * publication. A run that has no time or that fails proves nothing about the tests, so it marks the
 * files. It never starts a repair and never ends the run.
 */
const runOriginalTests = async (run: Run, sprite: PrepareCheckSandboxActivityOutput, attempt: number, files: string[]): Promise<WeakenedTests[]> => {
  const didNotRun = (reason: string): WeakenedTests[] => [{ files, reason: `the original test files did not run on this change: ${reason}`, output: null }];
  const budget = stepBudget(run);
  if (budget === 0) return didNotRun("the run deadline left no time for them");
  try {
    // A stop of the run cancels it, as it cancels an agent session. The result is null then.
    const result = await run.agentActivity(() =>
      buildBaseRunActivities(budget).runOriginalTests({
        tenantId: run.input.tenantId,
        runId: run.id,
        productId: run.input.productId,
        spriteId: sprite.spriteId,
        adapter: sprite.adapter,
        workspacePath: sprite.workspacePath,
        attempt,
        timeoutMs: budget - RESULT_MARGIN_MS,
        targets: targetsOf(sprite),
      }),
    );
    return result?.weakened ?? [];
  } catch (error) {
    rethrowControl(error);
    return didNotRun(causeOf(error).trim().replace(/[.\s]+$/, "").slice(0, 300) || "the step failed");
  }
};

/** The original tests run of one attempt, beside user validation. */
export interface LiveOriginalTests {
  scope: CancellationScope;
  /** Null when the run did not start: a history from before it, or a cancel. It never rejects. */
  branch: Promise<WeakenedTests[] | null>;
}

/**
 * docs/specs/check-file-policy.md. Waits for the reviewer beside the main path, and starts the original
 * tests run in its check sprite when the review has no blocker and the change edits or deletes a test
 * file of the base. Any other review calls no `patched` and adds no command, so an open run of an
 * older release replays.
 */
export const startOriginalTests = (run: Run, review: Promise<ReviewOutcome>, attempt: number): LiveOriginalTests => {
  const scope = new CancellationScope({ cancellable: true });
  const live: LiveOriginalTests = {
    scope,
    branch: scope.run(async () => {
      const outcome = await review;
      if (outcome.kind !== "review" || !outcome.review.reportUsable || !outcome.review.passed) return null;
      const files = outcome.review.testFiles ?? [];
      const sprite = run.reviewSprite;
      if (files.length === 0 || sprite === null || scope.consideredCancelled || !patched(PATCH.originalTests)) return null;
      run.liveOriginalTests = live;
      try {
        return await runOriginalTests(run, sprite, attempt, files);
      } catch {
        // Only a cancel reaches here: a repair replaces the change, or the run ended.
        return null;
      }
    }),
  };
  return live;
};

/** The marks of the original tests run, once it ended. Posts what it does, because it can take as long as verify. */
export const awaitOriginalTests = async (run: Run, live: LiveOriginalTests, files: readonly string[]): Promise<WeakenedTests[]> => {
  if (run.liveOriginalTests !== live) return (await live.branch) ?? [];
  await run.progress(
    `The change edits or deletes ${String(files.length)} existing test ${files.length === 1 ? "file" : "files"}, so Factoree runs the original ${files.length === 1 ? "version" : "versions"} against the change.`,
  );
  const weakened = (await live.branch) ?? [];
  run.liveOriginalTests = null;
  await run.progress(originalTestsSummary(weakened));
  return weakened;
};

/**
 * docs/specs/check-file-policy.md. The same run on a merge that Factoree checked with no agent, in its
 * one check sprite: the push comes from a trusted checkout, so that sprite publishes nothing. No
 * reviewer named the edited files, so the activity tells them from the new ones.
 */
export const checkMergedTests = async (run: Run, sprite: PrepareCheckSandboxActivityOutput, testPaths: readonly string[]): Promise<WeakenedTests[]> => {
  const files =
    sprite.checkedTargets === undefined
      ? sprite.changedFiles.filter((file) => isTestFile(file, testPaths))
      : sprite.checkedTargets.flatMap((target) => {
          const paths = testPathsIn(testPaths, target.repository);
          return target.changedFiles.filter((file) => isTestFile(file, paths)).map((file) => `${target.repository}/${file}`);
        });
  if (files.length === 0 || !patched(PATCH.mergedOriginalTests)) return [];
  const weakened = await runOriginalTests(run, sprite, 1, files);
  if (run.stopped) await run.cancel();
  return weakened;
};

const originalTestsSummary = (weakened: readonly WeakenedTests[]): string =>
  weakened.length === 0
    ? "The original test files pass on the change, so the edits weaken no test."
    : `The change weakens tests. ${weakened.map((item) => `${item.files.join(", ")}: ${item.reason}.`).join(" ")}`;
