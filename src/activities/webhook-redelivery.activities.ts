import { metrics } from "~/telemetry/metrics.js";
import type { Logger } from "~/telemetry/logger.js";
import { runGitHubRedeliveryPass, type GitHubRedeliveryPassResult } from "~/domain/webhooks/github-redelivery.js";
import type { AppWebhookDeliveries, WebhookHealthStore } from "~/domain/webhooks/webhook-health.js";
import { wakeOpenPullRequestWorkflows, type RereadWakeStore } from "~/domain/pull-requests/reread-wake.js";

export interface WebhookRedeliveryActivityDependencies {
  store: WebhookHealthStore;
  /** Null when the install settings hold no GitHub App. */
  deliveries: () => Promise<AppWebhookDeliveries | null>;
  logger: Logger;
  /** DI-21.267. The one wake-up of each open PR workflow from before `pr-reread`. */
  rereadWake?: {
    store: RereadWakeStore;
    signal: (workflowId: string) => Promise<"woken" | "gone">;
  };
}

/** docs/specs/webhook-recovery.md. The activity of the `github-redelivery` schedule. */
export const createWebhookRedeliveryActivities = (dependencies: WebhookRedeliveryActivityDependencies) => ({
  async redeliverGitHubWebhooks(): Promise<GitHubRedeliveryPassResult> {
    // DI-21.267. The wake-ups need no GitHub App, and a failure of them costs only them.
    if (dependencies.rereadWake !== undefined) {
      try {
        await wakeOpenPullRequestWorkflows({ ...dependencies.rereadWake, logger: dependencies.logger });
      } catch (error) {
        dependencies.logger.warn("the PR workflow wake-ups failed", { step: "pr_reread_wake", error: String(error) });
      }
    }
    return await runGitHubRedeliveryPass({
      store: dependencies.store,
      deliveries: dependencies.deliveries,
      logger: dependencies.logger,
      counted: (event, result) => metrics.webhookRedeliveries.inc({ event, result }),
    });
  },
});
