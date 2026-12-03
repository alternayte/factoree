/**
 * docs/specs/live-matrix.md, DI-21.398. The fixtures of the live scenarios, and the issue text a
 * scenario delegates. A scenario merges pull requests and fails deploys, so it runs only on these
 * repositories, in one product of the Linear team LIVE_LINEAR_TEAM_ID, and never on a real product.
 */

/** The provider of the change set, and the repository of every one-target scenario. */
export const FIXTURE = "alternayte/factoree-live-fixture";
/** The consumer of the change set. Its code calls an interface of FIXTURE. */
export const FIXTURE_CONSUMER = "alternayte/factoree-live-fixture-consumer";
/** A repository with no `.factoree/`, for the setup run. */
export const FIXTURE_BARE = "alternayte/factoree-live-fixture-bare";
/** Each scenario resets the main branch of its fixtures to this tag at start. */
export const BASE_TAG = "live-base";
export const MAIN = "main";
/** The risk cap label that caps a work item of the L4 fixture product at L3. */
export const L3_LABEL = "live-l3";
/** The deploy workflow of FIXTURE fails when a commit carries this file. */
export const FAIL_DEPLOY_FILE = ".fail-deploy";
export const DEPLOY_WORKFLOW = ".github/workflows/deploy.yml";
export const DEPLOY_ENVIRONMENT = "production";

/** The file the one-target fixture task adds. It is one file at the root, so any repository can carry it. */
export const PROOF_FILE = "factoree-live-proof.md";

/** One token per run, so a file an earlier run left behind cannot pass this one. */
export const liveToken = (): string => `factoree-live-${new Date().toISOString().replace(/[:.]/g, "-")}`;

/**
 * The description of a fixture issue.
 *
 * The acceptance criteria are written as commands on purpose. `methodFor` in
 * `src/domain/validation/validation-contract-builder.ts` reads the wording of a criterion and
 * chooses the validation method from it, and it falls back to `manual` when it recognises
 * nothing. SDD section 36 forbids an L3 Run from completing with a manual assertion, so a prose
 * criterion ends every Run at user validation and no path can ever reach a pull request. The
 * words "command" and "exits with code" select the `command` method, which the User Validator
 * proves by itself.
 *
 * The task names one new file at the repository root, so the scenario runs against any fixture
 * repository without assuming a toolchain, a test runner, or a directory layout.
 */
export const fixtureDescription = (token: string, repository?: string, file: string = PROOF_FILE): string =>
  [
    // docs/specs/own-proposals-and-parallel-runs.md. The issue names its repository, so a Product
    // with several repositories chooses the target with no human answer.
    `Add a file named \`${file}\` at the root of ${repository === undefined ? "the repository" : repository}.`,
    `Its only line must be the token ${token}.`,
    "Change no other file.",
    "",
    // The heading must be a markdown heading. `SECTION_BY_TITLE` in
    // `src/domain/refinement/work-item.ts` recognises a section by its heading line, and a plain
    // "Acceptance criteria:" line names no section. Refinement then derives a criterion from
    // every sentence of the issue, including its title, and each derived sentence reads as
    // `manual`, which ends the Run at user validation.
    "## Acceptance criteria",
    "",
    // `cat`, not `test -f`: the word "test" selects the `test` method, which sends the User
    // Validator to the test suite of the repository instead of to this file.
    `- The command \`cat ${file}\` exits with code 0.`,
    `- The command \`grep -qxF '${token}' ${file}\` exits with code 0.`,
  ].join("\n");

/**
 * The change-set task. FIXTURE serves `status.json`, and `status.sh` of FIXTURE_CONSUMER reads it,
 * which its README cites. The issue changes the interface and its caller, so the refiner records
 * FIXTURE as the provider and FIXTURE_CONSUMER as the consumer.
 */
export const changeSetDescription = (token: string): string =>
  [
    `Add the key \`liveToken\` with the value \`${token}\` to \`status.json\` in ${FIXTURE}.`,
    `In ${FIXTURE_CONSUMER}, make \`status.sh\` print the \`liveToken\` value of the status that it reads, on its own line.`,
    "Change no other file.",
    "",
    "## Acceptance criteria",
    "",
    `- In ${FIXTURE}, the command \`grep -qF '${token}' status.json\` exits with code 0.`,
    `- In ${FIXTURE_CONSUMER}, the command \`grep -qF 'liveToken' status.sh\` exits with code 0.`,
  ].join("\n");
