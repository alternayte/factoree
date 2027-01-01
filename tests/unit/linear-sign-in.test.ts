import { afterEach, describe, expect, it, vi } from "vitest";
import type { FactoreePrismaClient } from "~/persistence/prisma/client.js";
import { createAuth } from "~/http/auth/auth.js";
import type { Logger } from "~/telemetry/logger.js";

const AUTHORIZE_URL = "https://linear.fake.test/oauth/authorize";
const TOKEN_URL = "https://linear.fake.test/oauth/token";
const GRAPHQL_URL = "https://linear.fake.test/graphql";
const PRODUCTION_AUTHORIZE_URL = "https://linear.app/oauth/authorize";
const PRODUCTION_TOKEN_URL = "https://api.linear.app/oauth/token";
const PRODUCTION_GRAPHQL_URL = "https://api.linear.app/graphql";
const MASTER_KEY = "3f9a1c7e52b04d86a1e9c3f7b2d50e48".repeat(2);

const logger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => logger,
};

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const fakePrisma = () => {
  const upsert = vi.fn().mockResolvedValue({});
  const prisma = {
    tenant: { findUnique: vi.fn().mockResolvedValue({ id: "tenant-1" }) },
    linearMember: { upsert, deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
  } as unknown as FactoreePrismaClient;
  return { prisma, upsert };
};

const authWithLinear = () => {
  const { prisma, upsert } = fakePrisma();
  const auth = createAuth({
    prisma,
    publicUrl: "https://factoree.example.test",
    masterKey: MASTER_KEY,
    linear: { clientId: "client-1", clientSecret: "secret-1" },
    logger,
  });
  return { auth, upsert };
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Linear sign-in endpoints", () => {
  it("redirects sign-in to FACTOREE_LINEAR_AUTHORIZE_URL", async () => {
    vi.stubEnv("FACTOREE_LINEAR_AUTHORIZE_URL", AUTHORIZE_URL);
    const { auth } = authWithLinear();
    const context = await auth.$context;
    const provider = context.socialProviders.find((entry) => entry.id === "linear");
    expect(provider).toBeDefined();

    const url = await provider!.createAuthorizationURL({
      state: "state-1",
      codeVerifier: "verifier-1",
      redirectURI: "https://factoree.example.test/api/auth/callback/linear",
    });

    expect(`${url.origin}${url.pathname}`).toBe(AUTHORIZE_URL);
  });

  it("exchanges the sign-in code and refreshes tokens at FACTOREE_LINEAR_TOKEN_URL", async () => {
    vi.stubEnv("FACTOREE_LINEAR_TOKEN_URL", TOKEN_URL);
    const { auth } = authWithLinear();
    const context = await auth.$context;
    const provider = context.socialProviders.find((entry) => entry.id === "linear");
    expect(provider).toBeDefined();

    const call = vi.fn().mockImplementation(() =>
      Promise.resolve(
        jsonResponse({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600, token_type: "Bearer", scope: "read" }),
      ),
    );
    vi.stubGlobal("fetch", call);

    const tokens = await provider!.validateAuthorizationCode({
      code: "code-1",
      redirectURI: "https://factoree.example.test/api/auth/callback/linear",
    });
    expect(String(call.mock.calls[0]?.[0])).toBe(TOKEN_URL);
    expect(tokens?.accessToken).toBe("access-1");

    call.mockClear();
    const refreshed = await provider!.refreshAccessToken?.("refresh-1");
    expect(String(call.mock.calls[0]?.[0])).toBe(TOKEN_URL);
    expect(refreshed?.accessToken).toBe("access-1");
  });

  it("reads the sign-in viewer profile at FACTOREE_LINEAR_GRAPHQL_URL", async () => {
    vi.stubEnv("FACTOREE_LINEAR_GRAPHQL_URL", GRAPHQL_URL);
    const { auth, upsert } = authWithLinear();
    const context = await auth.$context;
    const provider = context.socialProviders.find((entry) => entry.id === "linear");
    expect(provider).toBeDefined();

    const call = vi.fn().mockImplementation(() =>
      Promise.resolve(
        jsonResponse({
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
        }),
      ),
    );
    vi.stubGlobal("fetch", call);

    const profile = await provider!.getUserInfo({ accessToken: "access-1" });

    expect(String(call.mock.calls[0]?.[0])).toBe(GRAPHQL_URL);
    expect(profile?.user).toMatchObject({ name: "Ada", email: "ada@example.test" });
    expect(upsert).toHaveBeenCalled();
  });
});

const defaultEndpointCases: Array<[string, string | undefined]> = [
  ["unset", undefined],
  ["empty", ""],
];

describe.each(defaultEndpointCases)("Linear sign-in endpoints when the variables are %s", (_label, value) => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("uses the production Linear addresses for authorize, token and viewer", async () => {
    vi.stubEnv("FACTOREE_LINEAR_AUTHORIZE_URL", value);
    vi.stubEnv("FACTOREE_LINEAR_TOKEN_URL", value);
    vi.stubEnv("FACTOREE_LINEAR_GRAPHQL_URL", value);
    const { auth, upsert } = authWithLinear();
    const context = await auth.$context;
    const provider = context.socialProviders.find((entry) => entry.id === "linear");
    expect(provider).toBeDefined();

    const authorizeUrl = await provider!.createAuthorizationURL({
      state: "state-1",
      codeVerifier: "verifier-1",
      redirectURI: "https://factoree.example.test/api/auth/callback/linear",
    });
    expect(`${authorizeUrl.origin}${authorizeUrl.pathname}`).toBe(PRODUCTION_AUTHORIZE_URL);

    const tokenCall = vi.fn().mockImplementation(() =>
      Promise.resolve(
        jsonResponse({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600, token_type: "Bearer", scope: "read" }),
      ),
    );
    vi.stubGlobal("fetch", tokenCall);

    const tokens = await provider!.validateAuthorizationCode({
      code: "code-1",
      redirectURI: "https://factoree.example.test/api/auth/callback/linear",
    });
    expect(String(tokenCall.mock.calls[0]?.[0])).toBe(PRODUCTION_TOKEN_URL);
    expect(tokens?.accessToken).toBe("access-1");

    tokenCall.mockClear();
    const refreshed = await provider!.refreshAccessToken?.("refresh-1");
    expect(String(tokenCall.mock.calls[0]?.[0])).toBe(PRODUCTION_TOKEN_URL);
    expect(refreshed?.accessToken).toBe("access-1");

    const viewerCall = vi.fn().mockImplementation(() =>
      Promise.resolve(
        jsonResponse({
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
        }),
      ),
    );
    vi.stubGlobal("fetch", viewerCall);

    const profile = await provider!.getUserInfo({ accessToken: "access-1" });

    expect(String(viewerCall.mock.calls[0]?.[0])).toBe(PRODUCTION_GRAPHQL_URL);
    expect(profile?.user).toMatchObject({ name: "Ada", email: "ada@example.test" });
    expect(upsert).toHaveBeenCalled();
  });
});
