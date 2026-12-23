import type { NewRelicSettings } from "~/domain/error-watch/source-settings.js";
import {
  ErrorToolError,
  groupedErrorId,
  type ErrorTool,
  type TimeRange,
  type ToolError,
  type ToolErrorDetails,
  type ToolErrorKey,
  type ToolServices,
} from "~/domain/error-watch/error-tool.js";
import { DAY_MS } from "~/domain/error-watch/error-watch.js";
import { ToolHttp } from "./tool-http.js";
import { framesOfText } from "./stack-frames.js";

export const NEWRELIC_PERMISSIONS = "a user key of a user that can read the account";
/** New Relic answers 403 to a key of the other region, and refuses an account in the body of a 200. */
const REFUSED = "a user key of a user that can read the account, in the region of the account";

const ENDPOINTS: Record<NewRelicSettings["region"], string> = { us: "https://api.newrelic.com", eu: "https://api.eu.newrelic.com" };
const NRQL_TIMEOUT_SECONDS = 60;
const MAX_ENTITY_PAGES = 10;
const SHA = /^[0-9a-f]{7,40}$/;

/** The error events that New Relic documents, with the names of their class and their message. */
const EVENT_TYPES = [
  { type: "TransactionError", errorClass: "error.class", message: "error.message", where: "error.expected IS NOT TRUE" },
  { type: "JavaScriptError", errorClass: "errorClass", message: "errorMessage", where: "errorClass IS NOT NULL" },
] as const;

type Row = Record<string, unknown>;
interface Entity {
  guid: string;
  name: string;
  permalink?: string | null;
}

/** A string literal of NRQL. */
const text = (value: string): string => `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
/** An attribute name of NRQL. The settings schema allows no backtick. */
const name = (attribute: string): string => `\`${attribute}\``;
const string = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : typeof value === "number" ? String(value) : null);
const number = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
/** NRQL gives the empty message of an error as null, and both are one group. */
const message = (value: unknown): string => string(value) ?? "";

/**
 * docs/specs/error-watch.md, DI-21.604. Factoree groups the error events by entity, class and
 * message without numbers, for each account. New Relic selects the events of its own error groups in
 * the same way. Its group API is not documented, takes no environment and gives no users, so it
 * cannot replace this read. The event counts are the ones that the agents report.
 */
export class NewRelicTool implements ErrorTool {
  private readonly http: ToolHttp;
  private entities: Promise<Map<string, Entity>> | null = null;

  constructor(
    private readonly settings: NewRelicSettings,
    headers: Record<string, string>,
    private readonly environments: readonly string[],
    call: typeof fetch = fetch,
  ) {
    this.http = new ToolHttp({
      tool: "New Relic",
      baseUrl: ENDPOINTS[settings.region],
      headers,
      // New Relic documents no rate limit header. A 429 gives a growing wait.
      nextRequestAt: () => null,
      permissions: REFUSED,
      call,
    });
  }

  private async graphql<T>(query: string, variables: Record<string, unknown>, what: string): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      const body = this.http.ok(
        await this.http.post<{ data?: T | null; errors?: Array<{ message?: string; extensions?: { errorClass?: string; error_code?: string } }> }>("graphql", { query, variables }),
        what,
      );
      const problem = body.errors?.[0];
      if (problem === undefined && body.data != null) return body.data;
      const kind = problem?.extensions?.errorClass ?? problem?.extensions?.error_code ?? "";
      if (kind === "TOO_MANY_REQUESTS" && attempt < 4) {
        await new Promise((resolve) => setTimeout(resolve, 5_000 * attempt));
        continue;
      }
      if (kind === "ACCESS_DENIED" || kind === "BAD_API_KEY") {
        throw new ErrorToolError(`New Relic refused ${what}. The key needs ${NEWRELIC_PERMISSIONS} ${String(this.settings.accountId)}.`, NEWRELIC_PERMISSIONS);
      }
      throw new ErrorToolError(`New Relic did not answer ${what}: ${(problem?.message ?? "no data").slice(0, 300)}`);
    }
  }

  private async nrql(query: string, what: string): Promise<Row[]> {
    const data = await this.graphql<{ actor?: { account?: { nrql?: { results?: Row[] } | null } | null } }>(
      "query($accountId: Int!, $query: Nrql!, $timeout: Seconds) { actor { account(id: $accountId) { nrql(query: $query, timeout: $timeout) { results } } } }",
      { accountId: this.settings.accountId, query, timeout: NRQL_TIMEOUT_SECONDS },
      what,
    );
    const results = data.actor?.account?.nrql?.results;
    if (!Array.isArray(results)) throw new ErrorToolError(`New Relic gave no result for ${what}.`);
    return results;
  }

  private environmentClause(): string {
    return `${name(this.settings.environmentAttribute)} IN (${this.environments.map(text).join(", ")})`;
  }

  private range(range: TimeRange): string {
    return `SINCE ${String(range.from.getTime())} UNTIL ${String(range.to.getTime())}`;
  }

  /** The APM and browser entities of the account, by GUID. */
  private entityMap(): Promise<Map<string, Entity>> {
    this.entities ??= (async () => {
      const found = new Map<string, Entity>();
      let cursor: string | null = null;
      for (let page = 0; page < MAX_ENTITY_PAGES; page += 1) {
        const data: { actor?: { entitySearch?: { results?: { nextCursor?: string | null; entities?: Entity[] } } } } = await this.graphql(
          "query($query: String!, $cursor: String) { actor { entitySearch(query: $query) { results(cursor: $cursor) { nextCursor entities { guid name permalink } } } } }",
          { query: `accountId = ${String(this.settings.accountId)} AND domain IN ('APM', 'BROWSER') AND type = 'APPLICATION' AND reporting IS TRUE`, cursor },
          "the services",
        );
        const results = data.actor?.entitySearch?.results;
        for (const entity of results?.entities ?? []) found.set(entity.guid, entity);
        cursor = results?.nextCursor ?? null;
        if (cursor === null) break;
      }
      return found;
    })();
    return this.entities;
  }

  async errorsIn(range: TimeRange): Promise<ToolError[]> {
    const entities = await this.entityMap();
    const groups = new Map<string, ToolError>();
    for (const event of EVENT_TYPES) {
      const rows = await this.nrql(
        `SELECT count(*) AS 'events', uniqueCount(\`enduser.id\`) AS 'users', earliest(timestamp) AS 'first', latest(timestamp) AS 'last' ` +
          `FROM ${event.type} WHERE ${event.where} AND ${this.environmentClause()} ` +
          `FACET entityGuid, appName, ${name(event.errorClass)}, ${name(event.message)} ${this.range(range)} LIMIT MAX`,
        `the ${event.type} events`,
      );
      for (const row of rows) {
        const facet = Array.isArray(row["facet"]) ? row["facet"] : [];
        const read = (attribute: string, at: number): unknown => row[attribute] ?? facet[at];
        const guid = string(read("entityGuid", 0));
        const errorClass = string(read(event.errorClass, 2)) ?? "Error";
        const events = number(row["events"]);
        if (guid === null || events === 0) continue;
        const said = message(read(event.message, 3));
        const id = groupedErrorId(guid, errorClass, said);
        const first = new Date(number(row["first"]) || range.from.getTime());
        const last = new Date(number(row["last"]) || range.to.getTime());
        const group = groups.get(id);
        if (group === undefined) {
          groups.set(id, {
            id,
            errorClass,
            message: said === "" ? null : said,
            service: string(read("appName", 1)) ?? entities.get(guid)?.name ?? null,
            url: entities.get(guid)?.permalink ?? null,
            users: number(row["users"]),
            events,
            firstSeenAt: first,
            lastSeenAt: last,
          });
          continue;
        }
        group.events += events;
        // Two messages of one error can hold the same user, so the largest count is the safe one.
        group.users = Math.max(group.users, number(row["users"]));
        if (first < group.firstSeenAt) group.firstSeenAt = first;
        if (last > group.lastSeenAt) group.lastSeenAt = last;
      }
    }
    return [...groups.values()];
  }

  private keyClause(event: (typeof EVENT_TYPES)[number], error: ToolErrorKey): string {
    return [
      event.where,
      this.environmentClause(),
      `${name(event.errorClass)} = ${text(error.errorClass)}`,
      ...(error.service === null ? [] : [`appName = ${text(error.service)}`]),
    ].join(" AND ");
  }

  async countOf(error: ToolErrorKey, range: TimeRange): Promise<number> {
    let total = 0;
    for (const event of EVENT_TYPES) {
      const rows = await this.nrql(
        `SELECT count(*) AS 'events' FROM ${event.type} WHERE ${this.keyClause(event, error)} FACET entityGuid, ${name(event.message)} ${this.range(range)} LIMIT MAX`,
        "the count of an error",
      );
      for (const row of rows) {
        const facet = Array.isArray(row["facet"]) ? row["facet"] : [];
        const guid = string(row["entityGuid"] ?? facet[0]);
        if (guid !== null && groupedErrorId(guid, error.errorClass, message(row[event.message] ?? facet[1])) === error.id) total += number(row["events"]);
      }
    }
    return total;
  }

  async details(error: ToolErrorKey): Promise<ToolErrorDetails> {
    // The newest events around the last one that Factoree knows. The keys hold the ranges of the store.
    const range = { from: new Date(error.lastSeenAt.getTime() - 7 * DAY_MS), to: new Date(error.lastSeenAt.getTime() + 60_000) };
    for (const event of EVENT_TYPES) {
      const rows = await this.nrql(`SELECT * FROM ${event.type} WHERE ${this.keyClause(event, error)} ${this.range(range)} LIMIT 200`, "an event of an error");
      const row = rows.find((candidate) => {
        const guid = string(candidate["entityGuid"]) ?? string(candidate["entity.guid"]);
        return guid !== null && groupedErrorId(guid, error.errorClass, message(candidate[event.message])) === error.id;
      });
      if (row !== undefined) return await this.detailsOf(row, error);
    }
    throw new ErrorToolError("New Relic holds no event of this error in the 7 days before its last one.");
  }

  private async detailsOf(row: Row, error: ToolErrorKey): Promise<ToolErrorDetails> {
    const guid = string(row["entityGuid"]) ?? string(row["entity.guid"]);
    const traceId = string(row["traceId"]) ?? string(row["trace.id"]);
    const at = number(row["timestamp"]);
    const stackTrace = string(row["stackTrace"]) ?? (await this.stackOf(traceId, guid));
    const [trace, logs] = traceId === null ? [null, null] : [await this.traceOf(traceId, at), await this.logsOf(traceId, at)];
    const release = ["service.version", "tags.service.version", "tags.releaseTag", "application.version"].map((key) => string(row[key])).find((value) => value !== null) ?? null;
    const stated = [string(row["tags.commit"]), release].find((value) => value !== null && SHA.test(value)) ?? null;
    return {
      occurredAt: at === 0 ? null : new Date(at),
      release,
      repository: null,
      commit: stated ?? (guid === null ? null : await this.deployedCommit(guid, error.lastSeenAt)),
      stackTrace,
      frames: stackTrace === null ? [] : framesOfText(stackTrace),
      facts: Object.entries(row)
        // The user of the event is personal data, and the class, the message and the stack stand elsewhere.
        .filter(([key, value]) => (typeof value === "string" || typeof value === "number" || typeof value === "boolean") && !/enduser|user\.?id|email|session|cookie|authorization|stack|^error|guid|^nr\./i.test(key))
        .slice(0, 60)
        .map(([key, value]) => `${key}: ${String(value).slice(0, 500)}`)
        .join("\n"),
      trace,
      logs,
    };
  }

  /** A read that only adds to an error. Its fault leaves the part out. */
  private async optional<T>(work: () => Promise<T | null>): Promise<T | null> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof ErrorToolError) return null;
      throw error;
    }
  }

  /**
   * New Relic documents no stack trace for an APM error. The error trace and the span events of the
   * same trace can hold one, so Factoree takes the first text that they give.
   */
  private async stackOf(traceId: string | null, guid: string | null): Promise<string | null> {
    if (traceId === null || guid === null) return null;
    const spans = await this.optional(async () => {
      const rows = await this.nrql(`SELECT * FROM SpanEvent WHERE \`trace.id\` = ${text(traceId)} SINCE 8 days ago LIMIT 20`, "the span events");
      return rows.map((row) => string(row["exception.stacktrace"])).find((stack) => stack !== null) ?? null;
    });
    if (spans !== null) return spans;
    return await this.optional(async () => {
      const rows = await this.nrql(`SELECT * FROM ErrorTrace WHERE traceId = ${text(traceId)} SINCE 8 days ago LIMIT 5`, "the error traces");
      return rows.flatMap((row) => Object.entries(row)).map(([key, value]) => (/stack/i.test(key) ? string(value) : null)).find((stack) => stack !== null) ?? null;
    });
  }

  private around(at: number): string {
    return at === 0 ? "SINCE 8 days ago" : this.range({ from: new Date(at - 30 * 60_000), to: new Date(at + 30 * 60_000) });
  }

  private traceOf(traceId: string, at: number): Promise<string | null> {
    return this.optional(async () => {
      const rows = await this.nrql(`SELECT timestamp, appName, name, duration.ms, error.class FROM Span WHERE \`trace.id\` = ${text(traceId)} ${this.around(at)} ORDER BY timestamp ASC LIMIT 60`, "the trace");
      return rows.length === 0 ? null : rows.map((row) => [string(row["appName"]), string(row["name"]), `${String(number(row["duration.ms"]))} ms`, string(row["error.class"])].filter((part) => part !== null).join(" ")).join("\n");
    });
  }

  private logsOf(traceId: string, at: number): Promise<string | null> {
    return this.optional(async () => {
      const rows = await this.nrql(`SELECT timestamp, level, message FROM Log WHERE \`trace.id\` = ${text(traceId)} ${this.around(at)} ORDER BY timestamp ASC LIMIT 60`, "the logs");
      return rows.length === 0 ? null : rows.map((row) => [string(row["level"]), string(row["message"])].filter((part) => part !== null).join(" ")).join("\n");
    });
  }

  private deployedCommit(guid: string, at: Date): Promise<string | null> {
    return this.optional(async () => {
      const rows = await this.nrql(`SELECT latest(commit) AS 'commit' FROM Deployment WHERE entity.guid = ${text(guid)} SINCE 90 days ago UNTIL ${String(at.getTime())}`, "the deployments");
      const commit = string(rows[0]?.["commit"]);
      return commit !== null && SHA.test(commit) ? commit : null;
    });
  }

  async services(): Promise<ToolServices> {
    // The test proves that the key reads the events, not only the entities.
    await this.nrql("SELECT count(*) AS 'events' FROM TransactionError, JavaScriptError SINCE 1 day ago", "the error events");
    const services = new Map<string, Set<string>>();
    for (const entity of (await this.entityMap()).values()) {
      const repositories = services.get(entity.name) ?? new Set<string>();
      services.set(entity.name, repositories);
      for (const repository of await this.repositoriesOf(entity.guid)) repositories.add(repository);
    }
    return { services: [...services].map(([service, repositories]) => ({ name: service, repositories: [...repositories] })), notes: [] };
  }

  /** The repository entities that a service is built from: their names and the URLs in their tags. */
  private async repositoriesOf(guid: string): Promise<string[]> {
    const found = await this.optional(async () => {
      const data = await this.graphql<{
        actor?: { entity?: { relatedEntities?: { results?: Array<{ target?: { entity?: { name?: string; tags?: Array<{ key: string; values: string[] }> } | null } }> } } | null };
      }>(
        "query($guid: EntityGuid!) { actor { entity(guid: $guid) { relatedEntities(filter: { direction: OUTBOUND, relationshipTypes: { include: [BUILT_FROM] } }) { results { target { entity { name tags { key values } } } } } } } }",
        { guid },
        "the repository of a service",
      );
      return (data.actor?.entity?.relatedEntities?.results ?? []).flatMap((result) => {
        const target = result.target?.entity;
        return target == null ? [] : [...(target.name === undefined ? [] : [target.name]), ...(target.tags ?? []).flatMap((tag) => (/url|repo/i.test(tag.key) ? tag.values : []))];
      });
    });
    return found ?? [];
  }
}
