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
import { createLinearIssues } from "~/adapters/linear/linear-issues.js";
import { createLinearIssueStatus } from "~/adapters/linear/linear-issue-status.js";
import { createLinearWorkItemReader } from "~/adapters/linear/linear-work-item-content.js";

const AUTHORIZE_URL = "https://linear.fake.test/oauth/authorize";
const TOKEN_URL = "https://linear.fake.test/oauth/token";
const GRAPHQL_URL = "https://linear.fake.test/graphql";
const PRODUCTION_AUTHORIZE_URL = "https://linear.app/oauth/authorize";
const PRODUCTION_TOKEN_URL = "https://api.linear.app/oauth/token";
const PRODUCTION_GRAPHQL_URL = "https://api.linear.app/graphql";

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
  it("sends every Linear issue GraphQL request to FACTOREE_LINEAR_GRAPHQL_URL", async () => {
    const createdIssue = {
      id: "issue-1",
      identifier: "FAC-1",
      url: "https://linear.app/acme/issue/FAC-1",
    };
    const delegatedCall = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ data: { viewer: { id: "app-user" } } }))
      .mockResolvedValueOnce(jsonResponse({ data: { issueCreate: { success: true, issue: createdIssue } } }));

    const issues = createLinearIssues("access-1", delegatedCall);
    await expect(
      issues.createDelegatedIssue({
        teamId: "team-1",
        title: "Add the endpoint",
        description: "Details",
      }),
    ).resolves.toMatchObject({ id: "issue-1" });
    expect(delegatedCall).toHaveBeenCalledTimes(2);
    for (const [url] of delegatedCall.mock.calls) expect(url).toBe(GRAPHQL_URL);

    const labeledCall = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ data: { issue: null } }))
      .mockResolvedValueOnce(jsonResponse({ data: { issueLabels: { nodes: [] } } }))
      .mockResolvedValueOnce(jsonResponse({ data: { issueLabelCreate: { success: true, issueLabel: { id: "label-1" } } } }))
      .mockResolvedValueOnce(jsonResponse({ data: { issueCreate: { success: true, issue: createdIssue } } }));
    const labeledIssues = createLinearIssues("access-1", labeledCall);
    await expect(
      labeledIssues.createIssue({
        id: "issue-uuid",
        teamId: "team-1",
        title: "Add the endpoint",
        description: "Details",
        delegate: false,
        labels: ["risk:high"],
      }),
    ).resolves.toMatchObject({ id: "issue-1" });
    expect(labeledCall).toHaveBeenCalledTimes(4);
    for (const [url] of labeledCall.mock.calls) expect(url).toBe(GRAPHQL_URL);

    const commentCall = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ data: { comment: null } }))
      .mockResolvedValueOnce(jsonResponse({ data: { commentCreate: { success: true } } }));
    await createLinearIssues("access-1", commentCall).comment({ id: "comment-uuid", issueId: "issue-1", body: "hello" });
    expect(commentCall).toHaveBeenCalledTimes(2);
    for (const [url] of commentCall.mock.calls) expect(url).toBe(GRAPHQL_URL);
  });

  it("sends Linear issue-status GraphQL requests to FACTOREE_LINEAR_GRAPHQL_URL", async () => {
    const state = { id: "state-1", name: "Todo", type: "unstarted", position: 1 };
    const call = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ data: { issue: { state, team: { states: { nodes: [state] } } } } }),
      )
      .mockResolvedValueOnce(jsonResponse({ data: { issueUpdate: { success: true } } }))
      .mockResolvedValueOnce(jsonResponse({ data: { attachmentCreate: { success: true } } }));

    const status = createLinearIssueStatus("access-1", call);
    await expect(status.read("issue-1")).resolves.toMatchObject({ state: { id: "state-1" } });
    await status.move("issue-1", "state-2");
    await status.attachPullRequest("issue-1", { url: "https://github.com/acme/repo/pull/1", title: "PR", subtitle: "run" });

    expect(call).toHaveBeenCalledTimes(3);
    for (const [url] of call.mock.calls) expect(url).toBe(GRAPHQL_URL);
  });

  it("sends Linear work-item GraphQL requests to FACTOREE_LINEAR_GRAPHQL_URL and keeps image downloads on the image URL", async () => {
    const imageUrl = "https://uploads.linear.app/org/image.png";
    const call = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          data: {
            issue: {
              comments: {
                nodes: [
                  {
                    id: "comment-1",
                    body: "hello",
                    createdAt: "2026-01-01T00:00:00.000Z",
                    parent: null,
                    agentSession: null,
                    botActor: null,
                    user: { name: "Ada", displayName: "Ada", app: false },
                    externalUser: null,
                  },
                ],
                pageInfo: { hasNextPage: false, endCursor: null },
              },
            },
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          data: { issue: { identifier: "FAC-1", title: "Fix it", description: "Details" } },
        }),
      )
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "Content-Type": "image/png" } }));

    const reader = createLinearWorkItemReader("access-1", call);
    await expect(reader.comments("issue-1")).resolves.toHaveLength(1);
    await expect(reader.issue("FAC-1")).resolves.toMatchObject({ title: "FAC-1 Fix it" });
    await expect(reader.downloadImage(imageUrl, 1024)).resolves.toEqual(new Uint8Array([1, 2, 3]));

    expect(call.mock.calls[0]?.[0]).toBe(GRAPHQL_URL);
    expect(call.mock.calls[1]?.[0]).toBe(GRAPHQL_URL);
    expect(call.mock.calls[2]?.[0]).toBe(imageUrl);
  });
});

const defaultEndpointCases: Array<[string, string | undefined]> = [
  ["unset", undefined],
  ["empty", ""],
];

describe.each(defaultEndpointCases)("Linear app flow endpoints when the variables are %s", (_label, value) => {
  beforeEach(() => {
    vi.stubEnv("FACTOREE_LINEAR_AUTHORIZE_URL", value);
    vi.stubEnv("FACTOREE_LINEAR_TOKEN_URL", value);
    vi.stubEnv("FACTOREE_LINEAR_GRAPHQL_URL", value);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("uses the production Linear addresses in the setup flows", async () => {
    const install = new URL(
      linearInstallUrl({
        clientId: "client-1",
        redirectUri: "https://factoree.example.test/api/linear/callback",
        state: "state-1",
      }),
    );
    expect(`${install.origin}${install.pathname}`).toBe(PRODUCTION_AUTHORIZE_URL);
    expect(install.searchParams.get("state")).toBe("state-1");

    const exchange = mockFetch({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600, scope: "read" });
    await exchangeLinearCode(
      {
        clientId: "client-1",
        clientSecret: "secret-1",
        redirectUri: "https://factoree.example.test/api/linear/callback",
        code: "code-1",
      },
      exchange,
    );
    expect(exchange.mock.calls[0]?.[0]).toBe(PRODUCTION_TOKEN_URL);

    const organization = mockFetch({ data: { organization: { id: "org-1", name: "Acme" }, viewer: { id: "app-user" } } });
    await readLinearOrganization("access-1", organization);
    expect(organization.mock.calls[0]?.[0]).toBe(PRODUCTION_GRAPHQL_URL);

    const accepts = mockFetch({ data: { viewer: { id: "user-1" } } });
    await expect(linearAcceptsToken("access-1", accepts)).resolves.toBe(true);
    expect(accepts.mock.calls[0]?.[0]).toBe(PRODUCTION_GRAPHQL_URL);

    const refresh = mockFetch({ access_token: "new-access", refresh_token: "refresh-2", expires_in: 3600 });
    await createLinearOAuthClient({ clientId: "client-1", clientSecret: "secret-1", fetch: refresh }).refresh("refresh-1");
    expect(refresh.mock.calls[0]?.[0]).toBe(PRODUCTION_TOKEN_URL);

    const issuesCall = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ data: { viewer: { id: "app-user" } } }))
      .mockResolvedValueOnce(
        jsonResponse({
          data: {
            issueCreate: {
              success: true,
              issue: { id: "issue-1", identifier: "FAC-1", url: "https://linear.app/acme/issue/FAC-1" },
            },
          },
        }),
      );
    await createLinearIssues("access-1", issuesCall).createDelegatedIssue({
      teamId: "team-1",
      title: "Add the endpoint",
      description: "Details",
    });
    for (const [url] of issuesCall.mock.calls) expect(url).toBe(PRODUCTION_GRAPHQL_URL);

    const state = { id: "state-1", name: "Todo", type: "unstarted", position: 1 };
    const statusCall = mockFetch({ data: { issue: { state, team: { states: { nodes: [state] } } } } });
    await createLinearIssueStatus("access-1", statusCall).read("issue-1");
    expect(statusCall.mock.calls[0]?.[0]).toBe(PRODUCTION_GRAPHQL_URL);

    const contentCall = mockFetch({
      data: {
        issue: {
          comments: {
            nodes: [],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      },
    });
    await createLinearWorkItemReader("access-1", contentCall).comments("issue-1");
    expect(contentCall.mock.calls[0]?.[0]).toBe(PRODUCTION_GRAPHQL_URL);
  });
});
