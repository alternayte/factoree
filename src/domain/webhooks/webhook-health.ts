/**
 * docs/specs/webhook-recovery.md. The facts Webhook health shows per source, and the GitHub
 * redelivery pass. Factoree asks GitHub which App webhook deliveries failed and has GitHub send
 * each one again through the normal route.
 */

export type WebhookSourceName = "github" | "linear";

export interface WebhookSourceFacts {
  lastAcceptedAt: Date | null;
  lastUnauthorizedAt: Date | null;
  /** github only. The newest `delivered_at` the last redelivery pass read. */
  redeliveryMark: Date | null;
  lastPassAt: Date | null;
  /** github only. The time of the last pass that stopped at the page limit. */
  deliveriesNotReadAt: Date | null;
  /**
   * DI-21.267. When the install started to record this source: the release that brought webhook
   * health, or the row's first write. Null when no row exists.
   */
  recordingSince: Date | null;
}

/** One failed GUID and the redeliveries Factoree sent of it (DI-21.254). */
export interface WebhookRedeliveryRecord {
  guid: string;
  event: string;
  action: string | null;
  failedAt: Date;
  attempts: number;
  lastStatus: number;
  lastStatusAt: Date;
  lastAttemptAt: Date | null;
}

export interface WebhookHealthStore {
  source(name: WebhookSourceName): Promise<WebhookSourceFacts>;
  /** Writes the time of the last accepted delivery. */
  accepted(name: WebhookSourceName, at: Date): Promise<void>;
  /** Writes the time of the last 401. */
  unauthorized(name: WebhookSourceName, at: Date): Promise<void>;
  /** Writes the end of a redelivery pass on the `github` row. */
  passEnded(input: { at: Date; mark: Date | null; notRead: boolean }): Promise<void>;
  redeliveries(guids: readonly string[]): Promise<WebhookRedeliveryRecord[]>;
  saveRedelivery(record: WebhookRedeliveryRecord): Promise<void>;
  /** The failed GUIDs of the window, newest first. */
  failedSince(since: Date, limit: number): Promise<WebhookRedeliveryRecord[]>;
  /** The GUIDs Factoree redelivered in the window, newest attempt first. */
  redeliveredSince(since: Date, limit: number): Promise<WebhookRedeliveryRecord[]>;
  /** Deletes the rows whose newest fact is older than the time. */
  prune(before: Date): Promise<number>;
}

/**
 * DI-21.253. A source is in the secret mismatch state when its last 401 is newer than its last
 * accepted delivery. The same secret gives the same 401, so a redelivery would fail too.
 */
export const secretMismatch = (facts: Pick<WebhookSourceFacts, "lastAcceptedAt" | "lastUnauthorizedAt">): boolean =>
  facts.lastUnauthorizedAt !== null && (facts.lastAcceptedAt === null || facts.lastUnauthorizedAt.getTime() > facts.lastAcceptedAt.getTime());

/** GitHub redelivers a delivery for 3 days only. */
export const REDELIVERY_WINDOW_MS = 3 * 24 * 60 * 60_000;
/** A pass reads at most this many pages of 100 deliveries. */
export const MAX_DELIVERY_PAGES = 20;
/** Factoree sends at most this many redeliveries of one GUID. */
export const MAX_REDELIVERIES = 3;
/** DI-21.255. Webhook health lists the failures of this window. */
export const FAILURE_WINDOW_MS = 24 * 60 * 60_000;
/** DI-21.256. The fallback of the Linear part: no Linear delivery for this long warns. */
export const LINEAR_SILENCE_MS = 24 * 60 * 60_000;

/**
 * DI-21.267. Linear is silent when the later of its last accepted delivery and the start of the
 * recording is at least `LINEAR_SILENCE_MS` ago. An install just upgraded has recorded no delivery
 * yet, and that alone is no silence.
 */
export const linearSilent = (facts: Pick<WebhookSourceFacts, "lastAcceptedAt" | "recordingSince">, now: Date): boolean => {
  const times = [facts.lastAcceptedAt, facts.recordingSince].filter((time): time is Date => time !== null).map((time) => time.getTime());
  if (times.length === 0) return false;
  return now.getTime() - Math.max(...times) >= LINEAR_SILENCE_MS;
};
/** DI-21.254. A row whose newest fact is older than this is deleted by a pass. */
export const REDELIVERY_RETENTION_MS = 7 * 24 * 60 * 60_000;

/** One entry of `GET /app/hook/deliveries`: one attempt of one delivery. */
export interface AppHookDelivery {
  /** The id of the attempt. The redelivery endpoint takes it. */
  id: number;
  /** Constant across the redeliveries of one delivery, and the `X-GitHub-Delivery` header. */
  guid: string;
  deliveredAt: Date;
  redelivery: boolean;
  /** 0 when GitHub got no answer. */
  statusCode: number;
  event: string;
  action: string | null;
}

/** `GET /app/hook/deliveries` and `POST /app/hook/deliveries/{id}/attempts`, with the App JWT. */
export interface AppWebhookDeliveries {
  /** One page of 100, newest first. `next` is the cursor of the next page, or null after the last. */
  page(cursor: string | null): Promise<{ deliveries: AppHookDelivery[]; next: string | null }>;
  redeliver(attemptId: number): Promise<void>;
}

const isSuccess = (statusCode: number): boolean => statusCode >= 200 && statusCode < 300;

/** What a pass does with one GUID. */
export type RedeliveryDecision =
  | { kind: "succeeded" }
  | { kind: "redeliver"; attemptId: number }
  | { kind: "skip"; reason: "too_old" | "attempt_limit" | "awaiting_result" };

/**
 * docs/specs/webhook-recovery.md, DI-21.254. Decides one GUID from the attempts of it that a pass
 * read and the row of an earlier pass. A GUID is redelivered when no attempt read has a 2xx status,
 * it is less than 3 days old, Factoree sent fewer than 3 redeliveries of it, and the result of the
 * last redelivery Factoree sent has arrived: no attempt read is older than that redelivery.
 */
export const decideRedelivery = (attempts: readonly AppHookDelivery[], row: WebhookRedeliveryRecord | null, now: Date): RedeliveryDecision => {
  if (attempts.some((attempt) => isSuccess(attempt.statusCode))) return { kind: "succeeded" };
  const newest = newestOf(attempts);
  const firstFailedAt = Math.min(row?.failedAt.getTime() ?? Number.POSITIVE_INFINITY, ...attempts.map((attempt) => attempt.deliveredAt.getTime()));
  if (now.getTime() - firstFailedAt >= REDELIVERY_WINDOW_MS) return { kind: "skip", reason: "too_old" };
  if ((row?.attempts ?? 0) >= MAX_REDELIVERIES) return { kind: "skip", reason: "attempt_limit" };
  if (row?.lastAttemptAt != null && newest.deliveredAt.getTime() < row.lastAttemptAt.getTime()) return { kind: "skip", reason: "awaiting_result" };
  return { kind: "redeliver", attemptId: newest.id };
};

export const newestOf = (attempts: readonly AppHookDelivery[]): AppHookDelivery =>
  attempts.reduce((newest, attempt) => (attempt.deliveredAt.getTime() > newest.deliveredAt.getTime() ? attempt : newest));

/** Groups the attempts of a pass by GUID, in the order the pass read them. */
export const byGuid = (attempts: readonly AppHookDelivery[]): Map<string, AppHookDelivery[]> => {
  const groups = new Map<string, AppHookDelivery[]>();
  for (const attempt of attempts) {
    const group = groups.get(attempt.guid);
    if (group === undefined) groups.set(attempt.guid, [attempt]);
    else group.push(attempt);
  }
  return groups;
};
