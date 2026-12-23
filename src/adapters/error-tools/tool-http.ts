import { ErrorToolError } from "~/domain/error-watch/error-tool.js";

const TIMEOUT_MS = 30_000;
const MAX_TRIES = 5;
/** A wait over this ends the read. The next check of the schedule reads the same range again. */
const MAX_WAIT_MS = 90_000;

export interface ToolHttpOptions {
  tool: string;
  baseUrl: string;
  /** The headers that hold the keys. No message of an error holds one. */
  headers: Record<string, string>;
  /** Reads the rate limit headers of one tool: when the next request may go, or null for now. */
  nextRequestAt: (response: Response, now: number) => number | null;
  /** The permissions that the tool asks for, for the message of a 403. */
  permissions: string;
  call?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface ToolResponse<T> {
  status: number;
  body: T;
  headers: Headers;
}

const seconds = (value: string | null): number | null => {
  if (value === null || value.trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
};

/** `Retry-After` in seconds or as a date. */
const retryAfter = (response: Response, now: number): number | null => {
  const value = response.headers.get("retry-after");
  const wait = seconds(value);
  if (wait !== null) return now + wait * 1000;
  const at = value === null ? Number.NaN : Date.parse(value);
  return Number.isNaN(at) ? null : at;
};

/** Sentry: the reset is an epoch time in seconds. A self-hosted Sentry sends no such header. */
export const sentryNextRequestAt = (response: Response): number | null => {
  const reset = seconds(response.headers.get("x-sentry-rate-limit-reset"));
  if (reset === null) return null;
  return response.status === 429 || seconds(response.headers.get("x-sentry-rate-limit-remaining")) === 0 ? reset * 1000 : null;
};

/** Datadog: the reset is the seconds until the next period. */
export const datadogNextRequestAt = (response: Response, now: number): number | null => {
  const reset = seconds(response.headers.get("x-ratelimit-reset"));
  if (reset === null) return null;
  return response.status === 429 || seconds(response.headers.get("x-ratelimit-remaining")) === 0 ? now + reset * 1000 : null;
};

/**
 * docs/specs/error-watch.md. The requests to one tool, one at a time. It waits as the rate limit
 * headers say, before the next request and after a 429, and it follows no redirect, so a key goes to
 * the configured host only.
 */
export class ToolHttp {
  private notBefore = 0;
  private readonly call: typeof fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: ToolHttpOptions) {
    this.call = options.call ?? fetch;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  get<T>(path: string, query: ReadonlyArray<readonly [string, string]> = []): Promise<ToolResponse<T>> {
    return this.send<T>("GET", path, query);
  }

  post<T>(path: string, body: unknown, query: ReadonlyArray<readonly [string, string]> = []): Promise<ToolResponse<T>> {
    return this.send<T>("POST", path, query, body);
  }

  private async send<T>(method: string, path: string, query: ReadonlyArray<readonly [string, string]>, body?: unknown): Promise<ToolResponse<T>> {
    const { tool } = this.options;
    const url = new URL(`${this.options.baseUrl.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`);
    for (const [name, value] of query) url.searchParams.append(name, value);
    for (let attempt = 1; ; attempt += 1) {
      const wait = this.notBefore - this.now();
      if (wait > MAX_WAIT_MS) throw new ErrorToolError(`${tool} accepts no request for ${String(Math.ceil(wait / 1000))} seconds, because its rate limit is reached.`);
      if (wait > 0) await this.sleep(wait);
      let response: Response;
      try {
        response = await this.call(url, {
          method,
          headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...this.options.headers },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          redirect: "manual",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error) {
        if (attempt < MAX_TRIES) {
          this.notBefore = this.now() + 1000 * 2 ** attempt;
          continue;
        }
        throw new ErrorToolError(`${tool} did not answer at ${url.host}: ${error instanceof Error ? error.message : String(error)}`);
      }
      this.notBefore = this.options.nextRequestAt(response, this.now()) ?? 0;
      if (response.status === 429 || response.status >= 500) {
        await response.body?.cancel().catch(() => undefined);
        if (attempt >= MAX_TRIES) throw new ErrorToolError(`${tool} answered ${String(response.status)} ${String(attempt)} times.`);
        this.notBefore = Math.max(this.notBefore, retryAfter(response, this.now()) ?? 0, this.now() + 1000 * 2 ** attempt);
        continue;
      }
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => undefined);
        throw new ErrorToolError(`${tool} answered ${String(response.status)} at ${url.host}, and Factoree follows no redirect. Set the URL that the tool itself uses.`);
      }
      const parsed = (await response.json().catch(() => null)) as T;
      if (response.status === 401) throw new ErrorToolError(`${tool} refused the key (401). Check the product secret and the region or the URL.`, "a valid key");
      if (response.status === 403) throw new ErrorToolError(`${tool} refused ${url.pathname} (403). The key needs ${this.options.permissions}.`, this.options.permissions);
      return { status: response.status, body: parsed, headers: response.headers };
    }
  }

  /** The body of a 2xx answer. Any other answer is an error of the read. */
  ok<T>(response: ToolResponse<T>, what: string): T {
    if (response.status < 200 || response.status >= 300 || response.body === null) {
      throw new ErrorToolError(`${this.options.tool} answered ${String(response.status)} for ${what}.`);
    }
    return response.body;
  }
}
