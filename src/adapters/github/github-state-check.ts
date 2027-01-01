import type { GitHubApiBaseUrl } from "./api-base-url.js";
import { GitHubAppAuthError } from "./app-token-provider.js";
import { GitHubRest } from "./github-rest.js";
import { GitHubApiError } from "./github-pull-requests.js";
import type { GitHubTokenProvider, GitHubTokenScope } from "~/domain/products/github-token-provider.js";
import { STATE_CHECK_NAME, type StateCheckPort, type StateCheckView, type StateCheckWriteResult } from "~/domain/pull-requests/state-check.js";

/** docs/specs/pr-live-state.md. A check run needs Checks write. The same token reads the check runs of the head. */
const CHECKS_SCOPE: GitHubTokenScope = { checks: "write" };
const CONTENTS_SCOPE: GitHubTokenScope = { contents: "read" };

const SHA = /^[0-9a-f]{40}$/;

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

export interface GitHubStateCheckOptions {
  apiBaseUrl: GitHubApiBaseUrl;
  tokens: GitHubTokenProvider;
  /** The slug of Factoree's own GitHub App, from the install settings. Only its check run is the state check. */
  appSlug: () => Promise<string | null>;
  /** The name of the check run. Absent, the state check. docs/specs/pr-proof.md names its own. */
  name?: string;
  fetch?: typeof fetch;
}

/**
 * docs/specs/pr-live-state.md, DI-21.404 and DI-21.406. Keeps the one `Factoree` check run of a head
 * with the Checks API, on the control plane only. An installation that has not accepted
 * `checks: write` refuses: the token mint answers 422 for the permission, or the call answers 403.
 * The write then answers `refused`, and the caller goes on.
 */
export class GitHubStateCheck implements StateCheckPort {
  private readonly http: GitHubRest;
  private readonly name: string;

  constructor(private readonly options: GitHubStateCheckOptions) {
    this.http = new GitHubRest(options);
    this.name = options.name ?? STATE_CHECK_NAME;
  }

  async write(input: Parameters<StateCheckPort["write"]>[0]): Promise<StateCheckWriteResult> {
    if (!SHA.test(input.headSha)) throw new Error(`the commit "${input.headSha}" of ${input.slug} is not forty hexadecimal characters`);
    // DI-21.408. With no slug, Factoree cannot find its own run, and the webhook route cannot drop its events.
    const self = (await this.options.appSlug())?.toLowerCase() ?? null;
    if (self === null) return { kind: "unconfigured", message: "the install settings name no GitHub App slug" };
    try {
      const existing = await this.find(input.slug, input.headSha, input.installationId, self);
      if (input.when === "absent" && existing !== null) return { kind: "skipped" };
      if (input.when === "present" && existing === null) return { kind: "skipped" };
      const body = bodyOf(input.view, input.detailsUrl);
      if (existing === null) {
        await this.create(input.slug, input.headSha, body, input.installationId);
        return { kind: "written" };
      }
      try {
        await this.http.repository(input.slug, `/check-runs/${String(existing)}`, { method: "PATCH", body: JSON.stringify(body) }, input.installationId, CHECKS_SCOPE);
      } catch (error) {
        // A completed check run that GitHub does not take back to queued or in progress gets a new
        // run of the same name on the head. GitHub shows the newest one.
        if (!(error instanceof GitHubApiError) || error.status !== 422 || input.view.status === "completed") throw error;
        await this.create(input.slug, input.headSha, body, input.installationId);
      }
      return { kind: "written" };
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal !== null) return refusal;
      throw error;
    }
  }

  async commitMessage(slug: string, sha: string, installationId: string): Promise<string> {
    const body = await this.http.repository(slug, `/commits/${sha}`, { method: "GET" }, installationId, CONTENTS_SCOPE);
    const commit = isRecord(body) && isRecord(body.commit) ? body.commit : {};
    return typeof commit.message === "string" ? commit.message : "";
  }

  /** The id of the newest check run of this name of Factoree's App on the head, or null. */
  private async find(slug: string, sha: string, installationId: string, self: string): Promise<number | null> {
    const body = await this.http.repository(
      slug,
      `/commits/${sha}/check-runs?${new URLSearchParams({ check_name: this.name, filter: "latest", per_page: "100" }).toString()}`,
      { method: "GET" },
      installationId,
      CHECKS_SCOPE,
    );
    const runs = isRecord(body) && Array.isArray(body.check_runs) ? body.check_runs : [];
    for (const run of runs) {
      if (!isRecord(run) || typeof run.id !== "number" || run.name !== this.name) continue;
      const app = isRecord(run.app) && typeof run.app.slug === "string" ? run.app.slug.toLowerCase() : null;
      if (app === self) return run.id;
    }
    return null;
  }

  private async create(slug: string, sha: string, body: Record<string, unknown>, installationId: string): Promise<void> {
    await this.http.repository(
      slug,
      "/check-runs",
      { method: "POST", body: JSON.stringify({ name: this.name, head_sha: sha, ...body }) },
      installationId,
      CHECKS_SCOPE,
    );
  }
}

/** The fields of a create or an update. A completed run carries its conclusion and its end time. */
const bodyOf = (view: StateCheckView, detailsUrl: string | null): Record<string, unknown> => ({
  status: view.status,
  ...(view.status === "completed" ? { conclusion: view.conclusion ?? "neutral", completed_at: new Date().toISOString() } : {}),
  output: { title: view.title, summary: view.summary.slice(0, 60_000) },
  ...(detailsUrl === null || !detailsUrl.startsWith("https://") ? {} : { details_url: detailsUrl }),
});

/**
 * DI-21.406, DI-21.408. A missing `checks: write`: a 403 "Resource not accessible by integration", or a
 * token mint the installation refused for its permissions. Any other 403, such as a secondary rate
 * limit, is thrown, so Temporal tries the write again.
 */
const refusalOf = (error: unknown): StateCheckWriteResult | null => {
  if (error instanceof GitHubApiError && error.status === 403 && /resource not accessible by integration/i.test(error.message)) {
    return { kind: "refused", status: 403, message: error.message };
  }
  if (error instanceof GitHubAppAuthError && (error.status === 403 || (error.status === 422 && /permission/i.test(error.githubMessage ?? "")))) {
    return { kind: "refused", status: error.status, message: error.message };
  }
  return null;
};
