// Answers the few GitHub API reads that a page needs: the installations of the App, the repositories
// of each one, and the files that a setup reads hosts from. The GitHub API URL of the install points here.
import { createServer } from "node:http";
import { GITHUB_APP_EVENTS, GITHUB_APP_PERMISSIONS } from "~/adapters/github/app-manifest.js";
import { sha } from "./ids.js";

export const INSTALLATIONS = {
  /** It has accepted no `checks: write` yet, so the settings page names it. */
  acme: { id: "61204417", accountLogin: "acme" },
  alternayte: { id: "61204502", accountLogin: "alternayte" },
} as const;

const REPOSITORIES: Record<string, string[]> = {
  [INSTALLATIONS.acme.id]: ["acme/payments", "acme/shop-api", "acme/shop-web", "acme/storefront-theme", "acme/warehouse-sync"],
  [INSTALLATIONS.alternayte.id]: ["alternayte/anthology"],
};

/** The committed files that name hosts, for the derived hosts of a setup. */
const FILES: Record<string, Record<string, string>> = {
  "acme/warehouse-sync": {
    ".npmrc": "@acme:registry=https://npm.acme.example/\nalways-auth=true\n",
    "Dockerfile": "FROM registry.acme.example/base/node:24\nCOPY . /app\n",
    "package.json": '{ "name": "warehouse-sync", "private": true }\n',
  },
};

const installation = (id: string) => {
  const found = Object.values(INSTALLATIONS).find((entry) => entry.id === id);
  if (found === undefined) return null;
  const { checks, ...accepted } = GITHUB_APP_PERMISSIONS;
  return {
    id: Number(found.id),
    account: { login: found.accountLogin },
    permissions: found.id === INSTALLATIONS.acme.id ? { ...accepted, checks: "read" } : { ...accepted, checks },
    events: GITHUB_APP_EVENTS,
    html_url: `https://github.com/organizations/${found.accountLogin}/settings/installations/${found.id}`,
  };
};

const answer = (method: string, url: URL, token: string): { status: number; body: unknown } => {
  const [, first, second, third, fourth, ...rest] = url.pathname.split("/");
  if (first === "app" && second === "installations" && third !== undefined) {
    if (method === "POST") return { status: 201, body: { token: `installation-${third}`, expires_at: "2026-12-16T11:24:00Z" } };
    const body = installation(third);
    return body === null ? { status: 404, body: { message: "Not Found" } } : { status: 200, body };
  }
  if (first === "installation") {
    const names = REPOSITORIES[token.replace("installation-", "")] ?? [];
    return { status: 200, body: { repositories: names.map((name) => ({ full_name: name, default_branch: "main" })) } };
  }
  if (first === "repos") {
    const fullName = `${second}/${third}`;
    const files = FILES[fullName] ?? {};
    if (fourth === "commits") return { status: 200, body: { sha: sha(fullName) } };
    if (fourth === "git") {
      return { status: 200, body: { truncated: false, tree: Object.keys(files).map((path) => ({ type: "blob", path, sha: sha(path) })) } };
    }
    const content = files[rest.join("/")];
    if (fourth === "contents" && content !== undefined) {
      return { status: 200, body: { sha: sha(content), encoding: "base64", content: Buffer.from(content).toString("base64") } };
    }
  }
  return { status: 404, body: { message: "Not Found" } };
};

export const startGitHubStub = async (): Promise<{ url: string; close: () => Promise<void> }> => {
  const server = createServer((request, response) => {
    const token = (request.headers.authorization ?? "").replace(/^(Bearer|token) /, "");
    const { status, body } = answer(request.method ?? "GET", new URL(request.url ?? "/", "http://stub"), token);
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the GitHub stub has no port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};
