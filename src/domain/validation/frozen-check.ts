import type { Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";
import { servedTargetOf, type PlanTargetRules } from "./validation-plan.js";
import type { ValidationContract } from "./validation-contract.js";

/**
 * docs/specs/qa-sweep.md. The check that Factoree itself saw fail, frozen with its criterion. The run
 * that fixes the defect runs this entry and this test file, whatever its agents write.
 */
export interface FrozenCheck {
  /** The repository the check ran in. An entry of a change set names it as its target. */
  repository: string;
  /** One validation plan entry with no assertion id. */
  entry: { kind: string; [field: string]: unknown };
  /** The test file that the entry runs, or null. */
  testFile: { path: string; content: string } | null;
}

export const isFrozenCheck = (value: unknown): value is FrozenCheck => {
  if (typeof value !== "object" || value === null) return false;
  const { repository, entry } = value as Record<string, unknown>;
  return typeof repository === "string" && typeof entry === "object" && entry !== null && typeof (entry as Record<string, unknown>)["kind"] === "string";
};

/**
 * The plan text of a validator with each frozen check in place of what the validator wrote for its
 * assertion. A text that is no plan stays as it is, so the plan rules name its fault.
 */
export const withFrozenChecks = (planText: string, contract: ValidationContract, rules?: PlanTargetRules): string => {
  const frozen = contract.assertions.flatMap((assertion) => (assertion.check === undefined ? [] : [{ id: assertion.id, check: assertion.check }]));
  if (frozen.length === 0) return planText;
  let document: unknown;
  try {
    document = JSON.parse(planText);
  } catch {
    return planText;
  }
  if (typeof document !== "object" || document === null || !Array.isArray((document as Record<string, unknown>)["entries"])) return planText;
  const ids = new Set(frozen.map(({ id }) => id));
  const written = (document as { entries: unknown[] }).entries.filter((entry) => !ids.has(String((entry as Record<string, unknown> | null)?.["assertionId"])));
  const entries = frozen.map(({ id, check }) => {
    const target = rules === undefined ? null : servedTargetOf(check.repository, rules);
    return { ...check.entry, assertionId: id, ...(target === null ? {} : { target }) };
  });
  return JSON.stringify({ ...document, entries: [...written, ...entries] });
};

/** Prints nothing and exits 0 when the parent folder of $1 is inside $0, and $1 is no link and no folder. */
const INSIDE =
  'mkdir -p -- "$(dirname -- "$1")" && test ! -L "$1" && test ! -d "$1" && case "$(cd -- "$(dirname -- "$1")" && pwd -P)/" in "$(cd -- "$0" && pwd -P)"/*) exit 0;; *) exit 1;; esac';

/**
 * Runs `work` while the frozen test file stands in the checkout, then puts back what was there. An
 * agent can write another file at that path, and a link there must not lead the write elsewhere.
 */
export const withFrozenTestFile = async <T>(
  sandbox: Sandbox,
  ref: SandboxRef,
  primaryPath: string,
  testFile: { path: string; content: string } | null,
  work: () => Promise<T>,
): Promise<{ ran: T } | { problem: string }> => {
  if (testFile === null) return { ran: await work() };
  const target = `${primaryPath}/${testFile.path}`;
  const shell = (script: string, args: string[]) => sandbox.exec(ref, { file: "sh", args: ["-c", script, ...args], cwd: "/" });
  const inside = await shell(INSIDE, [primaryPath, target]);
  if (inside.exitCode !== 0) return { problem: `Factoree cannot write the frozen test file ${testFile.path} into the repository.` };
  const kept = `${target}.factoree-kept`;
  // A stopped attempt leaves the kept file behind. It is then the one to put back.
  const moved = await shell('if test -e "$1"; then rm -f -- "$0"; elif test -e "$0"; then mv -- "$0" "$1"; fi', [target, kept]);
  if (moved.exitCode !== 0) return { problem: `Factoree cannot replace the file ${testFile.path} with the frozen test file.` };
  try {
    await sandbox.writeFile(ref, target, testFile.content);
    return { ran: await work() };
  } finally {
    await shell('rm -f -- "$0"; if test -e "$1"; then mv -f -- "$1" "$0"; fi', [target, kept]);
  }
};
