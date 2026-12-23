import type { DatadogSettings } from "~/domain/error-watch/source-settings.js";
import { ErrorToolError, type ErrorTool, type TimeRange, type ToolError, type ToolErrorDetails, type ToolErrorKey, type ToolServices } from "~/domain/error-watch/error-tool.js";
import { DAY_MS } from "~/domain/error-watch/error-watch.js";
import { framesOfText } from "./stack-frames.js";
import { datadogNextRequestAt, ToolHttp } from "./tool-http.js";

export const DATADOG_PERMISSIONS = "the permission error_tracking_read on the application key";
const CATALOG_PERMISSION = "apm_service_catalog_read";

/** Datadog gives at most this many issues of each state for one search, and no next page. */
const SEARCH_LIMIT = 100;
const MAX_CATALOG_PAGES = 20;
const SHA = /^[0-9a-f]{7,40}$/;

interface IssueAttributes {
  error_type?: string;
  error_message?: string;
  service?: string;
  file_path?: string;
  function_name?: string;
  first_seen?: number;
  last_seen?: number;
  last_seen_version?: string;
  state?: string;
}

interface SearchAnswer {
  data?: Array<{ id: string; attributes?: { total_count?: number; impacted_users?: number } }>;
  included?: Array<{ id: string; type: string; attributes?: IssueAttributes }>;
}

interface SampleAttributes {
  biases?: string[];
  timestamp?: string;
  service?: string;
  version?: string;
  trace_id?: string;
  git_commit_sha?: string;
  git_repository_url?: string;
  error_stack?: { frames?: Array<{ text?: string; git_file_location?: { filepath?: string; first_line?: number } | null }> };
  event?: unknown;
}

/** One value of the search syntax of Datadog, in quotes. */
const quoted = (value: string): string => `"${value.replace(/["\\]/g, "\\$&")}"`;

/** The first text below a key, at any depth. The shape of a raw event differs by its source. */
const findText = (value: unknown, keys: readonly string[], depth = 0): string | null => {
  if (value === null || typeof value !== "object" || depth > 6) return null;
  for (const key of keys) {
    const found = (value as Record<string, unknown>)[key];
    if (typeof found === "string" && found !== "") return found;
  }
  for (const child of Object.values(value)) {
    const found = findText(child, keys, depth + 1);
    if (found !== null) return found;
  }
  return null;
};

export class DatadogTool implements ErrorTool {
  private readonly http: ToolHttp;

  constructor(
    private readonly settings: DatadogSettings,
    keys: { apiKey: string; applicationKey: string },
    private readonly environments: readonly string[],
    call: typeof fetch = fetch,
  ) {
    this.http = new ToolHttp({
      tool: "Datadog",
      baseUrl: `https://api.${settings.site}`,
      headers: { "DD-API-KEY": keys.apiKey, "DD-APPLICATION-KEY": keys.applicationKey },
      nextRequestAt: datadogNextRequestAt,
      permissions: DATADOG_PERMISSIONS,
      call,
    });
  }

  private environmentQuery(): string {
    return `(${this.environments.map((environment) => `env:${quoted(environment)}`).join(" OR ")})`;
  }

  private async search(range: TimeRange, options: { query?: string; orderBy: "TOTAL_COUNT" | "FIRST_SEEN"; states?: string[] }): Promise<SearchAnswer> {
    return this.http.ok(
      await this.http.post<SearchAnswer>(
        "api/v2/error-tracking/issues/search",
        {
          data: {
            type: "search_request",
            attributes: {
              query: [this.environmentQuery(), options.query].filter((part) => part !== undefined).join(" "),
              from: range.from.getTime(),
              to: range.to.getTime(),
              persona: "ALL",
              order_by: options.orderBy,
              ...(options.states === undefined ? {} : { states: options.states }),
            },
          },
        },
        [["include", "issue,issue.impacted_users"]],
      ),
      "the issues",
    );
  }

  async errorsIn(range: TimeRange): Promise<ToolError[]> {
    // An issue that a person resolved, ignored or excluded in Datadog stays out until Datadog opens it again.
    const states = ["OPEN", "ACKNOWLEDGED"];
    const answers = [await this.search(range, { orderBy: "TOTAL_COUNT", states })];
    // With more issues than one answer holds, the newest ones come in a second answer.
    if ((answers[0]?.data?.length ?? 0) >= SEARCH_LIMIT) answers.push(await this.search(range, { orderBy: "FIRST_SEEN", states }));
    const errors = new Map<string, ToolError>();
    for (const answer of answers) {
      const issues = new Map((answer.included ?? []).filter((entry) => entry.type === "issue").map((entry) => [entry.id, entry.attributes ?? {}]));
      for (const result of answer.data ?? []) {
        const issue = issues.get(result.id);
        const events = result.attributes?.total_count ?? 0;
        if (issue === undefined || events <= 0) continue;
        errors.set(result.id, {
          id: result.id,
          errorClass: issue.error_type || "Error",
          message: issue.error_message || null,
          service: issue.service || null,
          url: `${this.appUrl()}/error-tracking/issue/${encodeURIComponent(result.id)}`,
          users: result.attributes?.impacted_users ?? 0,
          events,
          firstSeenAt: new Date(issue.first_seen ?? range.from.getTime()),
          lastSeenAt: new Date(Math.min(issue.last_seen ?? range.to.getTime(), range.to.getTime())),
        });
      }
    }
    return [...errors.values()];
  }

  /** The web app of the first US and the EU site has the host `app.`. The other sites have none. */
  private appUrl(): string {
    const { site } = this.settings;
    return site === "datadoghq.com" || site === "datadoghq.eu" || site === "ddog-gov.com" ? `https://app.${site}` : `https://${site}`;
  }

  async countOf(error: ToolErrorKey, range: TimeRange): Promise<number> {
    const answer = await this.search(range, { orderBy: "TOTAL_COUNT", ...(error.service === null ? {} : { query: `service:${quoted(error.service)}` }) });
    const found = answer.data?.find((result) => result.id === error.id);
    if (found !== undefined) return found.attributes?.total_count ?? 0;
    // An issue with no event in the range is not in the answer. In a full answer it can also be cut off.
    if ((answer.data?.length ?? 0) >= SEARCH_LIMIT) throw new ErrorToolError("Datadog gives the 100 most frequent issues of a search only, and this error is not one of them.");
    return 0;
  }

  async details(error: ToolErrorKey): Promise<ToolErrorDetails> {
    const answer = this.http.ok(
      await this.http.get<{ data?: { attributes?: IssueAttributes }; included?: Array<{ type: string; attributes?: SampleAttributes }> }>(
        `api/v2/error-tracking/issues/${encodeURIComponent(error.id)}`,
        [["include", "samples"], ["filter[samples.biases]", "git_metadata,trace,latest"]],
      ),
      "an issue",
    );
    const issue = answer.data?.attributes ?? {};
    const samples = (answer.included ?? []).filter((entry) => entry.type === "error_tracking_issue_sample").map((entry) => entry.attributes ?? {});
    const withBias = (bias: string): SampleAttributes | undefined => samples.find((sample) => sample.biases?.includes(bias));
    const sample = withBias("git_metadata") ?? withBias("latest") ?? samples[0];
    const parsed = sample?.error_stack?.frames ?? [];
    const raw = samples.map((candidate) => findText(candidate.event, ["stack", "handling_stack", "error.stack"])).find((stack) => stack !== null) ?? null;
    const stackTrace = raw ?? (parsed.length === 0 ? null : parsed.map((frame) => frame.text ?? "").join("\n"));
    const release = sample?.version || issue.last_seen_version || null;
    const located = parsed.flatMap((frame) => {
      const at = frame.git_file_location;
      return at?.filepath === undefined || at.filepath === "" ? [] : [{ file: at.filepath, line: at.first_line ?? null, function: null, inApp: true }];
    });
    const linked = sample?.git_commit_sha ? { commit: sample.git_commit_sha, repository: sample.git_repository_url || null } : await this.repositoryInfo(error.service, release);
    const occurred = Date.parse(sample?.timestamp ?? "");
    return {
      occurredAt: Number.isNaN(occurred) ? null : new Date(occurred),
      release,
      commit: linked.commit !== null && SHA.test(linked.commit) ? linked.commit : null,
      repository: linked.repository,
      stackTrace: stackTrace ?? (issue.file_path ? `${issue.error_type ?? "Error"}: ${issue.error_message ?? ""}\n  at ${issue.function_name ?? "?"} (${issue.file_path})` : null),
      frames: located.length > 0 ? located : stackTrace !== null ? framesOfText(stackTrace) : issue.file_path ? [{ file: issue.file_path, line: null, function: issue.function_name || null, inApp: true }] : [],
      facts: [
        ...(issue.service ? [`service: ${issue.service}`] : []),
        ...(release === null ? [] : [`version: ${release}`]),
        ...(sample?.trace_id ? [`trace id: ${sample.trace_id}`] : []),
        ...["resource_name", "resource", "operation_name", "http.route", "http.method", "http.status_code"].flatMap((key) => {
          const value = findText(sample?.event, [key]);
          return value === null ? [] : [`${key}: ${value.slice(0, 500)}`];
        }),
      ].join("\n"),
      trace: null,
      logs: null,
    };
  }

  /** The commit and the repository of one version of a service, when the source code integration knows it. */
  private async repositoryInfo(service: string | null, version: string | null): Promise<{ commit: string | null; repository: string | null }> {
    if (service === null || version === null) return { commit: null, repository: null };
    try {
      const { status, body } = await this.http.post<{ data?: { attributes?: { status?: string; commit_sha?: string; repository_url?: string } } }>("api/v2/sourcemaps/service_repository_info", {
        data: { type: "service_repository_info", attributes: { service, version } },
      });
      const found = status === 200 ? body.data?.attributes : undefined;
      if (found?.status === "success") return { commit: found.commit_sha ?? null, repository: found.repository_url ?? null };
    } catch (error) {
      if (!(error instanceof ErrorToolError)) throw error;
    }
    return { commit: null, repository: null };
  }

  async services(): Promise<ToolServices> {
    const now = Date.now();
    const answer = await this.search({ from: new Date(now - 14 * DAY_MS), to: new Date(now) }, { orderBy: "TOTAL_COUNT" });
    const names = new Set((answer.included ?? []).flatMap((entry) => (entry.type === "issue" && entry.attributes?.service ? [entry.attributes.service] : [])));
    const repositories = new Map<string, Set<string>>();
    const notes: string[] = [];
    try {
      for (let page = 0; page < MAX_CATALOG_PAGES; page += 1) {
        const catalog = this.http.ok(
          await this.http.get<{
            data?: unknown[];
            included?: Array<{ type: string; attributes?: { schema?: { kind?: string; metadata?: { name?: string; links?: Array<{ type?: string; url?: string }> }; datadog?: { codeLocations?: Array<{ repositoryURL?: string }> } } } }>;
          }>("api/v2/catalog/entity", [["filter[kind]", "service"], ["include", "schema"], ["page[offset]", String(page * 100)], ["page[limit]", "100"]]),
          "the service catalog",
        );
        for (const { type, attributes } of catalog.included ?? []) {
          const name = attributes?.schema?.metadata?.name;
          if (type !== "schema" || name === undefined) continue;
          const found = repositories.get(name) ?? new Set<string>();
          repositories.set(name, found);
          for (const location of attributes?.schema?.datadog?.codeLocations ?? []) if (location.repositoryURL) found.add(location.repositoryURL);
          for (const link of attributes?.schema?.metadata?.links ?? []) if (link.type === "repo" && link.url) found.add(link.url);
        }
        if ((catalog.data?.length ?? 0) < 100) break;
      }
    } catch (error) {
      if (!(error instanceof ErrorToolError)) throw error;
      notes.push(`Factoree read no repository link from the software catalog. The application key needs ${CATALOG_PERMISSION} for it.`);
    }
    return { services: [...names].sort().map((name) => ({ name, repositories: [...(repositories.get(name) ?? [])] })), notes };
  }
}
