/**
 * docs/specs/live-matrix.md, DI-21.398. Before any cost, a scenario checks every key, account and
 * fixture it uses: the install answers with the key, the Linear team and the risk cap label exist,
 * the fixture product holds the fixture repositories, each repository exists with its tag and the
 * GitHub App reaches it. Every check here only reads. A missing item blocks the scenario with exit
 * 78 and BLOCKED_EXTERNAL before it creates an issue or moves a branch.
 */
import type { LiveContext } from "./context.js";
import { FactoreeApi, FactoreeApiError, type Product } from "./factoree-api.js";
import { BASE_TAG, FIXTURE_BARE, L3_LABEL } from "./fixtures.js";
import { GitHub } from "./github.js";
import { readInstallFacts } from "./install-facts.js";
import { factoreeUserId, linearClient, teamLabelId } from "./linear.js";
import { sandboxRequirementsFor, type LiveProfile } from "./profile.js";
import { DRIVER_CREDENTIALS, describeUnmet, unmetRequirementsFor } from "./required-credentials.js";
import type { Scenario } from "./scenario.js";

export type Precheck = { context: LiveContext; missing: [] } | { context: null; missing: string[] };

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The credentials a scenario reads, missing or empty, with no network call. */
export const missingCredentials = (env: NodeJS.ProcessEnv, scenario: Scenario): string[] =>
  unmetRequirementsFor(env, [...DRIVER_CREDENTIALS, ...scenario.credentials]).map(describeUnmet);

export const precheck = async (
  env: NodeJS.ProcessEnv,
  profile: LiveProfile,
  scenario: Scenario,
  log: (line: string) => void,
): Promise<Precheck> => {
  const credentials = missingCredentials(env, scenario);
  if (credentials.length > 0) return { context: null, missing: credentials };
  const missing: string[] = [];
  const api = new FactoreeApi(env.LIVE_FACTOREE_URL ?? "", env.LIVE_FACTOREE_API_KEY ?? "");
  const teamId = env.LIVE_LINEAR_TEAM_ID ?? "";

  let me;
  try {
    me = await api.me();
  } catch (error) {
    const refused = error instanceof FactoreeApiError && error.status === 401;
    return {
      context: null,
      missing: [
        refused
          ? `LIVE_FACTOREE_API_KEY (factoree): the install at ${api.url} refuses the key.`
          : `LIVE_FACTOREE_URL (factoree): the install at ${api.url} does not answer: ${messageOf(error)}`,
      ],
    };
  }

  const facts = { ...env, ...(await readInstallFacts(api)) };
  missing.push(...unmetRequirementsFor(facts, sandboxRequirementsFor(profile, facts)).map(describeUnmet));

  let product: Product | undefined;
  let workspaceId = "";
  for (const membership of me.memberships) {
    product = (await api.products(membership.linearWorkspaceId)).find((candidate) => candidate.linearTeamId === teamId);
    if (product !== undefined) {
      workspaceId = membership.linearWorkspaceId;
      if (!membership.admin) missing.push(`The owner of LIVE_FACTOREE_API_KEY is no Linear admin of the workspace ${membership.workspaceName}.`);
      break;
    }
  }
  if (product === undefined) {
    missing.push(`No product of the install belongs to the Linear team LIVE_LINEAR_TEAM_ID=${teamId}. Create the fixture product on that team.`);
  } else {
    if (product.status !== "active") missing.push(`The fixture product ${product.slug} is ${product.status}, not active.`);
    if (product.defaultAutonomy !== "L4") missing.push(`The fixture product ${product.slug} runs at ${product.defaultAutonomy}, not L4.`);
    if (product.riskCaps?.[L3_LABEL] !== "L3") missing.push(`The fixture product ${product.slug} has no risk cap ${L3_LABEL}: L3.`);
  }

  const linear = linearClient(env.LIVE_LINEAR_API_KEY ?? "");
  let factoreeUser: string | null = null;
  let l3LabelId: string | null = null;
  try {
    await linear.team(teamId);
    factoreeUser = await factoreeUserId(linear);
    if (factoreeUser === null) missing.push("The Linear workspace has no Factoree app user. Install the Factoree Linear app.");
    l3LabelId = await teamLabelId(linear, teamId, L3_LABEL);
    if (l3LabelId === null) missing.push(`The Linear team LIVE_LINEAR_TEAM_ID has no label ${L3_LABEL}.`);
  } catch (error) {
    missing.push(`The Linear team LIVE_LINEAR_TEAM_ID=${teamId} is not readable with LIVE_LINEAR_API_KEY: ${messageOf(error)}`);
  }

  const driver = new GitHub(env.LIVE_GITHUB_TOKEN ?? "");
  const reached = product === undefined ? [] : await api.repositorySetups(workspaceId, product.id).catch(() => []);
  for (const repository of scenario.repositories) {
    const found = await driver.repository(repository).catch(() => null);
    if (found === null) {
      missing.push(`The fixture repository ${repository} does not exist, or LIVE_GITHUB_TOKEN cannot read it.`);
      continue;
    }
    if (found.permissions?.push !== true) missing.push(`LIVE_GITHUB_TOKEN has no write access to ${repository}.`);
    if ((await driver.tagCommit(repository, BASE_TAG)) === null) missing.push(`${repository} has no tag ${BASE_TAG}.`);
    const entry = reached.find((candidate) => candidate.fullName === repository);
    if (entry === undefined) {
      missing.push(`The Factoree GitHub App does not reach ${repository}. Add it to the installation.`);
    } else if (repository !== FIXTURE_BARE && (!entry.registered || entry.membership?.state !== "accepted")) {
      missing.push(`The fixture product does not hold ${repository} as an accepted repository.`);
    }
  }

  if (product === undefined || factoreeUser === null || l3LabelId === null || missing.length > 0) {
    return { context: null, missing };
  }
  const context: LiveContext = {
    api,
    linear,
    driver,
    teamId,
    workspaceId,
    product,
    factoreeUserId: factoreeUser,
    l3LabelId,
    providers: await api.sandboxProviders(),
    issues: [],
    runIds: new Set(),
    log,
  };
  const scenarioMissing = await scenario.precheck(context);
  return scenarioMissing.length > 0 ? { context: null, missing: scenarioMissing } : { context, missing: [] };
};
