import { z } from "zod";
import { SaysoError, type SaysoClient, type SaysoConnectionAnswer, type SaysoEarlyRequest, type SaysoReview } from "~/domain/review/sayso.js";
import type { SaysoConnection } from "~/domain/settings/install-settings.js";
import { readTextWithCap } from "../http/capped-response-body.js";

/** One Sayso call must not hang an activity. The request with the patch gets longer. */
const CALL_TIMEOUT_MS = 20_000;
const REQUEST_TIMEOUT_MS = 90_000;

const MAX_ANSWER_BYTES = 8 * 1024 * 1024;

/** docs/specs/sayso-integration.md. A field that only a later Sayso answers is optional, so an older one works. */
export const connectionSchema = z.object({ version: z.string(), mode: z.string().optional(), app_slug: z.string().optional() });

export const createdSchema = z.object({ id: z.string().uuid() });

/**
 * `ServiceResult` of Sayso 0.5.0 and later. A field the schema does not name is ignored. DI-21.674: a
 * status, a mode and a block are any word, because an unknown word must not throw away the result.
 */
export const reviewSchema = z.object({
  status: z.string(),
  reason: z.string().default(""),
  waits_for: z.string().optional(),
  blocked_by: z.string().optional(),
  mode: z.string(),
  verdict: z.string().optional(),
  override: z.object({ login: z.string(), reason: z.string() }).nullish(),
  round_id: z.string().optional(),
  round_url: z.string().optional(),
  cost_usd: z.number().optional(),
  findings: z.array(
    z.object({
      id: z.string(),
      status: z.string(),
      severity: z.string(),
      category: z.string(),
      blocking: z.boolean(),
      pre_existing: z.boolean(),
      evidence: z.object({ kind: z.string(), detail: z.string().optional(), test_path: z.string().optional() }),
      challenge: z.object({ outcome: z.string(), reason: z.string().optional() }),
      answer: z.object({ outcome: z.string(), reason: z.string().default("") }).optional(),
      path: z.string(),
      start_line: z.number(),
      end_line: z.number(),
      title: z.string(),
      body: z.string(),
    }),
  ),
});

/** A round link is shown to people and posted on GitHub, so only an http or https URL passes. */
const linkOf = (value: string | undefined): string | null => (value !== undefined && /^https?:\/\/[^\s<>()"']+$/.test(value) ? value : null);

/** One optional text of an answer. An empty one is absent. */
const present = <K extends string>(key: K, value: string | undefined): { [P in K]?: string } =>
  value === undefined || value === "" ? {} : ({ [key]: value } as { [P in K]?: string });

const reviewOf = (answer: z.infer<typeof reviewSchema>): SaysoReview => ({
  status: answer.status,
  reason: answer.reason,
  ...present("waitsFor", answer.waits_for),
  ...present("blockedBy", answer.blocked_by),
  mode: answer.mode,
  verdict: answer.verdict ?? null,
  override: answer.override ?? null,
  roundId: answer.round_id ?? null,
  roundUrl: linkOf(answer.round_url),
  ...(answer.cost_usd === undefined ? {} : { costUsd: answer.cost_usd }),
  findings: answer.findings.map((finding) => ({
    id: finding.id,
    status: finding.status,
    severity: finding.severity,
    category: finding.category,
    blocking: finding.blocking,
    preExisting: finding.pre_existing,
    evidence: finding.evidence.kind,
    ...present("evidenceDetail", finding.evidence.detail),
    ...present("testPath", finding.evidence.test_path),
    challenge: finding.challenge.outcome,
    ...present("challengeReason", finding.challenge.reason),
    ...(finding.answer === undefined ? {} : { answer: finding.answer }),
    path: finding.path,
    startLine: finding.start_line,
    endLine: finding.end_line,
    title: finding.title,
    body: finding.body,
  })),
});

/** The `ErrorModel` of Sayso 0.5.0. */
const problemSchema = z.object({ status: z.number().int(), detail: z.string().default("") });

/**
 * The detail of Sayso's problem document, or null for any other error answer. A proxy in front of a
 * stopped Sayso answers 404, 502 or a page of its own, and that says nothing about a repository.
 */
const problemDetailOf = (response: { status: number; contentType: string; text: string }): string | null => {
  if (!/^application\/problem\+json\b/i.test(response.contentType)) return null;
  try {
    const parsed = problemSchema.safeParse(JSON.parse(response.text));
    return parsed.success && parsed.data.status === response.status ? parsed.data.detail.slice(0, 500) : null;
  } catch {
    return null;
  }
};

const suffix = (detail: string): string => (detail === "" ? "" : `: ${detail}`);

/** The path of a repository, or null for a name that is no `owner/name`. */
const repositoryPath = (repository: string): string => {
  const [owner = "", name = ""] = repository.split("/");
  return `${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
};

interface CallOptions {
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
  accepted?: readonly number[];
}

/**
 * docs/specs/sayso-early-review.md. The service API of Sayso 0.5.0 and later. Each answer is untrusted, so its
 * size is capped and its shape is checked. No message of an error holds the service key.
 */
export class HttpSaysoClient implements SaysoClient {
  constructor(
    private readonly options: SaysoConnection,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async connection(repository?: string): Promise<SaysoConnectionAnswer> {
    const answer = await this.call(
      "GET",
      `/service/connection${repository === undefined ? "" : `?repository=${encodeURIComponent(repository)}`}`,
      connectionSchema,
      repository ?? null,
    );
    return { version: answer.version, mode: answer.mode ?? null, ...present("appSlug", answer.app_slug) };
  }

  async requestEarlyReview(request: SaysoEarlyRequest): Promise<{ id: string }> {
    return this.call("POST", "/service/early-reviews", createdSchema, request.repository, {
      timeoutMs: REQUEST_TIMEOUT_MS,
      headers: { "idempotency-key": request.idempotencyKey },
      body: {
        repository: request.repository,
        base_sha: request.baseSha,
        tree_sha: request.treeSha,
        patch: Buffer.from(request.patch).toString("base64"),
        patch_sha256: request.patchSha256,
        title: request.title,
        ...(request.runUrl === null ? {} : { run_url: request.runUrl }),
        ...(request.previousId === null ? {} : { previous_id: request.previousId }),
        ...(request.pullRequest === null ? {} : { pull_request: request.pullRequest }),
        ...(request.description === undefined ? {} : { description: request.description }),
        ...(request.answers === undefined ? {} : { answers: request.answers }),
      },
    });
  }

  async cancelEarlyReview(id: string): Promise<void> {
    // 409 says that the early review ended before the cancel, so nothing is left to do.
    await this.call("POST", `/service/early-reviews/${encodeURIComponent(id)}/cancel`, null, null, { accepted: [409] });
  }

  async earlyReview(id: string): Promise<SaysoReview> {
    return reviewOf(await this.call("GET", `/service/early-reviews/${encodeURIComponent(id)}`, reviewSchema, null));
  }

  async headReview(repository: string, pullRequest: number, headSha: string): Promise<SaysoReview> {
    return reviewOf(
      await this.call("GET", `/service/reviews/${repositoryPath(repository)}/${String(pullRequest)}/heads/${encodeURIComponent(headSha)}`, reviewSchema, repository),
    );
  }

  /**
   * One call. `repository` is the repository the call names, or null. DI-21.532: only Sayso's own
   * problem document says that Sayso refused something. Any other error answer, a redirect and an
   * answer that is no JSON come from a proxy or from a Sayso with no service API, so Sayso is
   * `unavailable`. A null schema reads no body: the answer of the call says nothing. `accepted` are the
   * problem statuses that are no error for the call.
   */
  private async call(method: "GET" | "POST", path: string, schema: null, repository: string | null, options?: CallOptions): Promise<null>;
  private async call<T>(method: "GET" | "POST", path: string, schema: z.ZodType<T>, repository: string | null, options?: CallOptions): Promise<T>;
  private async call<T>(method: "GET" | "POST", path: string, schema: z.ZodType<T> | null, repository: string | null, options: CallOptions = {}): Promise<T | null> {
    let status: number;
    let contentType: string;
    let text: string | null;
    try {
      const response = await this.fetchImpl(`${this.options.url.replace(/\/+$/, "")}/api/v1${path}`, {
        method,
        // A redirect would carry the service key or the patch to a host nobody set.
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeoutMs ?? CALL_TIMEOUT_MS),
        headers: {
          accept: "application/json",
          authorization: `Bearer ${this.options.serviceKey}`,
          "user-agent": "factoree",
          ...(options.body === undefined ? {} : { "content-type": "application/json" }),
          ...options.headers,
        },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      });
      status = response.status;
      contentType = response.headers.get("content-type") ?? "";
      text = await readTextWithCap(response, MAX_ANSWER_BYTES);
    } catch (error) {
      const cause = error instanceof Error ? (error.cause instanceof Error ? error.cause.message : error.message) : String(error);
      throw new SaysoError("unavailable", `Sayso did not answer: ${this.clean(cause)}`);
    }
    if (status < 200 || status >= 300) {
      const problem = problemDetailOf({ status, contentType, text: text ?? "" });
      if (problem === null) {
        // A gateway answers for a Sayso that is down.
        if (status >= 502 && status <= 504) throw new SaysoError("unavailable", `Sayso is down: the proxy in front of it answered ${String(status)}`);
        throw new SaysoError("unavailable", `Sayso answered ${String(status)}, and the answer is not from the service API of Sayso 0.5.0 or later`);
      }
      if (options.accepted?.includes(status) === true) return null;
      const detail = this.clean(problem);
      if (status === 401) throw new SaysoError("unauthorized", "Sayso refused the service key");
      if (status === 403) throw new SaysoError("forbidden", `the Sayso service key does not allow this${suffix(detail)}`);
      if (status === 404) {
        // A Sayso that is not set up answers 404 on every route, so the connection route answers first.
        if (repository !== null) {
          await this.connection();
          throw new SaysoError("unknown_repository", `Sayso does not know the repository ${repository}`);
        }
        if (path.startsWith("/service/early-reviews/")) throw new SaysoError("refused", "Sayso no longer holds the early review");
        throw new SaysoError("unavailable", `Sayso answered 404${suffix(detail)}`);
      }
      throw new SaysoError(status === 408 || status === 429 || status >= 500 ? "unavailable" : "refused", `Sayso answered ${String(status)}${suffix(detail)}`);
    }
    if (schema === null) return null;
    if (text === null) throw new SaysoError("unreadable", "the answer of Sayso is too large");
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new SaysoError("unavailable", "the answer is not from the service API of Sayso 0.5.0 or later");
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new SaysoError("unreadable", `Factoree cannot read the answer of Sayso (${issue?.path.join(".") ?? ""}: ${issue?.message ?? "wrong shape"})`);
    }
    return parsed.data;
  }

  /** The key can come back in an error text, so it leaves every message. */
  private clean(text: string): string {
    return text.split(this.options.serviceKey).join("[redacted]").replace(/\s+/g, " ").trim().slice(0, 500);
  }
}
