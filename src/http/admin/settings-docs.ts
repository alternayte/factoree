import type { z } from "zod";
import type { KeyPath } from "~/config/key-path.js";
import type { ProductRole } from "~/domain/products/agent-settings.js";
import type { QaSettingsInput } from "~/domain/qa-sweep/qa-settings.js";
import type { RetroSettingsInput } from "~/domain/retro/retro-settings.js";
import type { SelfRetroSettingsInput } from "~/domain/self-retro/self-retro-settings.js";
import type { errorWatchSettingsSchema } from "./error-watch.routes.js";
import type { PrProofSettings } from "./pr-proof.routes.js";
import type { productUpdateSchema } from "./products.routes.js";
import type { InstallSettingsUpdate, sandboxProviderCreateSchema } from "./schemas.js";

/**
 * docs/specs/docs-site.md. The text of each setting on the reference pages. The API field, the type,
 * the default and the limits come from the schemas. A new field without an entry fails the type check.
 */
export interface SettingDoc {
  /** The label in the UI, or null when the UI shows no control for the field. */
  label: string | null;
  /** The card of the page in the UI. */
  section: string;
  meaning: string;
  /** The spec slug of the feature. The page says "Preview" while the generated preview list holds it. */
  preview?: string;
}

type PerRole = `${"runners" | "models" | "effort"}.${string}`;
export type ProductSetting = Exclude<KeyPath<z.infer<typeof productUpdateSchema>>, PerRole>;

const MODELS = "Agents per role";
const SKILLS = "Skill registry";
const RETRO_DATA = "Retro data";
const COST = "Cost limits";

export const PRODUCT_SETTING_DOCS: Record<ProductSetting, SettingDoc> = {
  name: { label: "Name", section: "General", meaning: "The name of the product in the UI." },
  organizationSkillsRepository: {
    label: "Organization skills repository",
    section: "General",
    meaning: "The GitHub repository, as `owner/repository`, whose skills each run of the product can use.",
  },
  defaultAutonomy: {
    label: "Default autonomy",
    section: "Policy",
    meaning:
      "How far a run goes by itself. `L0` reports only. `L1` implements and opens no pull request. `L2` opens a draft. `L3` opens a pull request that is ready for review. `L4` also turns on GitHub auto-merge. A product that is pending runs at `L0`.",
  },
  riskCaps: {
    label: "Risk caps",
    section: "Policy",
    meaning: "The highest autonomy level for an issue with a Linear label. A label that is not in the list has no cap. The label `self-improvement` never goes above `L2`.",
  },
  checkFilePolicy: {
    label: "Changes to checks",
    section: "Policy",
    meaning:
      "What a change to a file that defines a check, or a weaker test, does. `hold` (**Hold the merge**) keeps auto-merge off. `draft` (**Open a draft**) opens a draft. `allow` (**Allow**) only lists the files.",
    preview: "check-file-policy",
  },
  allowedDomains: {
    label: "Allowed domains",
    section: "Policy",
    meaning: "The hosts that a sandbox of the product can reach, one for each line. For opencode, include the host of the model provider. Factoree adds the host of Claude Code itself. A repository can only narrow the list.",
  },
  maxConcurrentRuns: { label: "Parallel runs", section: "Limits", meaning: "The most runs at one time. More runs wait as `QUEUED`, in the order of delegation." },
  maxRunMinutes: {
    label: "Run time limit (minutes)",
    section: "Limits",
    meaning: "The working time of one run. Waits for an answer, a run slot or a sandbox do not count.",
  },
  silenceMinutes: {
    label: "Silence limit (minutes)",
    section: "Limits",
    meaning: "The minutes without output after which Factoree stops an agent session and tries again. A session that still works gets at least 35 minutes.",
  },
  sandboxRetentionHours: {
    label: "Sandbox retention (hours)",
    section: "Limits",
    meaning: "The age, from its preparation, at which Factoree deletes the work sandbox of an ended run. Factoree looks for old sandboxes every 15 minutes.",
  },
  refinerCriteriaLimit: { label: "Refiner criteria limit", section: "Limits", meaning: "The most criteria of one run. An issue that needs more criteria fails and asks for a split." },
  repairMaxAttempts: {
    label: "Repair budget (attempts)",
    section: "Limits",
    meaning: "The most repairs of one run. `repair.maxAttempts` in `.factoree/config.yaml` replaces it.",
  },
  automaticFollowUpLimit: {
    label: "Automatic follow-ups per PR",
    section: "Limits",
    meaning: "The most follow-up runs that review apps and failed CI checks start on one pull request. A decision of a person has no limit.",
  },
  baseRun: {
    label: "Base run",
    section: "Limits",
    meaning: "Runs the checks of a passed run one time against the base commit, to show whether each check depends on the change.",
  },
  sandboxProviderIds: {
    label: "Sandbox providers",
    section: "Sandbox providers",
    meaning: "The providers that the runs can use. An empty list permits each enabled provider.",
  },
  appChangeIssues: {
    label: "Issues per merged setup",
    section: "App change issues",
    meaning:
      "How Factoree creates Linear issues for the app changes that a merged setup names: one issue for each change (`one_per_change`), or one for all changes (`one_for_all`).",
  },
  reviewAppDenyList: {
    label: "Muted review apps",
    section: "Review apps",
    meaning: "The slugs of the GitHub Apps whose review findings Factoree ignores, one for each line.",
  },
  earlySaysoReview: {
    label: "Early Sayso review",
    section: "Review apps",
    meaning: "Sends each verified patch to Sayso before the pull request opens. It has an effect only when the install has a Sayso connection.",
    preview: "sayso-early-review",
  },
  skillRegistry: {
    label: null,
    section: SKILLS,
    meaning: "The skill registry as one object. Send `null` to remove it. Store the service key first, as the product secret `SKILL_REGISTRY_KEY`.",
  },
  "skillRegistry.kind": { label: null, section: SKILLS, meaning: "The kind of the registry. Skael is the only kind." },
  "skillRegistry.url": { label: "Registry URL", section: SKILLS, meaning: "The base URL of the registry. A save checks that the registry answers." },
  "skillRegistry.set": { label: "Set", section: SKILLS, meaning: "The set of skills for the runs. An empty set gives each released skill." },
  defaultRunner: { label: "Runner", section: MODELS, meaning: "The coding agent of each role that names no other: opencode or Claude Code." },
  model: {
    label: "Model",
    section: MODELS,
    meaning: "The model of each role that names no other. Write `provider/model` for opencode, and an alias or a `claude-` id for Claude Code. Without it, the runner selects its own default.",
  },
  runners: { label: "Runner", section: MODELS, meaning: "The runner of one role. `null` means the default runner." },
  models: {
    label: "Model",
    section: MODELS,
    meaning: "The model of one role. `null` means the default model, when the role uses the default runner.",
  },
  effort: {
    label: "Effort",
    section: MODELS,
    meaning: "The reasoning effort of one role. `null` means the default of the runner. For the setup agent, `null` means the effort of the implementer.",
  },
  keepTranscripts: {
    label: "Keep transcripts",
    section: RETRO_DATA,
    meaning: "Keeps the redacted output and the tool inputs of each agent session of a run or a benchmark trial. Each member of the workspace can read them, and the retro agent reads them.",
  },
  webResearch: {
    label: "Web research",
    section: RETRO_DATA,
    meaning: "Lets the retro agent search the web. The install needs an Exa API key.",
  },
  automaticTestReviews: {
    label: "Automatic test reviews",
    section: RETRO_DATA,
    meaning: "Lets a retro start a test review of a repository with a slow test command.",
    preview: "test-review",
  },
  retroRetentionDays: {
    label: "Retro data retention (days)",
    section: RETRO_DATA,
    meaning: "The days that kept transcripts, signal results and web results stay.",
  },
  evidenceRetentionDays: {
    label: "Evidence retention (days)",
    section: RETRO_DATA,
    meaning: "The days after which Factoree deletes video and traces from the object store. Screenshots, logs and documents stay. Empty keeps everything.",
  },
  maxRunCostUsd: {
    label: "Cost cap per run (USD)",
    section: COST,
    meaning: "The most that the agent sessions of one run can cost. At the cap, the run ends as `COST_CAP_REACHED`. Empty means no cap.",
  },
  monthlyBudgetUsd: {
    label: "Monthly budget (USD)",
    section: COST,
    meaning: "The budget of one calendar month in UTC. When it is spent, new runs wait as `WAITING_FOR_BUDGET`. Empty means no budget.",
  },
  productGoal: {
    label: "Goal",
    section: "Product goal",
    meaning: "What the product must achieve, in Markdown. The retro agent, the mapper and the explorer read it. Runs do not.",
  },
};

export const ROLE_DOCS: Record<ProductRole, string> = {
  refiner: "Turns the issue into criteria and checks.",
  implementer: "Changes the code.",
  validator: "Plans the checks that a user of the change makes.",
  reviewer: "Reviews the change, and sorts the findings of review apps.",
  setup: "Writes `.factoree/config.yaml` in a setup run.",
  investigator: "Finds the cause of a production error.",
  mapper: "Lists the areas of a repository for a QA sweep.",
  explorer: "Uses one area of the running product in a QA sweep.",
  refuter: "Tries to disprove a finding of a QA sweep.",
};

const SCHEDULE = {
  schedule: { label: "Schedule", meaning: "When it runs: `off`, `daily` or `weekly`." },
  weekday: { label: "Day", meaning: "The day of a weekly schedule. `1` is Monday and `7` is Sunday." },
  hour: { label: "Time", meaning: "The hour at which it starts." },
  timeZone: { label: "Time zone", meaning: "The IANA time zone of the hour, for example `Europe/London`." },
};
const scheduleOf = (section: string, preview?: string) => {
  const extra = { section, ...(preview === undefined ? {} : { preview }) };
  return {
    schedule: { ...SCHEDULE.schedule, ...extra },
    weekday: { ...SCHEDULE.weekday, ...extra },
    hour: { ...SCHEDULE.hour, ...extra },
    timeZone: { ...SCHEDULE.timeZone, ...extra },
  };
};

export const ERROR_WATCH_DOCS: Record<KeyPath<z.infer<typeof errorWatchSettingsSchema>>, SettingDoc> = {
  minEvents: {
    label: "Minimum events",
    section: "Error sources",
    meaning: "The events in 14 days that an error needs before Factoree investigates it.",
    preview: "error-watch",
  },
  dailyIssueCap: {
    label: "Issues per day",
    section: "Error sources",
    meaning: "The most Linear issues that error watch creates in one UTC day. More errors wait for the next day.",
    preview: "error-watch",
  },
  dailyCostCapUsd: {
    label: "Cost per day, USD",
    section: "Error sources",
    meaning: "When the investigations of one UTC day cost this much, no new one starts until the next day. An investigation that runs can go over it. The cost counts toward the monthly budget.",
    preview: "error-watch",
  },
};

export const PR_PROOF_DOCS: Record<KeyPath<PrProofSettings>, SettingDoc> = {
  mode: {
    label: "Prove other pull requests",
    section: "PR proofs of a repository",
    meaning:
      "When Factoree proves a pull request that it did not open. `off` proves none. `asked` proves one after a comment `@<app> check` by a user with write access. `automatic` also proves each ready pull request with a linked issue, two minutes after the last push.",
    preview: "pr-proof",
  },
  failsCheck: {
    label: "Fail the check when a requirement fails",
    section: "PR proofs of a repository",
    meaning: "On, a failed requirement turns the GitHub check `Factoree proof` red. Off, the check stays grey.",
    preview: "pr-proof",
  },
};

export const QA_SWEEP_DOCS: Record<KeyPath<QaSettingsInput>, SettingDoc> = {
  ...scheduleOf("QA sweep", "qa-sweep"),
  costCapUsd: {
    label: "Cost cap per sweep (USD)",
    section: "QA sweep",
    meaning: "The cost at which no new agent session of the sweep starts. The cost counts toward the monthly budget.",
    preview: "qa-sweep",
  },
  dailyIssueCap: {
    label: "Issues per day",
    section: "QA sweep",
    meaning: "The most Linear issues that Factoree creates by itself in one day. More faults wait for the next day.",
    preview: "qa-sweep",
  },
  excludedRepositories: {
    label: "Repositories",
    section: "QA sweep",
    meaning: "The repositories that a sweep skips. In the UI, turn off the switch of the repository.",
    preview: "qa-sweep",
  },
};

export const RETRO_DOCS: Record<KeyPath<RetroSettingsInput>, SettingDoc> = {
  ...scheduleOf("Retro"),
  productIds: { label: "Products in scope", section: "Retro", meaning: "The products that the retro reads. An empty list means each active product." },
  runner: { label: "Runner", section: "Retro", meaning: "The runner of the retro agent. `null` means the default runner of the product." },
  model: { label: "Model", section: "Retro", meaning: "The model of the retro agent. `null` means the default model of the product." },
  effort: { label: "Effort", section: "Retro", meaning: "The reasoning effort. `null` means the default of the runner." },
  costCapUsd: { label: "Cost cap (USD)", section: "Retro", meaning: "The most that one retro can cost over all its products." },
};

const OBJECT_STORE = "Object store";
const IMAGE = "Sandbox image";

export const INSTALL_SETTING_DOCS: Record<KeyPath<InstallSettingsUpdate>, SettingDoc> = {
  github: { label: null, section: "GitHub App", meaning: "The GitHub addresses." },
  "github.baseUrl": { label: "GitHub URL", section: "GitHub App", meaning: "The address of GitHub, or of your GitHub Enterprise Server." },
  "github.apiBaseUrl": { label: "GitHub API URL", section: "GitHub App", meaning: "The address of the GitHub API. For Enterprise Server it ends with `/api/v3`." },
  linear: { label: null, section: "Linear app", meaning: "The OAuth application in Linear." },
  "linear.clientId": { label: "Client ID", section: "Linear app", meaning: "The client id of the Linear application." },
  "linear.clientSecret": { label: "Client secret", section: "Linear app", meaning: "The client secret. You can write it and never read it back." },
  "linear.webhookSecret": {
    label: "Webhook signing secret",
    section: "Linear app",
    meaning: "The secret with which Factoree checks each Linear webhook. You can write it and never read it back.",
  },
  "github.webhookSecret": {
    label: "Webhook secret",
    section: "GitHub App",
    meaning: "The secret that GitHub signs each delivery with. Enter the value that the GitHub App holds. Factoree never shows it.",
  },
  sandbox: { label: null, section: IMAGE, meaning: "The image that each sandbox provider uses." },
  "sandbox.image": {
    label: "Sandbox image override (optional)",
    section: IMAGE,
    meaning: "Your own sandbox image by digest, as `<name>@sha256:<hex>`. Without it, Factoree uses the image of its release. A change makes each repository start cold one time for each provider.",
  },
  "sandbox.registryUsername": { label: "Registry username (optional)", section: IMAGE, meaning: "The user name for a private image. Set it together with the token." },
  "sandbox.registryToken": { label: "Registry token (optional)", section: IMAGE, meaning: "The token for a private image. You can write it and never read it back." },
  gitAuthor: { label: null, section: "Git author", meaning: "The author of the commits that Factoree publishes." },
  "gitAuthor.name": { label: "Name", section: "Git author", meaning: "The name of the author." },
  "gitAuthor.email": { label: "Email", section: "Git author", meaning: "The email address of the author." },
  objectStore: { label: null, section: OBJECT_STORE, meaning: "One S3-compatible bucket for kept transcripts and evidence. Without a complete bucket, transcripts stay in PostgreSQL." },
  "objectStore.endpoint": { label: "Endpoint", section: OBJECT_STORE, meaning: "The URL of the S3 service." },
  "objectStore.bucket": { label: "Bucket", section: OBJECT_STORE, meaning: "The name of the bucket." },
  "objectStore.region": { label: "Region", section: OBJECT_STORE, meaning: "The region of the bucket. Without it, Factoree uses `us-east-1`." },
  "objectStore.accessKey": { label: "Access key", section: OBJECT_STORE, meaning: "The access key." },
  "objectStore.secretKey": { label: "Secret key", section: OBJECT_STORE, meaning: "The secret key. You can write it and never read it back." },
  webSearch: { label: null, section: "Web search", meaning: "The web search of the retro agent." },
  "webSearch.exaApiKey": {
    label: "Exa API key",
    section: "Web search",
    meaning: "The key of the Exa search API. A product that turns on **Web research** uses it. The query text goes to Exa.",
  },
  sayso: { label: null, section: "Sayso", meaning: "The connection to Sayso, which reviews the pull requests.", preview: "sayso-early-review" },
  "sayso.url": { label: "Sayso URL", section: "Sayso", meaning: "The address of the Sayso web page. A new address needs its service key in the same save.", preview: "sayso-early-review" },
  "sayso.serviceKey": { label: "Service key", section: "Sayso", meaning: "The key with which Factoree calls Sayso. You can write it and never read it back.", preview: "sayso-early-review" },
  evidenceStorage: {
    label: "Evidence store",
    section: "Evidence store",
    meaning: "Where new evidence goes: `linear`, `s3` or `filesystem`. `s3` needs an object store that passed **Test object store**. Old evidence stays where it is.",
  },
};

const PROVIDERS = "Sandbox providers";

export const SANDBOX_PROVIDER_DOCS: Record<KeyPath<z.infer<typeof sandboxProviderCreateSchema>>, SettingDoc> = {
  name: { label: "Name", section: PROVIDERS, meaning: "The name of the provider in the UI." },
  type: { label: "Provider", section: PROVIDERS, meaning: "The kind of the provider: a Kiln host, an E2B account or a Sprites account. `local` is for tests only." },
  url: { label: "Kiln URL, or API URL (optional)", section: PROVIDERS, meaning: "The address of the Kiln host. For E2B and Sprites, set it only for your own server." },
  apiKey: { label: "API key", section: PROVIDERS, meaning: "The key of the provider. You can write it and never read it back." },
  maxLive: {
    label: "Live sandbox limit (optional)",
    section: PROVIDERS,
    meaning: "The most live sandboxes. A run holds 3. Without room, the run goes to the next provider or waits. Empty means no limit.",
  },
  vcpus: { label: "vCPUs per sandbox (optional)", section: PROVIDERS, meaning: "The vCPUs of one sandbox. A change builds a new template." },
  memoryMb: { label: "Memory per sandbox in MB (optional)", section: PROVIDERS, meaning: "The memory of one sandbox. A change builds a new template." },
  memoryBudgetMb: {
    label: "Memory budget in MB (optional)",
    section: PROVIDERS,
    meaning: "The memory that all live sandboxes can use together. A run holds 3 times its sandbox size. Empty means no budget.",
  },
  maxVcpus: { label: "Largest sandbox: vCPUs (optional)", section: PROVIDERS, meaning: "The most vCPUs that a repository can ask for. A repository that asks for more runs on a different provider." },
  maxMemoryMb: { label: "Largest sandbox: memory in MB (optional)", section: PROVIDERS, meaning: "The most memory that a repository can ask for." },
  priority: { label: "Priority", section: PROVIDERS, meaning: "`1` is the best. Runs go to the best provider that has room. Providers with the same priority share the runs." },
  enabled: { label: "Runs can use this provider", section: PROVIDERS, meaning: "Turn it off to give the provider no new run." },
};

export const SELF_RETRO_DOCS: Record<KeyPath<SelfRetroSettingsInput>, SettingDoc> = {
  ...scheduleOf("Self retro"),
  runner: { label: "Runner", section: "Self retro", meaning: "The runner of the self retro agent. `null` means Claude Code." },
  model: { label: "Model", section: "Self retro", meaning: "The model of the self retro agent. `null` means the default of the runner." },
  effort: { label: "Effort", section: "Self retro", meaning: "The reasoning effort. `null` means the default of the runner." },
  costCapUsd: { label: "Cost cap (USD)", section: "Self retro", meaning: "The most that one self retro can cost." },
  credentialName: { label: "Credential name", section: "Self retro", meaning: "The environment name under which the runner reads the credential. Without it, the name is `ANTHROPIC_API_KEY`." },
  credential: { label: "Runner credential", section: "Self retro", meaning: "The model credential of the install. You can write it and never read it back." },
  modelHost: { label: "Model host", section: "Self retro", meaning: "The only host that an opencode session can reach. opencode needs it. Claude Code ignores it." },
  upstreamReports: {
    label: "Allow reports to the Factoree upstream",
    section: "Self retro",
    meaning: "Lets an install admin open a GitHub issue form with a finding, with the data of the install removed. Factoree sends nothing by itself.",
  },
};
