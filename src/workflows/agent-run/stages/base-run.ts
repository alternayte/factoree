import { patched } from "@temporalio/workflow";
import type { PrepareCheckSandboxActivityOutput, PrepareSandboxActivityOutput } from "~/activities/sandbox.activities.js";
import type { BaseCheckResult, BaseSprite, RunBaseChecksOutput } from "~/activities/base-run.activities.js";
import type { OnBase } from "~/domain/validation/validation-contract.js";
import type { AssertionResult } from "~/domain/validation/validation-result.js";
// The workflow bundler resolves a relative path only, so value imports do not use the `~/` alias.
import { BASE_OUTCOME_WORDS, BASE_RUN_NOT_AVAILABLE_FOR_SET, BASE_RUN_OFF, holdsWholePatch, isNotProven } from "../../../domain/validation/base-run.js";
import { activities, buildBaseRunActivities, buildSandboxActivities, buildSessionActivities, cancelActivities } from "../activities.js";
import { causeOf, notify } from "../failures.js";
import { PATCH } from "../patches.js";
import { rethrowControl, type Run } from "../run.js";
import { egressOf, sandboxRefOf, spriteOf } from "../sessions.js";
import type { Workspace } from "./preparation.js";

/**
 * docs/specs/proof-without-a-page.md, DI-21.334. The time the base run, the Not proven round and the
 * coverage command leave for publication: a slow stack must never fail a run, so each of them takes
 * only what is left after it, and a base run with less than the floor below does not start.
 */
const PUBLICATION_RESERVE_MS = 10 * 60_000;
const BASE_STEP_FLOOR_MS = 2 * 60_000;

/** The result of one check on the change. */
export interface ChangeResult {
  assertionId: string;
  result: AssertionResult;
  reason: string;
}

/** What the proof steps after the last passed review add to the verified attempt. */
export type BaseProof =
  | { kind: "repair"; failures: string[]; roundUsed: true }
  | {
      kind: "done";
      /** True when this call spent the one Not proven round of the run. */
      roundUsed: boolean;
      /** The assertions that are still Not proven. With one, a new pull request is a draft at every level. */
      notProven: string[];
      /** docs/specs/pr-proof.md. The result of each check that the round rewrote, on the change. Only with `proof`. */
      rewritten?: ChangeResult[];
      /** Why the run has no base run, for the proof pack. */
      baseRunNote?: string;
    };

export interface BaseProofInput {
  workspace: Workspace;
  /** The validator's check sprite of the last passed attempt. */
  checked: PrepareCheckSandboxActivityOutput;
  attempt: number;
  goal: string;
  /** The frozen test paths and base predictions. Absent in a contract output of an older history. */
  testPaths: string[];
  onBase: Record<string, OnBase>;
  /** The result of each check on the change, from the passing user validation. */
  changeResults: ChangeResult[];
  /** True once the run spent its one Not proven round. */
  notProvenRoundUsed: boolean;
  /** docs/specs/pr-proof.md. True when another author wrote the change, so no repair follows a failed check. */
  proof?: boolean;
}

/** The budget a proof step may spend, or 0 when it must not start. */
export const stepBudget = (run: Run): number => {
  const left = run.remainingMs() - PUBLICATION_RESERVE_MS;
  return left < BASE_STEP_FLOOR_MS ? 0 : left;
};

/** The fields a base checks activity reads of one sandbox. */
const baseSpriteOf = (prepared: PrepareSandboxActivityOutput): BaseSprite => ({
  ...spriteOf(prepared),
  preview: prepared.preview,
  accounts: prepared.runtime.accounts ?? [],
  ...(prepared.runtime.browserLimits === undefined ? {} : { browserLimits: prepared.runtime.browserLimits }),
  services: prepared.runtime.services ?? null,
  verifyCommands: prepared.verifyCommands.map((command) => ({ name: command.name, run: command.run })),
});

/**
 * One base sprite and its checks: it forks from the warm snapshot at the base SHA with the test
 * files of the patch, runs the plan with the probes of the check sprite, and is deleted at once. A
 * failed preparation, a stop of the deadline or a failed activity gives `base did not run` for each
 * check, and the run goes on as it would have without the base run. One `base_run` stage row records it.
 */
const runOnBase = async (
  run: Run,
  input: BaseProofInput,
  round: number,
  rewritten?: Array<{ entry: unknown; change: { result: AssertionResult; reason: string } }>,
): Promise<BaseCheckResult[]> => {
  const { workspace, checked, attempt } = input;
  const startedAt = new Date(Date.now()).toISOString();
  let checks: RunBaseChecksOutput | null = null;
  let failure: string | null = null;
  let base: PrepareSandboxActivityOutput | null = null;
  const budget = stepBudget(run);
  if (budget === 0) failure = "the run deadline left no time for the base run";
  else {
    try {
      const work = workspace.work;
      const prepared = await buildSandboxActivities(budget).prepareBaseSandbox({
        ...workspace.prepareInput,
        work: { ...spriteOf(work), baseSha: work.baseSha },
        changedFiles: checked.changedFiles,
        testPaths: input.testPaths,
        attempt,
      });
      base = prepared;
      run.baseSprite = prepared;
      checks = await buildBaseRunActivities(Math.max(1, stepBudget(run))).runBaseChecks({
        tenantId: run.input.tenantId,
        runId: run.id,
        productId: run.input.productId,
        sprite: baseSpriteOf(prepared),
        testFiles: prepared.baseFiles,
        patchHasOnlyTestFiles: holdsWholePatch(checked.changedFiles, prepared.baseFiles),
        // One measuring tool reads both sides: the probes come from the check sprite's config.
        probes: checked.runtime.probes ?? [],
        attempt,
        round,
        timeoutMs: Math.max(1, stepBudget(run)),
        ...(rewritten === undefined ? {} : { rewritten: rewritten as NonNullable<Parameters<typeof activities.runBaseChecks>[0]["rewritten"]> }),
      });
    } catch (error) {
      rethrowControl(error);
      failure = causeOf(error).trim().slice(0, 1_000) || "the base sprite did not start";
    } finally {
      const sprite = run.baseSprite;
      run.baseSprite = null;
      if (sprite !== null) {
        await notify(() =>
          cancelActivities.releaseCheckSandbox({ runId: run.id, spriteId: sprite.spriteId, adapter: sprite.adapter, workspacePath: sprite.workspacePath }),
        );
      }
    }
  }
  if (run.stopped) await run.cancel();
  const ran = checks !== null && checks.ran;
  const recorded = await activities.recordBaseRun({
    tenantId: run.input.tenantId,
    runId: run.id,
    attempt,
    round,
    startedAt,
    endedAt: new Date(Date.now()).toISOString(),
    sandboxId: base?.spriteId ?? null,
    didNotRun: ran ? null : { reason: checks?.reason ?? failure ?? "the base sprite did not run the checks", assertionIds: rewritten === undefined ? null : rewritten.map((item) => (item.entry as { assertionId: string }).assertionId) },
  });
  return checks !== null && checks.results.length > 0 ? checks.results : recorded;
};

/** The assertions whose base outcome differs from the frozen prediction, among the checks that passed on the change. */
const notProvenOf = (input: Pick<BaseProofInput, "changeResults" | "onBase">, results: ReadonlyMap<string, BaseCheckResult>): string[] =>
  input.changeResults
    .filter((change) => change.result === "PASS" && isNotProven(input.onBase[change.assertionId], results.get(change.assertionId)?.outcome))
    .map((change) => change.assertionId);

/**
 * docs/specs/proof-without-a-page.md, DI-21.343. The coverage of the added lines, in the validator's
 * check sprite of the last passed attempt. It runs after publication captured the verified patch
 * from that sprite, so a report the command writes never reaches the published tree. A fault reads
 * "coverage did not run".
 */
export const measurePublishedCoverage = async (
  run: Run,
  input: { checked: PrepareCheckSandboxActivityOutput; workspace: Workspace; attempt: number },
): Promise<string | undefined> => {
  const coverage = input.checked.runtime.coverage ?? null;
  if (coverage === null || input.workspace.bases.length > 1) return undefined;
  if (!patched(PATCH.coverage)) return undefined;
  const budget = stepBudget(run);
  if (budget === 0) return "Coverage did not run: the run deadline left no time for it.";
  try {
    const measured = await buildBaseRunActivities(budget).measureCoverage({
      tenantId: run.input.tenantId,
      runId: run.id,
      productId: run.input.productId,
      ...spriteOf(input.checked),
      repositoryUrl: input.workspace.prepareInput.primary.url,
      coverage,
      attempt: input.attempt,
      timeoutMs: budget,
    });
    return measured.line;
  } catch (error) {
    rethrowControl(error);
    return `Coverage did not run: ${causeOf(error).trim().slice(0, 300) || "the command failed"}.`;
  }
};

/**
 * docs/specs/proof-without-a-page.md. The proof steps after the last attempt passed verification,
 * user validation and review: the reviewer's check sprite goes, the base run runs the stored plan
 * in a base sprite, each Not proven check gets one more validator round per run, and publication later runs the coverage
 * command in the validator's check sprite. A change set has no base run, and the product
 * setting `baseRun` turns it off. A rewritten check that fails on the change starts a repair.
 */
export const proveOnBase = async (run: Run, input: BaseProofInput): Promise<BaseProof> => {
  if (!patched(PATCH.baseRun)) return { kind: "done", notProven: [], roundUsed: false };
  if (input.workspace.bases.length > 1) return { kind: "done", notProven: [], roundUsed: false, baseRunNote: BASE_RUN_NOT_AVAILABLE_FOR_SET };
  if (run.input.product.baseRun === false) {
    return { kind: "done", notProven: [], roundUsed: false, baseRunNote: BASE_RUN_OFF };
  }

  // The held slot covers three sandboxes, and the validator's check sprite must live until publication.
  if (patched(PATCH.reviewSpriteRelease)) {
    const pendingBuild = run.reviewBuild;
    run.reviewBuild = null;
    if (pendingBuild !== null) await pendingBuild;
    const reviewSprite = run.reviewSprite;
    run.reviewSprite = null;
    if (reviewSprite !== null) {
      await notify(() =>
        cancelActivities.releaseCheckSandbox({ runId: run.id, spriteId: reviewSprite.spriteId, adapter: reviewSprite.adapter, workspacePath: reviewSprite.workspacePath }),
      );
    }
  }

  await run.progress("Every check passed. Factoree now runs the same checks once more at the base commit, with no change, to see which ones depend on it.");
  const results = new Map((await runOnBase(run, input, 1)).map((result) => [result.assertionId, result]));
  let notProven = notProvenOf(input, results);
  await run.progress(baseSummary(input, results, notProven));

  let roundUsed = false;
  let rewritten: ChangeResult[] = [];
  if (notProven.length > 0 && !input.notProvenRoundUsed && patched(PATCH.notProvenRound)) {
    const budget = stepBudget(run);
    if (budget > 0) {
      roundUsed = true;
      const checked = input.checked;
      const changeOf = new Map(input.changeResults.map((change) => [change.assertionId, change]));
      const round = await run.agentActivity(
        () =>
          buildSessionActivities(budget).notProvenRound({
            tenantId: run.input.tenantId,
            runId: run.id,
            productId: run.input.productId,
            runnerName: checked.runtime.validatorRunner,
            sprite: baseSpriteOf(checked),
            goal: input.goal,
            attempt: input.attempt,
            timeoutMs: budget,
            deadline: run.deadline,
            probes: checked.runtime.probes ?? [],
            egress: egressOf(checked),
            ...(input.proof === true ? { proof: true } : {}),
            notProven: notProven.map((assertionId) => {
              const base = results.get(assertionId);
              return {
                assertionId,
                onChange: `${changeOf.get(assertionId)?.result ?? "PASS"}: ${changeOf.get(assertionId)?.reason ?? ""}`,
                onBase: `${base === undefined ? "no result" : BASE_OUTCOME_WORDS[base.outcome]}, and the refiner predicted it ${input.onBase[assertionId] === "passes" ? "passes" : "fails"} there: ${base?.reason ?? ""}`,
              };
            }),
          }),
        { role: "validator", attempt: input.attempt, ref: sandboxRefOf(checked) },
      );
      if (run.stopped) await run.cancel();
      if (round === null) await run.ensureTime();
      if (round !== null && round.kind === "rejected") {
        await run.progress(`Factoree asked the validator once to sharpen the Not proven checks. The checks stay as they were: ${round.problem}.`);
      }
      if (round !== null && round.kind === "ran") {
        if (round.failures.length > 0 && input.proof !== true) return { kind: "repair", failures: round.failures, roundUsed: true };
        // docs/specs/pr-proof.md. A rewritten check that fails on the change runs on the old code too:
        // the change does a part of the issue when it fails on both.
        const passing = round.results.filter((result) => result.result === "PASS" || (input.proof === true && result.result === "FAIL"));
        if (passing.length > 0) {
          const again = await runOnBase(
            run,
            input,
            2,
            passing.map((result) => ({ entry: result.entry, change: { result: result.result, reason: result.reason } })),
          );
          for (const result of again) results.set(result.assertionId, result);
        }
        if (input.proof === true) rewritten = round.results.map(({ assertionId, result, reason }) => ({ assertionId, result, reason }));
        notProven = notProvenOf({ onBase: input.onBase, changeResults: withRewritten(input.changeResults, rewritten) }, results);
        await run.progress(baseSummary(input, results, notProven));
      }
    }
  }
  return { kind: "done", notProven, roundUsed, ...(rewritten.length === 0 ? {} : { rewritten }) };
};

/** The result of each check on the change, with the result of a rewritten check in place of the first one. */
export const withRewritten = (results: ChangeResult[], rewritten: readonly ChangeResult[]): ChangeResult[] =>
  results.map((result) => rewritten.find((newer) => newer.assertionId === result.assertionId) ?? result);

/** The Linear line after a base run: how many checks it proved, and which ones it did not. */
const baseSummary = (input: BaseProofInput, results: ReadonlyMap<string, BaseCheckResult>, notProven: string[]): string => {
  const ran = [...results.values()].filter((result) => result.outcome !== "base_did_not_run");
  if (ran.length === 0) return "The base run did not run, so no check shows whether it depends on the change. The run goes on as before.";
  const judged = input.changeResults.filter((change) => input.onBase[change.assertionId] !== undefined && results.has(change.assertionId));
  return (
    `The base run checked ${String(ran.length)} of ${String(results.size)} checks at the base commit.` +
    (notProven.length === 0
      ? judged.length === 0
        ? ""
        : " Each one gave the result the refiner predicted."
      : ` ${notProven.join(", ")} gave another result than predicted, so ${notProven.length === 1 ? "it is" : "they are"} Not proven.`)
  );
};
