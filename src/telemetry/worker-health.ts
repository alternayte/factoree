import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Registry } from "prom-client";
import type { Logger } from "./logger.js";

/**
 * docs/specs/worker-health-and-metrics.md. The Temporal worker state can stay RUNNING while its polls
 * fail, so a background check calls Temporal GetSystemInfo every 15 seconds with a 5-second deadline.
 * The worker is live while its state is RUNNING and the last good check is at most 60 seconds old.
 */
export const TEMPORAL_CHECK_INTERVAL_MS = 15_000;
export const TEMPORAL_CHECK_DEADLINE_MS = 5_000;
export const TEMPORAL_CHECK_MAX_AGE_MS = 60_000;

export interface WorkerHealthDependencies {
  /** The Temporal worker state, as `Worker.getState()` answers it. */
  workerState: () => string;
  /** One Temporal round trip that must end by the deadline. */
  checkTemporal: (deadline: Date) => Promise<unknown>;
  /** One PostgreSQL round trip, `SELECT 1`. */
  checkDatabase: () => Promise<unknown>;
  registry: Registry;
  logger: Logger;
  now?: () => number;
}

export interface WorkerHealth {
  /** Runs one Temporal check now. The interval calls it too. */
  checkTemporal(): Promise<void>;
  live(): boolean;
  ready(): Promise<boolean>;
  /** Listens on all interfaces and starts the Temporal check. Answers the bound port. */
  start(port: number): Promise<number>;
  stop(): Promise<void>;
}

const send = (response: ServerResponse, status: number, body: string, contentType = "application/json"): void => {
  response.writeHead(status, { "content-type": contentType });
  response.end(body);
};

export const createWorkerHealth = (dependencies: WorkerHealthDependencies): WorkerHealth => {
  const now = dependencies.now ?? Date.now;
  let lastGoodCheck: number | undefined;
  let failing = false;
  let timer: NodeJS.Timeout | undefined;
  let server: Server | undefined;

  const checkTemporal = async (): Promise<void> => {
    try {
      await dependencies.checkTemporal(new Date(now() + TEMPORAL_CHECK_DEADLINE_MS));
      lastGoodCheck = now();
      if (failing) dependencies.logger.info("the worker reaches Temporal again", { step: "health" });
      failing = false;
    } catch (error) {
      // One line per outage, not one per check.
      if (!failing) dependencies.logger.warn("the worker cannot reach Temporal", { step: "health", error: String(error) });
      failing = true;
    }
  };

  const live = (): boolean =>
    dependencies.workerState() === "RUNNING" && lastGoodCheck !== undefined && now() - lastGoodCheck <= TEMPORAL_CHECK_MAX_AGE_MS;

  // PostgreSQL is not part of liveness: a database outage must not restart every worker at once.
  const ready = async (): Promise<boolean> => {
    if (!live()) return false;
    try {
      await dependencies.checkDatabase();
      return true;
    } catch {
      return false;
    }
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const path = (request.url ?? "/").split("?")[0];
    if (request.method !== "GET") return send(response, 405, JSON.stringify({ status: "method_not_allowed" }));
    if (path === "/healthz") {
      return live() ? send(response, 200, JSON.stringify({ status: "ok" })) : send(response, 503, JSON.stringify({ status: "not_live" }));
    }
    if (path === "/readyz") {
      return (await ready()) ? send(response, 200, JSON.stringify({ status: "ready" })) : send(response, 503, JSON.stringify({ status: "not_ready" }));
    }
    // No auth: the port is on no Service, no ingress and no published compose port.
    if (path === "/metrics") return send(response, 200, await dependencies.registry.metrics(), dependencies.registry.contentType);
    send(response, 404, JSON.stringify({ status: "not_found" }));
  };

  return {
    checkTemporal,
    live,
    ready,
    async start(port) {
      server = createServer((request, response) => {
        handle(request, response).catch((error: unknown) => {
          dependencies.logger.error("the worker health request failed", { step: "health", error: String(error) });
          if (!response.headersSent) send(response, 500, JSON.stringify({ status: "error" }));
          else response.end();
        });
      });
      const listening = server;
      await new Promise<void>((resolve, reject) => {
        listening.once("error", reject);
        listening.listen(port, () => {
          listening.off("error", reject);
          resolve();
        });
      });
      void checkTemporal();
      timer = setInterval(() => void checkTemporal(), TEMPORAL_CHECK_INTERVAL_MS);
      timer.unref();
      const address = listening.address();
      return typeof address === "object" && address !== null ? address.port : port;
    },
    async stop() {
      if (timer !== undefined) clearInterval(timer);
      const closing = server;
      server = undefined;
      if (closing === undefined) return;
      closing.closeAllConnections();
      await new Promise<void>((resolve) => closing.close(() => resolve()));
    },
  };
};
