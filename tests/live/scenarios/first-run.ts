/**
 * SDD sections 66 and 67, docs/specs/live-matrix.md. The first-run scenario: one fixture issue from
 * delegation to a pull request, with every SDD section 67 live fact.
 *
 * It delegates one issue with the risk cap label, so the run opens a pull request at L3 that does
 * not merge. It asserts from the run record of the administration API, reads the Proof Pack post
 * in Linear, and confirms the pull request in GitHub.
 */
import { isDeepStrictEqual } from "node:util";
import { PROOF_PACK_HEADINGS } from "~/domain/evidence/proof-pack.js";
import { delegate, pullRequestOfRun, RUN_TIMEOUT_MS, waitForEnd, waitForNewRun, MINUTE, type LiveContext } from "../context.js";
import { FIXTURE, fixtureDescription, liveToken } from "../fixtures.js";
import { agentPosts } from "../linear.js";
import type { Scenario, ScenarioRecorder } from "../scenario.js";

const RUN_SPEED_ALL_CHECKS = { slug: "run-speed", line: 10 };
const PROOF_PACK_EQUALS_API = { slug: "proof-pack-and-visual-evidence", line: 6 };
const SESSIONS_IN_API = { slug: "agent-session-usage-and-hangs", line: 2 };

/** The roles of a run that reaches a pull request with no repair, each with one session at least. */
const RUN_ROLES = ["refiner", "implementer", "validator", "reviewer"];

/** Reads proof-pack.json from the link at the foot of the Proof Pack post, or null when it cannot. */
const readProofPackDocument = async (post: string, credential: string): Promise<unknown> => {
  // Linear stores a link as `[label](<url>)`, so the angle brackets are optional.
  const url = /\[proof-pack\.json\]\(<?(https:\/\/[^)>\s]+)>?\)/.exec(post)?.[1];
  if (url === undefined) return null;
  // A personal API key goes bare. An OAuth token needs the Bearer scheme.
  const authorization = credential.startsWith("lin_api_") ? credential : `Bearer ${credential}`;
  const response = await fetch(url, { headers: { Authorization: authorization } });
  return response.ok ? await response.json() : null;
};

const providerTypeOf = (context: LiveContext, name: string | null): string | null =>
  context.providers.find((provider) => provider.name === name || provider.id === name)?.type ?? null;

export const firstRun = (linearCredential: string): Scenario => ({
  name: "first-run",
  rows: [RUN_SPEED_ALL_CHECKS, PROOF_PACK_EQUALS_API, SESSIONS_IN_API],
  repositories: [FIXTURE],
  credentials: [],
  async precheck(context) {
    // SDD section 66 names a test Backstage catalog and a test MCP source.
    const sources = await context.api.contextSources(context.workspaceId, context.product.id);
    const missing: string[] = [];
    if (!sources.some((source) => source.kind === "backstage" && source.enabled)) {
      missing.push(`The fixture product ${context.product.slug} has no enabled backstage context source.`);
    }
    if (!sources.some((source) => source.kind === "mcp" && source.enabled)) {
      missing.push(`The fixture product ${context.product.slug} has no enabled mcp context source.`);
    }
    return missing;
  },
  async run(context, record: ScenarioRecorder) {
    const token = liveToken();
    const issue = await delegate(context, {
      title: `Factoree live first-run ${token}`,
      description: fixtureDescription(token, FIXTURE),
      l3: true,
    });
    record.evidence(issue.identifier);

    const started = await waitForNewRun(context, issue, [], 5 * MINUTE);
    const posts = await agentPosts(context.linear, issue.id);
    record.fact("Real Linear delegation reaches Factoree", true, `${issue.identifier} started run ${started.id}; ${posts.length} agent posts so far`);

    const run = await waitForEnd(context, started.id, RUN_TIMEOUT_MS);
    record.evidence(`run ${run.id.slice(0, 8)}`);
    record.fact("The run reaches READY_FOR_HUMAN", run.status === "READY_FOR_HUMAN", `run ${run.id} ended ${run.status} ${run.failureReason ?? ""}`);

    const proofPackPost = (await agentPosts(context.linear, issue.id)).find((post) => post.body.includes(PROOF_PACK_HEADINGS[0]))?.body ?? null;
    const document = run.proofPackDocument;
    const pullRequest = run.status === "READY_FOR_HUMAN" ? pullRequestOfRun(run) : null;
    if (pullRequest !== null) record.evidence(`${pullRequest.repository}#${pullRequest.number}`);

    const facts: [string, boolean, string][] = [
      ["The Proof Pack is visible in Linear", proofPackPost !== null, proofPackPost === null ? "no agent post holds the Proof Pack" : "an agent post holds the Proof Pack"],
      ["Real context resolution runs", (document?.context.items.length ?? 0) > 0, `the proof pack names ${document?.context.items.length ?? 0} context items`],
      ["Real Validation Contract is frozen", (document?.assertions.length ?? 0) > 0, `the proof pack holds ${document?.assertions.length ?? 0} assertions`],
      ["User-level validation runs", run.assertions.length > 0, `the run records ${run.assertions.length} assertion results`],
      ["Deterministic verification runs", run.stages.some((stage) => stage.stage === "verify"), `stages: ${[...new Set(run.stages.map((stage) => stage.stage))].join(", ")}`],
      ["Independent review runs", run.sessions.some((session) => session.role === "reviewer") && document?.review.verdict === "pass", `review verdict ${document?.review.verdict ?? "none"}`],
      ["The sandbox performs implementation", (document?.change.changedFileCount ?? 0) > 0, `the proof pack names ${document?.change.changedFileCount ?? 0} changed files`],
    ];
    let pullRequestExists = false;
    if (pullRequest !== null) {
      const pull = await context.driver.pullRequest(pullRequest.repository, pullRequest.number);
      pullRequestExists = pull.number === pullRequest.number;
    }
    facts.push(["A real GitHub PR is created", pullRequestExists, pullRequest?.url ?? "the run names no pull request"]);
    facts.push([
      "Evidence is accessible from Linear",
      proofPackPost !== null && pullRequest !== null && proofPackPost.includes(pullRequest.url),
      "the Proof Pack post links the pull request",
    ]);
    for (const [name, holds, detail] of facts) record.fact(name, holds, detail);

    const provider = providerTypeOf(context, run.sandboxProvider);
    const allFacts = run.status === "READY_FOR_HUMAN" && facts.every(([, holds]) => holds);
    record.row(
      RUN_SPEED_ALL_CHECKS,
      allFacts && provider === "kiln",
      provider === "kiln" ? `every SDD section 67 fact ${allFacts ? "holds" : "does not hold"} on Kiln` : `the run ran on ${provider ?? "an unknown provider"}, not Kiln`,
    );

    const linked = proofPackPost === null ? null : await readProofPackDocument(proofPackPost, linearCredential);
    record.row(
      PROOF_PACK_EQUALS_API,
      linked !== null && document !== null && isDeepStrictEqual(linked, document),
      linked === null ? "proof-pack.json could not be read from the Linear post" : "proof-pack.json in Linear compared with GET /admin/runs/:id",
    );

    const roles = RUN_ROLES.map((role) => ({
      role,
      sessions: run.sessions.filter((session) => session.role === role),
      totals: document?.agentUsage?.roles.find((totals) => totals.role === role),
    }));
    const missingRoles = roles.filter((entry) => entry.sessions.length === 0 || !entry.sessions.some((session) => (session.costUsd ?? 0) > 0) || entry.totals === undefined);
    record.row(
      SESSIONS_IN_API,
      missingRoles.length === 0,
      missingRoles.length === 0
        ? "GET /admin/runs/:id lists a session with cost above zero for each role, and proof-pack.json holds the totals per role"
        : `no session with cost, or no proof pack total, for ${missingRoles.map((entry) => entry.role).join(", ")}`,
    );
  },
});
