import { describe, expect, it } from "vitest";
import { linearAuthorizeUrl, linearGraphqlUrl, linearTokenUrl, loadEnv, loadRotationEnv, masterKeysOf } from "~/config/env.js";

const base = {
  FACTOREE_DATABASE_URL: "postgresql://factoree:factoree@localhost:5432/factoree",
  FACTOREE_MASTER_KEY: "3f9a1c7e52b04d86a1e9c3f7b2d50e48".repeat(2),
  FACTOREE_PUBLIC_URL: "https://factoree.example.com/",
};

describe("loadEnv", () => {
  it("applies the documented defaults", () => {
    const env = loadEnv(base);
    expect(env.FACTOREE_TEMPORAL_ADDRESS).toBe("localhost:7233");
    expect(env.FACTOREE_TEMPORAL_NAMESPACE).toBe("default");
    expect(env.FACTOREE_TEMPORAL_TASK_QUEUE).toBe("factoree");
    expect(env.FACTOREE_PORT).toBe(3000);
    expect(env.FACTOREE_LOG_LEVEL).toBe("info");
    // docs/specs/s3-object-store.md. Unset, so the Evidence store choice in Install settings decides.
    expect(env.FACTOREE_EVIDENCE_STORAGE).toBeUndefined();
  });

  it("trims a trailing slash of the public URL, because every webhook and callback URL appends a path", () => {
    expect(loadEnv(base).FACTOREE_PUBLIC_URL).toBe("https://factoree.example.com");
  });

  it("rejects a missing database URL, master key or public URL", () => {
    expect(() => loadEnv({ ...base, FACTOREE_DATABASE_URL: undefined })).toThrow();
    expect(() => loadEnv({ ...base, FACTOREE_MASTER_KEY: undefined })).toThrow();
    expect(() => loadEnv({ ...base, FACTOREE_PUBLIC_URL: undefined })).toThrow();
  });

  it("rejects a master key that is not 32 bytes of hexadecimal", () => {
    expect(() => loadEnv({ ...base, FACTOREE_MASTER_KEY: "abc" })).toThrow();
  });

  it("refuses the placeholder master key of .env.example", () => {
    expect(() => loadEnv({ ...base, FACTOREE_MASTER_KEY: "0".repeat(64) })).toThrow(/placeholder/);
  });

  it("reads no setting that moved to the database, so an old value cannot shadow the UI", () => {
    const env = loadEnv({
      ...base,
      GITHUB_APP_ID: "123456",
      LINEAR_WEBHOOK_SECRET: "webhook-secret",
      SANDBOX_ADAPTER: "kiln",
      KILN_API_KEY: "kiln-key",
      OPENCODE_MODEL: "deepseek/deepseek-flash",
    });
    expect(Object.keys(env).every((key) => key.startsWith("FACTOREE_"))).toBe(true);
  });

  it("keeps the production Linear endpoints when the URL variables are unset", () => {
    const env = loadEnv(base);
    expect(env.FACTOREE_LINEAR_AUTHORIZE_URL).toBe("https://linear.app/oauth/authorize");
    expect(env.FACTOREE_LINEAR_TOKEN_URL).toBe("https://api.linear.app/oauth/token");
    expect(env.FACTOREE_LINEAR_GRAPHQL_URL).toBe("https://api.linear.app/graphql");
  });

  it("reads the Linear endpoint URLs from the environment", () => {
    const env = loadEnv({
      ...base,
      FACTOREE_LINEAR_AUTHORIZE_URL: "https://linear.test/oauth/authorize",
      FACTOREE_LINEAR_TOKEN_URL: "https://linear.test/oauth/token",
      FACTOREE_LINEAR_GRAPHQL_URL: "https://linear.test/graphql",
    });
    expect(env.FACTOREE_LINEAR_AUTHORIZE_URL).toBe("https://linear.test/oauth/authorize");
    expect(env.FACTOREE_LINEAR_TOKEN_URL).toBe("https://linear.test/oauth/token");
    expect(env.FACTOREE_LINEAR_GRAPHQL_URL).toBe("https://linear.test/graphql");
  });

  it("trims a trailing space on the Linear endpoint URLs in loadEnv and in the getters", () => {
    const source = {
      ...base,
      FACTOREE_LINEAR_AUTHORIZE_URL: "https://linear.test/oauth/authorize ",
      FACTOREE_LINEAR_TOKEN_URL: "https://linear.test/oauth/token ",
      FACTOREE_LINEAR_GRAPHQL_URL: "https://linear.test/graphql ",
    };
    const env = loadEnv(source);
    expect(env.FACTOREE_LINEAR_AUTHORIZE_URL).toBe("https://linear.test/oauth/authorize");
    expect(env.FACTOREE_LINEAR_TOKEN_URL).toBe("https://linear.test/oauth/token");
    expect(env.FACTOREE_LINEAR_GRAPHQL_URL).toBe("https://linear.test/graphql");
    expect(linearAuthorizeUrl(source)).toBe(env.FACTOREE_LINEAR_AUTHORIZE_URL);
    expect(linearTokenUrl(source)).toBe(env.FACTOREE_LINEAR_TOKEN_URL);
    expect(linearGraphqlUrl(source)).toBe(env.FACTOREE_LINEAR_GRAPHQL_URL);
  });

  it("refuses an invalid Linear endpoint URL in loadEnv and in the getters", () => {
    expect(() => loadEnv({ ...base, FACTOREE_LINEAR_AUTHORIZE_URL: "not a url" })).toThrow();
    expect(() => loadEnv({ ...base, FACTOREE_LINEAR_TOKEN_URL: "not a url" })).toThrow();
    expect(() => loadEnv({ ...base, FACTOREE_LINEAR_GRAPHQL_URL: "not a url" })).toThrow();
    expect(() => linearAuthorizeUrl({ FACTOREE_LINEAR_AUTHORIZE_URL: "not a url" })).toThrow();
    expect(() => linearTokenUrl({ FACTOREE_LINEAR_TOKEN_URL: "not a url" })).toThrow();
    expect(() => linearGraphqlUrl({ FACTOREE_LINEAR_GRAPHQL_URL: "not a url" })).toThrow();
  });

  it("accepts the filesystem and s3 evidence stores and rejects an unknown one", () => {
    expect(loadEnv({ ...base, FACTOREE_EVIDENCE_STORAGE: "filesystem" }).FACTOREE_EVIDENCE_STORAGE).toBe("filesystem");
    expect(loadEnv({ ...base, FACTOREE_EVIDENCE_STORAGE: "s3" }).FACTOREE_EVIDENCE_STORAGE).toBe("s3");
    expect(() => loadEnv({ ...base, FACTOREE_EVIDENCE_STORAGE: "gcs" })).toThrow();
  });

  // docs/specs/operations-and-key-rotation.md. Compose passes an empty FACTOREE_MASTER_KEY_PREVIOUS
  // when the operator set none, and that must start the API with one key.
  it("reads an empty old key as unset, and refuses an old key equal to the current key", () => {
    expect(masterKeysOf(loadEnv({ ...base, FACTOREE_MASTER_KEY_PREVIOUS: "" }))).toEqual([base.FACTOREE_MASTER_KEY]);
    const previous = "b".repeat(64);
    expect(masterKeysOf(loadEnv({ ...base, FACTOREE_MASTER_KEY_PREVIOUS: previous }))).toEqual([base.FACTOREE_MASTER_KEY, previous]);
    expect(() => loadEnv({ ...base, FACTOREE_MASTER_KEY_PREVIOUS: base.FACTOREE_MASTER_KEY.toUpperCase() })).toThrow(/equals/);
    expect(() => loadRotationEnv({ ...base, FACTOREE_MASTER_KEY_PREVIOUS: "" })).toThrow(/FACTOREE_MASTER_KEY_PREVIOUS/);
    expect(loadRotationEnv({ ...base, FACTOREE_MASTER_KEY_PREVIOUS: previous }).FACTOREE_MASTER_KEY_PREVIOUS).toBe(previous);
  });
});
