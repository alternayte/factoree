/**
 * docs/specs/live-matrix.md, docs/specs/repository-setup-and-services.md. The setup-fresh scenario: a
 * setup run on a repository with no `.factoree/`.
 *
 * The bare fixture calls one external HTTP API, so its setup needs a fake, as anthology needs the
 * TMDB fake. The setup run must open a pull request that changes only `.factoree/**`, with a
 * report that names each part as proven or failed and names the fake.
 */
import { MINUTE, waitUntil } from "../context.js";
import type { RepositorySetupEntry } from "../factoree-api.js";
import { BASE_TAG, FIXTURE_BARE } from "../fixtures.js";
import { pullRequestOf } from "../github.js";
import type { Scenario } from "../scenario.js";

const SETUP_PULL_REQUEST = { slug: "repository-setup-and-services", line: 1 };

const ENDED = ["proposed", "partial", "failed", "merged", "unchanged"];

export const setupFresh = (): Scenario => ({
  name: "setup-fresh",
  rows: [SETUP_PULL_REQUEST],
  repositories: [FIXTURE_BARE],
  credentials: [],
  async precheck(context) {
    const missing: string[] = [];
    if ((await context.driver.fileAt(FIXTURE_BARE, ".factoree/config.yaml", BASE_TAG)) !== null) {
      missing.push(`${FIXTURE_BARE} holds .factoree/config.yaml at ${BASE_TAG}. The setup scenario needs a repository with no config.`);
    }
    return missing;
  },
  async run(context, record) {
    const [started] = await context.api.startSetups(context.workspaceId, context.product.id, [FIXTURE_BARE]);
    if (started === undefined) throw new Error(`the install started no setup run for ${FIXTURE_BARE}`);
    record.evidence(`setup ${started.setupId.slice(0, 8)}`);
    context.log(`Started setup ${started.setupId} of ${FIXTURE_BARE}.`);
    const setup = await waitUntil(`setup ${started.setupId} ending`, 90 * MINUTE, async () => {
      const entry: RepositorySetupEntry | undefined = (await context.api.repositorySetups(context.workspaceId, context.product.id)).find(
        (candidate) => candidate.fullName === FIXTURE_BARE,
      );
      return entry?.setup?.id === started.setupId && ENDED.includes(entry.setup.status) ? entry.setup : null;
    });
    const pull = setup.pullRequestUrl === null ? null : pullRequestOf(setup.pullRequestUrl);
    if (pull !== null) record.evidence(`${pull.repository}#${pull.number}`);
    const files = pull === null ? [] : await context.driver.pullRequestFiles(pull.repository, pull.number);
    const onlyConfig = files.length > 0 && files.every((file) => file.startsWith(".factoree/"));
    const report = setup.report ?? "";
    const namesParts = /\b(proven|failed)\b/i.test(report);
    const namesFake = /\bfake\b/i.test(report);
    record.row(
      SETUP_PULL_REQUEST,
      (setup.status === "proposed" || setup.status === "partial") && onlyConfig && namesParts && namesFake,
      `setup ended ${setup.status}${setup.failureMessage === null ? "" : `: ${setup.failureMessage}`}; ${pull === null ? "no pull request" : `${files.length} files, ${onlyConfig ? "all under .factoree/" : "some outside .factoree/"}`}; the report ${namesParts ? "names" : "does not name"} the parts as proven or failed and ${namesFake ? "names" : "does not name"} a fake`,
    );
  },
});
