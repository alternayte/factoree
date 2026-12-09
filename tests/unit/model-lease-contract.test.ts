import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import Fastify from "fastify";
import { expect, it } from "vitest";
import {
  brandRunId,
  brandServiceBindingName,
  SurrogateCredentialBroker,
} from "~/domain/security/surrogate-broker.js";
import { registerSurrogateGatewayRoutes } from "~/http/surrogate-gateway.routes.js";

const execFileAsync = promisify(execFile);

it("serves a model-only child through a lease, then refuses spent, expired and ended leases before forwarding", async () => {
  const provider = Fastify();
  const gateway = Fastify();
  const providerFixture = `not-a-provider-key:${randomUUID()}`;
  let upstreamCalls = 0;
  provider.post("/v1/messages", (request, reply) => {
    upstreamCalls++;
    return request.headers["x-api-key"] === providerFixture
      ? reply.send({ result: "local inference" })
      : reply.code(401).send();
  });

  let now = 1000;
  const broker = new SurrogateCredentialBroker({ clock: () => now });
  const bindingName = brandServiceBindingName("fixture-model");
  const runId = brandRunId("local-contract");
  const mint = () => broker.mintLease({
    runId, role: "implementer", bindingName,
    ttlMs: 100, spendCap: { maxRequests: 1, maxCostUsdMicros: 0 },
  }).surrogateToken;

  try {
    broker.registerBinding({
      bindingName,
      upstreamOrigin: await provider.listen({ host: "127.0.0.1", port: 0 }),
      credential: { kind: "header", headerName: "x-api-key", secretValue: providerFixture },
      policy: { allowedMethods: new Set(["POST"]), allowedPathPrefixes: ["/v1/messages"] },
    });
    registerSurrogateGatewayRoutes(gateway, broker);
    const origin = await gateway.listen({ host: "127.0.0.1", port: 0 });
    const path = `/surrogate/${bindingName}/v1/messages`;
    const lease = mint();

    // This child receives an explicit launch contract, not the operator's environment.
    const child = await execFileAsync(process.execPath, ["--input-type=module", "-e", `
      const response = await fetch(process.env.MODEL_ENDPOINT, {
        method: "POST",
        headers: { authorization: "Bearer " + process.env.RUN_LEASE },
        redirect: "error",
      });
      const { result } = await response.json();
      console.log(JSON.stringify({ status: response.status, result }));
    `], {
      env: { MODEL_ENDPOINT: origin + path, RUN_LEASE: lease },
      timeout: 5000,
    });
    expect(JSON.parse(child.stdout)).toEqual({ status: 200, result: "local inference" });
    expect(upstreamCalls).toBe(1);

    const status = async (token: string) => (await gateway.inject({
      method: "POST", url: path, headers: { authorization: `Bearer ${token}` },
    })).statusCode;
    expect(await status(lease)).toBe(429);
    const expires = mint();
    now += 100;
    expect(await status(expires)).toBe(401);
    const cancelled = mint();
    broker.revokeRun(runId);
    expect(await status(cancelled)).toBe(401);
    expect(upstreamCalls).toBe(1);
    const audit = JSON.stringify(broker.entries());
    for (const value of [providerFixture, lease, expires, cancelled]) {
      expect(audit.includes(value)).toBe(false);
    }
  } finally {
    try { await gateway.close(); } finally { await provider.close(); }
  }
});
