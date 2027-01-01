import { signGitHubAppJwt, type GitHubAppCredentials } from "./app-token-provider.js";

/**
 * docs/specs/release-0-1-0.md. The GitHub App manifest flow of setup. The permissions and the
 * events are the ones docs/quickstart.md granted by hand before 0.1.0, plus Workflows
 * (DI-21.33), Issues read (DI-21.41) and Pull request (DI-21.51).
 * docs/specs/pr-review-merge-and-deploy.md (D4) adds Checks read, Commit statuses read and the
 * events pull_request_review, check_run and status. docs/specs/change-sets.md changes Commit
 * statuses to write: Factoree sets `factoree/change-set` on each consumer head. GitHub delivers `installation` and
 * `installation_repositories` to every App, so the manifest does not name them.
 */
export const GITHUB_APP_PERMISSIONS = {
  contents: "write",
  pull_requests: "write",
  // DI-21.33. GitHub refuses a push that creates or changes a file in .github/workflows without it.
  workflows: "write",
  // DI-21.41. A work item link to a GitHub issue of the product is read with an issues:read token.
  issues: "read",
  deployments: "read",
  metadata: "read",
  // docs/specs/pr-review-merge-and-deploy.md. The PR reviewer verdict is a check run or a commit
  // status on the pull request head. docs/specs/pr-live-state.md changes it to write: Factoree keeps
  // its `Factoree` state check on each head.
  checks: "write",
  // docs/specs/change-sets.md, DI-21.155. Factoree sets the factoree/change-set status on each
  // consumer head of a change set.
  statuses: "write",
  // docs/specs/pr-feedback-loop.md. A failed CI check of GitHub Actions names its job log tail as
  // the finding of a PR follow-up run.
  actions: "read",
} as const;

// docs/specs/egress-honesty-and-issue-status.md. A close without a merge makes no push, so the
// pull_request event says when a pull request of a run merged or closed.
// docs/specs/pr-review-merge-and-deploy.md. The PR workflow takes reviews, check runs and commit
// statuses. docs/specs/pr-feedback-loop.md adds the conversation comments, the review comments and
// the review threads: a mention is a human decision, and a thread names a review app finding.
export const GITHUB_APP_EVENTS = [
  "push",
  "deployment_status",
  "pull_request",
  "pull_request_review",
  "check_run",
  "status",
  "issue_comment",
  "pull_request_review_comment",
  "pull_request_review_thread",
] as const;

/** docs/specs/docs-site.md. Why the App asks for each permission. A new one without a reason fails the type check. */
export const GITHUB_PERMISSION_REASONS: Record<keyof typeof GITHUB_APP_PERMISSIONS, string> = {
  contents: "Clones the repository, reads its files and pushes the branch of a run.",
  pull_requests: "Opens and updates pull requests, reads reviews, and answers comments.",
  workflows: "Pushes a change to a file in `.github/workflows`. GitHub refuses that push without it.",
  issues: "Reads a GitHub issue that the Linear issue links to, and the issue that a pull request links for its proof.",
  deployments: "Reads the deployments, for the link to the preview and for the deploys after a merge.",
  metadata: "Lists the repositories of the installation. GitHub requires it for each App.",
  checks: "Reads the checks of a pull request, and writes the `Factoree` check that shows what Factoree does now and the `Factoree proof` check.",
  statuses: "Reads the commit statuses of a pull request, and sets `factoree/change-set` when a run changes several repositories.",
  actions: "Reads the end of the log of a failed GitHub Actions job, so that a follow-up run can repair it.",
};

/** docs/specs/docs-site.md. What each event starts. A new one without a reason fails the type check. */
export const GITHUB_EVENT_REASONS: Record<(typeof GITHUB_APP_EVENTS)[number], string> = {
  push: "Reads a changed `.factoree/config.yaml`, updates the warm snapshot, and brings open pull requests up to date.",
  deployment_status: "Adds the preview link to the run, and follows the deploy after a merge.",
  pull_request: "Follows a merge, a close, a reopen, a new push and a change of the base branch. Starts the proof of a pull request that Factoree did not open.",
  pull_request_review: "Takes the verdict of a review app, and a request for changes from a person.",
  check_run: "Follows the checks on the newest commit. A failed check can start a follow-up run.",
  status: "Follows the commit statuses on the newest commit.",
  issue_comment: "Takes a comment on a pull request that mentions Factoree.",
  pull_request_review_comment: "Takes a comment on a line that mentions Factoree, and the findings of a review app.",
  pull_request_review_thread: "Follows which review threads are resolved.",
};

/** The access GitHub ranks above each level. */
const LEVEL_RANK: Record<string, number> = { read: 1, write: 2, admin: 3 };

/** One permission the installation lacks, with the level it holds, or null for none. */
export interface MissingGitHubPermission {
  name: keyof typeof GITHUB_APP_PERMISSIONS;
  required: (typeof GITHUB_APP_PERMISSIONS)[keyof typeof GITHUB_APP_PERMISSIONS];
  granted: string | null;
}

/**
 * docs/specs/pr-review-merge-and-deploy.md. An existing installation keeps its old permissions until
 * an owner accepts the new ones. This compares what it holds with what the manifest asks for.
 */
export const missingGitHubAccess = (granted: {
  permissions: Record<string, string>;
  events: readonly string[];
}): { permissions: MissingGitHubPermission[]; events: string[] } => {
  const permissions: MissingGitHubPermission[] = [];
  for (const [name, required] of Object.entries(GITHUB_APP_PERMISSIONS) as [MissingGitHubPermission["name"], MissingGitHubPermission["required"]][]) {
    const held = granted.permissions[name] ?? null;
    if ((held === null ? 0 : (LEVEL_RANK[held] ?? 0)) < (LEVEL_RANK[required] ?? 0)) permissions.push({ name, required, granted: held });
  }
  const events = GITHUB_APP_EVENTS.filter((event) => !granted.events.includes(event));
  return { permissions, events };
};

export interface GitHubAppManifest {
  name: string;
  url: string;
  hook_attributes: { url: string; active: boolean };
  redirect_url: string;
  setup_url: string;
  setup_on_update: boolean;
  public: boolean;
  default_permissions: typeof GITHUB_APP_PERMISSIONS;
  default_events: (typeof GITHUB_APP_EVENTS)[number][];
}

export const buildGitHubAppManifest = (input: { publicUrl: string; name: string }): GitHubAppManifest => ({
  name: input.name,
  url: input.publicUrl,
  hook_attributes: { url: `${input.publicUrl}/webhooks/github`, active: true },
  redirect_url: `${input.publicUrl}/setup/github/created`,
  setup_url: `${input.publicUrl}/setup/github/installed`,
  setup_on_update: true,
  public: false,
  default_permissions: GITHUB_APP_PERMISSIONS,
  default_events: [...GITHUB_APP_EVENTS],
});

/** The page the browser posts the manifest to: a user account, or an organization. */
export const gitHubAppCreationUrl = (input: { githubBaseUrl: string; organization: string | null; state: string }): string => {
  const base = input.githubBaseUrl.replace(/\/+$/, "");
  const path =
    input.organization === null
      ? "/settings/apps/new"
      : `/organizations/${encodeURIComponent(input.organization)}/settings/apps/new`;
  return `${base}${path}?${new URLSearchParams({ state: input.state }).toString()}`;
};

export interface ConvertedGitHubApp {
  appId: string;
  slug: string;
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
  privateKey: string;
  htmlUrl: string;
}

/** Exchanges the one-hour code GitHub returned for the App identity. The call needs no credential. */
export const convertGitHubAppManifest = async (
  input: { apiBaseUrl: string; code: string },
  call: typeof fetch = fetch,
): Promise<ConvertedGitHubApp> => {
  const response = await call(
    `${input.apiBaseUrl.replace(/\/+$/, "")}/app-manifests/${encodeURIComponent(input.code)}/conversions`,
    {
      method: "POST",
      headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
      signal: AbortSignal.timeout(15_000),
    },
  );
  // The body of a success holds the private key, so no body reaches an error message.
  if (response.status !== 201) throw new Error(`GitHub answered ${response.status} to the manifest conversion`);
  const body = (await response.json()) as Record<string, unknown>;
  const text = (key: string): string => {
    const value = body[key];
    if (typeof value === "string" && value.length > 0) return value;
    if (typeof value === "number") return String(value);
    throw new Error(`the manifest conversion returned no ${key}`);
  };
  return {
    appId: text("id"),
    slug: text("slug"),
    clientId: text("client_id"),
    clientSecret: text("client_secret"),
    webhookSecret: text("webhook_secret"),
    privateKey: text("pem"),
    htmlUrl: text("html_url"),
  };
};

/** One installation of the App, with the permissions and the events it accepted. */
export interface GitHubAppInstallation {
  id: string;
  accountLogin: string;
  permissions: Record<string, string>;
  events: string[];
  /** The installation settings page, where an owner accepts new permissions. */
  settingsUrl: string | null;
}

/** Reads one installation of the App. A 404 means the installation belongs to another App. */
export const readGitHubAppInstallation = async (
  input: { credentials: GitHubAppCredentials; installationId: string },
  call: typeof fetch = fetch,
): Promise<GitHubAppInstallation | null> => {
  const { credentials } = input;
  const response = await call(
    `${credentials.apiBaseUrl.replace(/\/+$/, "")}/app/installations/${encodeURIComponent(input.installationId)}`,
    {
      headers: {
        authorization: `Bearer ${signGitHubAppJwt(credentials.appId, credentials.privateKey, Date.now())}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
      },
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub answered ${response.status} to the installation read`);
  const body = (await response.json()) as {
    id?: unknown;
    account?: { login?: unknown };
    permissions?: unknown;
    events?: unknown;
    html_url?: unknown;
  };
  if (typeof body.id !== "number" || typeof body.account?.login !== "string") {
    throw new Error("GitHub returned an installation without an id or an account");
  }
  const permissions: Record<string, string> = {};
  if (body.permissions !== null && typeof body.permissions === "object") {
    for (const [name, level] of Object.entries(body.permissions as Record<string, unknown>)) {
      if (typeof level === "string") permissions[name] = level;
    }
  }
  return {
    id: String(body.id),
    accountLogin: body.account.login,
    permissions,
    events: Array.isArray(body.events) ? body.events.filter((event): event is string => typeof event === "string") : [],
    settingsUrl: typeof body.html_url === "string" ? body.html_url : null,
  };
};
