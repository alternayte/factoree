import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PrismaErrorWatchStore } from "~/persistence/prisma/error-watch.prisma.js";
import type { ErrorWatchScheduler } from "~/temporal/error-watch-schedule.js";
import type { Logger } from "~/telemetry/logger.js";

const PATH = "/webhooks/errors/:sourceId/:token";

export const newAlertToken = (): { token: string; sha256: string } => {
  const token = randomBytes(32).toString("base64url");
  return { token, sha256: alertTokenSha256(token) };
};

const alertTokenSha256 = (token: string): string => createHash("sha256").update(token, "utf8").digest("hex");

export const alertUrlOf = (publicUrl: string, sourceId: string, token: string): string => `${publicUrl.replace(/\/+$/, "")}/webhooks/errors/${sourceId}/${token}`;

/**
 * docs/specs/error-watch.md. The alert URL of an error source. A caller with its token starts a check
 * early, at most once in 5 minutes, and nothing else: Factoree reads no part of the body.
 */
export const registerErrorAlertRoutes = (
  app: FastifyInstance,
  dependencies: { errors: Pick<PrismaErrorWatchStore, "claimAlert">; scheduler: Pick<ErrorWatchScheduler, "checkNow"> | null; logger: Logger },
): void => {
  void app.register((scope, _options, done) => {
    // Every tool sends its own body, so no content type is refused and none is parsed.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", (_request, payload, parsed) => {
      payload.resume();
      parsed(null, undefined);
    });
    scope.post<{ Params: { sourceId: string; token: string } }>(PATH, { schema: { hide: true } }, async (request, reply) => {
      const claim = await dependencies.errors.claimAlert(request.params.sourceId, alertTokenSha256(request.params.token), new Date());
      if (claim.kind === "unauthorized") return reply.code(401).send({ error: "unauthorized" });
      if (claim.kind === "claimed") {
        if (dependencies.scheduler === null) return reply.code(503).send({ error: "this server starts no check" });
        try {
          await dependencies.scheduler.checkNow(claim.productId);
        } catch (error) {
          // The answer goes to the tool, so it names nothing of the install.
          dependencies.logger.warn("an alert started no error check", { product_id: claim.productId, source_id: request.params.sourceId, step: "error_watch", error: error instanceof Error ? error.message : String(error) });
          return reply.code(503).send({ error: "the check did not start" });
        }
        dependencies.logger.info("error check started by an alert", { product_id: claim.productId, source_id: request.params.sourceId, step: "error_watch" });
      }
      return reply.code(202).send({ started: claim.kind === "claimed" });
    });
    done();
  });
};
