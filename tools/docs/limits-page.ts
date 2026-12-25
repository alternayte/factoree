import { DEFAULT_SILENCE_LIMIT_MS, TOOL_CALL_COMMAND_MAX_MS } from "~/adapters/runners/cli-agent-runner.js";
import {
  BENCHMARK_LANES,
  DEFAULT_TRIALS_PER_PAIR,
  MAX_CONFIGURATIONS,
  MAX_PAST_RUNS,
  MAX_TRIALS_PER_PAIR,
  MIN_CONFIGURATIONS,
  PAST_RUN_DAYS,
} from "~/domain/benchmark/benchmark.js";
import { CONTEXT_REQUIRED_MAX_BYTES, CONTEXT_REQUIRED_MAX_ITEMS } from "~/domain/context/context-contract.js";
import { CONTEXT_DELIVERY_MAX_BYTES, CONTEXT_DELIVERY_MAX_FILES } from "~/domain/context/context-delivery.js";
import { MAX_AUTOMATIC_REFERENCE_REPOSITORIES } from "~/domain/context/context-resolver.js";
import { WORK_ITEM_MAX_IMAGES, WORK_ITEM_MAX_IMAGE_BYTES, WORK_ITEM_MAX_LINKS, WORK_ITEM_MAX_LINK_BYTES } from "~/domain/context/work-item-content.js";
import { ALERT_INTERVAL_MS, ERROR_CHECK_INTERVAL, ERROR_WINDOW_MS, INVESTIGATION_DURATION_MS } from "~/domain/error-watch/error-watch.js";
import { SPIKE_FACTOR, SPIKE_MIN_EVENTS } from "~/domain/error-watch/choose.js";
import { PREVIEW_TIMEOUT_MAX_SECONDS, PROBES_MAX, SERVICES_WAIT_TIMEOUT_MAX_SECONDS } from "~/domain/products/factoree-config.js";
import { MAX_GITHUB_REPOSITORIES, MAX_HOST_CREDENTIALS, MAX_REDIRECT_HOSTS } from "~/domain/products/host-credentials.js";
import {
  AUTOMATIC_FOLLOW_UP_LIMIT_DEFAULT,
  AUTOMATIC_FOLLOW_UP_LIMIT_MAX,
  AUTOMATIC_FOLLOW_UP_LIMIT_MIN,
  PRODUCT_GOAL_MAX_BYTES,
} from "~/domain/products/product-registry.js";
import { MAX_REGISTRY_MAPPINGS } from "~/domain/products/registry-mappings.js";
import { DEPLOY_WINDOW_DAYS } from "~/domain/pull-requests/deploys.js";
import { MAX_FINDINGS as MAX_FOLLOW_UP_FINDINGS, SETTLE_MAX_MS, SETTLE_QUIET_MS } from "~/domain/pull-requests/pr-follow-up.js";
import { REPLAYS, SWEEP_DURATION_MS, SWEEP_LANES } from "~/domain/qa-sweep/qa-sweep.js";
import { MAX_AREAS, MAX_FINDINGS as MAX_EXPLORER_FINDINGS } from "~/domain/qa-sweep/session-results.js";
import { DEFAULT_REFINER_CRITERIA_LIMIT, REFINER_CRITERIA_LIMIT_MAX, REFINER_CRITERIA_LIMIT_MIN } from "~/domain/refinement/refiner-proposal.js";
import { MAX_RETRO_RUNS } from "~/domain/retro/retro-export.js";
import { MAX_FINDINGS as MAX_RETRO_FINDINGS } from "~/domain/retro/retro-finding.js";
import { MAX_SIGNAL_HEADERS } from "~/domain/retro/signal-headers.js";
import { DEFAULT_QUERY_BYTES, MAX_QUERIES, MAX_QUERY_BYTES } from "~/domain/retro/signal-source.js";
import { MAX_READ_TRANSCRIPT_BYTES } from "~/domain/retro/transcript.js";
import { EARLY_REVIEW_MAX_MS } from "~/domain/review/sayso.js";
import { BUDGET_WARNING_SHARE } from "~/domain/runs/cost-limits.js";
import { RUN_HELD_SLOTS } from "~/domain/runs/provider-selection.js";
import { RECOVERY_DELAY_MS } from "~/domain/runs/recovery-run.js";
import { DEFAULT_REPAIR_MAX_ATTEMPTS, REPAIR_MAX_ATTEMPTS_MAX } from "~/domain/runs/repair-budget.js";
import { HUMAN_WAIT_LIMIT_MS, MAX_QUESTION_ROUNDS, PROVIDER_UNREACHABLE_ATTEMPTS } from "~/domain/runs/run-limits.js";
import { BOOTSTRAP_TIMEOUT_MS } from "~/domain/runs/sandbox-manager.js";
import { MAX_SKILLS } from "~/domain/runs/skill-discovery.js";
import { SYSTEM_PACKAGES_MAX, SYSTEM_PACKAGES_TIMEOUT_MS } from "~/domain/runs/system-packages.js";
import { DEFAULT_KILN_SANDBOX_SIZE, DEFAULT_SANDBOX_DISK_MB } from "~/domain/settings/install-settings.js";
import { PROVIDER_DOWN_MS } from "~/domain/settings/sandbox-providers.js";
import {
  FAULTS_NEEDED,
  SLOW_TEST_COMMAND_MS,
  SLOW_TEST_MIN_RUNS,
  TEST_REVIEW_DURATION_MS,
  TEST_REVIEW_INTERVAL_MS,
  TEST_REVIEW_MAX_SANDBOXES,
} from "~/domain/test-review/test-review.js";
import { BROWSER_SCENARIO_TIMEOUT_SECONDS, BROWSER_STEP_TIMEOUT_SECONDS } from "~/domain/validation/browser-limits.js";
import { HTTP_POLL_MAX_SECONDS } from "~/domain/validation/validation-plan.js";
import { MAX_REDELIVERIES, REDELIVERY_WINDOW_MS } from "~/domain/webhooks/webhook-health.js";
import { productUpdateSchema } from "~/http/admin/products.routes.js";
import { PRODUCT_SETTING_DOCS, type ProductSetting } from "~/http/admin/settings-docs.js";
import { columnDefaults, fieldsOf } from "./fields.js";
import { blocks, code, previewNote, table, type Page } from "./markdown.js";

const FIXED = "Fixed";
const KIB = 1024;

const time = (ms: number): string => {
  const units: ReadonlyArray<readonly [number, string]> = [[86_400_000, "day"], [3_600_000, "hour"], [60_000, "minute"], [1_000, "second"]];
  const [size, unit] = units.find(([candidate]) => ms >= candidate && ms % candidate === 0 && !(candidate === 86_400_000 && ms === candidate)) ?? [1_000, "second"];
  const count = ms / size;
  return `${String(count)} ${unit}${count === 1 ? "" : "s"}`;
};
const bytes = (count: number): string => (count >= KIB * KIB ? `${String(count / KIB / KIB)} MiB` : `${String(count / KIB)} KiB`);
const each = (count: number, size: number): string => `${String(count)}, each at most ${bytes(size)}`;

type Row = readonly [name: string, value: string, change: string];
const limits = (rows: readonly Row[]): string => table(["Limit", "Value", "Where you change it"], rows);

export const limitsPage = (): Page => {
  const fields = new Map(fieldsOf(productUpdateSchema).map((field) => [field.path, field]));
  const columns = columnDefaults("Product");
  /** A limit that is a product setting: its default comes from the database and its range from the API. */
  const setting = (path: ProductSetting, name: string, unit: string): Row => {
    const field = fields.get(path);
    const label = PRODUCT_SETTING_DOCS[path].label;
    if (field === undefined || label === null) throw new Error(`no product setting ${path}`);
    const fallback = columns.get(path);
    if (fallback !== null && typeof fallback !== "number") throw new Error(`the product setting ${path} is no number`);
    const value = fallback === null ? "None" : `${String(fallback)}${unit}`;
    return [name, `${value}. Range: ${field.limits}`, `**${label}** on the product page`];
  };
  const config = (key: string): string => `${code(key)} in \`.factoree/config.yaml\``;
  const range = (limit: { default: number; min: number; max: number }): string => `${String(limit.default)} seconds. Range: ${String(limit.min)} to ${String(limit.max)}`;
  const size = DEFAULT_KILN_SANDBOX_SIZE;
  return {
    slug: "limits",
    title: "Limits and defaults",
    description: "The limits that Factoree applies to runs, sandboxes, checks and background work, and where you change each one.",
    body: blocks(
      `The word "${FIXED}" means that no setting changes the limit. The [product settings](/reference/product-settings/) and the [install settings](/reference/install-settings/) list every setting.`,
      "## Runs",
      limits([
        setting("maxRunMinutes", "Working time of a run", " minutes"),
        setting("maxConcurrentRuns", "Parallel runs of a product", ""),
        ["Repairs of a run", `${String(DEFAULT_REPAIR_MAX_ATTEMPTS)}. Range: 0 to ${String(REPAIR_MAX_ATTEMPTS_MAX)}`, `**Repair budget (attempts)** on the product page, or ${config("repair.maxAttempts")}`],
        ["Criteria of a run", `${String(DEFAULT_REFINER_CRITERIA_LIMIT)}. Range: ${String(REFINER_CRITERIA_LIMIT_MIN)} to ${String(REFINER_CRITERIA_LIMIT_MAX)}`, "**Refiner criteria limit** on the product page"],
        ["Question rounds of a run", String(MAX_QUESTION_ROUNDS), FIXED],
        ["Wait for one answer", time(HUMAN_WAIT_LIMIT_MS), FIXED],
        ["Wait before a recovery run after an unreachable model provider", `${time(RECOVERY_DELAY_MS)}${previewNote("unattended-runs")}`, FIXED],
        setting("maxRunCostUsd", "Cost of a run in USD", ""),
        setting("monthlyBudgetUsd", "Cost of a product in one month in USD", ""),
        ["Share of the monthly budget at which the UI warns", `${String(BUDGET_WARNING_SHARE * 100)}%`, FIXED],
      ]),
      "## Agent sessions",
      limits([
        ["Silence before Factoree stops a session", `${time(DEFAULT_SILENCE_LIMIT_MS)}. Range: ${fields.get("silenceMinutes")!.limits} minutes`, "**Silence limit (minutes)** on the product page"],
        ["Longest command of an agent", time(TOOL_CALL_COMMAND_MAX_MS), FIXED],
        ["Sessions of one step when the model provider does not answer", String(PROVIDER_UNREACHABLE_ATTEMPTS), FIXED],
        ["Skills in the prompt of the implementer", String(MAX_SKILLS), FIXED],
      ]),
      "## Context",
      limits([
        ["Images of an issue", each(WORK_ITEM_MAX_IMAGES, WORK_ITEM_MAX_IMAGE_BYTES), FIXED],
        ["Links of an issue", each(WORK_ITEM_MAX_LINKS, WORK_ITEM_MAX_LINK_BYTES), FIXED],
        ["Context items in the first prompt", `${String(CONTEXT_REQUIRED_MAX_ITEMS)}, together at most ${bytes(CONTEXT_REQUIRED_MAX_BYTES)}. An agent can open the others.`, FIXED],
        ["External context files in the work sandbox", `${String(CONTEXT_DELIVERY_MAX_FILES)}, together at most ${bytes(CONTEXT_DELIVERY_MAX_BYTES)}`, FIXED],
        ["Reference repositories that Factoree selects by itself", String(MAX_AUTOMATIC_REFERENCE_REPOSITORIES), FIXED],
      ]),
      "## Sandboxes",
      limits([
        ["Size of a sandbox on Kiln and E2B", `${String(size.vcpus)} vCPUs, ${String(size.memoryMb)} MB of memory`, `**Install settings > Sandbox providers**. For one repository, \`sandbox.vcpus\` and ${config("sandbox.memoryMb")}`],
        ["Disk of a sandbox", `${String(DEFAULT_SANDBOX_DISK_MB)} MB`, config("sandbox.diskMb")],
        ["Sandboxes that a run reserves", String(RUN_HELD_SLOTS), FIXED],
        setting("sandboxRetentionHours", "Age at which Factoree deletes the work sandbox of an ended run", " hours"),
        ["Time that Factoree skips a provider after a failed create", time(PROVIDER_DOWN_MS), FIXED],
        ["Time of the bootstrap", time(BOOTSTRAP_TIMEOUT_MS), FIXED],
        ["System packages of a repository", `${String(SYSTEM_PACKAGES_MAX)}, installed in at most ${time(SYSTEM_PACKAGES_TIMEOUT_MS)}${previewNote("system-packages")}`, FIXED],
        ["Wait for healthy services", `At most ${String(SERVICES_WAIT_TIMEOUT_MAX_SECONDS)} seconds`, config("services.waitTimeoutSeconds")],
        ["Host credentials of a product", `${String(MAX_HOST_CREDENTIALS)}, each with at most ${String(MAX_REDIRECT_HOSTS)} redirect hosts and ${String(MAX_GITHUB_REPOSITORIES)} GitHub repositories`, FIXED],
        ["Registry mappings of a product", String(MAX_REGISTRY_MAPPINGS), FIXED],
      ]),
      "## Checks",
      limits([
        ["Wait for the preview", `At most ${String(PREVIEW_TIMEOUT_MAX_SECONDS)} seconds`, config("preview.timeoutSeconds")],
        ["One step of a browser check", range(BROWSER_STEP_TIMEOUT_SECONDS), config("validation.browser.stepTimeoutSeconds")],
        ["One browser check", range(BROWSER_SCENARIO_TIMEOUT_SECONDS), config("validation.browser.scenarioTimeoutSeconds")],
        ["Time that one check polls an HTTP address", `At most ${String(HTTP_POLL_MAX_SECONDS)} seconds`, FIXED],
        ["Probes of a repository", String(PROBES_MAX), FIXED],
      ]),
      "## Pull requests",
      limits([
        [
          "Automatic follow-up runs of one pull request",
          `${String(AUTOMATIC_FOLLOW_UP_LIMIT_DEFAULT)}. Range: ${String(AUTOMATIC_FOLLOW_UP_LIMIT_MIN)} to ${String(AUTOMATIC_FOLLOW_UP_LIMIT_MAX)}`,
          "**Automatic follow-ups per PR** on the product page",
        ],
        ["Findings that one follow-up run takes", String(MAX_FOLLOW_UP_FINDINGS), FIXED],
        ["Quiet time before Factoree reads the reviews", time(SETTLE_QUIET_MS), FIXED],
        ["Longest wait for a review app", time(SETTLE_MAX_MS), FIXED],
        ["Longest wait for an early Sayso review", `${time(EARLY_REVIEW_MAX_MS)}${previewNote("sayso-early-review")}`, FIXED],
        ["Time that Factoree follows the deploys after a merge", `${String(DEPLOY_WINDOW_DAYS)} days`, FIXED],
      ]),
      "## Retro",
      limits([
        ["Runs that one session reads", String(MAX_RETRO_RUNS), FIXED],
        ["Findings of one session", String(MAX_RETRO_FINDINGS), FIXED],
        ["Product goal", bytes(PRODUCT_GOAL_MAX_BYTES), FIXED],
        ["Queries of a signal source", String(MAX_QUERIES), FIXED],
        ["Result of one query", `${bytes(DEFAULT_QUERY_BYTES)}. At most ${bytes(MAX_QUERY_BYTES)}`, "The query of the signal source"],
        ["Headers of a signal source", `${String(MAX_SIGNAL_HEADERS)}${previewNote("signal-source-headers")}`, FIXED],
        ["Transcript text that the UI and the API show", `${bytes(MAX_READ_TRANSCRIPT_BYTES)}${previewNote("read-transcripts")}`, FIXED],
        setting("retroRetentionDays", "Retention of transcripts, signal results and web results", " days"),
      ]),
      `## Test review${previewNote("test-review") === "" ? "" : " (Preview)"}`,
      limits([
        ["Sandboxes of one review", String(TEST_REVIEW_MAX_SANDBOXES), FIXED],
        ["Duration of one review", time(TEST_REVIEW_DURATION_MS), FIXED],
        ["Test time at which a retro starts a review", `A median over ${time(SLOW_TEST_COMMAND_MS)}, from at least ${String(SLOW_TEST_MIN_RUNS)} runs`, FIXED],
        ["Time between two automatic reviews of one repository", time(TEST_REVIEW_INTERVAL_MS), FIXED],
        ["Caught faults before Factoree proposes a removal", String(FAULTS_NEEDED), FIXED],
      ]),
      `## Error watch${previewNote("error-watch") === "" ? "" : " (Preview)"}`,
      limits([
        ["Time between two checks", ERROR_CHECK_INTERVAL, FIXED],
        ["Time between two checks that an alert starts", time(ALERT_INTERVAL_MS), FIXED],
        ["Window in which Factoree counts the events", time(ERROR_WINDOW_MS), FIXED],
        ["Spike of a known error", `At least ${String(SPIKE_MIN_EVENTS)} events, and at least ${String(SPIKE_FACTOR)} times the usual count`, FIXED],
        ["Duration of one investigation", time(INVESTIGATION_DURATION_MS), FIXED],
      ]),
      `## QA sweep${previewNote("qa-sweep") === "" ? "" : " (Preview)"}`,
      limits([
        ["Duration of one sweep", time(SWEEP_DURATION_MS), FIXED],
        ["Explorers at the same time", String(SWEEP_LANES), FIXED],
        ["Areas of one repository", String(MAX_AREAS), FIXED],
        ["Findings of one explorer", String(MAX_EXPLORER_FINDINGS), FIXED],
        ["Times that Factoree repeats a finding", String(REPLAYS), FIXED],
      ]),
      `## Benchmark${previewNote("benchmark") === "" ? "" : " (Preview)"}`,
      limits([
        ["Configurations", `${String(MIN_CONFIGURATIONS)} to ${String(MAX_CONFIGURATIONS)}`, "The form of the benchmark"],
        ["Past runs", `At most ${String(MAX_PAST_RUNS)}, from the last ${String(PAST_RUN_DAYS)} days`, "The form of the benchmark"],
        ["Trials of one configuration on one run", `${String(DEFAULT_TRIALS_PER_PAIR)}. At most ${String(MAX_TRIALS_PER_PAIR)}`, "The form of the benchmark"],
        ["Trials at the same time", String(BENCHMARK_LANES), FIXED],
      ]),
      "## Webhooks",
      limits([
        ["Redeliveries of one failed GitHub delivery", String(MAX_REDELIVERIES), FIXED],
        ["Age of a delivery that GitHub sends again", time(REDELIVERY_WINDOW_MS), "GitHub fixes it"],
      ]),
    ),
  };
};
