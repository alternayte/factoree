import type { Logger } from "~/telemetry/logger.js";
import {
  byGuid,
  decideRedelivery,
  MAX_DELIVERY_PAGES,
  newestOf,
  REDELIVERY_RETENTION_MS,
  REDELIVERY_WINDOW_MS,
  secretMismatch,
  type AppHookDelivery,
  type AppWebhookDeliveries,
  type WebhookHealthStore,
} from "./webhook-health.js";

export interface GitHubRedeliveryPassDependencies {
  store: WebhookHealthStore;
  /** Null when the install settings hold no GitHub App. */
  deliveries: () => Promise<AppWebhookDeliveries | null>;
  logger: Logger;
  /** DI-21.265. Counts one redelivery request by event and result. */
  counted: (event: string, result: "sent" | "refused") => void;
  now?: () => Date;
}

export interface GitHubRedeliveryPassResult {
  /** Why the pass sent nothing, or null when it ran. */
  skipped: "no_github_app" | "secret_mismatch" | null;
  read: number;
  failed: number;
  redelivered: number;
  skippedDeliveries: number;
  pages: number;
  /** True when the pass stopped at the page limit. */
  notRead: boolean;
}

/**
 * docs/specs/webhook-recovery.md, DI-21.261 to DI-21.263. One redelivery pass. It reads the App
 * webhook deliveries newest first, 100 a page, until it reaches the mark of the last pass, a
 * delivery older than 3 days, or 20 pages. It groups the attempts by GUID and redelivers each GUID
 * that `decideRedelivery` names. A redelivery enters the normal route with the same GUID, so a
 * handled event is not handled twice.
 */
export const runGitHubRedeliveryPass = async (dependencies: GitHubRedeliveryPassDependencies): Promise<GitHubRedeliveryPassResult> => {
  const now = dependencies.now?.() ?? new Date();
  const result: GitHubRedeliveryPassResult = { skipped: null, read: 0, failed: 0, redelivered: 0, skippedDeliveries: 0, pages: 0, notRead: false };
  const log = (message: string): void => {
    dependencies.logger.info(message, {
      step: "github_redelivery",
      read: result.read,
      failed: result.failed,
      redelivered: result.redelivered,
      skipped: result.skippedDeliveries,
      ...(result.skipped === null ? {} : { reason: result.skipped }),
    });
  };

  const api = await dependencies.deliveries();
  if (api === null) {
    result.skipped = "no_github_app";
    log("github redelivery pass sent nothing: the install settings hold no GitHub App");
    return result;
  }
  const facts = await dependencies.store.source("github");
  // DI-21.261. The same secret gives the same 401. The mark stays, so the first pass after the fix
  // reads the deliveries of the mismatch.
  if (secretMismatch(facts)) {
    result.skipped = "secret_mismatch";
    log("github redelivery pass sent nothing: the GitHub webhook secret does not match");
    return result;
  }

  const horizon = now.getTime() - REDELIVERY_WINDOW_MS;
  const mark = facts.redeliveryMark;
  const attempts: AppHookDelivery[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page = await api.page(cursor);
    result.pages += 1;
    let reached = false;
    for (const delivery of page.deliveries) {
      // DI-21.262. An attempt at the mark itself is read again: two deliveries of one second must
      // not fall between two passes. A GUID read twice is decided again, and the row keeps it once.
      if (delivery.deliveredAt.getTime() < horizon || (mark !== null && delivery.deliveredAt.getTime() < mark.getTime())) {
        reached = true;
        break;
      }
      attempts.push(delivery);
    }
    if (reached || page.next === null) break;
    if (result.pages >= MAX_DELIVERY_PAGES) {
      result.notRead = true;
      break;
    }
    cursor = page.next;
  }
  result.read = attempts.length;

  const groups = byGuid(attempts);
  const rows = new Map((await dependencies.store.redeliveries([...groups.keys()])).map((row) => [row.guid, row]));
  for (const [guid, group] of groups) {
    const row = rows.get(guid) ?? null;
    const newest = newestOf(group);
    const decision = decideRedelivery(group, row, now);
    if (decision.kind === "succeeded") {
      // A GUID Factoree redelivered keeps its result. A GUID that never failed needs no row.
      if (row !== null) await dependencies.store.saveRedelivery({ ...row, lastStatus: newest.statusCode, lastStatusAt: newest.deliveredAt });
      continue;
    }
    result.failed += 1;
    const failedAt = Math.min(row?.failedAt.getTime() ?? Number.POSITIVE_INFINITY, ...group.map((attempt) => attempt.deliveredAt.getTime()));
    const record = {
      guid,
      event: newest.event,
      action: newest.action,
      failedAt: new Date(failedAt),
      attempts: row?.attempts ?? 0,
      lastStatus: newest.statusCode,
      lastStatusAt: newest.deliveredAt,
      lastAttemptAt: row?.lastAttemptAt ?? null,
    };
    if (decision.kind === "skip") {
      result.skippedDeliveries += 1;
      await dependencies.store.saveRedelivery(record);
      continue;
    }
    // The attempt counts before the request, so a refused or lost request still counts toward the limit.
    const attemptAt = dependencies.now?.() ?? new Date();
    await dependencies.store.saveRedelivery({ ...record, attempts: record.attempts + 1, lastAttemptAt: attemptAt });
    try {
      await api.redeliver(decision.attemptId);
      result.redelivered += 1;
      dependencies.counted(newest.event, "sent");
    } catch (error) {
      result.skippedDeliveries += 1;
      dependencies.counted(newest.event, "refused");
      dependencies.logger.warn("GitHub refused a webhook redelivery", { step: "github_redelivery", guid, event: newest.event, error: String(error) });
    }
  }

  const newestRead = attempts.reduce<number | null>((max, attempt) => (max === null || attempt.deliveredAt.getTime() > max ? attempt.deliveredAt.getTime() : max), null);
  const nextMark = newestRead === null ? mark : new Date(Math.max(newestRead, mark?.getTime() ?? 0));
  await dependencies.store.passEnded({ at: now, mark: nextMark, notRead: result.notRead });
  await dependencies.store.prune(new Date(now.getTime() - REDELIVERY_RETENTION_MS));
  if (result.notRead) {
    dependencies.logger.warn("github redelivery pass stopped at the page limit, so older deliveries were not read", {
      step: "github_redelivery",
      pages: result.pages,
    });
  }
  log("github redelivery pass");
  return result;
};
