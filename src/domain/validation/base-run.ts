import type { OnBase, ValidationAssertion, ValidationMethod } from "~/domain/validation/validation-contract.js";
import type { AssertionResult } from "~/domain/validation/validation-result.js";

/**
 * docs/specs/proof-without-a-page.md. The result of one check in a base sprite. A compile error is a
 * weaker fact than a failed assertion, so `did_not_build_on_base` stays apart from `fails_on_base`.
 */
export const BASE_OUTCOMES = ["fails_on_base", "passes_on_base", "did_not_build_on_base", "base_did_not_run"] as const;
export type BaseOutcome = (typeof BASE_OUTCOMES)[number];

export const isBaseOutcome = (value: unknown): value is BaseOutcome => typeof value === "string" && (BASE_OUTCOMES as readonly string[]).includes(value);

/** The proof pack words of each base outcome. */
export const BASE_OUTCOME_WORDS: Record<BaseOutcome, string> = {
  fails_on_base: "fails on base",
  passes_on_base: "passes on base",
  did_not_build_on_base: "did not build on base",
  base_did_not_run: "base did not run",
};

/** docs/specs/proof-without-a-page.md. The kind of proof of one check under "Checks". */
export type ProofLabel = "Proven" | "Holds" | "Not proven" | "Base did not run";

/** docs/specs/proof-without-a-page.md. Why a run has no base outcome at all. */
export const BASE_RUN_NOT_AVAILABLE_FOR_SET = "Base run not available for a change set.";
export const BASE_RUN_OFF = "Base run is off for this product.";

/** The verify command whose failure in the base sprite makes a failed test entry `did_not_build_on_base`. */
export const BUILD_COMMAND_NAME = "build";

/**
 * docs/specs/proof-without-a-page.md. The base outcome of one check from its result in the base
 * sprite. A PASS passes on base. A FAIL fails on base, except a `test` entry when the repository's
 * `build` command also failed there: then it did not build. A BLOCKED or an UNSTABLE result gives
 * no fact about the base, so the base did not run for that check (DI-21.333). `buildFailed` is
 * null when the repository has no `build` command, or the entry is no `test` entry. A `test` check
 * whose frozen test file is not in the base sprite fails there only because the file is absent, so
 * the base did not run for it either (DI-21.345).
 */
export const baseOutcomeOf = (
  result: AssertionResult,
  method: ValidationMethod,
  buildFailed: boolean | null,
  testFileInBase = true,
): BaseOutcome => {
  if (method === "test" && !testFileInBase) return "base_did_not_run";
  if (result === "PASS") return "passes_on_base";
  if (result === "FAIL") return method === "test" && buildFailed === true ? "did_not_build_on_base" : "fails_on_base";
  return "base_did_not_run";
};

/**
 * True when the base outcome differs from the frozen prediction. `did_not_build_on_base` matches
 * `fails` and differs from `passes`: a test that cannot compile without the change still depends on
 * it. A base that did not run, and a contract with no prediction, judge nothing.
 */
export const isNotProven = (onBase: OnBase | undefined, base: BaseOutcome | undefined): boolean => {
  if (onBase === undefined || base === undefined || base === "base_did_not_run") return false;
  const failedOnBase = base === "fails_on_base" || base === "did_not_build_on_base";
  return onBase === "fails" ? !failedOnBase : failedOnBase;
};

/**
 * docs/specs/proof-without-a-page.md. The label of one check: `Proven` when it failed on base as
 * predicted and passes on the change, `Holds` when it passes on both as predicted, `Not proven`
 * when the base differs from the prediction, `Base did not run` when no base outcome exists. Null
 * for a contract with no prediction, which shows the base outcome and no label, and for a check
 * that did not pass on the change, whose line keeps its own result.
 */
export const proofLabelOf = (onBase: OnBase | undefined, base: BaseOutcome | undefined, change: AssertionResult): ProofLabel | null => {
  if (onBase === undefined) return null;
  if (change !== "PASS") return null;
  if (base === undefined || base === "base_did_not_run") return "Base did not run";
  if (isNotProven(onBase, base)) return "Not proven";
  return onBase === "fails" ? "Proven" : "Holds";
};

/** The useful fact of a check that still passes on base while it was predicted to fail there. */
export const ALREADY_HELD = "this already held before the change";

/** The reason a Not proven check gives under "Needs your attention". */
export const notProvenReason = (onBase: OnBase, base: BaseOutcome): string =>
  onBase === "fails" && base === "passes_on_base"
    ? `${ALREADY_HELD}: the check passes on base, and the refiner predicted it fails there`
    : `the check ${BASE_OUTCOME_WORDS[base]}, and the refiner predicted it ${onBase === "fails" ? "fails" : "passes"} there`;

const normalizePath = (path: string): string => path.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");

/**
 * docs/specs/proof-without-a-page.md. The files of the patch a base sprite takes: each changed file
 * that a frozen test path names, or that lies under a test path that names a directory. No other
 * file of the patch reaches the base sprite, so the test runs against the old code.
 */
export const baseSpriteFiles = (changedFiles: readonly string[], testPaths: readonly string[]): string[] => {
  const paths = [...new Set(testPaths.map(normalizePath).filter((path) => path !== "" && !path.split("/").includes("..")))];
  return [...new Set(changedFiles)]
    .filter((file) => {
      const normalized = normalizePath(file);
      return paths.some((path) => normalized === path || normalized.startsWith(`${path}/`));
    })
    .sort();
};

/**
 * docs/specs/proof-without-a-page.md, DI-21.693. True for a `test` check that must pass on base and
 * whose own test file is not one of the patch: it can run on base without the test files of the
 * patch. A check whose own test file goes away could run no test and pass, so it is no such check.
 */
export const runsWithoutTestFiles = (assertion: Pick<ValidationAssertion, "method" | "onBase" | "testPath">, testFiles: readonly string[]): boolean =>
  assertion.method === "test" &&
  assertion.onBase === "passes" &&
  assertion.testPath !== undefined &&
  !testFiles.map(normalizePath).includes(normalizePath(assertion.testPath));

/**
 * DI-21.731. The files of the patch that are not the own test file of a `test` check that must fail on
 * base. One command often runs a whole folder of tests, so a failure there can come from such a file.
 * Empty when the patch holds no own test file of the check, which could then run no test and pass.
 */
export const otherTestFiles = (assertion: Pick<ValidationAssertion, "method" | "onBase" | "testPath">, testFiles: readonly string[]): string[] => {
  if (assertion.method !== "test" || assertion.onBase !== "fails" || assertion.testPath === undefined) return [];
  const own = new Set(baseSpriteFiles(testFiles, [assertion.testPath]));
  return own.size === 0 ? [] : testFiles.filter((file) => !own.has(file));
};

/**
 * docs/specs/proof-without-a-page.md, DI-21.696. True when the base sprite holds every changed file
 * of the patch. It then equals the change, so a check of those files cannot fail there.
 */
export const holdsWholePatch = (changedFiles: readonly string[], baseFiles: readonly string[]): boolean =>
  changedFiles.length > 0 && changedFiles.every((file) => baseFiles.includes(file));

/**
 * DI-21.696. True for a `command` check that must fail on base. When the base sprite equals the
 * change, it must read the base version of the test files. A `test` check stays with the files it names.
 */
export const readsBaseTestFiles = (assertion: Pick<ValidationAssertion, "method" | "onBase">): boolean => assertion.method === "command" && assertion.onBase === "fails";

/** docs/specs/proof-without-a-page.md. One stored base outcome of one assertion. */
export interface BaseOutcomeRecord {
  assertionKey: string;
  /** The row identifier of the assertion. */
  validationAssertionId: string;
  /** The attempt whose passing plan ran on base. */
  attempt: number;
  /** 1 for the base run, 2 for the base sprite of the Not proven round. */
  round: number;
  outcome: BaseOutcome;
  /** True when a test entry failed on base and the repository has no verify command named build. */
  buildNotChecked: boolean;
  reason: string;
  /**
   * The redacted base evidence of the check, as §38 records the change side: the request and
   * response of an http entry, the output of a command. A round 2 row also holds `change`, the
   * result of the rewritten entry on the change.
   */
  evidence: Record<string, unknown>;
}

/** docs/specs/proof-without-a-page.md. The base outcomes of a run. A row is written once. */
export interface BaseOutcomeStore {
  /** Writes each row once. A retry that presents the same assertion, attempt and round writes nothing. */
  save(tenantId: string, runId: string, rows: readonly BaseOutcomeRecord[]): Promise<void>;
  /** Every row of the run, oldest first. */
  list(tenantId: string, runId: string): Promise<BaseOutcomeRecord[]>;
}

/**
 * The base outcome of each assertion the proof pack reads: the row of the newest attempt, and of
 * its newest round. Rows of an earlier attempt describe a patch a repair replaced.
 */
export const latestBaseOutcomes = (rows: readonly BaseOutcomeRecord[]): Map<string, BaseOutcomeRecord> => {
  const newestAttempt = rows.reduce((max, row) => Math.max(max, row.attempt), 0);
  const latest = new Map<string, BaseOutcomeRecord>();
  for (const row of rows) {
    if (row.attempt !== newestAttempt) continue;
    const known = latest.get(row.assertionKey);
    if (known === undefined || row.round > known.round) latest.set(row.assertionKey, row);
  }
  return latest;
};
