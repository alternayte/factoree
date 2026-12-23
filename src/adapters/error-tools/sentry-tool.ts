import type { SentrySettings } from "~/domain/error-watch/source-settings.js";
import { ErrorToolError, type ErrorTool, type StackFrame, type TimeRange, type ToolError, type ToolErrorDetails, type ToolErrorKey, type ToolServices } from "~/domain/error-watch/error-tool.js";
import { sentryNextRequestAt, ToolHttp, type ToolResponse } from "./tool-http.js";

/** Read scopes only. An organization token holds org:ci alone, so it cannot read an issue. */
export const SENTRY_PERMISSIONS = "the read scopes org:read, event:read and project:read, from an internal integration";

const PAGE = 100;
/** The most errors one range gives, the most frequent first. */
const MAX_PAGES = 10;
const MAX_LOG_LINES = 50;

interface SentryProject {
  id: string;
  slug: string;
}

interface SentryIssue {
  id: string;
  title?: string;
  culprit?: string | null;
  permalink?: string | null;
  metadata?: { type?: string; value?: string; title?: string };
  /** A string, for the range and the environments of the request. */
  count: string;
  userCount?: number;
  firstSeen: string | null;
  lastSeen: string | null;
  lifetime?: { firstSeen?: string | null } | null;
  project?: { slug?: string };
}

interface SentryFrame {
  filename?: string | null;
  absPath?: string | null;
  module?: string | null;
  function?: string | null;
  lineNo?: number | null;
  inApp?: boolean;
  context?: Array<[number, string]>;
}

interface SentryException {
  type?: string | null;
  value?: string | null;
  stacktrace?: { frames?: SentryFrame[] | null } | null;
}

interface SentryEvent {
  eventID?: string;
  dateCreated?: string | null;
  message?: string;
  entries?: Array<{ type: string; data: unknown }>;
  tags?: Array<{ key: string; value: string | null }>;
  release?: { version?: string; ref?: string | null; lastCommit?: { id?: string; repository?: { name?: string; url?: string | null } | null } | null; versionInfo?: { buildHash?: string | null } | null } | null;
  contexts?: { trace?: { trace_id?: string } };
}

const SHA = /^[0-9a-f]{7,40}$/;
const dateOf = (value: string | null | undefined): Date | null => {
  const at = value === null || value === undefined ? Number.NaN : Date.parse(value);
  return Number.isNaN(at) ? null : new Date(at);
};

/** The commit of a release: its last commit, its ref, its build hash, or a version that is a full SHA. */
const commitOf = (release: SentryEvent["release"]): string | null =>
  [release?.lastCommit?.id, release?.ref, release?.versionInfo?.buildHash, /^[0-9a-f]{40}$/.test(release?.version ?? "") ? release?.version : null].find(
    (value): value is string => typeof value === "string" && SHA.test(value),
  ) ?? null;

export class SentryTool implements ErrorTool {
  private readonly http: ToolHttp;
  private readonly root: string;

  constructor(
    private readonly settings: SentrySettings,
    token: string,
    private readonly environments: readonly string[],
    call: typeof fetch = fetch,
  ) {
    this.http = new ToolHttp({
      tool: "Sentry",
      baseUrl: `${settings.url.replace(/\/+$/, "")}/api/0`,
      headers: { Authorization: `Bearer ${token}` },
      nextRequestAt: sentryNextRequestAt,
      permissions: SENTRY_PERMISSIONS,
      call,
    });
    this.root = `organizations/${encodeURIComponent(settings.organization)}`;
  }

  /** Every page of a list. The next link is always there, so `results="false"` ends it. */
  private async pages<T>(path: string, query: ReadonlyArray<readonly [string, string]>, what: string, maxPages: number): Promise<T[]> {
    const items: T[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < maxPages; page += 1) {
      const response: ToolResponse<T[]> = await this.http.get<T[]>(path, cursor === null ? query : [...query, ["cursor", cursor]]);
      const body = this.http.ok(response, what);
      if (!Array.isArray(body)) throw new ErrorToolError(`Sentry gave no list for ${what}.`);
      items.push(...body);
      const next = (response.headers.get("link") ?? "").split(",").find((link) => link.includes('rel="next"'));
      if (next === undefined || !next.includes('results="true"')) break;
      cursor = /cursor="([^"]+)"/.exec(next)?.[1] ?? null;
      if (cursor === null) break;
    }
    return items;
  }

  private environmentQuery(): Array<readonly [string, string]> {
    return this.environments.map((environment) => ["environment", environment] as const);
  }

  async errorsIn(range: TimeRange): Promise<ToolError[]> {
    let issues: SentryIssue[];
    try {
      issues = await this.pages<SentryIssue>(
        `${this.root}/issues/`,
        [
          ["project", "-1"],
          ...this.environmentQuery(),
          // An issue that a person archived or resolved in Sentry stays out until Sentry opens it again.
          ["query", "is:unresolved issue.category:error level:[error,fatal]"],
          ["start", range.from.toISOString()],
          ["end", range.to.toISOString()],
          ["sort", "freq"],
          ["limit", String(PAGE)],
        ],
        "the issues",
        MAX_PAGES,
      );
    } catch (error) {
      if (error instanceof ErrorToolError && error.message.includes("answered 404")) {
        throw new ErrorToolError(`Sentry knows no organization "${this.settings.organization}", or no environment ${this.environments.map((name) => `"${name}"`).join(" or ")}.`);
      }
      throw error;
    }
    return issues.flatMap((issue) => {
      const events = Number(issue.count);
      if (!Number.isFinite(events) || events <= 0) return [];
      const lastSeenAt = dateOf(issue.lastSeen) ?? range.to;
      return [
        {
          id: issue.id,
          errorClass: issue.metadata?.type ?? issue.metadata?.title ?? issue.title ?? "Error",
          message: issue.metadata?.value ?? issue.title ?? null,
          service: issue.project?.slug ?? null,
          url: issue.permalink ?? null,
          users: issue.userCount ?? 0,
          events,
          // `firstSeen` is the first event of the range. `lifetime` holds the real one.
          firstSeenAt: dateOf(issue.lifetime?.firstSeen) ?? dateOf(issue.firstSeen) ?? range.from,
          lastSeenAt,
        },
      ];
    });
  }

  async countOf(error: ToolErrorKey, range: TimeRange): Promise<number> {
    const body = this.http.ok(
      await this.http.get<{ data?: Array<Record<string, unknown>> }>(`${this.root}/events/`, [
        ["dataset", "errors"],
        ["field", "count()"],
        ["query", `issue.id:${error.id}`],
        ["project", "-1"],
        ...this.environmentQuery(),
        ["start", range.from.toISOString()],
        ["end", range.to.toISOString()],
      ]),
      "the count of an issue",
    );
    const count = body.data?.[0]?.["count()"] ?? 0;
    if (typeof count !== "number") throw new ErrorToolError("Sentry gave no number for the count of an issue.");
    return count;
  }

  async details(error: ToolErrorKey): Promise<ToolErrorDetails> {
    const issue = `${this.root}/issues/${encodeURIComponent(error.id)}`;
    let response = await this.http.get<SentryEvent>(`${issue}/events/recommended/`, this.environmentQuery());
    if (response.status === 404) response = await this.http.get<SentryEvent>(`${issue}/events/latest/`, this.environmentQuery());
    const event = this.http.ok(response, "an event of an issue");
    const entry = (type: string): unknown => event.entries?.find((candidate) => candidate.type === type)?.data;
    const exceptions = ((entry("exception") as { values?: SentryException[] } | undefined)?.values ?? []).toReversed();
    const request = entry("request") as { method?: string | null; url?: string | null } | undefined;
    const breadcrumbs = ((entry("breadcrumbs") as { values?: Array<{ timestamp?: string; category?: string; level?: string; message?: string }> } | undefined)?.values ?? []).slice(-MAX_LOG_LINES);
    const traceId = event.contexts?.trace?.trace_id ?? null;
    return {
      occurredAt: dateOf(event.dateCreated),
      release: event.release?.version ?? null,
      commit: commitOf(event.release),
      repository: event.release?.lastCommit?.repository?.url ?? event.release?.lastCommit?.repository?.name ?? null,
      // The API gives the oldest call first and the last exception last. The cause comes first here.
      stackTrace: exceptions.length === 0 ? null : exceptions.map(renderException).join("\nCaused by or raised with:\n"),
      frames: exceptions.flatMap((exception) => (exception.stacktrace?.frames ?? []).toReversed()).flatMap(frameOf),
      // The values of the local variables, the user, the cookies and the headers hold personal data, so they stay in Sentry.
      facts: [
        ...(request?.url == null ? [] : [`request: ${request.method ?? "GET"} ${request.url.split("?")[0] ?? ""}`]),
        ...(event.tags ?? []).filter((tag) => !/^(user|ip|email)/i.test(tag.key)).map((tag) => `${tag.key}: ${tag.value ?? ""}`),
      ].join("\n"),
      trace: breadcrumbs.length === 0 ? null : breadcrumbs.map((line) => [line.timestamp, line.level, line.category, line.message].filter((part) => part != null && part !== "").join(" ")).join("\n"),
      logs: traceId === null ? null : await this.logsOf(traceId, event.dateCreated ?? null),
    };
  }

  /** The logs of the trace. Not every Sentry holds logs, and the error reads well without them. */
  private async logsOf(traceId: string, at: string | null): Promise<string | null> {
    try {
      const response = await this.http.get<{ data?: Array<{ timestamp?: string; severity?: string; message?: string }> }>(`${this.root}/trace-logs/`, [
        ["traceId", traceId],
        ["per_page", String(MAX_LOG_LINES)],
        ...(at === null ? [] : [["timestamp", at] as const]),
      ]);
      const lines = response.status === 200 ? (response.body?.data ?? []) : [];
      return lines.length === 0 ? null : lines.map((line) => [line.timestamp, line.severity, line.message].filter((part) => part != null).join(" ")).join("\n");
    } catch (error) {
      if (error instanceof ErrorToolError) return null;
      throw error;
    }
  }

  async services(): Promise<ToolServices> {
    const notes: string[] = [];
    const projects = await this.pages<SentryProject>(`${this.root}/projects/`, [["per_page", String(PAGE)]], "the projects", MAX_PAGES);
    // The test proves the scope that the check needs, not only the one that lists the projects.
    await this.http
      .get(`${this.root}/issues/`, [["project", "-1"], ["query", "is:unresolved"], ["statsPeriod", "24h"], ["limit", "1"]])
      .then((response) => this.http.ok(response, "the issues"));
    const mappings = await this.pages<{ projectSlug?: string; repoName?: string }>(`${this.root}/code-mappings/`, [["per_page", String(PAGE)]], "the code mappings", MAX_PAGES).catch(
      (error: unknown) => {
        // A Sentry with no source code integration gives no mapping, and the service rules still work.
        if (!(error instanceof ErrorToolError)) throw error;
        notes.push(`Factoree read no code mapping: ${error.message}`);
        return [];
      },
    );
    return {
      services: projects.map((project) => ({
        name: project.slug,
        repositories: [...new Set(mappings.filter((mapping) => mapping.projectSlug === project.slug).flatMap((mapping) => mapping.repoName ?? []))],
      })),
      notes,
    };
  }
}

const fileOf = (frame: SentryFrame): string => frame.filename ?? frame.absPath ?? frame.module ?? "";

const frameOf = (frame: SentryFrame): StackFrame[] =>
  fileOf(frame) === "" ? [] : [{ file: fileOf(frame), line: frame.lineNo ?? null, function: frame.function ?? null, inApp: frame.inApp !== false }];

const renderException = (exception: SentryException): string =>
  [
    `${exception.type ?? "Error"}: ${exception.value ?? ""}`,
    ...(exception.stacktrace?.frames ?? []).toReversed().map((frame) => `  at ${frame.function ?? "?"} (${fileOf(frame)}:${String(frame.lineNo ?? "?")})${frame.inApp === false ? " [library]" : ""}`),
  ].join("\n");
