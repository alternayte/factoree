/**
 * SDD section 66, docs/specs/live-matrix.md (DI-21.394 to DI-21.399). The entry point of `just live`.
 *
 *   just live                 runs every scenario in the order of SCENARIOS
 *   just live <scenario>...   runs the named scenarios
 *
 * Each scenario first checks every key, account and fixture it uses, with reads only. A missing
 * item prints BLOCKED_EXTERNAL with the scenario and the item, and blocks the scenario before any
 * side effect. Exit 78 is the `EX_CONFIG` value of `sysexits`, so no CI system reads it as success.
 * The command exits 1 when a scenario failed, else 78 when a scenario was blocked, else 0.
 *
 * A scenario then resets its fixtures to the tag live-base, drives the install at LIVE_FACTOREE_URL
 * through Linear and GitHub, asserts from the administration API, and cleans up. It prints one
 * row of docs/build/live-matrix.md per line it checks. A row reads `passed` only when its check
 * held, the profile is `full`, and `GET /version` names a tagged release or release candidate
 * whose commit is the commit of the tag. The human pastes the rows into the matrix.
 */
import { howIKnowLines, SCENARIOS, specBlob } from "../../tools/live-matrix.js";
import { cleanUp, resetFixtures } from "./context.js";
import type { InstallVersion } from "./factoree-api.js";
import { precheck } from "./precheck.js";
import { PROFILE_BANNER, resolveProfile, type LiveProfile } from "./profile.js";
import { releaseVerdict } from "./release.js";
import type { RowRef, Scenario, ScenarioRecorder } from "./scenario.js";
import { bringCurrent } from "./scenarios/bring-current.js";
import { changeSet } from "./scenarios/change-set.js";
import { drainUpgrade } from "./scenarios/drain-upgrade.js";
import { firstRun } from "./scenarios/first-run.js";
import { l4MergeDeploy } from "./scenarios/l4-merge-deploy.js";
import { prFollowUp } from "./scenarios/pr-follow-up.js";
import { setupFresh } from "./scenarios/setup-fresh.js";

const BLOCKED_EXTERNAL_EXIT = 78;

type Outcome = "passed" | "failed" | "blocked";

interface RowResult extends RowRef {
  state: "passed" | "not run" | "blocked external";
  detail: string;
}

const scenarioFor = (name: string, env: NodeJS.ProcessEnv): Scenario | null => {
  switch (name) {
    case "first-run":
      return firstRun(env.LIVE_LINEAR_API_KEY ?? "");
    case "pr-follow-up":
      return prFollowUp(env);
    case "bring-current":
      return bringCurrent();
    case "l4-merge-deploy":
      return l4MergeDeploy();
    case "change-set":
      return changeSet();
    case "drain-upgrade":
      return drainUpgrade();
    case "setup-fresh":
      return setupFresh();
    default:
      return null;
  }
};

const write = (line = ""): void => {
  process.stdout.write(`${line}\n`);
};

const cell = (text: string): string => text.replace(/\|/g, "\\|").replace(/\n/g, " ");

/** The rows of one scenario, grouped under the section heading of their spec, ready to paste. */
const printRows = (scenario: Scenario, rows: RowResult[], pass: { date: string; release: string; evidence: string }): void => {
  write(`Rows of ${scenario.name} for docs/build/live-matrix.md:`);
  for (const slug of [...new Set(rows.map((row) => row.slug))]) {
    write();
    write(`## ${slug}`);
    const lines = howIKnowLines(slug);
    const blob = specBlob(slug);
    for (const row of rows.filter((candidate) => candidate.slug === slug)) {
      const text = cell(lines[row.line - 1] ?? "");
      const passColumns = row.state === "passed" ? [pass.date, pass.release, cell(pass.evidence), blob] : ["", "", "", ""];
      write(`| ${row.line} | ${text} | ${row.state} | auto | ${scenario.name} | ${passColumns.join(" | ")} |`);
    }
  }
  write();
  for (const row of rows) write(`  ${row.slug} line ${row.line}: ${row.state}. ${row.detail}`);
};

const runScenario = async (scenario: Scenario, env: NodeJS.ProcessEnv, profile: LiveProfile): Promise<Outcome> => {
  write(`=== ${scenario.name} ===`);
  const log = (line: string): void => write(`[${new Date().toISOString()}] ${scenario.name}: ${line}`);
  const checked = await precheck(env, profile, scenario, log).catch((error: unknown) => ({
    context: null,
    missing: [`the pre-check could not finish: ${error instanceof Error ? error.message : String(error)}`],
  }));
  if (checked.context === null) {
    write("BLOCKED_EXTERNAL");
    write(`scenario: ${scenario.name}`);
    for (const item of checked.missing) write(`  ${item}`);
    write("Read docs/live-acceptance.md for the fixtures and the keys. BLOCKED_EXTERNAL is not equivalent to DONE. See SDD section 66.");
    printRows(
      scenario,
      scenario.rows.map((row) => ({ ...row, state: "blocked external", detail: "the pre-check found a missing item" })),
      { date: "", release: "", evidence: "" },
    );
    return "blocked";
  }

  const context = checked.context;
  const verdicts = new Map<string, { holds: boolean; detail: string }>();
  const facts: { name: string; holds: boolean; detail: string }[] = [];
  const evidence: string[] = [];
  const keyOf = (row: RowRef): string => `${row.slug}#${row.line}`;
  const recorder: ScenarioRecorder = {
    row: (ref, holds, detail) => verdicts.set(keyOf(ref), { holds, detail }),
    fact: (name, holds, detail) => facts.push({ name, holds, detail }),
    evidence: (text) => evidence.push(text),
  };

  let failure: string | null = null;
  let start: InstallVersion | null = null;
  try {
    start = await context.api.version();
    await resetFixtures(context, scenario.repositories);
    await scenario.run(context, recorder);
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  const problems = await cleanUp(context, scenario.repositories);
  for (const problem of problems) log(`cleanup: ${problem}`);
  const heldSoFar = failure === null && facts.every((fact) => fact.holds) && [...verdicts.values()].every((verdict) => verdict.holds);
  if (scenario.afterCleanUp !== undefined) {
    await scenario.afterCleanUp(context, recorder, heldSoFar && problems.length === 0).catch((error: unknown) => {
      failure ??= error instanceof Error ? error.message : String(error);
    });
  }

  const end = await context.api.version();
  const verdict = await releaseVerdict(end);
  // Only drain-upgrade moves the install to another release on purpose.
  const steady = scenario.name === "drain-upgrade" || start === null || (start.version === end.version && start.commit === end.commit);
  const fills = profile === "full" && verdict.tagged && steady;
  const why =
    profile !== "full"
      ? `the ${profile} profile fills no row`
      : !steady
        ? `the install moved from ${start?.version ?? "?"} to ${end.version} during the scenario`
        : verdict.reason;

  for (const fact of facts) write(`  [${fact.holds ? "OK" : "FAIL"}] ${fact.name}: ${fact.detail}`);
  if (failure !== null) write(`  [FAIL] ${scenario.name} stopped: ${failure}`);
  const rows: RowResult[] = scenario.rows.map((row) => {
    const result = verdicts.get(keyOf(row));
    if (result === undefined) return { ...row, state: "not run", detail: `no verdict: ${failure ?? "the scenario did not reach this check"}` };
    if (!result.holds) return { ...row, state: "not run", detail: `the check failed: ${result.detail}` };
    return fills
      ? { ...row, state: "passed", detail: result.detail }
      : { ...row, state: "not run", detail: `the check held, but ${why}: ${result.detail}` };
  });
  printRows(scenario, rows, { date: new Date().toISOString().slice(0, 10), release: end.version, evidence: evidence.join(", ") });
  if (profile !== "full") write(PROFILE_BANNER[profile]);
  const failed = failure !== null || facts.some((fact) => !fact.holds) || [...verdicts.values()].some((entry) => !entry.holds);
  return failed ? "failed" : "passed";
};

const main = async (): Promise<number> => {
  const env = process.env;
  const profile = resolveProfile(env);
  write(PROFILE_BANNER[profile]);
  write();
  const names = process.argv.slice(2);
  const unknown = names.filter((name) => !(SCENARIOS as readonly string[]).includes(name));
  if (unknown.length > 0) {
    process.stderr.write(`Unknown scenario: ${unknown.join(", ")}. The scenarios are: ${SCENARIOS.join(", ")}.\n`);
    return 2;
  }
  const outcomes: [string, Outcome][] = [];
  for (const name of names.length > 0 ? names : SCENARIOS) {
    const scenario = scenarioFor(name, env);
    if (scenario === null) continue;
    outcomes.push([name, await runScenario(scenario, env, profile)]);
    write();
  }
  write("=== summary ===");
  for (const [name, outcome] of outcomes) write(`  ${name}: ${outcome === "blocked" ? "BLOCKED_EXTERNAL" : outcome}`);
  if (outcomes.some(([, outcome]) => outcome === "failed")) return 1;
  if (outcomes.some(([, outcome]) => outcome === "blocked")) return BLOCKED_EXTERNAL_EXIT;
  return 0;
};

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
