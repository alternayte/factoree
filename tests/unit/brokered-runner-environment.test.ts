import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildBrokeredRunnerEnvironment } from "~/domain/security/brokered-runner-environment.js";
import {
  brandRunId,
  brandServiceBindingName,
  SurrogateCredentialBroker,
  type OutboundProxyAttempt,
} from "~/domain/security/surrogate-broker.js";

const SCOPE = { runId: brandRunId("run-projection"), role: "implementer" } as const;
const OPTIONS = {
  gatewayOrigin: "http://gateway.internal:8080",
  ttlMs: 60_000,
  spendCap: { maxRequests: 10, maxCostUsdMicros: 1_000_000 },
} as const;

const attempt = (token: string, overrides: Partial<OutboundProxyAttempt> = {}): OutboundProxyAttempt => ({
  bindingName: brandServiceBindingName("anthropic"),
  presentedToken: token,
  method: "POST",
  rawPathWithQuery: "/v1/messages",
  incomingHeaders: { "x-api-key": token },
  ...overrides,
});

describe("buildBrokeredRunnerEnvironment", () => {
  it("replaces a bearer model credential with a surrogate and points the base URL at the gateway", () => {
    const realToken = `sk-ant-${randomUUID()}`;
    const broker = new SurrogateCredentialBroker();
    const { environment, leases } = buildBrokeredRunnerEnvironment(
      { ANTHROPIC_AUTH_TOKEN: realToken, GOPROXY: "https://proxy.example" },
      SCOPE,
      broker,
      OPTIONS,
    );

    const [lease] = leases;
    if (lease === undefined) throw new Error("expected a lease");
    expect(environment["ANTHROPIC_AUTH_TOKEN"]).toMatch(/^fct_surr_/);
    expect(environment["ANTHROPIC_BASE_URL"]).toBe("http://gateway.internal:8080/surrogate/anthropic");
    expect(environment["GOPROXY"]).toBe("https://proxy.example");
    expect(JSON.stringify(environment)).not.toContain(realToken);

    const decision = broker.authorizeAndInject(attempt(lease.surrogateToken));
    expect(decision.allowed).toBe(true);
    if (decision.allowed) {
      expect(decision.upstreamUrl).toBe("https://api.anthropic.com/v1/messages");
      expect(decision.sanitizedHeaders["authorization"]).toBe(`Bearer ${realToken}`);
    }
  });

  it("injects an x-api-key credential as a header and forwards to a custom base URL origin", () => {
    const realKey = `sk-ant-${randomUUID()}`;
    const broker = new SurrogateCredentialBroker();
    const { environment, leases } = buildBrokeredRunnerEnvironment(
      { ANTHROPIC_API_KEY: realKey, ANTHROPIC_BASE_URL: "https://proxy.models.internal/base" },
      SCOPE,
      broker,
      OPTIONS,
    );

    const [lease] = leases;
    if (lease === undefined) throw new Error("expected a lease");
    expect(environment["ANTHROPIC_API_KEY"]).toMatch(/^fct_surr_/);
    expect(JSON.stringify(environment)).not.toContain(realKey);

    const decision = broker.authorizeAndInject(attempt(lease.surrogateToken));
    expect(decision.allowed).toBe(true);
    if (decision.allowed) {
      expect(decision.upstreamUrl).toBe("https://proxy.models.internal/v1/messages");
      expect(decision.sanitizedHeaders["x-api-key"]).toBe(realKey);
    }
  });

  it("replaces both credential variables with the surrogate, preferring the bearer token upstream", () => {
    const realBearer = `sk-ant-${randomUUID()}`;
    const realApiKey = `sk-ant-${randomUUID()}`;
    const broker = new SurrogateCredentialBroker();
    const { environment } = buildBrokeredRunnerEnvironment(
      { ANTHROPIC_AUTH_TOKEN: realBearer, ANTHROPIC_API_KEY: realApiKey },
      SCOPE,
      broker,
      OPTIONS,
    );

    expect(environment["ANTHROPIC_AUTH_TOKEN"]).toMatch(/^fct_surr_/);
    expect(environment["ANTHROPIC_API_KEY"]).toBe(environment["ANTHROPIC_AUTH_TOKEN"]);
    const serialized = JSON.stringify(environment);
    expect(serialized).not.toContain(realBearer);
    expect(serialized).not.toContain(realApiKey);
  });

  it("leaves an environment without a model credential untouched and mints no lease", () => {
    const broker = new SurrogateCredentialBroker();
    const input = { GOPROXY: "https://proxy.example", LANG: "C.UTF-8" };
    const { environment, leases } = buildBrokeredRunnerEnvironment(input, SCOPE, broker, OPTIONS);
    expect(leases).toHaveLength(0);
    expect(environment).toEqual(input);
  });
});
