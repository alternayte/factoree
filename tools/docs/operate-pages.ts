import { Histogram } from "prom-client";
import { parseDocument, isMap, isPair, isScalar, type YAMLMap } from "yaml";
import { z } from "zod";
import { GITHUB_APP_EVENTS, GITHUB_APP_PERMISSIONS, GITHUB_EVENT_REASONS, GITHUB_PERMISSION_REASONS } from "~/adapters/github/app-manifest.js";
import { LINEAR_APP_SCOPES, LINEAR_SCOPE_REASONS } from "~/adapters/linear/linear-app-flows.js";
import { ENV_DOCS } from "~/config/env-docs.js";
import { ENV_FIELDS } from "~/config/env.js";
import { ECOSYSTEM_HOST_GROUPS } from "~/domain/setup/ecosystem-hosts.js";
import { metrics, registry } from "~/telemetry/metrics.js";
import { fieldsOf, showDefault } from "./fields.js";
import { blocks, code, fence, list, plain, previewNote, readRepositoryFile, table, type Page } from "./markdown.js";

// ---- environment

type EnvName = keyof typeof ENV_DOCS;

export const environmentPage = (): Page => {
  const types = new Map(fieldsOf(z.object(ENV_FIELDS)).map((field) => [field.path, field]));
  const rowOf = (name: EnvName, showsDefault: boolean): string[] => {
    const doc = ENV_DOCS[name];
    const type = types.get(name);
    const empty = ENV_FIELDS[name].safeParse(undefined);
    const values = type?.type.includes("`") === true && doc.testOnly === undefined ? ` Values: ${type.type}.` : "";
    const locks = doc.locks === undefined ? "" : ` It locks ${doc.locks} in the UI.`;
    return [
      code(name),
      ...(showsDefault ? [showDefault(empty.data)] : []),
      doc.readBy.map(code).join(", "),
      `${doc.purpose}${values}${locks}${previewNote(doc.preview)}`,
    ];
  };
  const names = Object.keys(ENV_FIELDS) as EnvName[];
  const isRequired = (name: EnvName): boolean => !ENV_FIELDS[name].safeParse(undefined).success;
  const isTest = (name: EnvName): boolean => ENV_DOCS[name].testOnly === true;
  const head = ["Variable", "Default", "Read by", "Meaning"];
  return {
    slug: "environment",
    title: "Environment variables",
    description: "Every environment variable of the Factoree image, with its default, the commands that read it and the setting that it locks.",
    body: blocks(
      "The environment holds the infrastructure of an install. All other settings live in the database, and you change them in the UI. The API, the worker and the upgrade check read the same variables, so give each of them the same values. A variable with a value that is not valid stops the command at its start.",
      "## Required",
      table(["Variable", "Read by", "Meaning"], names.filter((name) => isRequired(name) && !isTest(name)).map((name) => rowOf(name, false))),
      "`migrate` needs `FACTOREE_DATABASE_URL` only. `rotate-key` needs `FACTOREE_DATABASE_URL`, `FACTOREE_MASTER_KEY` and `FACTOREE_MASTER_KEY_PREVIOUS`.",
      "## Optional",
      table(head, names.filter((name) => !isRequired(name) && !isTest(name)).map((name) => rowOf(name, true))),
      "## For tests only",
      "Do not set these variables on an install.",
      table(head, names.filter(isTest).map((name) => rowOf(name, true))),
    ),
  };
};

// ---- commands

interface CommandDoc {
  purpose: string;
  needs: string;
  exits: ReadonlyArray<readonly [number | string, string]>;
}

const STACK = "Each required variable of the [environment](/reference/environment/).";
const START_ERROR = [1, "A variable is missing or not valid, or an error stopped the process."] as const;
const USAGE = 64;

/** The commands of the image, by the case labels of its entrypoint. */
const COMMANDS: Record<string, CommandDoc> = {
  api: {
    purpose: "Serves the web UI, the HTTP API and the webhooks. It is the default command of the image. Until setup is complete, its log shows the setup token at each start.",
    needs: STACK,
    exits: [START_ERROR],
  },
  worker: {
    purpose: "Runs the workflows and creates the sandboxes. It serves `/healthz`, `/readyz` and `/metrics` on its own port.",
    needs: STACK,
    exits: [
      START_ERROR,
      [78, "Open runs cannot continue on this release. The log names them. Start the old release again, and let the runs end in drain mode."],
    ],
  },
  migrate: {
    purpose: "Applies the database migrations. Run it before you start a new release.",
    needs: "`FACTOREE_DATABASE_URL` only.",
    exits: [
      [0, "The database is up to date."],
      [78, "`FACTOREE_DATABASE_URL` is not set."],
      ["Other", "A migration failed, or the database does not answer. The output names the cause."],
    ],
  },
  "upgrade-check": {
    purpose: "Checks if this release can continue the open runs. Run it with the new image before you replace the old release.",
    needs: STACK,
    exits: [
      [0, "Each open run can continue on this release."],
      [78, "At least one open run cannot continue. The output lists each one."],
      [1, "The check itself failed, for example because Temporal does not answer."],
    ],
  },
  "rotate-key": {
    purpose: "Encrypts each stored credential again, from the old master key to the new one, in one transaction.",
    needs: "`FACTOREE_DATABASE_URL`, `FACTOREE_MASTER_KEY` with the new key, and `FACTOREE_MASTER_KEY_PREVIOUS` with the old key.",
    exits: [
      [0, "Each credential uses the new key. The output counts them for each table."],
      [78, "A key is missing or not valid, or both keys are equal."],
      [1, "One credential does not open with either key, or the database does not answer. Nothing changed."],
    ],
  },
  "--version": { purpose: "Prints the version, the commit and the build date. `version` does the same.", needs: "Nothing.", exits: [[0, "Always."]] },
  "--help": { purpose: "Prints the list of the commands. `help` and `-h` do the same.", needs: "Nothing.", exits: [[0, "Always."]] },
};

export const commandsPage = (): Page => {
  const entrypoint = readRepositoryFile("deploy/docker/entrypoint.sh");
  const labels = [...entrypoint.matchAll(/^ {2}([\w|-]+)\)$/gm)].map((match) => match[1]!.split("|"));
  const missing = labels.filter((names) => !names.some((name) => name in COMMANDS));
  const extra = Object.keys(COMMANDS).filter((name) => !labels.some((names) => names.includes(name)));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(`deploy/docker/entrypoint.sh and COMMANDS differ. Without text: ${missing.join(", ")}. Without a command: ${extra.join(", ")}`);
  }
  if (!entrypoint.includes(`exit ${String(USAGE)}`)) throw new Error(`deploy/docker/entrypoint.sh no longer exits ${String(USAGE)}`);
  return {
    slug: "commands",
    title: "Commands",
    description: "The commands of the Factoree image, with the environment that each one needs and its exit codes.",
    body: blocks(
      "The image `ghcr.io/alternayte/factoree` takes one command as its argument.",
      fence("sh", "docker run --rm ghcr.io/alternayte/factoree --version"),
      `Without a command that it knows, the image prints the usage and exits with ${code(String(USAGE))}.`,
      ...Object.entries(COMMANDS).flatMap(([name, doc]) => [
        `## \`${name}\``,
        doc.purpose,
        `**Needs:** ${doc.needs}`,
        table(["Exit code", "Meaning"], doc.exits.map(([exit, text]) => [typeof exit === "number" ? code(String(exit)) : exit, text])),
      ]),
    ),
  };
};

// ---- helm

/** The Helm values of a feature that has no live test yet. */
const HELM_PREVIEW: Record<string, string> = { sandboxURL: "sandbox-url" };

const EXAMPLE = "Example:";
const commentText = (comment: string | null | undefined): string => {
  // A blank line separates a comment about the file from the comment of the value below it.
  const last = (comment ?? "").split(/\n\s*\n/).at(-1) ?? "";
  const lines = last.split("\n").map((line) => line.trim());
  const text = lines.filter((line) => !line.startsWith(EXAMPLE)).join(" ").trim();
  const example = lines.find((line) => line.startsWith(EXAMPLE))?.slice(EXAMPLE.length).trim();
  return example === undefined ? text : `${text} Example: ${code(example)}.`;
};

export const helmPage = (): Page => {
  const document = parseDocument(readRepositoryFile("deploy/helm/factoree/values.yaml"));
  if (!isMap(document.contents)) throw new Error("values.yaml holds no map");
  const rows: string[][] = [];
  const walk = (map: YAMLMap, prefix: string): void => {
    for (const [index, pair] of map.items.entries()) {
      if (!isPair(pair) || !isScalar(pair.key)) continue;
      const path = `${prefix}${String(pair.key.value)}`;
      const comment = commentText(index === 0 ? (pair.key.commentBefore ?? map.commentBefore ?? document.commentBefore) : pair.key.commentBefore);
      if (isMap(pair.value) && pair.value.items.length > 0) {
        if (comment !== "" && index > 0) rows.push([code(path), "", comment]);
        walk(pair.value, `${path}.`);
        continue;
      }
      if (comment === "") throw new Error(`the Helm value ${path} has no comment in values.yaml`);
      const value = isScalar(pair.value) ? pair.value.value : isMap(pair.value) ? {} : [];
      rows.push([code(path), value === "" ? "Empty" : code(typeof value === "string" ? value : JSON.stringify(value)), `${comment}${previewNote(HELM_PREVIEW[path])}`]);
    }
  };
  walk(document.contents, "");
  const chart = parseDocument(readRepositoryFile("deploy/helm/factoree/Chart.yaml")).toJS() as { name: string };
  return {
    slug: "helm-values",
    title: "Helm values",
    description: "Every value of the Factoree Helm chart, with its default and its meaning.",
    body: blocks(
      `The chart ${code(chart.name)} installs the API, the worker, the read-only Temporal UI and a migration job. PostgreSQL and Temporal run outside the chart.`,
      table(["Value", "Default", "Meaning"], rows),
    ),
  };
};

// ---- GitHub App and Linear app

export const permissionsPage = (): Page => ({
  slug: "github-permissions",
  title: "GitHub and Linear access",
  description: "Each permission and event of the GitHub App and each scope of the Linear app, with the reason why Factoree needs it.",
  body: blocks(
    "Setup creates the GitHub App with these permissions and events. When a release adds one, an owner of the GitHub organization accepts it on the page of the installation. **Install settings** names what an installation did not accept.",
    "## GitHub App permissions",
    table(
      ["Permission", "Access", "Reason"],
      (Object.keys(GITHUB_APP_PERMISSIONS) as Array<keyof typeof GITHUB_APP_PERMISSIONS>).map((name) => [code(name), code(GITHUB_APP_PERMISSIONS[name]), GITHUB_PERMISSION_REASONS[name]]),
    ),
    "## GitHub App events",
    "GitHub sends the events to `https://factoree.example.com/webhooks/github`.",
    table(["Event", "What Factoree does with it"], GITHUB_APP_EVENTS.map((event) => [code(event), GITHUB_EVENT_REASONS[event]])),
    "## Linear scopes",
    "Factoree acts in Linear as an app, not as a person.",
    table(["Scope", "Reason"], LINEAR_APP_SCOPES.map((scope) => [code(scope), LINEAR_SCOPE_REASONS[scope]])),
    "## Linear webhook",
    "You turn on the webhook in the Linear application. Set its URL to `https://factoree.example.com/webhooks/linear` and select the agent session events. Factoree uses no other Linear event.",
  ),
});

// ---- hosts

export const hostsPage = (): Page => ({
  slug: "hosts",
  title: "Ecosystem hosts",
  description: "The package, toolchain and image hosts that a setup sandbox can reach, by ecosystem, and who can reach them.",
  body: blocks(
    "The ecosystem host list is the same for each install. No setting changes it.",
    "## Who can reach the hosts",
    table(
      ["Who", "Access"],
      [
        ["The sandbox of a setup run", "Each host of the list, and the allowed domains of the product."],
        ["The bootstrap of a run", "Only the hosts that `bootstrap.allowedDomains` in `.factoree/config.yaml` names, and the allowed domains of the product."],
        ["An agent in a run", "None of them, unless **Allowed domains** of the product names the host."],
      ],
    ),
    "To give a host that is not on the list, add it to **Allowed domains** on the product page for each repository of the product, or to `sandbox.allowedDomains` in `.factoree/config.yaml` for one repository.",
    "## Hosts",
    ...ECOSYSTEM_HOST_GROUPS.flatMap((group) => [`### ${group.name}`, plain(group.covers), list(group.hosts.map(code))]),
  ),
});

// ---- metrics

type MetricKey = Exclude<keyof typeof metrics, "registry">;
const ACTIVITY = "Worker";

/** The process whose scrape holds the samples. A new metric without an entry fails the type check. */
const RECORDED_BY: Record<MetricKey, string> = {
  runsStarted: ACTIVITY,
  runsReady: ACTIVITY,
  runsReported: ACTIVITY,
  runsAnswered: ACTIVITY,
  runsDraftPublished: ACTIVITY,
  runsFailed: ACTIVITY,
  // The API stops a run that waits before its workflow starts.
  runsCancelled: "Worker and API",
  runDuration: ACTIVITY,
  activeRuns: ACTIVITY,
  implementationDuration: ACTIVITY,
  sandboxesCreated: ACTIVITY,
  sandboxesDestroyed: ACTIVITY,
  humanInterventions: "API",
  verificationDuration: ACTIVITY,
  refinementDuration: ACTIVITY,
  contextResolutionDuration: ACTIVITY,
  validationContractDuration: ACTIVITY,
  contextConflicts: ACTIVITY,
  validationDuration: ACTIVITY,
  reviewDuration: ACTIVITY,
  publishDuration: ACTIVITY,
  webhookRedeliveries: ACTIVITY,
  repairs: ACTIVITY,
};

/** What prom-client keeps on a metric and its types do not name. */
interface MetricInternals {
  name: string;
  help: string;
  type?: string;
  labelNames: string[];
  upperBounds?: number[];
}

/** prom-client registers these on Linux only. The image runs on Linux, so the page lists them on each machine that generates it. */
const LINUX_METRICS = ["process_heap_bytes", "process_max_fds", "process_open_fds", "process_virtual_memory_bytes"];

export const metricsPage = async (): Promise<Page> => {
  const types = new Map((await registry.getMetricsAsJSON()).map((metric) => [metric.name, String(metric.type)]));
  const own = (Object.keys(RECORDED_BY) as MetricKey[]).map((key) => {
    const metric = metrics[key] as unknown as MetricInternals;
    return { metric, type: types.get(metric.name) ?? "", recordedBy: RECORDED_BY[key], buckets: metrics[key] instanceof Histogram ? (metric.upperBounds ?? []) : [] };
  });
  const names = new Set(own.map(({ metric }) => metric.name));
  const linux = LINUX_METRICS.map((name): [string, string] => [name, "gauge"]);
  const process = [...new Map([...types, ...linux])].filter(([name]) => !names.has(name)).sort(([a], [b]) => (a < b ? -1 : 1));
  const strays = process.filter(([name]) => name.startsWith("factoree_"));
  if (strays.length > 0) throw new Error(`metrics outside src/telemetry/metrics.ts have no row: ${strays.map(([name]) => name).join(", ")}`);
  const labels = (metric: MetricInternals): string => metric.labelNames.map(code).join(", ");
  return {
    slug: "metrics",
    title: "Metrics",
    description: "Every Prometheus metric of the worker and the API, with its type, labels and buckets.",
    body: blocks(
      "Both processes serve metrics in the Prometheus text format.",
      table(
        ["Process", "Path", "Authentication"],
        [
          ["Worker", "`/metrics` on `FACTOREE_WORKER_PORT`", "None. Do not expose the port."],
          ["API", "`/metrics` on `FACTOREE_PORT`", "An API key as a bearer token, or a signed-in session."],
        ],
      ),
      "Scrape the worker for the runs. A counter starts again when its process starts, and a series with labels first appears with its first event. `factoree_active_runs` reads the database at each scrape.",
      "## Counters and gauges",
      table(
        ["Metric", "Type", "Labels", "Recorded by", "Meaning"],
        own.filter(({ buckets }) => buckets.length === 0).map(({ metric, type, recordedBy }) => [code(metric.name), type, labels(metric), recordedBy, `${plain(metric.help)}.`]),
      ),
      "`product_id` is empty on `factoree_human_interventions_total`.",
      "## Histograms",
      table(
        ["Metric", "Labels", "Buckets in seconds", "Recorded by", "Meaning"],
        own.filter(({ buckets }) => buckets.length > 0).map(({ metric, buckets, recordedBy }) => [code(metric.name), labels(metric), buckets.join(", "), recordedBy, `${plain(metric.help)}.`]),
      ),
      "## Node.js process metrics",
      "Both processes also serve the default metrics of the Node.js client for Prometheus.",
      table(["Metric", "Type"], process.map(([name, type]) => [code(name), type])),
    ),
  };
};
