import { metrics } from "~/telemetry/metrics.js";
import type { Logger } from "~/telemetry/logger.js";
import { runGitHubRedeliveryPass, type GitHubRedeliveryPassResult } from "~/domain/webhooks/github-redelivery.js";
import type { AppWebhookDeliveries, WebhookHealthStore } from "~/domain/webhooks/webhook-health.js";

export interface WebhookRedeliveryActivityDependencies {
  store: WebhookHealthStore;
  /** Null when the install settings hold no GitHub App. */
  deliveries: () => Promise<AppWebhookDeliveries | null>;
  logger: Logger;
}

/** docs/specs/webhook-recovery.md. The activity of the `github-redelivery` schedule. */
export const createWebhookRedeliveryActivities = (dependencies: WebhookRedeliveryActivityDependencies) => ({
  async redeliverGitHubWebhooks(): Promise<GitHubRedeliveryPassResult> {
    return await runGitHubRedeliveryPass({
      store: dependencies.store,
      deliveries: dependencies.deliveries,
      logger: dependencies.logger,
      counted: (event, result) => metrics.webhookRedeliveries.inc({ event, result }),
    });
  },
});
