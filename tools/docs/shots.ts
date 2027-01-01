// The catalog: every picture of the docs site, with one sentence that says what it shows. The writers
// take that sentence as the alt text.
import { answerBenchmarkSetup, answerDerivedHosts, answerGitHubUrl, answerNewKey, answerNextRetro, answerNextSelfRetro, answerNextSweep, answerRefusedToken, answerSetup, answerTeams } from "./answers.js";
import type { Browser } from "./browser.js";
import type { Stack } from "./stack.js";

export interface Stage {
  browser: Browser;
  ids: Record<string, string>;
  /** The session cookie of Ada Park. */
  cookie: string;
  stack: Pick<Stack, "demo" | "fresh" | "masterKey" | "githubApiUrl">;
}

export interface Shot {
  /** `<area>-<thing>`, the name of the file. */
  name: string;
  /** The route of the page, as the router of the UI names it. */
  route: string;
  /** What the picture shows, in at most 155 characters. */
  shows: string;
  path: string | ((ids: Record<string, string>) => string);
  install?: "fresh";
  signedOut?: true;
  /** Answers requests that need an outside service, before the page opens. */
  answers?: (stage: Stage) => Promise<void>;
  /** Clicks and fills on the open page. */
  before?: (stage: Stage) => Promise<void>;
  after?: (stage: Stage) => Promise<void>;
  /** The elements that the picture holds. Without it the picture is the content of the page. */
  crop?: readonly string[];
  /** The controls that get a numbered marker, in the order of the text. */
  marks?: readonly string[];
  /** The picture ends below this element, so a long page or list ends at a whole part. */
  end?: string;
  /** The picture ends after this column of its table, when the text needs only the first ones. */
  columns?: number;
  /** Cuts a long text at this height, in CSS pixels. */
  height?: number;
  padding?: number;
  /** Shows the sidebar of the page too. */
  sidebar?: true;
  /** Another window than PAGE_WIDTH in browser.ts, for a table that scrolls sideways. */
  width?: number;
  /** An open dialog stands in the middle of the window, so the window does not grow to the page. */
  dialog?: true;
}

type Before = NonNullable<Shot["before"]>;

const page = (prefix: string, id: string) => (ids: Record<string, string>) => `${prefix}/${ids[id]}`;

const click =
  (...locators: string[]): Before =>
  async ({ browser }) => {
    for (const locator of locators) await browser.click(locator);
  };

/** Makes room for the whole report and scrolls its text to the first name that Factoree removed. */
const showRemoval: Before = async ({ browser }) => {
  await browser.resize(1_160);
  await browser.run(`const mark = window.__shots.need("dialog[open]").querySelector("pre mark"); mark.closest("pre").scrollTop = mark.offsetTop - mark.closest("pre").offsetTop - 80; return null;`);
};

const fill =
  (values: Record<string, string>): Before =>
  async ({ browser }) => {
    for (const [locator, value] of Object.entries(values)) await browser.fill(locator, value);
  };

const then =
  (...steps: Before[]): Before =>
  async (stage) => {
    for (const step of steps) await step(stage);
  };

/** Opens the list of repositories to its full height, which a reader reaches by scrolling. */
const lift: Before = async ({ browser }) => {
  await browser.run(`for (const box of window.__shots.need("section:Repositories").querySelectorAll(".max-h-96")) box.style.maxHeight = "none"; return null;`);
};

/** Adds a configuration to a new benchmark and picks its model in the dialog. */
const configure = (place: number, runner: string, model: string): Before =>
  click(
    ...["button:Add a configuration", `row:Configuration ${place} >> button:Change`, `dialog[open] >> button:${runner}`],
    ...[`dialog[open] >> row:${model} >> [role=option]`, "dialog[open] >> button:Use these"],
  );

/** One section of a page that holds many. */
const sections =
  (route: string, path: Shot["path"]) =>
  (name: string, section: string, shows: string, more: Partial<Shot> = {}): Shot => ({ name, route, path, crop: [`section:${section}`], shows, ...more });

const wizard = (name: string, last: Parameters<typeof answerSetup>[0], shows: string, more: Partial<Shot> = {}): Shot => ({
  ...{ name, route: "/setup", path: "/setup", install: "fresh", signedOut: true, shows, answers: answerSetup(last) },
  ...more,
  before: async (stage) => {
    // Any token opens the wizard here, because the answers above take the place of the API.
    await stage.browser.run(`sessionStorage.setItem("factoree.setupToken", "docs"); return null;`);
    await stage.browser.reload();
    await more.before?.(stage);
  },
});
/** Opens a step of the wizard by its place in the list. */
const step = (place: number): Before => click(`nav ol li:nth-child(${place}) button`);

const run = sections("/runs/$runId", page("/runs", "story"));
const repaired = sections("/runs/$runId", page("/runs", "repaired"));
const shop = sections("/products/$productId", page("/products", "shop"));
const payments = sections("/products/$productId", page("/products", "payments"));
const anthology = sections("/products/$productId", page("/products", "anthology"));
const install = sections("/settings/install", "/settings/install");
const retro = sections("/retro/$retroId", page("/retro", "retro"));

const SETUP: Shot[] = [
  { name: "setup-token", route: "/setup", path: "/setup", install: "fresh", signedOut: true, crop: [".card"], shows: "The first page of a new install. It asks for the one-time setup token from the API log." },
  wizard("setup-requirements", null, "Step 1 of the setup wizard. It names what Factoree needs: a Linear workspace and a GitHub account. The other steps stand at the left.", { sidebar: true, width: 900, height: 420 }),
  wizard("setup-github-app", null, "Step 2, GitHub App: the App name, the GitHub organization, the two GitHub URLs and the button that creates the App on GitHub.", {
    before: then(step(2), fill({ "field:App name": "Factoree Acme", "field:Organization": "acme" })),
    marks: ["field:App name", "field:Organization", "button:Create the App on GitHub"],
  }),
  wizard("setup-github-app-done", "githubApp", "The GitHub App step after GitHub created the App factoree-acme. The step has a check mark.", { before: step(2) }),
  wizard("setup-linear-urls", "githubApp", "The three URLs to register in the Linear app: the install callback, the sign-in callback and the webhook URL.", { crop: ["section:1. Register"] }),
  wizard("setup-linear", "githubApp", "Step 3, Linear app: the callback URLs, the credentials form and the install button, which is off until the credentials are stored.", {
    before: fill({ "field:Client ID": "f0c17a2b4c9e8d10b356", "field:Client secret": "docs-client-secret", "field:Webhook signing secret": "docs-webhook-secret" }),
    marks: ["section:1. Register", "field:Client ID", "field:Client secret", "field:Webhook signing secret", "button:Store the credentials"],
  }),
  wizard("setup-linear-form", "githubApp", "The credentials form of the Linear step, filled in, with the button Store the credentials. Install in Linear is still off.", {
    before: fill({ "field:Client ID": "f0c17a2b4c9e8d10b356", "field:Client secret": "demo-client-secret", "field:Webhook signing secret": "demo-signing-secret" }),
    crop: ["section:2. Store", "section:3. Install"],
  }),
  wizard("setup-linear-stored", "linearApp", "The Linear step with stored credentials. The next action is the button Install in Linear.", { crop: ["section:2. Store", "section:3. Install"] }),
  wizard("setup-linear-done", "linearInstall", "The Linear step after the install in the Linear workspace Acme.", { before: step(3), crop: ["section:3. Install"] }),
  wizard("setup-github-install", "linearInstall", "Step 4, GitHub App install: the button Install on GitHub, and a field for an installation id when GitHub does not return."),
  wizard("setup-github-install-done", "githubInstall", "The GitHub App install step after the install on the account acme.", { before: step(4) }),
  wizard("setup-sandbox-kiln", "githubInstall", "Step 5, sandbox provider, with Kiln: the Kiln URL, the API key, the live sandbox limit and the sandbox size.", {
    before: fill({ "field:Kiln URL": "https://kiln.acme.example", "field:API key": "docs-kiln-key", "field:Live sandbox limit": "12" }),
    marks: ["field:Provider", "field:Kiln URL", "field:API key", "field:Live sandbox limit"],
  }),
  wizard("setup-sandbox-e2b", "githubInstall", "Step 5, sandbox provider, with E2B: the API key and an API URL that only a self-hosted E2B needs.", {
    before: fill({ "field:Provider": "e2b", "field:API key": "docs-e2b-key", "field:Live sandbox limit": "6" }),
    marks: ["field:Provider", "field:API URL", "field:API key", "field:Live sandbox limit"],
  }),
  wizard("setup-sandbox-done", "sandbox", "The sandbox step after the save. Factoree uses Kiln, and empty fields keep the stored values.", { before: step(5) }),
  wizard("setup-product", "sandbox", "Step 6, first product: the Linear team, the autonomy level, the model with its key, and the two cost limits.", {
    before: fill({ "field:Linear team": "FAC", "field:Model key name": "DEEPSEEK_API_KEY", "field:Model key value": "docs-model-key" }),
    marks: ["field:Linear team", "field:Default autonomy", "field:Model", "field:Model key name", "field:Cost cap per run"],
  }),
  wizard("setup-product-done", "product", "The product step after the first product, anthology, exists. The form can add another one.", { before: step(6) }),
  wizard("setup-finish", "product", "Step 7, Finish. Every step has a check mark, and the button Finish setup ends the setup token."),
  { name: "setup-github-created", route: "/setup/github/created", path: "/setup/github/created", install: "fresh", signedOut: true, shows: "The page after GitHub creates the App, when GitHub returned no code. It links back to the setup.", crop: [".card"], answers: answerSetup(null) },
  { name: "setup-github-installed", route: "/setup/github/installed", path: "/setup/github/installed", install: "fresh", signedOut: true, shows: "The page after the install of the GitHub App, when GitHub returned no installation id. It links back to the setup.", crop: [".card"], answers: answerSetup("linearInstall") },
  { name: "sign-in", route: "/sign-in", path: "/sign-in", signedOut: true, crop: [".card"], shows: "The sign-in page with the button Sign in with Linear." },
  { name: "sign-in-refused", route: "/sign-in", path: "/sign-in?error=not_a_member", signedOut: true, crop: [".card"], shows: "The sign-in page after Factoree refused a person who is not a member of the Linear workspace." },
];

const RUNS: Shot[] = [
  { name: "runs-list", route: "/runs", path: "/runs", crop: ["main select", "main table"], columns: 5, end: "main tbody tr:nth-child(7)", shows: "The runs of the workspace, newest first, with the status, the product, the repairs, the cost, the duration and the target repository." },
  { name: "runs-list-failed", route: "/runs", path: "/runs?status=FAILED", crop: ["main select", "main table"], columns: 5, shows: "The runs list with the status filter on FAILED. Each row names the failure reason." },
  { name: "run-page", route: "/runs/$runId", path: page("/runs", "story"), end: "section:Stages", shows: "The page of the run for FAC-107, ready for a human at the first attempt: the facts at the left, the stages at the right and the events below." },
  run("run-facts", "Run", "The facts of a run: 14 minutes 57 seconds, 0.0389 dollars, 0 of 2 repairs, autonomy L3, and the target with its pull request."),
  run("run-stages", "Stages", "The stages of a run in order with their times. The validator and the reviewer work at the same time, and the base run is the longest stage."),
  run("run-events", "Events", "The events of a run: Factoree runs the checks at the base commit, and the run ends READY_FOR_HUMAN."),
  run("run-sessions", "Agent sessions", "The agent sessions of a run, one row per session, with the role, the model, the end and the time.", { width: 1200, columns: 7 }),
  run("run-transcripts", "Transcripts", "The kept transcripts of a run, one link per agent session."),
  run("run-criteria", "Assertions", "The five frozen criteria of a run. Each one passed its browser check at the first attempt."),
  repaired("run-findings", "Review findings", "The finding of the reviewer: one note with low severity, which does not block the pull request."),
  repaired("run-context-search", "Context search", "What the refiner searched and read in the context sources of the product, and which reads reach the implementer."),
  run("run-artifacts", "Artifacts", "The stored evidence of a run: each screenshot, video and log with its size and its open link.", { end: "section:Artifacts >> li:nth-child(6)" }),
  { name: "run-repair", route: "/runs/$runId", path: page("/runs", "repaired"), end: "section:Stages", shows: "A run with one repair. The stages of attempt 2 follow a failed validation, and the run is ready for a human." },
  repaired("run-repair-criteria", "Assertions", "The result of each frozen criterion in both attempts. VAL-API-002 fails in attempt 1 and passes in attempt 2."),
  { name: "run-transcript", route: "/runs/$runId/transcripts/$role/$attempt", path: (ids) => `/runs/${ids["story"]}/transcripts/implementer/1`, end: "section:Timeline >> li:nth-child(5)", shows: "The transcript of the first implementer session: the text of the agent, each tool call and its output." },
  { name: "run-failed", route: "/runs/$runId", path: page("/runs", "failed"), end: "alert:Why it ended", shows: "A failed run. The box Why it ended names the failed check and a host that the sandbox could not reach." },
  { name: "run-failed-diagnosis", route: "/runs/$runId", path: page("/runs", "failed"), crop: ["alert:Why it ended"], shows: "The diagnosis of a failed run: the reason, the event that caused it and the host that the allow list does not hold." },
  { name: "run-failed-events", route: "/runs/$runId", path: page("/runs", "failed"), crop: ["section:Events"], shows: "The events of a failed run, with the output tail of the failed check and the hosts that the sandbox refused." },
  { name: "run-failed-header", route: "/runs/$runId", path: page("/runs", "failed"), crop: ["main header"], shows: "The header of a failed run: the status FAILED and the end reason VERIFICATION_FAILED beside it." },
  { name: "run-draft-dialog", route: "/runs/$runId", path: page("/runs", "failed"), dialog: true, before: click("button:Publish as draft"), crop: ["dialog[open]"], shows: "The dialog that publishes the last patch of a failed run as a draft pull request." },
  { name: "run-stop-dialog", route: "/runs/$runId", path: page("/runs", "implementing"), dialog: true, before: click("button:Stop run"), crop: ["dialog[open]"], shows: "The dialog that stops a run. It says what Factoree keeps and what it deletes." },
  { name: "run-waiting", route: "/runs/$runId", path: page("/runs", "waiting"), end: "alert:Waiting for blockers", shows: "A run that waits for blockers. It names the open Linear issue that blocks the work item." },
  { name: "run-implementing", route: "/runs/$runId", path: page("/runs", "implementing"), end: "section:Run", shows: "A run at work in the stage IMPLEMENTING, with the button Stop run." },
];

const PRODUCTS: Shot[] = [
  { name: "products-list", route: "/products", path: "/products", shows: "The products of the workspace: Anthology, Shop and Payments, each with its Linear team, autonomy level and model." },
  { name: "products-new", route: "/products", path: "/products", answers: answerTeams, before: then(click("button:New product"), fill({ "section:New product >> field:Linear team": "WHS" })), crop: ["section:New product"], shows: "The form for a new product. The Linear team Warehouse gives the slug and the name." },
  { name: "products-page", route: "/products/$productId", path: page("/products", "anthology"), end: "section:Agents per role >> li:nth-child(4)", shows: "The page of the product Anthology: the general settings, the agents per role, the policy, the limits and the cost limits." },
  { name: "products-copy", route: "/products/$productId", path: page("/products", "shop"), answers: answerTeams, before: then(click("button:Copy product"), fill({ "section:Copy Shop >> field:Linear team": "WHS" })), crop: ["section:Copy Shop"], shows: "The form that copies the product Shop to the Linear team Warehouse, with its settings, secrets and context sources." },
  anthology("products-general", "General", "The general settings of a product: its name and the repository with the skills of the organization."),
  shop("products-agents", "Agents per role", "The coding agent, the model and the effort of each role. The implementer uses Claude Opus 5.6, and other roles keep the default."),
  { name: "products-model-picker", route: "/products/$productId", path: page("/products", "shop"), dialog: true, before: click("section:Agents per role >> li:nth-child(2) button"), crop: ["dialog[open]"], shows: "The dialog for the implementer agent: the runner, the model with its context size and price, and the effort." },
  payments("products-policy", "Policy", "The policy of a product: the default autonomy, a risk cap per Linear label, the changes to checks and the allowed domains."),
  shop("products-goal", "Product goal", "The product goal in markdown, which only the retro agent, the mapper and the explorer read."),
  shop("products-limits", "Limits", "The limits of a product: parallel runs, run time, silence limit, sandbox retention, refiner criteria and repair budget."),
  shop("products-cost", "Cost limits", "The cost cap per run, the monthly budget and the spend of this month, with the runner that enforces each cap."),
  shop("products-sandbox-providers", "Sandbox providers", "The sandbox providers that the runs of this product may use. Every enabled provider is on."),
  shop("products-app-change-issues", "App change issues", "The choice between one Linear issue per app change of a setup and one issue for all."),
  shop("products-review-apps", "Review apps", "The muted review apps of a product, the switch for the early Sayso review and the Sayso mode of each repository."),
  shop("products-skill-registry", "Skill registry", "The settings of the skill registry: its URL, the set and the service key."),
  shop("products-retro-data", "Retro data", "The switches for kept transcripts, web research and automatic test reviews, with the two retention times."),
  shop("products-repositories", "Repositories", "The repositories of a product: one waits for acceptance, two are configured, and one has no config.", { width: 860, before: lift }),
  shop("products-repository-accept", "Repositories", "A repository that claims the product and waits, with the buttons Accept and Reject.", { width: 860, padding: 0, crop: ["section:Repositories >> row:acme/storefront-theme"] }),
  shop("products-setup-report", "Repositories", "The report of a setup run per part: the parts that Factoree proved, the parts that failed with the reason, and the app changes.", { width: 900, crop: ["section:Repositories >> button:Add telemetry.nextjs.org to product allow list", "section:Repositories >> pre"], height: 545, before: then(click("section:Repositories >> row:acme/shop-web >> button:Report"), lift) }),
  shop("products-setup-hosts", "Repositories", "The hosts that the files of a repository name, shown before the setup starts, with the choice to add them to the allow list.", { crop: ["section:Repositories >> text:The repository's committed files", "section:Repositories >> button:Start setup of acme/warehouse-sync"], answers: answerDerivedHosts, before: then(click("section:Repositories >> row:acme/warehouse-sync >> button:Set up"), lift) }),
  { name: "products-setup-history", route: "/products/$productId/setups", path: (ids) => `/products/${ids["anthology"]}/setups?repository=alternayte%2Fanthology`, width: 1100, columns: 7, crop: ["section:Setup history"], shows: "Every setup run of alternayte/anthology with its state, its times, its cost and its tokens. The newest one skipped its session." },
  { name: "products-pr-proofs", route: "/products/$productId/proofs", path: (ids) => `/products/${ids["shop"]}/proofs?repository=${ids["shopWeb"]}`, width: 1000, shows: "The PR proofs of one repository: the setting Automatic, and four pull requests with their issue, result, time and cost." },
  shop("products-secrets", "Secrets", "The secrets of a product by name and kind. Factoree stores each value encrypted and never shows it."),
  shop("products-secret-new", "Secrets", "The form for a new secret: its name, its value and its kind.", { before: then(click("section:Secrets >> button:Add secret"), fill({ "section:Secrets >> field:Name": "MAPS_API_KEY", "section:Secrets >> field:Value": "docs-secret-value" })) }),
  shop("products-agent-sessions", "Recent agent sessions", "The newest agent sessions of a product, with the role, the model and the effort that each one used."),
  shop("products-host-credentials", "Host credentials", "Three host credentials. The host npm.acme.example refuses its header, and Factoree shows the last answer."),
  shop("products-host-credential-new", "Host credentials", "The form for a host credential: the kind, the host, the secret and the redirect hosts.", {
    crop: ["section:Host credentials >> form"],
    before: then(
      click("section:Host credentials >> button:Add credential"),
      fill({ "section:Host credentials >> field:Host": "npm.pkg.github.com", "section:Host credentials >> field:Header name": "Authorization", "section:Host credentials >> field:Secret": "docs-secret-value", "section:Host credentials >> field:Redirect hosts": "pkg-npm.githubusercontent.com\nnpmregistryv2prod.blob.core.windows.net" }),
    ),
  }),
  shop("products-registry-mappings", "Registry mappings", "Two registry mappings: a URL prefix and a Go module path that point a private source to a host the sandbox can reach."),
  shop("products-context-sources", "Context sources", "The context sources of a product: an architecture repository, a Backstage catalog and an MCP server with a handbook."),
  shop("products-context-source-new", "Context sources", "The form for an MCP server as a context source: the authority, the URL, the tools and the credential.", {
    before: then(
      click("section:Context sources >> button:Add MCP server"),
      fill({
        ...{ "section:Context sources >> field:Source id": "runbooks", "section:Context sources >> field:URL": "https://kb.example/mcp" },
        ...{ "section:Context sources >> field:Discover tool": "search_runbooks", "section:Context sources >> field:Fetch tool": "read_runbook" },
      }),
    ),
  }),
  shop("products-error-sources", "Error sources", "The Sentry source of a product, its last check, and the limits for new issues and for the cost per day."),
  shop("products-error-source-new", "Error sources", "The form for an error source: the tool, the organization, the environments and the service rules.", { before: click("section:Error sources >> button:Add error source") }),
  shop("products-qa-sweeps", "QA sweeps", "The settings of the QA sweeps: the schedule, the time, the cost cap, the issues per day and the repositories.", { answers: answerNextSweep }),
  shop("products-signal-sources", "Signal sources", "Two signal sources: Sentry for errors and an analytics server, each with its queries and its live tools."),
  shop("products-signal-source-new", "Signal sources", "The form for a signal source: the kind, the MCP endpoint, the header with its secret, the queries and their byte caps.", {
    before: then(
      click("section:Signal sources >> button:Add signal source"),
      fill({
        ...{ "section:Signal sources >> field:Name": "uptime", "section:Signal sources >> field:MCP endpoint": "https://mcp.uptime.acme.example/mcp" },
        ...{ "section:Signal sources >> field:Query name": "slow-pages", "section:Signal sources >> field:Tool": "list_checks", "section:Signal sources >> field:Arguments": '{ "from": "{since}", "slowerThanMs": 2000 }' },
      }),
    ),
  }),
  shop("products-details", "Details", "The ids of a product and the date of its creation."),
  { name: "products-attention", route: "/products/$productId", path: page("/products", "shop"), crop: ["alert:A host refuses"], shows: "The notice at the top of a product whose host credential is refused. It names the host." },
  anthology("products-agents-opencode", "Agents per role", "The agents of a product that runs a low-cost DeepSeek model through opencode for almost every role."),
];

const OBSERVE: Shot[] = [
  { name: "pull-requests-list", route: "/pull-requests", path: "/pull-requests", width: 1040, columns: 5, crop: ["main table"], end: "main tbody tr:nth-child(12)", shows: "The pull requests that Factoree published, with the state, the checks, the review and the next step of each one." },
  { name: "results-page", route: "/results", path: "/results", end: "section:Throughput", shows: "The results of 30 days: the throughput, the time and the quality of all products, with one bar per week." },
  { name: "results-product", route: "/results", path: (ids) => `/results?product=${ids["shop"]}`, end: "section:Throughput", shows: "The results of the product Shop only, with the product filter and the period." },
  { name: "results-cost", route: "/results", path: "/results", crop: ["section:Cost"], shows: "The cost of the agent sessions: per run, per merged pull request, per model and per role." },
  { name: "results-human-touches", route: "/results", path: "/results", crop: ["section:Human touches"], shows: "How often a human touched a run, by kind." },
  { name: "floor-live", route: "/floor", path: "/floor", dialog: true, width: 1000, before: click("button:Zoom in"), shows: "The factory floor, live. Each product is one line from the intake to the deploy gate, and each crate is one run." },
  { name: "floor-run", route: "/floor", path: (ids) => `/floor?run=${ids["story"]}`, dialog: true, width: 1100, shows: "The panel of a run that needs a person: its pull request is open. The panel shows the facts, the stages and the sessions." },
  { name: "floor-replay", route: "/floor", path: "/floor", dialog: true, before: then(click("button:Replay", "button:Zoom in"), async ({ browser }) => { await browser.run(`const at = window.__shots.need("[aria-label='Replay position']"); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(at, String(Number(at.min) + (Number(at.max) - Number(at.min)) * 0.985)); at.dispatchEvent(new Event("input", { bubbles: true })); return null;`); await browser.settle(); }), width: 1000, shows: "The factory floor in a replay of the last day, with the play button, the speed and one mark per run on the time bar." },
];

const FINDINGS: Shot[] = [
  { name: "retro-list", route: "/retro", path: "/retro", answers: answerNextRetro, end: "section:Status", shows: "The retro page: the schedule, the products in scope, the agent, the cost cap, and the list of retros and test reviews." },
  { name: "retro-settings", route: "/retro", path: "/retro", answers: answerNextRetro, crop: ["section:Settings", "section:Status"], shows: "The retro settings: a weekly schedule on Monday at 06:00, the products in scope, the retro agent and the cost cap." },
  { name: "retro-detail", route: "/retro/$retroId", path: page("/retro", "retro"), shows: "One retro with its facts and the measured numbers of each product." },
  retro("retro-findings", "Findings", "The findings of a retro. Each one cites its runs or signal results, and a human creates the issue or dismisses it."),
  retro("retro-products", "Products", "The first-pass rate, the repairs, the hung sessions and the cost per run of each product that the retro read."),
  retro("retro-research", "Web research", "The web search and the page that the retro agent read through the retro gateway."),
  { name: "retro-signal-result", route: "/retro/signal-results/$resultId", path: page("/retro/signal-results", "signal"), shows: "The stored result of the query checkout-funnel, which a finding of the retro cites." },
  { name: "retro-web-result", route: "/retro/web-results/$resultId", path: page("/retro/web-results", "web"), shows: "The stored text of a web page that a finding of the retro cites." },
  { name: "retro-test-review", route: "/retro/test-reviews/$reviewId", path: page("/retro/test-reviews", "testReview"), crop: ["section:Measurement"], shows: "A test review of acme/shop-api: three measured runs of the tests and the slowest tests." },
  { name: "retro-test-review-proposals", route: "/retro/test-reviews/$reviewId", path: page("/retro/test-reviews", "testReview"), crop: ["section:Proposals"], shows: "The proposals of a test review: a speed-up of 58 percent, a removal with its fault check, and a removal that Factoree dropped." },
  { name: "errors-list", route: "/errors", path: "/errors", width: 1040, crop: ["main select", "main table"], shows: "The errors that error watch chose, each with its state, its events, its issue and the count after the deploy." },
  { name: "errors-detail", route: "/errors/$errorId", path: page("/errors", "error"), end: "section:Investigations", shows: "One production error: the cause with its cited lines, the reproduction, the issue and the count after the deploy." },
  { name: "errors-cause", route: "/errors/$errorId", path: page("/errors", "error"), crop: ["section:Investigations"], shows: "The cause that the investigator named, the lines that Factoree checked, and the reproduction that failed twice." },
  { name: "errors-choose-repository", route: "/errors/$errorId", path: page("/errors", "errorChoose"), before: fill({ "section:Choose a repository >> select": "acme/shop-api" }), end: "section:Choose a repository", shows: "An error with no known repository. A person chooses the repository, or dismisses the error." },
  { name: "errors-inconclusive", route: "/errors/$errorId", path: page("/errors", "errorInconclusive"), end: "section:Investigations", shows: "An error whose investigation is inconclusive, with the reason and the cost." },
  { name: "qa-list", route: "/qa", path: (ids) => `/qa?product=${ids["shop"]}`, end: "main table", shows: "The QA page of the product Shop: the findings, the newest sweeps and the areas that the mapper listed." },
  { name: "qa-finding", route: "/qa/$findingId", path: page("/qa", "qaFault"), end: "section:Video", shows: "A QA finding: the verdict in one line, the expected and the actual result, the steps to reproduce it, and the video of the run." },
  { name: "qa-finding-proof", route: "/qa/$findingId", path: page("/qa", "qaFault"), crop: ["section:Runs", "section:Refuter"], shows: "The proof of a QA finding: three runs that failed the same way, and the refuter that read the code and says Real." },
  { name: "qa-sweeps", route: "/qa", path: (ids) => `/qa?product=${ids["shop"]}`, crop: ["section:Sweeps"], shows: "The newest sweeps of a product, each with its state, its cost, its areas and the commits that it covered." },
  { name: "qa-finding-look", route: "/qa/$findingId", path: page("/qa", "qaLook"), shows: "A QA finding about the look of a page on a phone. No check proves it, so a person decides." },
  { name: "qa-finding-expectation", route: "/qa/$findingId", path: page("/qa", "qaExpectation"), end: "section:Details", shows: "A QA finding about an expectation: the verdict, the video, the screenshot with an outline, and the document that states it." },
  { name: "benchmarks-list", route: "/benchmarks", path: "/benchmarks", shows: "The benchmarks of the workspace with the models, the trials and the cost." },
  { name: "benchmarks-new", route: "/benchmarks", path: (ids) => `/benchmarks?product=${ids["shop"]}`, answers: answerBenchmarkSetup, before: then(configure(2, "Claude Code", "claude-sonnet-5-6"), configure(3, "opencode", "zai/glm-5.4"), fill({ "field:Cost cap in USD": "150" })), crop: ["section:New benchmark"], shows: "The form for a new benchmark: the checked past runs, the configurations, the trials per pair and the cost cap." },
  { name: "benchmarks-result", route: "/benchmarks/$benchmarkId", path: page("/benchmarks", "benchmark"), width: 960, crop: ["section:Results"], shows: "The result of a benchmark: three models on five past runs, with the trials that passed, the repairs, the cost and the time." },
  { name: "self-retro-list", route: "/settings/self-retro", path: "/settings/self-retro", answers: answerNextSelfRetro, end: "section:Status", shows: "The self retro page: its schedule, its agent, the switch for reports to the Factoree upstream, and the past self retros." },
  { name: "self-retro-detail", route: "/settings/self-retro/$selfRetroId", path: page("/settings/self-retro", "selfRetro"), end: "section:Numbers", shows: "One self retro: the numbers per release and per prompt version, and the changes it proposes to Factoree." },
  { name: "self-retro-finding", route: "/settings/self-retro/$selfRetroId", path: page("/settings/self-retro", "selfRetro"), crop: ["section:Findings"], end: "section:Findings >> button:Dismiss", shows: "One self finding: its cause, the change, the prediction, the cited lines, and the buttons Report to Factoree and Dismiss." },
  { name: "self-retro-report", route: "/settings/self-retro/$selfRetroId", path: page("/settings/self-retro", "selfRetro"), dialog: true, before: then(click("button:Report to Factoree"), showRemoval), crop: ["dialog[open]"], shows: "The dialog Report to Factoree. It marks each name that Factoree removed from the text before the report leaves the install." },
];

const OPERATE: Shot[] = [
  { name: "workspaces-list", route: "/workspaces", path: "/workspaces", shows: "The Linear workspace Acme with its GitHub installations and the button that installs Factoree in another workspace." },
  { name: "workspaces-add-installation", route: "/workspaces", path: "/workspaces", before: then(click("button:Add installation"), fill({ "field:Installation id": "61204733" })), crop: ["main table"], shows: "The form in the row of the workspace that adds a GitHub installation by its id." },
  { name: "workspaces-token-refused", route: "/workspaces", path: "/workspaces", answers: answerRefusedToken, crop: ["main table"], shows: "A workspace with the badge Linear refuses the token, the date of the first refusal and the button Reconnect." },
  { name: "products-token-refused", route: "/products", path: "/products", answers: answerRefusedToken, crop: ["alert:Linear refuses the token of this workspace"], shows: "The warning on the page Products while Linear refuses the token of the workspace." },
  { name: "api-keys-list", route: "/api-keys", path: "/api-keys", width: 920, shows: "The API keys of the signed-in person, with the first letters, the expiry and the last use of each key." },
  { name: "api-keys-created", route: "/api-keys", path: "/api-keys", before: then(answerNewKey, fill({ "field:Name": "deploy script", "field:Expires in days": "90" }), click("button:Create key")), crop: ["section:Key"], shows: "A new API key, which Factoree shows only once, with an example call." },
  { name: "settings-install", route: "/settings/install", path: "/settings/install", answers: answerGitHubUrl, end: "section:GitHub App", shows: "The install settings: the GitHub App, its installations, the Linear app and the sandbox image." },
  install("settings-github-app", "GitHub App", "The GitHub App of the install with its webhook URL, its stored credentials and the GitHub URLs.", { answers: answerGitHubUrl }),
  install("settings-github-access", "GitHub App installations", "An installation that has not accepted the permission checks: write, with the link to accept it."),
  install("settings-linear-app", "Linear app", "The Linear app of the install: its callback URLs, its webhook URL and its stored credentials."),
  install("settings-sandbox-image", "Sandbox image", "The sandbox image. An empty override uses the image that the release pins."),
  install("settings-git-author", "Git author", "The name and the email of the author of the commits that Factoree publishes."),
  install("settings-object-store", "Object store", "The object store of the install. The bucket is tested, and transcripts go to it."),
  install("settings-evidence-store", "Evidence store", "The choice where Factoree puts new evidence: the object store, Linear or the filesystem."),
  install("settings-web-search", "Web search", "The Exa API key, which lets the retro agent search the web."),
  install("settings-sayso", "Sayso", "The connection to Sayso with its URL and its stored service key."),
  install("settings-sandbox-providers", "Sandbox providers", "Two sandbox providers: Kiln with priority 1 and E2B with priority 2, each with its live sandboxes and its limit."),
  install("settings-sandbox-provider-edit", "Sandbox providers", "The form of the Kiln provider: its limit, its sandbox size, its memory budget, its largest sandbox and its priority.", { before: click("section:Sandbox providers >> button:Edit") }),
  install("settings-sandbox-provider-kiln", "Sandbox providers", "The form for a Kiln provider: its name, the Kiln URL, the API key, the live sandbox limit and the memory budget.", {
    crop: ["section:Sandbox providers >> form"],
    before: then(click("section:Sandbox providers >> button:Add a provider"), fill({
        ...{ "section:Sandbox providers >> field:Provider": "kiln", "section:Sandbox providers >> field:Name": "Kiln, second host", "section:Sandbox providers >> field:Priority": "3" },
        ...{ "section:Sandbox providers >> field:Kiln URL": "https://kiln-2.acme.example", "section:Sandbox providers >> field:API key": "docs-secret-value", "section:Sandbox providers >> field:Live sandbox limit": "6", "section:Sandbox providers >> field:Memory budget": "24576" },
      })),
  }),
  install("settings-sandbox-provider-e2b", "Sandbox providers", "The form for an E2B provider: its name, the API key, an API URL for a self-hosted E2B and the live sandbox limit.", {
    crop: ["section:Sandbox providers >> form"],
    before: then(click("section:Sandbox providers >> button:Add a provider"), fill({
        ...{ "section:Sandbox providers >> field:Provider": "e2b", "section:Sandbox providers >> field:Name": "E2B, reserve", "section:Sandbox providers >> field:Priority": "3" },
        ...{ "section:Sandbox providers >> field:API key": "docs-secret-value", "section:Sandbox providers >> field:Live sandbox limit": "6" },
      })),
  }),
  install("settings-sandbox-provider-sprites", "Sandbox providers", "The form for a Fly Sprites provider: its name, the token, an optional API URL, the live sandbox limit and the priority.", {
    crop: ["section:Sandbox providers >> form"],
    before: then(click("section:Sandbox providers >> button:Add a provider"), fill({
        ...{ "section:Sandbox providers >> field:Provider": "fly-sprites", "section:Sandbox providers >> field:Name": "Sprites, reserve", "section:Sandbox providers >> field:Priority": "3" },
        ...{ "section:Sandbox providers >> field:Fly Sprites token": "docs-secret-value", "section:Sandbox providers >> field:Live sandbox limit": "6" },
      })),
  }),
  install("settings-drain-off", "Drain mode", "Drain mode is off. The list names each open run with the release that it runs on."),
  install("settings-drain-on", "Drain mode", "Drain mode is on. New runs wait, and the list shows the runs that must finish before the update.", { before: click("section:Drain mode >> [role=switch]"), after: click("section:Drain mode >> [role=switch]") }),
  install("settings-webhook-health", "Webhook health", "The webhook health: the last delivery from GitHub and from Linear, one failed delivery and two redeliveries."),
  install("settings-host-credential-health", "Host credential health", "The host credential health. The host npm.acme.example refuses the credential of the product Shop."),
];

export const SHOTS: readonly Shot[] = [...SETUP, ...RUNS, ...PRODUCTS, ...OBSERVE, ...FINDINGS, ...OPERATE];
