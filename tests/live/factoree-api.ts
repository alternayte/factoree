/**
 * docs/specs/live-matrix.md, DI-21.397. A live scenario reads Factoree's records through the
 * administration API of the install, with a `fct_` API key, as a human reads them. The install
 * database is not reachable from the operator's machine. Each type below names only the fields a
 * scenario reads; `api/openapi.json` holds the full shapes.
 */
import type { ProofPackDocument } from "~/domain/evidence/proof-pack.js";

export class FactoreeApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface InstallVersion {
  version: string;
  commit: string;
  buildDate: string;
}

export interface Membership {
  tenantId: string;
  linearWorkspaceId: string;
  workspaceName: string;
  admin: boolean;
}

export interface Me {
  userId: string;
  memberships: Membership[];
  operatorAdmin: boolean;
}

export interface Product {
  id: string;
  slug: string;
  name: string;
  status: "pending" | "active";
  linearTeamId: string;
  defaultAutonomy: string;
  riskCaps: Record<string, string> | null;
}

export interface RunTarget {
  repositoryFullName: string;
  baseSha: string | null;
  commitSha: string | null;
  pullRequestUrl: string | null;
  pullRequestState: string | null;
  mergeOrder: number | null;
}

export interface RunSummary {
  id: string;
  status: string;
  workItemUrl: string | null;
  targets: RunTarget[];
  createdAt: string;
  sandboxProvider: string | null;
}

export interface RunSession {
  role: string;
  attempt: number;
  runner: string;
  outcome: string;
  costUsd: number | null;
  createdAt: string;
}

export interface RunDetail extends RunSummary {
  terminal: boolean;
  failureReason: string | null;
  failureMessage: string | null;
  followUpOfRunId: string | null;
  autonomyLevel: string;
  finalResponse: string | null;
  proofPackPostedAt: string | null;
  proofPackDocument: ProofPackDocument | null;
  stages: { stage: string; attempt: number; startedAt: string; endedAt: string }[];
  sessions: RunSession[];
  assertions: { key: string; attempt: number; method: string; result: string }[];
}

export interface DrainView {
  on: boolean;
  release: string | null;
  heldCount: number;
  openRuns?: { workflowId: string; runId: string | null; status: string | null; release: string | null }[];
}

export interface SandboxProviderView {
  id: string;
  name: string;
  type: string;
  url: string | null;
  apiKeySet: boolean;
  priority: number;
  enabled: boolean;
}

export interface InstallSettingsView {
  github: { appSlug: string | null };
  sandbox: { image: string | null; pinnedImage: string | null };
}

export interface RepositorySetupEntry {
  fullName: string;
  registered: boolean;
  membership: { state: "pending" | "accepted" | "rejected" } | null;
  setup: {
    id: string;
    status: "queued" | "running" | "proposed" | "partial" | "failed" | "merged" | "unchanged";
    pullRequestUrl: string | null;
    failureMessage: string | null;
    report: string | null;
  } | null;
}

export interface ContextSource {
  kind: "backstage" | "mcp" | "llms_txt";
  enabled: boolean;
}

export class FactoreeApi {
  private readonly base: string;
  private readonly apiKey: string;

  constructor(url: string, apiKey: string) {
    this.base = url.replace(/\/+$/, "");
    this.apiKey = apiKey;
  }

  get url(): string {
    return this.base;
  }

  private async call<T>(method: string, path: string, query: Record<string, string | number> = {}, body?: unknown): Promise<T> {
    const search = new URLSearchParams(Object.entries(query).map(([key, value]): [string, string] => [key, String(value)]));
    const target = `${this.base}${path}${search.size > 0 ? `?${search.toString()}` : ""}`;
    const response = await fetch(target, {
      method,
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok) throw new FactoreeApiError(response.status, `${method} ${path} answered ${response.status}: ${text.slice(0, 300)}`);
    return (text === "" ? null : JSON.parse(text)) as T;
  }

  /** GET /version needs no key. */
  async version(): Promise<InstallVersion> {
    const response = await fetch(`${this.base}/version`);
    if (!response.ok) throw new FactoreeApiError(response.status, `GET /version answered ${response.status}`);
    return (await response.json()) as InstallVersion;
  }

  me = (): Promise<Me> => this.call("GET", "/admin/me");
  installSettings = (): Promise<InstallSettingsView> => this.call("GET", "/admin/install-settings");
  sandboxProviders = (): Promise<SandboxProviderView[]> => this.call("GET", "/admin/sandbox-providers");
  products = (workspace: string): Promise<Product[]> => this.call("GET", "/admin/products", { linearWorkspaceId: workspace });
  contextSources = (workspace: string, productId: string): Promise<ContextSource[]> =>
    this.call("GET", `/admin/products/${productId}/context-sources`, { linearWorkspaceId: workspace });
  repositorySetups = (workspace: string, productId: string): Promise<RepositorySetupEntry[]> =>
    this.call("GET", `/admin/products/${productId}/repository-setups`, { linearWorkspaceId: workspace });
  startSetups = (workspace: string, productId: string, repositories: string[]): Promise<{ fullName: string; setupId: string }[]> =>
    this.call("POST", `/admin/products/${productId}/repository-setups`, {}, { linearWorkspaceId: workspace, repositories });
  runs = (workspace: string, productId: string): Promise<{ items: RunSummary[] }> =>
    this.call("GET", "/admin/runs", { linearWorkspaceId: workspace, productId, limit: 50 });
  run = (workspace: string, runId: string): Promise<RunDetail> => this.call("GET", `/admin/runs/${runId}`, { linearWorkspaceId: workspace });
  stopRun = (workspace: string, runId: string): Promise<unknown> =>
    this.call("POST", `/admin/runs/${runId}/stop`, {}, { linearWorkspaceId: workspace });
  drain = (): Promise<DrainView> => this.call("GET", "/admin/install/drain");
  setDrain = (on: boolean): Promise<DrainView> => this.call("PUT", "/admin/install/drain", {}, { on });
}
