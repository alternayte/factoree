import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerGitHubWebhookRoutes } from "~/http/webhooks/github.routes.js";
import { PullRequestEventRouter, type PullRequestSignal } from "~/domain/pull-requests/pull-request-router.js";
import { PullRequestCloseHandler } from "~/domain/runs/pull-request-close.js";
import { PrismaPullRequestStore } from "~/persistence/prisma/pull-request-store.prisma.js";
import { PrismaWebhookLog } from "~/persistence/prisma/webhook-log.prisma.js";
import { createPrismaClient, type FactoreePrismaClient } from "~/persistence/prisma/client.js";
import type { DiscoveryService } from "~/domain/products/discovery-service.js";
import type { TenantRegistry } from "~/domain/products/tenant-registry.js";
import type { Logger } from "~/telemetry/logger.js";
import { seedTenantProjectAndRun, startDatabase } from "./support/database.js";

const logger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => logger,
};

const HEAD = "a".repeat(40);
const INSTALLATION = { id: 42, account: { login: "acme" } };
const REPOSITORY = { full_name: "acme/api", default_branch: "main" };

let database: { url: string; stop: () => Promise<void> };
let prisma: FactoreePrismaClient;
let tenantId: string;
/** While true, every dependency the route calls fails. */
let failing = true;
const signals: PullRequestSignal[] = [];
const syncs: string[] = [];
let app: FastifyInstance;

const fail = (what: string): Error => new Error(`${what} is unreachable`);

beforeAll(async () => {
  database = await startDatabase();
  prisma = createPrismaClient(database.url);
  const seeded = await seedTenantProjectAndRun(prisma);
  tenantId = seeded.tenantId;
  const repository = await prisma.repository.create({
    data: { tenantId, productId: seeded.productId, fullName: "acme/api", configSha: "c", githubInstallationId: "42" },
  });
  const pullRequests = new PrismaPullRequestStore(prisma);
  // Pull request 12 is open, with its head at HEAD and its base at main. Pull request 7 has no record.
  await pullRequests.recordPublished({
    tenantId,
    runId: seeded.runId,
    repositoryId: repository.id,
    number: 12,
    url: "https://github.com/acme/api/pull/12",
    headBranch: "factoree/run-1",
    headSha: HEAD,
    baseBranch: "main",
    autonomyLevel: "L3",
    baseSha: "base-1",
  });

  const router = new PullRequestEventRouter({
    pullRequests,
    signal: (input) => {
      if (failing) return Promise.reject(fail("Temporal"));
      signals.push(input);
      return Promise.resolve();
    },
    logger,
  });
  const close = new PullRequestCloseHandler({
    webhookLog: new PrismaWebhookLog(prisma),
    runs: {
      closePullRequest: () => (failing ? Promise.reject(fail("the run store")) : Promise.resolve(null)),
      setIssueState: () => Promise.reject(new Error("not used")),
      findById: () => Promise.reject(new Error("not used")),
    },
    issues: () => Promise.reject(new Error("not used")),
    respond: () => Promise.reject(new Error("not used")),
    logger,
  });
  const failingDiscovery = {
    syncRepository: () => Promise.reject(fail("GitHub")),
    markAbsent: () => Promise.reject(fail("the repository store")),
  };

  app = Fastify({ logger: false });
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (request, body, done) => {
    const buffer = body as Buffer;
    (request as unknown as { rawBody?: Buffer }).rawBody = buffer;
    done(null, JSON.parse(buffer.toString("utf8")) as unknown);
  });
  registerGitHubWebhookRoutes(app, {
    discovery: failingDiscovery as unknown as DiscoveryService,
    tenants: { findByGitHubInstallation: () => Promise.resolve({ id: tenantId, linearWorkspaceId: "ws", name: "Acme" }) } as unknown as TenantRegistry,
    verifySignature: () => true,
    startInstallationSync: (input) => {
      if (failing) return Promise.reject(fail("Temporal"));
      syncs.push(input.githubInstallationId);
      return Promise.resolve();
    },
    recordPullRequestPreview: () => (failing ? Promise.reject(fail("Linear")) : Promise.resolve(true)),
    logger,
    pullRequestClosed: (input) => close.handle(input),
    pullRequestEvents: router,
    factoreeAppSlug: () => Promise.resolve("factoree"),
  });
});

afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
  await database.stop();
});

const comment = { id: 5, body: "Please rename it.", html_url: null, user: { login: "dana", type: "User" } };

/** One delivery per GitHub event kind of `src/http/webhooks/github.routes.ts`. */
const DELIVERIES: Array<{ event: string; payload: Record<string, unknown>; took: () => boolean }> = [
  {
    event: "pull_request",
    payload: { action: "synchronize", number: 12, before: "b", pull_request: { head: { sha: HEAD }, base: { ref: "main" } }, repository: REPOSITORY, installation: INSTALLATION },
    took: () => signals.some((signal) => signal.event.kind === "synchronized"),
  },
  {
    // A close of a pull request with no record takes the processed marker of PullRequestCloseHandler.
    event: "pull_request",
    payload: { action: "closed", number: 7, pull_request: { merged: true, merge_commit_sha: "m", head: { sha: HEAD }, base: { ref: "main" } }, repository: REPOSITORY, installation: INSTALLATION },
    took: () => true,
  },
  {
    event: "pull_request_review",
    payload: {
      action: "submitted",
      review: { id: 3, state: "CHANGES_REQUESTED", commit_id: HEAD, body: "No.", author_association: "MEMBER", user: { login: "dana", type: "User" } },
      pull_request: { number: 12 },
      repository: REPOSITORY,
      installation: INSTALLATION,
    },
    took: () => signals.some((signal) => signal.event.kind === "review"),
  },
  {
    event: "check_run",
    payload: { action: "completed", check_run: { id: 4, name: "ci", head_sha: HEAD, status: "completed", conclusion: "failure" }, repository: REPOSITORY, installation: INSTALLATION },
    took: () => signals.some((signal) => signal.event.kind === "check_run"),
  },
  {
    event: "status",
    payload: { sha: HEAD, state: "failure", context: "ci/build", repository: REPOSITORY, installation: INSTALLATION },
    took: () => signals.some((signal) => signal.event.kind === "commit_status"),
  },
  {
    event: "deployment_status",
    payload: {
      deployment_status: { state: "success", environment_url: "https://preview.example.com" },
      deployment: { id: 9, sha: HEAD, ref: "factoree/run-1", environment: "preview" },
      repository: REPOSITORY,
      installation: INSTALLATION,
    },
    took: () => signals.some((signal) => signal.event.kind === "deployment_status"),
  },
  {
    event: "issue_comment",
    payload: { action: "created", issue: { number: 12, pull_request: {} }, comment, repository: REPOSITORY, installation: INSTALLATION },
    took: () => signals.some((signal) => signal.event.kind === "comment"),
  },
  {
    event: "pull_request_review_comment",
    payload: { action: "created", comment: { ...comment, path: "src/a.ts", line: 3, commit_id: HEAD }, pull_request: { number: 12 }, repository: REPOSITORY, installation: INSTALLATION },
    took: () => signals.some((signal) => signal.event.kind === "review_comment"),
  },
  {
    event: "pull_request_review_thread",
    payload: { action: "resolved", thread: { comments: [{ id: 5 }] }, pull_request: { number: 12 }, repository: REPOSITORY, installation: INSTALLATION },
    took: () => signals.some((signal) => signal.event.kind === "review_thread"),
  },
  {
    // A push to the base branch of the open pull request.
    event: "push",
    payload: { ref: "refs/heads/main", after: "c".repeat(40), installation: { id: 42 }, repository: REPOSITORY, commits: [{ added: [], modified: ["src/a.ts"], removed: [] }] },
    took: () => signals.some((signal) => signal.event.kind === "base_pushed"),
  },
  {
    event: "installation",
    payload: { action: "created", installation: INSTALLATION },
    took: () => syncs.length > 0,
  },
  {
    event: "installation_repositories",
    payload: { action: "added", installation: INSTALLATION, repositories_added: [{ full_name: "acme/web" }], repositories_removed: [] },
    took: () => syncs.length > 1,
  },
];

/**
 * docs/specs/webhook-recovery.md. A delivery that Factoree answers with a status other than 2xx
 * holds no processed marker, so GitHub's redelivery is handled and not dropped as a duplicate. Each
 * GitHub event kind answers 500 from a failing dependency, leaves no `ProcessedWebhook` row and no
 * `pull_request_event` row, and the redelivery of the same GUID is then taken.
 */
describe("the processed markers of the GitHub webhook route", () => {
  it.each(DELIVERIES.map((delivery, index) => ({ ...delivery, guid: `guid-${String(index)}` })))(
    "$event ($guid) holds no marker after a 500, and its redelivery is taken",
    async ({ event, payload, guid, took }) => {
      const send = () =>
        app.inject({ method: "POST", url: "/webhooks/github", headers: { "x-github-event": event, "x-github-delivery": guid }, payload });

      failing = true;
      const failed = await send();
      expect(failed.statusCode).toBe(500);
      expect(await prisma.processedWebhook.count({ where: { deliveryId: `github:${guid}` } })).toBe(0);
      expect(await prisma.pullRequestEvent.count({ where: { deliveryId: `github:${guid}` } })).toBe(0);

      failing = false;
      const redelivered = await send();
      expect(redelivered.statusCode).toBe(200);
      expect(took()).toBe(true);
    },
  );
});
