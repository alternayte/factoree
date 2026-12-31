import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  exchangeLinearCode,
  linearAcceptsToken,
  linearInstallUrl,
  listLinearPeople,
  listLinearTeams,
  readLinearOrganization,
  readLinearViewer,
} from "~/adapters/linear/linear-app-flows.js";
import { createLinearOAuthClient } from "~/adapters/linear/linear-oauth.js";

const AUTHORIZE_URL = "https://linear.fake.test/oauth/authorize";
const TOKEN_URL = "https://linear.fake.test/oauth/token";
const GRAPHQL_URL = "https://linear.fake.test/graphql";

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const mockFetch = (body: unknown, status = 200) =>
  vi.fn().mockImplementation(() => Promise.resolve(jsonResponse(body, status)));

describe("Linear app flow endpoints", () => {
  beforeEach(() => {
    vi.stubEnv("FACTOREE_LINEAR_AUTHORIZE_URL", AUTHORIZE_URL);
    vi.stubEnv("FACTOREE_LINEAR_TOKEN_URL", TOKEN_URL);
    vi.stubEnv("FACTOREE_LINEAR_GRAPHQL_URL", GRAPHQL_URL);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("opens the app install URL at FACTOREE_LINEAR_AUTHORIZE_URL", () => {
    const url = new URL(
      linearInstallUrl({
        clientId: "client-1",
        redirectUri: "https://factoree.example.test/api/linear/callback",
        state: "state-1",
      }),
    );

    expect(`${url.origin}${url.pathname}`).toBe(AUTHORIZE_URL);
    expect(url.searchParams.get("client_id")).toBe("client-1");
    expect(url.searchParams.get("state")).toBe("state-1");
  });

  it("exchanges an authorization code at FACTOREE_LINEAR_TOKEN_URL", async () => {
    const call = mockFetch({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600, scope: "read write" });

    const grant = await exchangeLinearCode(
      {
        clientId: "client-1",
        clientSecret: "secret-1",
        redirectUri: "https://factoree.example.test/api/linear/callback",
        code: "code-1",
      },
      call,
    );

    expect(call.mock.calls[0]?.[0]).toBe(TOKEN_URL);
    expect(grant.accessToken).toBe("access-1");
    expect(grant.refreshToken).toBe("refresh-1");
  });

  it("reads the organization, teams, people, viewer and token check at FACTOREE_LINEAR_GRAPHQL_URL", async () => {
    const organization = mockFetch({
      data: { organization: { id: "org-1", name: "Acme" }, viewer: { id: "app-user" } },
    });
    await readLinearOrganization("access-1", organization);
    expect(organization.mock.calls[0]?.[0]).toBe(GRAPHQL_URL);

    const teams = mockFetch({ data: { teams: { nodes: [{ id: "team-1", key: "FAC", name: "Factoree" }] } } });
    await listLinearTeams("access-1", teams);
    expect(teams.mock.calls[0]?.[0]).toBe(GRAPHQL_URL);

    const people = mockFetch({
      data: {
        users: {
          nodes: [
            { id: "user-1", admin: true, active: true },
            { id: "user-2", admin: false, active: false },
          ],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    });
    await expect(listLinearPeople("access-1", people)).resolves.toEqual([{ id: "user-1", admin: true }]);
    expect(people.mock.calls[0]?.[0]).toBe(GRAPHQL_URL);

    const viewer = mockFetch({
      data: {
        viewer: {
          id: "user-1",
          name: "Ada",
          email: "ada@example.test",
          avatarUrl: null,
          active: true,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
          admin: true,
          organization: { id: "org-1" },
        },
      },
    });
    await expect(readLinearViewer("access-1", viewer)).resolves.toMatchObject({ id: "user-1", organizationId: "org-1" });
    expect(viewer.mock.calls[0]?.[0]).toBe(GRAPHQL_URL);

    const accepts = mockFetch({ data: { viewer: { id: "user-1" } } });
    await expect(linearAcceptsToken("access-1", accepts)).resolves.toBe(true);
    expect(accepts.mock.calls[0]?.[0]).toBe(GRAPHQL_URL);
  });

  it("refreshes a token at FACTOREE_LINEAR_TOKEN_URL", async () => {
    const call = mockFetch({ access_token: "new-access", refresh_token: "refresh-2", expires_in: 3600 });
    const client = createLinearOAuthClient({
      clientId: "client-1",
      clientSecret: "secret-1",
      fetch: call,
    });

    const refreshed = await client.refresh("refresh-1");

    expect(call.mock.calls[0]?.[0]).toBe(TOKEN_URL);
    expect(refreshed.accessToken).toBe("new-access");
  });
});
