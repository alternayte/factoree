import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  FAILURE_WINDOW_MS,
  linearSilent,
  REDELIVERY_WINDOW_MS,
  secretMismatch,
  type WebhookHealthStore,
  type WebhookRedeliveryRecord,
} from "~/domain/webhooks/webhook-health.js";
import { schemaOf, SESSION_SECURITY, useSchemasAsDocumentation } from "../openapi.js";

/** The most failures and redeliveries the page lists. */
const LIST_LIMIT = 50;

const failedDeliverySchema = z.object({
  guid: z.string(),
  event: z.string(),
  action: z.string().nullable(),
  failedAt: z.string(),
  /** The status code of the newest attempt. 0 means GitHub got no answer. */
  lastStatus: z.number().int(),
  attempts: z.number().int(),
});

const redeliverySchema = z.object({
  guid: z.string(),
  event: z.string(),
  action: z.string().nullable(),
  attempts: z.number().int(),
  lastAttemptAt: z.string(),
  /** The status code Factoree answered the last redelivery with, or null while GitHub has not reported it. */
  result: z.number().int().nullable(),
});

export const webhookHealthSchema = z.object({
  github: z.object({
    lastAcceptedAt: z.string().nullable(),
    lastUnauthorizedAt: z.string().nullable(),
    secretMismatch: z.boolean(),
    lastPassAt: z.string().nullable(),
    /** The time of the last pass that stopped at the page limit, while it is inside the failure window. */
    deliveriesNotReadAt: z.string().nullable(),
    failed: z.array(failedDeliverySchema),
    redeliveries: z.array(redeliverySchema),
  }),
  linear: z.object({
    lastAcceptedAt: z.string().nullable(),
    lastUnauthorizedAt: z.string().nullable(),
    secretMismatch: z.boolean(),
    /** DI-21.256. True when no Linear delivery arrived for 24 hours. */
    silent: z.boolean(),
  }),
});

const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString());

const resultOf = (row: WebhookRedeliveryRecord): number | null =>
  row.lastAttemptAt !== null && row.lastStatusAt.getTime() >= row.lastAttemptAt.getTime() ? row.lastStatus : null;

/**
 * docs/specs/webhook-recovery.md. Webhook health of Install settings: per source the last accepted
 * delivery and the secret mismatch state, for GitHub the failed deliveries of the last 24 hours and
 * each redelivery with its result, and for Linear the warning after 24 hours with no delivery.
 */
export const registerWebhookHealthRoutes = (app: FastifyInstance, dependencies: { store: WebhookHealthStore; now?: () => Date }): void => {
  useSchemasAsDocumentation(app);
  app.get(
    "/admin/install/webhook-health",
    {
      schema: {
        tags: ["install"],
        operationId: "getWebhookHealth",
        summary: "Read the webhook health",
        description: "Answers the last accepted delivery of GitHub and Linear, and the failed deliveries of GitHub.",
        security: SESSION_SECURITY,
        response: { 200: schemaOf(webhookHealthSchema) },
      },
    },
    async (): Promise<z.infer<typeof webhookHealthSchema>> => {
      const now = dependencies.now?.() ?? new Date();
      const [github, linear, failed, redeliveries] = await Promise.all([
        dependencies.store.source("github"),
        dependencies.store.source("linear"),
        dependencies.store.failedSince(new Date(now.getTime() - FAILURE_WINDOW_MS), LIST_LIMIT),
        dependencies.store.redeliveredSince(new Date(now.getTime() - REDELIVERY_WINDOW_MS), LIST_LIMIT),
      ]);
      const notRead = github.deliveriesNotReadAt !== null && now.getTime() - github.deliveriesNotReadAt.getTime() < FAILURE_WINDOW_MS;
      return {
        github: {
          lastAcceptedAt: iso(github.lastAcceptedAt),
          lastUnauthorizedAt: iso(github.lastUnauthorizedAt),
          secretMismatch: secretMismatch(github),
          lastPassAt: iso(github.lastPassAt),
          deliveriesNotReadAt: notRead ? iso(github.deliveriesNotReadAt) : null,
          failed: failed.map((row) => ({
            guid: row.guid,
            event: row.event,
            action: row.action,
            failedAt: row.failedAt.toISOString(),
            lastStatus: row.lastStatus,
            attempts: row.attempts,
          })),
          redeliveries: redeliveries.flatMap((row) =>
            row.lastAttemptAt === null
              ? []
              : [{ guid: row.guid, event: row.event, action: row.action, attempts: row.attempts, lastAttemptAt: row.lastAttemptAt.toISOString(), result: resultOf(row) }],
          ),
        },
        linear: {
          lastAcceptedAt: iso(linear.lastAcceptedAt),
          lastUnauthorizedAt: iso(linear.lastUnauthorizedAt),
          secretMismatch: secretMismatch(linear),
          silent: linearSilent(linear, now),
        },
      };
    },
  );
};
