import type { Logger } from "~/telemetry/logger.js";
import type { WebhookHealthStore, WebhookSourceName } from "./webhook-health.js";

/** docs/specs/webhook-recovery.md. A write per delivery is waste. */
const WRITE_INTERVAL_MS = 60_000;

/**
 * docs/specs/webhook-recovery.md, DI-21.253. The webhook route writes the time of the last accepted
 * delivery per source, and the time of the last 401, each at most once a minute. A write of one
 * kind is never held back after a write of the other kind, so the secret mismatch state is always
 * the order of the two last facts. A failed write costs only the fact: the delivery goes on.
 */
export class WebhookDeliveryRecorder {
  private readonly written = new Map<string, number>();

  constructor(
    private readonly dependencies: {
      store: Pick<WebhookHealthStore, "accepted" | "unauthorized">;
      logger: Logger;
      now?: () => number;
    },
  ) {}

  async accepted(source: WebhookSourceName): Promise<void> {
    await this.write(source, "accepted", "unauthorized");
  }

  async unauthorized(source: WebhookSourceName): Promise<void> {
    await this.write(source, "unauthorized", "accepted");
  }

  private async write(source: WebhookSourceName, kind: "accepted" | "unauthorized", other: "accepted" | "unauthorized"): Promise<void> {
    const now = this.dependencies.now?.() ?? Date.now();
    const last = this.written.get(`${source}:${kind}`);
    const lastOther = this.written.get(`${source}:${other}`);
    if (last !== undefined && now - last < WRITE_INTERVAL_MS && (lastOther === undefined || lastOther < last)) return;
    this.written.set(`${source}:${kind}`, now);
    try {
      await this.dependencies.store[kind](source, new Date(now));
    } catch (error) {
      this.written.delete(`${source}:${kind}`);
      this.dependencies.logger.warn("the webhook health fact was not written", { step: "webhook_health", source, fact: kind, error: String(error) });
    }
  }
}
