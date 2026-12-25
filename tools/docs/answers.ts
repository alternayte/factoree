// The answers for the requests that need Linear, GitHub or a worker. The types come from the client that
// the UI generates from the routes, so a changed response fails the type check.
import type { CreateApiKeyResponse, GetInstallSettingsResponse, GetMeResponse, GetRetroSettingsResponse, GetSelfRetroSettingsResponse, GetSetupStatusResponse, ListLinearTeamsResponse, ListRunsResponse, ListSetupDerivedHostsResponse, ListWorkspacesResponse, ReadBenchmarkSetupResponse, ReadQaSettingsResponse } from "../../ui/src/api/types.gen.js";
import { DAY, HOUR, MINUTE, ago } from "./clock.js";
import { INSTALLATIONS } from "./github-stub.js";
import { RELEASE } from "./ids.js";
import { TEAMS } from "./seed/products.js";
import { WORKSPACE } from "./seed/world.js";
import type { Stage } from "./shots.js";
import { PUBLIC_URL } from "./stack.js";

const get = async <T>({ stack, cookie }: Stage, path: string): Promise<T> => {
  const response = await fetch(`${stack.demo.url}${path}`, { headers: { cookie: `__Secure-better-auth.session_token=${cookie}` } });
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return (await response.json()) as T;
};

/** The parts of the setup in the order of the wizard. */
const PARTS = ["githubApp", "linearApp", "linearInstall", "githubInstall", "sandbox", "product"] as const;
type Part = (typeof PARTS)[number];

/** The state of the setup after the given part. Null is the first start. */
const setupStatus = (last: Part | null): GetSetupStatusResponse => {
  const done = (part: Part): boolean => last !== null && PARTS.indexOf(part) <= PARTS.indexOf(last);
  return {
    completed: false,
    publicUrl: PUBLIC_URL,
    githubApp: {
      done: done("githubApp"),
      appSlug: done("githubApp") ? "factoree-acme" : null,
      installUrl: done("githubApp") ? "https://github.com/apps/factoree-acme/installations/new" : null,
      baseUrl: "https://github.com",
      apiBaseUrl: "https://api.github.com",
    },
    linearApp: {
      done: done("linearApp"),
      clientId: done("linearApp") ? "f0c17a2b4c9e8d10b356" : null,
      webhookUrl: `${PUBLIC_URL}/webhooks/linear`,
      installCallbackUrl: `${PUBLIC_URL}/api/linear/callback`,
      signInCallbackUrl: `${PUBLIC_URL}/api/auth/callback/linear`,
    },
    linearInstall: { done: done("linearInstall"), workspaceName: done("linearInstall") ? WORKSPACE.name : null, linearWorkspaceId: done("linearInstall") ? WORKSPACE.id : null, existing: [] },
    githubInstall: { done: done("githubInstall"), accounts: done("githubInstall") ? [INSTALLATIONS.acme.accountLogin] : [], lacking: [] },
    sandbox: { done: done("sandbox"), provider: done("sandbox") ? "kiln" : null, localAllowed: false, pinnedImage: RELEASE.sandboxImage, defaultSize: { vcpus: 4, memoryMb: 4096 } },
    product: { done: done("product"), slugs: done("product") ? ["anthology"] : [] },
  };
};

export const answerSetup =
  (last: Part | null) =>
  async ({ browser }: Stage): Promise<void> => {
    await browser.answer("**/api/setup/status", setupStatus(last));
    await browser.answer("**/api/setup/linear-teams", Object.values(TEAMS) satisfies ListLinearTeamsResponse);
  };

export const answerTeams = ({ browser }: Stage): Promise<void> => browser.answer("**/admin/linear-teams*", Object.values(TEAMS) satisfies ListLinearTeamsResponse);

/** Issue #273. Linear refuses the stored token of the workspace since an hour. */
export const answerRefusedToken = async (stage: Stage): Promise<void> => {
  const me = await get<GetMeResponse>(stage, "/admin/me");
  await stage.browser.answer("**/admin/me", { ...me, memberships: me.memberships.map((membership) => ({ ...membership, linearTokenRefused: true })) } satisfies GetMeResponse);
  const workspaces = await get<ListWorkspacesResponse>(stage, "/admin/workspaces");
  await stage.browser.answer(
    "**/admin/workspaces",
    workspaces.map((workspace) => ({ ...workspace, linearInstallation: workspace.linearInstallation && { ...workspace.linearInstallation, refusedAt: ago(HOUR).toISOString() } })) satisfies ListWorkspacesResponse,
  );
};

/** The API of the demo reads GitHub from the stub, and the page must show the address of github.com. */
export const answerGitHubUrl = async (stage: Stage): Promise<void> => {
  const settings = await get<GetInstallSettingsResponse>(stage, "/admin/install-settings");
  await stage.browser.answer("**/admin/install-settings", JSON.parse(JSON.stringify(settings).replaceAll(stage.stack.githubApiUrl, "https://api.github.com")));
};

export const answerDerivedHosts = ({ browser }: Stage): Promise<void> =>
  browser.answer("**/repository-setups/derived-hosts*", {
    hosts: [
      { host: "npm.warehouse.example", source: ".npmrc", kind: "registry" },
      { host: "nuget.warehouse.example", source: "NuGet.config", kind: "registry" },
      { host: "github.com", source: "package-lock.json", kind: "git", repository: "acme/label-printer" },
    ],
  } satisfies ListSetupDerivedHostsResponse);

/** The past runs of Shop, as the check of a worker leaves them. One run has lost its input. */
export const answerBenchmarkSetup = async (stage: Stage): Promise<void> => {
  const query = `linearWorkspaceId=${WORKSPACE.id}`;
  const setup = await get<ReadBenchmarkSetupResponse>(stage, `/admin/products/${stage.ids["shop"]}/benchmark-setup?${query}`);
  const { items } = await get<ListRunsResponse>(stage, `/admin/runs?${query}&productId=${stage.ids["shop"]}&limit=100`);
  const passed = items.filter((run) => run.status === "READY_FOR_HUMAN").slice(0, 8);
  const pastRuns = passed.map((run, index): ReadBenchmarkSetupResponse["pastRuns"][number] => ({
    runId: run.id,
    title: run.workItemTitle,
    url: run.workItemUrl,
    createdAt: run.createdAt,
    repositoryFullName: run.targets[0]?.repositoryFullName ?? null,
    repairs: run.repairCount,
    costUsd: run.costUsd,
    messagesRecorded: true,
    ...(index === 5 ? { result: "refused", reason: "The ticket changed after the run started." } : { result: "qualifies", reason: null }),
  }));
  const proposed = pastRuns.filter((run) => run.result === "qualifies").slice(0, 5);
  await stage.browser.answer("**/benchmark-setup*", { ...setup, check: "done", checkedAt: ago(6 * MINUTE).toISOString(), pastRuns, proposed: proposed.map((run) => run.runId) } satisfies ReadBenchmarkSetupResponse);
};

/** The key that the page shows once. A route cannot tell the POST from the list, so the page answers its own POST. */
export const answerNewKey = ({ browser }: Stage): Promise<void> => {
  const key = { id: "8c0f6c1e-5f5b-4a52-9d6e-0b7a4f1f2c33", key: "fct_ExampleKeyOnlyForTheDocs00000000", name: "deploy script" } satisfies CreateApiKeyResponse;
  return browser.run(`const real = window.fetch;
    window.fetch = (input, init) => (input instanceof Request ? input.method : init?.method) === "POST"
      ? Promise.resolve(new Response(${JSON.stringify(JSON.stringify(key))}, { status: 201, headers: { "content-type": "application/json" } }))
      : real(input, init);
    return null;`);
};

/**
 * Temporal counts the next run of a schedule from the real clock, and the page shows the demo time. Each
 * settings page gets its next run after the demo time.
 */
export const answerNextRetro = async (stage: Stage): Promise<void> => {
  const path = "/admin/retro/settings";
  const view = await get<GetRetroSettingsResponse>(stage, `${path}?linearWorkspaceId=${WORKSPACE.id}`);
  await stage.browser.answer(`**${path}*`, { ...view, nextRunAt: ago(-(4 * DAY + 18 * HOUR + 36 * MINUTE)).toISOString() } satisfies GetRetroSettingsResponse);
};

export const answerNextSelfRetro = async (stage: Stage): Promise<void> => {
  const path = "/admin/self-retro/settings";
  const view = await get<GetSelfRetroSettingsResponse>(stage, path);
  await stage.browser.answer(`**${path}*`, { ...view, nextRunAt: ago(-(5 * DAY + 17 * HOUR + 36 * MINUTE)).toISOString() } satisfies GetSelfRetroSettingsResponse);
};

export const answerNextSweep = async (stage: Stage): Promise<void> => {
  const path = `/admin/products/${stage.ids["shop"]}/qa-sweep`;
  const view = await get<ReadQaSettingsResponse>(stage, `${path}?linearWorkspaceId=${WORKSPACE.id}`);
  await stage.browser.answer(`**${path}*`, { ...view, nextRunAt: ago(-(14 * HOUR + 36 * MINUTE)).toISOString() } satisfies ReadQaSettingsResponse);
};
