import { signGitHubAppJwt, type GitHubAppCredentials } from "./app-token-provider.js";
import { GitHubApiError } from "./github-pull-requests.js";
import type { AppHookDelivery, AppWebhookDeliveries } from "~/domain/webhooks/webhook-health.js";

/** One GitHub call must not hang the pass. */
const TIMEOUT_MS = 30_000;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** The cursor of the `rel="next"` link of a Link header, or null. */
export const nextCursorOf = (link: string | null): string | null => {
  if (link === null) return null;
  for (const part of link.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part);
    if (match?.[1] === undefined) continue;
    try {
      return new URL(match[1]).searchParams.get("cursor");
    } catch {
      return null;
    }
  }
  return null;
};

const toDelivery = (entry: unknown): AppHookDelivery | null => {
  if (!isRecord(entry)) return null;
  const { id, guid, delivered_at: deliveredAt, redelivery, status_code: statusCode, event, action } = entry;
  if (typeof id !== "number" || typeof guid !== "string" || typeof deliveredAt !== "string" || typeof event !== "string") return null;
  const at = new Date(deliveredAt);
  if (Number.isNaN(at.getTime())) return null;
  return {
    id,
    guid,
    deliveredAt: at,
    redelivery: redelivery === true,
    statusCode: typeof statusCode === "number" ? statusCode : 0,
    event,
    action: typeof action === "string" ? action : null,
  };
};

/**
 * docs/specs/webhook-recovery.md, DI-21.260. The App webhook deliveries, read with the App JWT
 * (GitHub REST docs "REST API endpoints for GitHub App webhooks", read 2026-11-30):
 * `GET /app/hook/deliveries?per_page=100&cursor=` answers the attempts newest first, and the Link
 * header names the cursor of the next page. `POST /app/hook/deliveries/{delivery_id}/attempts`
 * answers 202 and has GitHub send that delivery again with the same GUID.
 */
export class GitHubAppWebhookDeliveries implements AppWebhookDeliveries {
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly credentials: GitHubAppCredentials,
    options: { fetch?: typeof fetch; now?: () => number } = {},
  ) {
    this.fetchImpl = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  private readonly now: () => number;

  async page(cursor: string | null): Promise<{ deliveries: AppHookDelivery[]; next: string | null }> {
    const query = new URLSearchParams({ per_page: "100" });
    if (cursor !== null) query.set("cursor", cursor);
    const response = await this.send(`/app/hook/deliveries?${query.toString()}`, "GET");
    const body: unknown = await response.json();
    if (!Array.isArray(body)) throw new Error("GitHub answered no list of App webhook deliveries");
    return {
      deliveries: body.map(toDelivery).filter((delivery): delivery is AppHookDelivery => delivery !== null),
      next: nextCursorOf(response.headers.get("link")),
    };
  }

  async redeliver(attemptId: number): Promise<void> {
    await this.send(`/app/hook/deliveries/${String(attemptId)}/attempts`, "POST");
  }

  private async send(path: string, method: "GET" | "POST"): Promise<Response> {
    const url = `${this.credentials.apiBaseUrl.replace(/\/+$/, "")}${path}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    timer.unref();
    try {
      const response = await this.fetchImpl(url, {
        method,
        signal: controller.signal,
        headers: {
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "factoree",
          authorization: `Bearer ${signGitHubAppJwt(this.credentials.appId, this.credentials.privateKey, this.now())}`,
        },
      });
      if (!response.ok) {
        const text = await response.text();
        let message = "";
        try {
          const parsed = JSON.parse(text) as { message?: unknown };
          message = typeof parsed.message === "string" ? parsed.message : "";
        } catch {
          message = "";
        }
        throw new GitHubApiError(`the GitHub API answered ${String(response.status)} for ${method} ${path}${message === "" ? "" : `: ${message}`}`, response.status);
      }
      return response;
    } finally {
      clearTimeout(timer);
    }
  }
}
