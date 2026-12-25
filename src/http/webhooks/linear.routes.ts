import type { FastifyInstance } from "fastify";
import { verifyLinearSignature } from "~/adapters/linear/webhook-verifier.js";
import { agentSessionEventSchema } from "~/adapters/linear/webhook-schemas.js";
import type { DelegationService } from "~/domain/runs/delegation-service.js";
import type { Logger } from "~/telemetry/logger.js";
import type { WebhookDeliveryRecorder } from "~/domain/webhooks/webhook-recorder.js";

export const registerLinearWebhookRoutes = (
  app: FastifyInstance,
  dependencies: {
    /** docs/specs/release-0-1-0.md. The webhook secret of the Linear app, read for each delivery. */
    secret: () => Promise<string | null>;
    delegation: DelegationService;
    logger: Logger;
    /** docs/specs/webhook-recovery.md, DI-21.253. The last accepted delivery and the last 401. */
    webhookHealth?: Pick<WebhookDeliveryRecorder, "accepted" | "unauthorized">;
  },
): void => {
  app.post("/webhooks/linear", async (request, reply) => {
    // The JSON content type parser always stores the exact bytes. Reconstructing the body
    // would verify the signature against bytes Linear did not sign, so reject instead.
    const rawBody = request.rawBody;
    if (!rawBody) {
      dependencies.logger.warn("rejected Linear webhook", { step: "receive", reason: "missing_raw_body" });
      return reply.code(400).send({ error: "missing_raw_body" });
    }
    const parsedBody = request.body as { webhookTimestamp?: number; webhookId?: string } | undefined;

    const secret = await dependencies.secret();
    if (secret === null) {
      dependencies.logger.warn("rejected Linear webhook", { step: "receive", reason: "no_webhook_secret" });
      return reply.code(503).send({ error: "the install settings hold no Linear webhook secret" });
    }
    const verified = verifyLinearSignature({
      rawBody,
      signature: request.headers["linear-signature"] as string | undefined,
      secret,
      ...(parsedBody?.webhookTimestamp === undefined ? {} : { timestampMs: parsedBody.webhookTimestamp }),
    });
    if (!verified.ok) {
      dependencies.logger.warn("rejected Linear webhook", { step: "receive", reason: verified.reason });
      // A stale timestamp has a valid signature. The clock or the delivery is late, not the secret wrong.
      if (verified.reason !== "stale_timestamp") await dependencies.webhookHealth?.unauthorized("linear");
      return reply.code(401).send({ error: verified.reason });
    }
    await dependencies.webhookHealth?.accepted("linear");

    const parsed = agentSessionEventSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(202).send({ status: "ignored", reason: "unsupported payload" });

    const deliveryId =
      (request.headers["linear-delivery"] as string | undefined) ??
      parsedBody?.webhookId ??
      `${parsed.data.agentSession.id}:${parsed.data.action}:${parsedBody?.webhookTimestamp ?? 0}`;

    const outcome = await dependencies.delegation.handleAgentSessionEvent(parsed.data, deliveryId);
    return reply.code(202).send(outcome);
  });
};
