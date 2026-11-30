import { describe, expect, it } from "vitest";
import { runGitHubRedeliveryPass } from "~/domain/webhooks/github-redelivery.js";
import { wakeOpenPullRequestWorkflows } from "~/domain/pull-requests/reread-wake.js";
import type {
  AppHookDelivery,
  AppWebhookDeliveries,
  WebhookHealthStore,
  WebhookRedeliveryRecord,
  WebhookSourceFacts,
} from "~/domain/webhooks/webhook-health.js";
import type { Logger } from "~/telemetry/logger.js";

const logger: Logger = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined, child: () => logger };

const NOW = new Date("2026-11-30T12:00:00Z");
const minutesAgo = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000);

class MemoryStore implements WebhookHealthStore {
  facts: WebhookSourceFacts = { lastAcceptedAt: null, lastUnauthorizedAt: null, redeliveryMark: null, lastPassAt: null, deliveriesNotReadAt: null, recordingSince: null };
  readonly rows = new Map<string, WebhookRedeliveryRecord>();
  source(): Promise<WebhookSourceFacts> {
    return Promise.resolve(this.facts);
  }
  accepted(): Promise<void> {
    return Promise.resolve();
  }
  unauthorized(): Promise<void> {
    return Promise.resolve();
  }
  passEnded(input: { at: Date; mark: Date | null; notRead: boolean }): Promise<void> {
    this.facts = { ...this.facts, lastPassAt: input.at, redeliveryMark: input.mark, ...(input.notRead ? { deliveriesNotReadAt: input.at } : {}) };
    return Promise.resolve();
  }
  redeliveries(guids: readonly string[]): Promise<WebhookRedeliveryRecord[]> {
    return Promise.resolve(guids.flatMap((guid) => (this.rows.has(guid) ? [this.rows.get(guid) as WebhookRedeliveryRecord] : [])));
  }
  saveRedelivery(record: WebhookRedeliveryRecord): Promise<void> {
    this.rows.set(record.guid, record);
    return Promise.resolve();
  }
  failedSince(): Promise<WebhookRedeliveryRecord[]> {
    return Promise.resolve([]);
  }
  redeliveredSince(): Promise<WebhookRedeliveryRecord[]> {
    return Promise.resolve([]);
  }
  prune(): Promise<number> {
    return Promise.resolve(0);
  }
}

let nextId = 1;
const attempt = (guid: string, at: Date, statusCode: number, redelivery = false): AppHookDelivery => ({
  id: nextId++,
  guid,
  deliveredAt: at,
  redelivery,
  statusCode,
  event: "pull_request",
  action: "closed",
});

/** Serves the attempts newest first in pages of `size`, as GitHub does, and records each redelivery. */
const github = (attempts: AppHookDelivery[], size = 100) => {
  const sorted = [...attempts].sort((left, right) => right.deliveredAt.getTime() - left.deliveredAt.getTime());
  const redelivered: number[] = [];
  let pagesRead = 0;
  const api: AppWebhookDeliveries = {
    page: (cursor) => {
      pagesRead += 1;
      const start = cursor === null ? 0 : Number(cursor);
      const next = start + size < sorted.length ? String(start + size) : null;
      return Promise.resolve({ deliveries: sorted.slice(start, start + size), next });
    },
    redeliver: (id) => {
      redelivered.push(id);
      return Promise.resolve();
    },
  };
  return { api, redelivered, pages: () => pagesRead };
};

const pass = (store: MemoryStore, api: AppWebhookDeliveries | null, counted: string[] = []) =>
  runGitHubRedeliveryPass({ store, deliveries: () => Promise.resolve(api), logger, counted: (event, result) => counted.push(`${event}:${result}`), now: () => NOW });

/** docs/specs/webhook-recovery.md, DI-21.254. */
describe("the GitHub redelivery pass", () => {
  it("redelivers each GUID with no 2xx attempt once, newest attempt, and counts it", async () => {
    const store = new MemoryStore();
    const failedTwice = [attempt("lost", minutesAgo(30), 502), attempt("lost", minutesAgo(20), 0)];
    const recovered = [attempt("recovered", minutesAgo(25), 500), attempt("recovered", minutesAgo(10), 200, true)];
    const fine = attempt("fine", minutesAgo(5), 202);
    const { api, redelivered } = github([...failedTwice, ...recovered, fine]);
    const counted: string[] = [];

    const result = await pass(store, api, counted);

    expect(redelivered).toEqual([failedTwice[1]?.id]);
    expect(counted).toEqual(["pull_request:sent"]);
    expect(result).toMatchObject({ read: 5, failed: 1, redelivered: 1, skippedDeliveries: 0, notRead: false });
    expect(store.rows.get("lost")).toMatchObject({ attempts: 1, lastAttemptAt: NOW, failedAt: minutesAgo(30), lastStatus: 0 });
    expect(store.rows.has("fine")).toBe(false);
    expect(store.facts.redeliveryMark).toEqual(minutesAgo(5));
  });

  it("stops at the mark, waits for the result of its redelivery, and stops after 3 redeliveries", async () => {
    const store = new MemoryStore();
    store.facts.redeliveryMark = minutesAgo(60);
    store.rows.set("waiting", { guid: "waiting", event: "pull_request", action: "closed", failedAt: minutesAgo(70), attempts: 1, lastStatus: 500, lastStatusAt: minutesAgo(70), lastAttemptAt: minutesAgo(50) });
    store.rows.set("spent", { guid: "spent", event: "pull_request", action: "closed", failedAt: minutesAgo(200), attempts: 3, lastStatus: 500, lastStatusAt: minutesAgo(40), lastAttemptAt: minutesAgo(45) });
    const old = attempt("before-mark", minutesAgo(90), 500);
    // The attempt of "waiting" is older than the redelivery Factoree sent, so its result has not arrived.
    const { api, redelivered } = github([old, attempt("waiting", minutesAgo(55), 500), attempt("spent", minutesAgo(40), 500, true)]);

    const result = await pass(store, api);

    expect(redelivered).toEqual([]);
    expect(result).toMatchObject({ read: 2, failed: 2, redelivered: 0, skippedDeliveries: 2 });
    expect(store.rows.get("spent")?.attempts).toBe(3);
  });

  it("sends no redelivery of a GUID 3 days old", async () => {
    const store = new MemoryStore();
    store.rows.set("old", { guid: "old", event: "push", action: null, failedAt: minutesAgo(3 * 24 * 60 + 1), attempts: 1, lastStatus: 500, lastStatusAt: minutesAgo(30), lastAttemptAt: minutesAgo(31) });
    const { api, redelivered } = github([attempt("old", minutesAgo(30), 500, true)]);
    await pass(store, api);
    expect(redelivered).toEqual([]);
  });

  it("reads at most 20 pages, moves the mark and records the unread gap", async () => {
    const store = new MemoryStore();
    const attempts = Array.from({ length: 25 }, (_, index) => attempt(`ok-${String(index)}`, minutesAgo(index + 1), 200));
    const { api, pages } = github(attempts, 1);
    const result = await pass(store, api);
    expect(pages()).toBe(20);
    expect(result.notRead).toBe(true);
    expect(store.facts.deliveriesNotReadAt).toEqual(NOW);
    expect(store.facts.redeliveryMark).toEqual(minutesAgo(1));
  });

  it("sends nothing in the secret mismatch state or with no GitHub App", async () => {
    const store = new MemoryStore();
    store.facts.lastAcceptedAt = minutesAgo(30);
    store.facts.lastUnauthorizedAt = minutesAgo(10);
    const { api, redelivered, pages } = github([attempt("lost", minutesAgo(5), 401)]);
    expect((await pass(store, api)).skipped).toBe("secret_mismatch");
    expect(pages()).toBe(0);
    expect(redelivered).toEqual([]);
    expect(store.facts.redeliveryMark).toBeNull();
    expect((await pass(new MemoryStore(), null)).skipped).toBe("no_github_app");
  });
});

/** DI-21.259. Each open PR workflow gets one wake-up, and a failed signal is sent again by the next pass. */
describe("the wake-up of open PR workflows", () => {
  it("marks a woken or ended workflow once, and keeps a failed one for the next pass", async () => {
    const unwoken = new Map([
      ["pr-1", "pr:t:a#1"],
      ["pr-2", "pr:t:a#2"],
      ["pr-3", "pr:t:a#3"],
    ]);
    const store = {
      listUnwoken: () => Promise.resolve([...unwoken].map(([id, workflowId]) => ({ id, workflowId }))),
      markWoken: (id: string) => {
        unwoken.delete(id);
        return Promise.resolve();
      },
    };
    const signalled: string[] = [];
    const signal = (workflowId: string): Promise<"woken" | "gone"> => {
      signalled.push(workflowId);
      if (workflowId.endsWith("#2")) return Promise.resolve("gone");
      if (workflowId.endsWith("#3") && signalled.length <= 3) return Promise.reject(new Error("Temporal is unreachable"));
      return Promise.resolve("woken");
    };
    expect(await wakeOpenPullRequestWorkflows({ store, signal, logger })).toEqual({ woken: 1, gone: 1, failed: 1 });
    expect(await wakeOpenPullRequestWorkflows({ store, signal, logger })).toEqual({ woken: 1, gone: 0, failed: 0 });
    expect(await wakeOpenPullRequestWorkflows({ store, signal, logger })).toEqual({ woken: 0, gone: 0, failed: 0 });
    expect(signalled).toEqual(["pr:t:a#1", "pr:t:a#2", "pr:t:a#3", "pr:t:a#3"]);
  });
});
