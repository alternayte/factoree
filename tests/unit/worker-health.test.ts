import { afterEach, describe, expect, it } from "vitest";
import { Counter, Registry } from "prom-client";
import { createLogger } from "~/telemetry/logger.js";
import { Redactor } from "~/telemetry/redaction.js";
import { createWorkerHealth, TEMPORAL_CHECK_MAX_AGE_MS, type WorkerHealth } from "~/telemetry/worker-health.js";

// docs/specs/worker-health-and-metrics.md. A lost Temporal must restart the worker, and a lost
// PostgreSQL must only take it out of readiness. A human checks this only by stopping each service.
describe("worker health", () => {
  let health: WorkerHealth | undefined;
  afterEach(async () => {
    await health?.stop();
    health = undefined;
  });

  const setup = async (options: { state?: string; temporalUp?: boolean; databaseUp?: boolean } = {}) => {
    const world = { clock: 1_000_000, state: options.state ?? "RUNNING", temporalUp: options.temporalUp ?? true, databaseUp: options.databaseUp ?? true };
    const registry = new Registry();
    new Counter({ name: "factoree_test_total", help: "test", registers: [registry] }).inc();
    const redactor = new Redactor();
    health = createWorkerHealth({
      workerState: () => world.state,
      checkTemporal: () => (world.temporalUp ? Promise.resolve() : Promise.reject(new Error("UNAVAILABLE"))),
      checkDatabase: () => (world.databaseUp ? Promise.resolve() : Promise.reject(new Error("connection refused"))),
      registry,
      logger: createLogger({ level: "error", redactor, sink: () => undefined }),
      now: () => world.clock,
    });
    const port = await health.start(0);
    await health.checkTemporal();
    const status = async (path: string) => (await fetch(`http://127.0.0.1:${port}${path}`)).status;
    return { world, port, status, health };
  };

  it("answers 200 on both probes while the worker runs and reaches Temporal and PostgreSQL", async () => {
    const { status } = await setup();
    expect(await status("/healthz")).toBe(200);
    expect(await status("/readyz")).toBe(200);
  });

  it("answers 503 on both probes once the last good Temporal check is older than 60 seconds", async () => {
    const { world, status, health: started } = await setup();
    world.temporalUp = false;
    world.clock += TEMPORAL_CHECK_MAX_AGE_MS;
    await started.checkTemporal();
    expect(await status("/healthz")).toBe(200);
    world.clock += 1;
    expect(await status("/healthz")).toBe(503);
    expect(await status("/readyz")).toBe(503);
    world.temporalUp = true;
    await started.checkTemporal();
    expect(await status("/healthz")).toBe(200);
  });

  it("answers 503 while the Temporal worker state is not RUNNING", async () => {
    const { status } = await setup({ state: "INITIALIZED" });
    expect(await status("/healthz")).toBe(503);
    expect(await status("/readyz")).toBe(503);
  });

  it("keeps /healthz at 200 and answers /readyz 503 when PostgreSQL is down", async () => {
    const { status } = await setup({ databaseUp: false });
    expect(await status("/healthz")).toBe(200);
    expect(await status("/readyz")).toBe(503);
  });

  it("serves the registry on /metrics with no auth", async () => {
    const { port } = await setup();
    const response = await fetch(`http://127.0.0.1:${port}/metrics`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(await response.text()).toContain("factoree_test_total 1");
  });
});
