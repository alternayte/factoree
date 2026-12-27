const normalize = (text: string): string => text.toLowerCase().replace(/\s+/g, " ").trim();

/** docs/specs/outside-failures.md. One failed CI check of a pull request, with the output the run received. */
export interface FailedCheck {
  key: string;
  name: string;
  output: string;
}

/** docs/specs/outside-failures.md. A failed CI check that no change of the repository repairs, with the line that states the cause. */
export interface OutsideFailure {
  key: string;
  name: string;
  quote: string;
}

const MIN_QUOTE_CHARACTERS = 10;
/** Every failed job holds this line, so it names no cause. */
const EXIT_CODE_ONLY = /^(##\[error\])?\s*process completed with exit code \d+\.?$/;

/** docs/specs/outside-failures.md. The gate: each named check once, and only with a quote that its output holds and that names a cause. */
export const gateOutsideFailures = (named: ReadonlyArray<{ key: string; quote: string }>, checks: readonly FailedCheck[]): OutsideFailure[] =>
  checks.flatMap((check) => {
    const output = normalize(check.output);
    const entry = named.find((candidate) => {
      const quote = normalize(candidate.quote);
      return candidate.key.trim() === check.key && quote.length >= MIN_QUOTE_CHARACTERS && !EXIT_CODE_ONLY.test(quote) && output.includes(quote);
    });
    return entry === undefined ? [] : [{ key: check.key, name: check.name, quote: entry.quote.replace(/\s+/g, " ").trim() }];
  });

/** docs/specs/outside-failures.md. The answered check run of one head, as the pull request record keeps it. */
export const outsideFailureFingerprint = (headSha: string, key: string): string => `ci:${headSha}:${key}`;

const shownName = (name: string): string => name.replaceAll("`", "'");

/** Each check with its quoted line in a code block, so nothing in the line renders or mentions anyone. */
const failureLines = (failures: readonly OutsideFailure[]): string[] =>
  failures.flatMap((failure) => ["", `The CI check \`${shownName(failure.name)}\` failed, and its output says:`, "", "```", failure.quote.replaceAll("```", "'''").slice(0, 600), "```"]);

const nextStep = (failures: readonly OutsideFailure[]): string =>
  `No change of this repository repairs that. Remove the cause, and then run the ${failures.length === 1 ? "check" : "checks"} again. ` +
  "If the cause is in the code, mention Factoree on the pull request with what to change.";

/** docs/specs/outside-failures.md. The comment on the pull request. */
export const outsideFailureComment = (failures: readonly OutsideFailure[]): string =>
  [`Factoree changes nothing for ${failures.length === 1 ? "this failed check" : "these failed checks"}.`, ...failureLines(failures), "", nextStep(failures)].join("\n");

/** docs/specs/outside-failures.md. The final response of a run that had nothing else to do. */
export const outsideFailureResponse = (url: string, failures: readonly OutsideFailure[]): string =>
  ["**Needs your attention**", "", `Factoree pushed no commit to ${url}.`, ...failureLines(failures), "", nextStep(failures)].join("\n");
