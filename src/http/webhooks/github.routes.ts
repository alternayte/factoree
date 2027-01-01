import { asksForProof, type PrProofEvent, type PrProofMode } from "~/domain/pr-proof/pr-proof.js";
import type { SendPrProofEvent } from "~/temporal/pr-proof-starter.js";
import type { FastifyInstance } from "fastify";
import { SETUP_BRANCH_PREFIX } from "~/domain/setup/repository-setup.js";
import type { BuildAheadTrigger } from "~/domain/runs/build-ahead.js";
import {
  checkRunEventSchema,
  commitStatusEventSchema,
  deploymentStatusEventSchema,
  FACTOREE_CONFIG_PATH,
  installationEventSchema,
  installationRepositoriesEventSchema,
  issueCommentEventSchema,
  pullRequestEventSchema,
  pullRequestReviewCommentEventSchema,
  pullRequestReviewEventSchema,
  pullRequestReviewThreadEventSchema,
  pushEventSchema,
} from "~/adapters/github/webhook-schemas.js";
import { mentionsApp, type PullRequestEvent, type PullRequestReviewEvent } from "~/domain/pull-requests/pull-request-event.js";
import type { PullRequestEventRouter, PullRequestRouteOutcome } from "~/domain/pull-requests/pull-request-router.js";
import type { DiscoveryOutcome, DiscoveryService } from "~/domain/products/discovery-service.js";
import type { TenantRegistry } from "~/domain/products/tenant-registry.js";
import type { Logger } from "~/telemetry/logger.js";
import type { WebhookDeliveryRecorder } from "~/domain/webhooks/webhook-recorder.js";

export interface GitHubWebhookDependencies {
  discovery: DiscoveryService;
  tenants: TenantRegistry;
  /** Reads the webhook secret from the install settings for each delivery. */
  verifySignature: (raw: Buffer, signature: string) => boolean | Promise<boolean>;
  /**
   * Starts the sync of one GitHub App installation, keyed on the installation id so a repeated
   * `installation` event joins the run already in flight rather than start a second one.
   */
  startInstallationSync: (input: { tenantId: string; githubInstallationId: string }) => Promise<void>;
  /**
   * docs/specs/proof-pack-and-visual-evidence.md. Records the pull request preview of the commit
   * a Run published, and adds the link to its Linear session. It answers false when no Run of the
   * tenant published that commit.
   */
  recordPullRequestPreview: (input: {
    tenantId: string;
    repositoryFullName: string;
    commitSha: string;
    previewUrl: string;
  }) => Promise<boolean>;
  logger: Logger;
  /** docs/specs/run-speed.md. A config push with a new bootstrap key requests a build-ahead. */
  buildAhead?: Pick<BuildAheadTrigger, "afterPush">;
  /**
   * docs/specs/setup-app-change-issues.md. Each push to the default branch: a merged setup creates
   * its app-change issues, and a round whose issues all ended starts the next setup.
   */
  setupAfterPush?: (input: { tenantId: string; repositoryFullName: string }) => Promise<void>;
  /**
   * docs/specs/egress-honesty-and-issue-status.md. A pull request of a run merged or closed. It
   * answers "unmatched" when no run target of the tenant opened it.
   */
  pullRequestClosed?: (input: {
    tenantId: string;
    deliveryId: string;
    repositoryFullName: string;
    number: number;
    merged: boolean;
  }) => Promise<"handled" | "duplicate" | "unmatched">;
  /**
   * docs/specs/pr-review-merge-and-deploy.md. Routes each event of a recorded pull request to its PR
   * workflow. A close of a pull request with no record takes `pullRequestClosed`.
   */
  pullRequestEvents?: Pick<PullRequestEventRouter, "byNumber" | "byCommit" | "byBase" | "byDeployment">;
  /**
   * docs/specs/pr-feedback-loop.md. The slug of Factoree's own GitHub App, from the install settings,
   * or null before setup. A comment mentions Factoree by it, and Factoree skips its own comments.
   */
  factoreeAppSlug?: () => Promise<string | null>;
  /**
   * GitHub issue 144, DI-21.242. Records the pull request of a failed-run draft that has no record,
   * from its DRAFT_PUBLISHED run target. True when it recorded one.
   */
  recordDraftPullRequest?: (tenantId: string, repositoryFullName: string, number: number) => Promise<boolean>;
  /** docs/specs/pr-proof.md. The pull requests that Factoree did not open. Absent in a server that starts no workflow. */
  prProof?: {
    modeOf: (tenantId: string, repositoryFullName: string) => Promise<{ repositoryId: string; mode: PrProofMode } | null>;
    send: SendPrProofEvent;
  };
  /** docs/specs/webhook-recovery.md, DI-21.253. The last accepted delivery and the last 401. */
  webhookHealth?: Pick<WebhookDeliveryRecorder, "accepted" | "unauthorized">;
}

/** The reply of a routed event. */
const routedReply = (outcome: PullRequestRouteOutcome) =>
  outcome === "unmatched" ? { status: "ignored", reason: "no run published this pull request" } : { status: "handled" };

const REVIEW_ACTIONS = ["submitted", "edited", "dismissed"] as const;

/** docs/specs/pr-feedback-loop.md. A comment by Factoree's own app bot is no event of the PR workflow. */
const byFactoree = (login: string, appSlug: string | null): boolean => appSlug !== null && login.toLowerCase() === `${appSlug.toLowerCase()}[bot]`;
const REVIEW_STATES = ["approved", "changes_requested", "commented", "dismissed"] as const;

/** The actions of a pull request that can give its head a proof. */
const PROOF_ACTIONS = ["opened", "reopened", "ready_for_review", "synchronize", "edited"];

/**
 * docs/specs/pr-proof.md. Tells the workflow of a pull request's proofs what happened to it. True when it
 * did. In the mode Off a push and a close still end a proof that started before, and nothing starts one.
 */
const sendToProof = async (
  dependencies: GitHubWebhookDependencies,
  tenantId: string,
  pullRequest: { repositoryFullName: string; number: number; authorLogin: string; branch: string | null },
  eventIn: (mode: PrProofMode) => PrProofEvent | null,
): Promise<boolean> => {
  if (dependencies.prProof === undefined || pullRequest.branch?.startsWith(SETUP_BRANCH_PREFIX) === true) return false;
  const repository = await dependencies.prProof.modeOf(tenantId, pullRequest.repositoryFullName);
  const event = repository === null ? null : eventIn(repository.mode);
  // A run proves its own pull request.
  if (repository === null || event === null || byFactoree(pullRequest.authorLogin, (await dependencies.factoreeAppSlug?.()) ?? null)) return false;
  await dependencies.prProof.send({ repositoryId: repository.repositoryId, number: pullRequest.number }, event);
  return true;
};

/** docs/specs/pr-comments.md, DI-21.453. True when an edit turned a comment with no mention of Factoree into one with it. */
const addsMention = (body: string, before: string, appSlug: string | null): boolean => mentionsApp(body, appSlug) && !mentionsApp(before, appSlug);

/**
 * Resolves the tenant that owns a GitHub App installation. The numeric installation id is
 * stable across an account rename, so this route never resolves by the account login.
 */
const resolveTenantId = async (
  dependencies: GitHubWebhookDependencies,
  installationId: number,
  accountLogin: string | undefined,
): Promise<string | null> => {
  const tenant = await dependencies.tenants.findByGitHubInstallation(String(installationId));
  if (tenant !== null) return tenant.id;
  // No operator has bound this installation to a tenant yet. This is not an error. The event
  // carries no work Factoree can do. GitHub must not redeliver it.
  dependencies.logger.warn("ignored a GitHub event for an unbound installation", {
    installation_id: String(installationId),
    ...(accountLogin === undefined ? {} : { account_login: accountLogin }),
  });
  return null;
};

const touchesConfigPath = (files: string[]): boolean => files.includes(FACTOREE_CONFIG_PATH);

/**
 * Specification section 8. A discovery conflict must not vanish. No persisted conflict record
 * and no operator route that lists one exist yet, so the worker log is the record: it names
 * the repository, the reason, and, because `DiscoveryService` already folds the offending key
 * or the competing Product's slug into `reason`, an operator can read the line alone and know
 * exactly what to change, with no code open.
 */
const logDiscoveryOutcome = (
  dependencies: GitHubWebhookDependencies,
  fullName: string,
  outcome: DiscoveryOutcome,
): void => {
  if (outcome.kind === "registered") return;
  const level = outcome.kind === "conflict" ? "warn" : "info";
  dependencies.logger[level](`repository discovery did not register ${fullName}: ${outcome.reason}`, {
    repository: fullName,
    outcome: outcome.kind,
    reason: outcome.reason,
  });
};

export const registerGitHubWebhookRoutes = (app: FastifyInstance, dependencies: GitHubWebhookDependencies): void => {
  /**
   * Routes an event by its pull request number. GitHub issue 144: a failed-run draft opened before
   * its PR workflow existed has no record, so its first event records it and is routed as for a
   * recorded pull request. Signal-with-start then starts its PR workflow.
   */
  const byNumber = async (
    events: NonNullable<GitHubWebhookDependencies["pullRequestEvents"]>,
    tenantId: string,
    repositoryFullName: string,
    number: number,
    event: PullRequestEvent,
  ): Promise<PullRequestRouteOutcome> => {
    const routed = await events.byNumber(tenantId, repositoryFullName, number, event);
    if (routed !== "unmatched" || dependencies.recordDraftPullRequest === undefined) return routed;
    if (!(await dependencies.recordDraftPullRequest(tenantId, repositoryFullName, number))) return routed;
    dependencies.logger.info("recorded the pull request of a failed-run draft from its first event", {
      tenant_id: tenantId,
      pull_request: `${repositoryFullName}#${String(number)}`,
      event: event.kind,
    });
    return await events.byNumber(tenantId, repositoryFullName, number, event);
  };

  app.post("/webhooks/github", async (request, reply) => {
    const raw = request.rawBody ?? Buffer.alloc(0);
    const signature = request.headers["x-hub-signature-256"] as string | undefined;
    if (!(await dependencies.verifySignature(raw, signature ?? ""))) {
      await dependencies.webhookHealth?.unauthorized("github");
      return reply.code(401).send({ error: "invalid_signature" });
    }
    await dependencies.webhookHealth?.accepted("github");

    const event = request.headers["x-github-event"] as string | undefined;
    // GitHub always names the delivery. Without it, the event itself keys the marker.
    const delivery = request.headers["x-github-delivery"];
    const deliveryIdOr = (fallback: string): string =>
      typeof delivery === "string" && delivery !== "" ? `github:${delivery}` : `github:${fallback}`;

    if (event === "installation_repositories") {
      const parsed = installationRepositoriesEventSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(200).send({ status: "ignored", reason: "unsupported payload" });

      const tenantId = await resolveTenantId(
        dependencies,
        parsed.data.installation.id,
        parsed.data.installation.account.login,
      );
      if (tenantId !== null) {
        // The event names no default branch, so the installation sync reads each granted
        // repository from the API, the same path as the installation event.
        if (parsed.data.repositories_added.length > 0) {
          await dependencies.startInstallationSync({
            tenantId,
            githubInstallationId: String(parsed.data.installation.id),
          });
        }
        for (const repository of parsed.data.repositories_removed ?? []) {
          await dependencies.discovery.markAbsent(tenantId, repository.full_name);
        }
      }
      return reply.code(200).send({ status: "handled" });
    }

    if (event === "push") {
      const parsed = pushEventSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(200).send({ status: "ignored", reason: "unsupported payload" });

      const { ref, repository, commits, installation } = parsed.data;
      // docs/specs/pr-review-merge-and-deploy.md, slice 4, DI-21.117. A push to a branch moves the
      // base of each open pull request that targets it, so its PR workflow checks for a conflict and
      // for a branch that is behind.
      let baseRouted: PullRequestRouteOutcome = "unmatched";
      const after = parsed.data.after ?? "";
      if (dependencies.pullRequestEvents !== undefined && ref.startsWith("refs/heads/") && parsed.data.deleted !== true && /^[0-9a-f]{40}$/.test(after)) {
        const tenantId = await resolveTenantId(dependencies, installation.id, undefined);
        if (tenantId !== null) {
          const baseBranch = ref.slice("refs/heads/".length);
          baseRouted = await dependencies.pullRequestEvents.byBase(tenantId, repository.full_name, baseBranch, {
            kind: "base_pushed",
            deliveryId: deliveryIdOr(`push:${repository.full_name}:${baseBranch}:${after}`),
            baseBranch,
            sha: after,
          });
        }
      }
      if (ref !== `refs/heads/${repository.default_branch}`) {
        return reply.code(200).send(baseRouted === "unmatched" ? { status: "ignored", reason: "not the default branch" } : { status: "handled" });
      }

      let added = false;
      let modified = false;
      let removed = false;
      for (const commit of commits) {
        if (touchesConfigPath(commit.added)) added = true;
        if (touchesConfigPath(commit.modified)) modified = true;
        if (touchesConfigPath(commit.removed)) removed = true;
      }

      if (added || modified || removed) {
        const tenantId = await resolveTenantId(dependencies, installation.id, undefined);
        if (tenantId !== null) {
          if (removed && !added && !modified) {
            await dependencies.discovery.markAbsent(tenantId, repository.full_name);
          } else {
            const outcome = await dependencies.discovery.syncRepository(
              tenantId,
              repository.full_name,
              repository.default_branch,
              String(installation.id),
            );
            logDiscoveryOutcome(dependencies, repository.full_name, outcome);
            if (outcome.kind === "registered") {
              await dependencies.buildAhead?.afterPush(tenantId, repository.full_name);
            }
          }
        }
      } else if (dependencies.buildAhead !== undefined) {
        // docs/specs/repository-setup-and-services.md. A push that changes a key file changes the
        // bootstrap key, though it leaves the config alone. The trigger reads the key and decides.
        const tenantId = await resolveTenantId(dependencies, installation.id, undefined);
        if (tenantId !== null) await dependencies.buildAhead.afterPush(tenantId, repository.full_name);
      }
      if (dependencies.setupAfterPush !== undefined) {
        const tenantId = await resolveTenantId(dependencies, installation.id, undefined);
        if (tenantId !== null) await dependencies.setupAfterPush({ tenantId, repositoryFullName: repository.full_name });
      }
      return reply.code(200).send({ status: "handled" });
    }

    if (event === "deployment_status") {
      const parsed = deploymentStatusEventSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(200).send({ status: "ignored", reason: "unsupported payload" });
      const tenantId = await resolveTenantId(dependencies, parsed.data.installation.id, undefined);
      if (tenantId === null) return reply.code(200).send({ status: "handled" });
      const { deployment, deployment_status: deploymentStatus, repository } = parsed.data;
      // docs/specs/pr-review-merge-and-deploy.md. Every state reaches the pull request whose head or
      // merge commit was deployed. Slice 5 (DI-21.121): a deploy result also reaches each pull
      // request merged inside the deploy window, whose PR workflow decides if it holds the change.
      let routed: PullRequestRouteOutcome = "unmatched";
      if (dependencies.pullRequestEvents !== undefined) {
        routed = await dependencies.pullRequestEvents.byDeployment(tenantId, repository.full_name, {
          kind: "deployment_status",
          deliveryId: deliveryIdOr(`deployment_status:${repository.full_name}:${String(deployment.id)}:${deploymentStatus.state}`),
          deploymentId: deployment.id,
          environment: deployment.environment,
          state: deploymentStatus.state,
          sha: deployment.sha,
          ref: deployment.ref,
          environmentUrl: deploymentStatus.environment_url ?? null,
          logUrl: deploymentStatus.log_url ?? deploymentStatus.target_url ?? null,
        });
      }
      const url = deploymentStatus.environment_url ?? "";
      // Only a live preview is a link a human can open. A pending, failed or inactive status
      // carries no URL worth showing.
      if (deploymentStatus.state !== "success" || !/^https:\/\//.test(url)) {
        return reply.code(200).send(routed === "unmatched" ? { status: "ignored", reason: "no live preview" } : { status: "handled" });
      }
      // The deployment SHA must equal the commit a Run published. A preview of any other commit
      // shows a change Factoree did not verify.
      const linked = await dependencies.recordPullRequestPreview({
        tenantId,
        repositoryFullName: repository.full_name,
        commitSha: deployment.sha,
        previewUrl: url,
      });
      return reply
        .code(200)
        .send(linked || routed !== "unmatched" ? { status: "handled" } : { status: "ignored", reason: "no run published this commit" });
    }

    if (event === "pull_request") {
      const parsed = pullRequestEventSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(200).send({ status: "ignored", reason: "unsupported payload" });
      const { action, number, pull_request: pullRequest, repository } = parsed.data;
      const key = `pull_request:${repository.full_name}#${String(number)}`;
      let routedEvent: PullRequestEvent | null = null;
      if (action === "closed") {
        const merged = pullRequest.merged === true;
        routedEvent = {
          kind: "closed",
          deliveryId: deliveryIdOr(`${key}:${merged ? "merged" : "closed"}`),
          merged,
          mergeCommitSha: merged ? (pullRequest.merge_commit_sha ?? null) : null,
          headSha: pullRequest.head.sha,
        };
      } else if (action === "reopened") {
        routedEvent = { kind: "reopened", deliveryId: deliveryIdOr(`${key}:reopened:${pullRequest.head.sha}`), headSha: pullRequest.head.sha };
      } else if (action === "synchronize") {
        routedEvent = {
          kind: "synchronized",
          deliveryId: deliveryIdOr(`${key}:synchronize:${pullRequest.head.sha}`),
          headSha: pullRequest.head.sha,
          beforeSha: parsed.data.before ?? null,
          senderLogin: parsed.data.sender?.login ?? null,
        };
      } else if (action === "edited") {
        routedEvent = {
          kind: "edited",
          deliveryId: deliveryIdOr(`${key}:edited:${pullRequest.base.ref}:${pullRequest.head.sha}`),
          headSha: pullRequest.head.sha,
          baseBranch: pullRequest.base.ref,
          baseChanged: parsed.data.changes?.base !== undefined,
          mergeable: pullRequest.mergeable ?? null,
          mergeableState: pullRequest.mergeable_state ?? null,
        };
      } else if (action === "auto_merge_disabled") {
        // DI-21.105. A human who turns off the auto-merge Factoree turned on stops the L4 merge.
        routedEvent = {
          kind: "auto_merge_disabled",
          deliveryId: deliveryIdOr(`${key}:auto_merge_disabled:${pullRequest.head.sha}`),
          headSha: pullRequest.head.sha,
          senderLogin: parsed.data.sender?.login ?? null,
        };
      }
      const concernsProof = dependencies.prProof !== undefined && (action === "closed" || PROOF_ACTIONS.includes(action));
      if (routedEvent === null && !concernsProof) return reply.code(200).send({ status: "ignored", reason: "unsupported action" });
      const tenantId = await resolveTenantId(dependencies, parsed.data.installation.id, undefined);
      if (tenantId === null) return reply.code(200).send({ status: "handled" });
      const proved =
        concernsProof &&
        (await sendToProof(dependencies, tenantId, { repositoryFullName: repository.full_name, number, authorLogin: pullRequest.user?.login ?? "", branch: pullRequest.head.ref ?? null }, (mode) => {
          if (action === "closed") return { kind: "closed" };
          if (mode === "automatic") return { kind: "automatic", pushed: action === "synchronize" };
          return action === "synchronize" ? { kind: "pushed" } : null;
        }));
      if (routedEvent === null) return reply.code(200).send(proved ? { status: "handled" } : { status: "ignored", reason: "unsupported action" });
      if (dependencies.pullRequestEvents !== undefined) {
        const routed = await byNumber(dependencies.pullRequestEvents, tenantId, repository.full_name, number, routedEvent);
        if (routed !== "unmatched") return reply.code(200).send(routedReply(routed));
      }
      // GitHub issue 198, DI-21.488. A setup pull request has no run record. Its close, with or
      // without a merge, and its reopen start the same reconcile as a push, which reads the state of every open
      // setup pull request of the repository.
      if (
        (routedEvent.kind === "closed" || routedEvent.kind === "reopened") &&
        pullRequest.head.ref?.startsWith(SETUP_BRANCH_PREFIX) === true &&
        dependencies.setupAfterPush !== undefined
      ) {
        await dependencies.setupAfterPush({ tenantId, repositoryFullName: repository.full_name });
        return reply.code(200).send({ status: "handled" });
      }
      // A pull request with no record: a run published it before the PR workflow existed, or a
      // failed-run draft. A close without a merge makes no push, so only this event says it ended.
      if (routedEvent.kind !== "closed" || dependencies.pullRequestClosed === undefined) {
        return reply.code(200).send(proved ? { status: "handled" } : { status: "ignored", reason: "no run published this pull request" });
      }
      const outcome = await dependencies.pullRequestClosed({
        tenantId,
        deliveryId: routedEvent.deliveryId,
        repositoryFullName: repository.full_name,
        number,
        merged: routedEvent.merged,
      });
      return reply
        .code(200)
        .send(outcome === "unmatched" ? { status: "ignored", reason: "no run opened this pull request" } : { status: outcome });
    }

    if (event === "pull_request_review") {
      const parsed = pullRequestReviewEventSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(200).send({ status: "ignored", reason: "unsupported payload" });
      const { action, review, pull_request: pullRequest, repository } = parsed.data;
      const state = review.state.toLowerCase();
      if (
        !(REVIEW_ACTIONS as readonly string[]).includes(action) ||
        !(REVIEW_STATES as readonly string[]).includes(state) ||
        dependencies.pullRequestEvents === undefined
      ) {
        return reply.code(200).send({ status: "ignored", reason: "unsupported action" });
      }
      const tenantId = await resolveTenantId(dependencies, parsed.data.installation.id, undefined);
      if (tenantId === null) return reply.code(200).send({ status: "handled" });
      // docs/specs/pr-feedback-loop.md. A review body that mentions Factoree is a human decision.
      const reviewAppSlug = (await dependencies.factoreeAppSlug?.()) ?? null;
      // docs/specs/pr-comments.md, DI-21.453. An edit that adds the mention to a review body is a decision.
      const mentionAdded = action === "edited" && mentionsApp(review.body ?? "", reviewAppSlug) && !mentionsApp(parsed.data.changes?.body?.from ?? "", reviewAppSlug);
      const routed = await byNumber(dependencies.pullRequestEvents, tenantId, repository.full_name, pullRequest.number, {
        kind: "review",
        deliveryId: deliveryIdOr(`pull_request_review:${repository.full_name}#${String(pullRequest.number)}:${String(review.id)}:${action}`),
        action: action as PullRequestReviewEvent["action"],
        reviewId: review.id,
        state: state as PullRequestReviewEvent["state"],
        commitSha: review.commit_id ?? null,
        reviewerLogin: review.user.login,
        reviewerType: review.user.type,
        authorAssociation: review.author_association,
        body: review.body ?? null,
        mentions: mentionsApp(review.body ?? "", reviewAppSlug),
        ...(mentionAdded ? { mentionAdded: true } : {}),
      });
      return reply.code(200).send(routedReply(routed));
    }

    if (event === "check_run") {
      const parsed = checkRunEventSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(200).send({ status: "ignored", reason: "unsupported payload" });
      if (dependencies.pullRequestEvents === undefined) return reply.code(200).send({ status: "ignored", reason: "unsupported event" });
      const { action, check_run: checkRun, repository } = parsed.data;
      // docs/specs/pr-live-state.md, DI-21.407. Factoree's own state check is no event of the pull
      // request: it must not start a settle, a steer or a plan, or each write would answer itself.
      const self = (await dependencies.factoreeAppSlug?.()) ?? null;
      if (self !== null && checkRun.app?.slug?.toLowerCase() === self.toLowerCase()) {
        return reply.code(200).send({ status: "ignored", reason: "a check run of Factoree" });
      }
      const tenantId = await resolveTenantId(dependencies, parsed.data.installation.id, undefined);
      if (tenantId === null) return reply.code(200).send({ status: "handled" });
      const routed = await dependencies.pullRequestEvents.byCommit(tenantId, repository.full_name, checkRun.head_sha, {
        kind: "check_run",
        deliveryId: deliveryIdOr(`check_run:${repository.full_name}:${String(checkRun.id)}:${action}:${checkRun.status}`),
        action,
        checkRunId: checkRun.id,
        name: checkRun.name,
        appSlug: checkRun.app?.slug ?? null,
        headSha: checkRun.head_sha,
        status: checkRun.status,
        conclusion: checkRun.conclusion ?? null,
        detailsUrl: checkRun.details_url ?? null,
      });
      return reply.code(200).send(routedReply(routed));
    }

    if (event === "status") {
      const parsed = commitStatusEventSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(200).send({ status: "ignored", reason: "unsupported payload" });
      if (dependencies.pullRequestEvents === undefined) return reply.code(200).send({ status: "ignored", reason: "unsupported event" });
      const tenantId = await resolveTenantId(dependencies, parsed.data.installation.id, undefined);
      if (tenantId === null) return reply.code(200).send({ status: "handled" });
      const { sha, state, context, repository } = parsed.data;
      const routed = await dependencies.pullRequestEvents.byCommit(tenantId, repository.full_name, sha, {
        kind: "commit_status",
        deliveryId: deliveryIdOr(`status:${repository.full_name}:${sha}:${context}:${state}`),
        sha,
        context,
        state,
        targetUrl: parsed.data.target_url ?? null,
        senderLogin: parsed.data.sender?.login ?? null,
      });
      return reply.code(200).send(routedReply(routed));
    }

    // docs/specs/pr-feedback-loop.md. A comment on the conversation of a recorded pull request.
    if (event === "issue_comment") {
      const parsed = issueCommentEventSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(200).send({ status: "ignored", reason: "unsupported payload" });
      const { action, issue, comment, repository } = parsed.data;
      if ((action !== "created" && action !== "edited") || issue.pull_request == null || dependencies.pullRequestEvents === undefined) {
        return reply.code(200).send({ status: "ignored", reason: "unsupported action" });
      }
      const appSlug = (await dependencies.factoreeAppSlug?.()) ?? null;
      if (byFactoree(comment.user.login, appSlug)) return reply.code(200).send({ status: "ignored", reason: "a comment of Factoree" });
      // docs/specs/pr-comments.md, DI-21.453. Only an edit that adds the mention is routed. The plan reads every comment again.
      if (action === "edited" && !addsMention(comment.body ?? "", parsed.data.changes?.body?.from ?? "", appSlug)) {
        return reply.code(200).send({ status: "ignored", reason: "the edit adds no mention" });
      }
      const tenantId = await resolveTenantId(dependencies, parsed.data.installation.id, undefined);
      if (tenantId === null) return reply.code(200).send({ status: "handled" });
      const body = comment.body ?? "";
      const login = comment.user.login;
      if (
        asksForProof(body, appSlug) &&
        (await sendToProof(dependencies, tenantId, { repositoryFullName: repository.full_name, number: issue.number, authorLogin: issue.user?.login ?? "", branch: null }, (mode) => (mode === "off" ? null : { kind: "asked", login })))
      ) {
        return reply.code(200).send({ status: "handled" });
      }
      const routed = await byNumber(dependencies.pullRequestEvents, tenantId, repository.full_name, issue.number, {
        kind: "comment",
        deliveryId: deliveryIdOr(`issue_comment:${repository.full_name}#${String(issue.number)}:${String(comment.id)}${action === "edited" ? ":edited" : ""}`),
        commentId: comment.id,
        authorLogin: comment.user.login,
        authorType: comment.user.type,
        body,
        mentions: mentionsApp(body, appSlug),
        url: comment.html_url ?? null,
      });
      return reply.code(200).send(routedReply(routed));
    }

    // docs/specs/pr-feedback-loop.md. A comment on a line of the diff of a recorded pull request.
    if (event === "pull_request_review_comment") {
      const parsed = pullRequestReviewCommentEventSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(200).send({ status: "ignored", reason: "unsupported payload" });
      const { action, comment, pull_request: pullRequest, repository } = parsed.data;
      if ((action !== "created" && action !== "edited") || dependencies.pullRequestEvents === undefined) {
        return reply.code(200).send({ status: "ignored", reason: "unsupported action" });
      }
      const appSlug = (await dependencies.factoreeAppSlug?.()) ?? null;
      if (byFactoree(comment.user.login, appSlug)) return reply.code(200).send({ status: "ignored", reason: "a comment of Factoree" });
      // docs/specs/pr-comments.md, DI-21.453. Only an edit that adds the mention is routed.
      if (action === "edited" && !addsMention(comment.body ?? "", parsed.data.changes?.body?.from ?? "", appSlug)) {
        return reply.code(200).send({ status: "ignored", reason: "the edit adds no mention" });
      }
      const tenantId = await resolveTenantId(dependencies, parsed.data.installation.id, undefined);
      if (tenantId === null) return reply.code(200).send({ status: "handled" });
      const body = comment.body ?? "";
      const routed = await byNumber(dependencies.pullRequestEvents, tenantId, repository.full_name, pullRequest.number, {
        kind: "review_comment",
        deliveryId: deliveryIdOr(`pull_request_review_comment:${repository.full_name}#${String(pullRequest.number)}:${String(comment.id)}${action === "edited" ? ":edited" : ""}`),
        commentId: comment.id,
        reviewId: comment.pull_request_review_id ?? null,
        inReplyToId: comment.in_reply_to_id ?? null,
        path: comment.path,
        line: comment.line ?? comment.original_line ?? null,
        commitSha: comment.commit_id ?? null,
        authorLogin: comment.user.login,
        authorType: comment.user.type,
        body,
        mentions: mentionsApp(body, appSlug),
        url: comment.html_url ?? null,
      });
      return reply.code(200).send(routedReply(routed));
    }

    // docs/specs/pr-feedback-loop.md. A review thread of a recorded pull request was resolved or unresolved.
    if (event === "pull_request_review_thread") {
      const parsed = pullRequestReviewThreadEventSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(200).send({ status: "ignored", reason: "unsupported payload" });
      const { action, thread, pull_request: pullRequest, repository } = parsed.data;
      if ((action !== "resolved" && action !== "unresolved") || dependencies.pullRequestEvents === undefined) {
        return reply.code(200).send({ status: "ignored", reason: "unsupported action" });
      }
      const tenantId = await resolveTenantId(dependencies, parsed.data.installation.id, undefined);
      if (tenantId === null) return reply.code(200).send({ status: "handled" });
      const commentId = thread.comments?.[0]?.id ?? null;
      const routed = await byNumber(dependencies.pullRequestEvents, tenantId, repository.full_name, pullRequest.number, {
        kind: "review_thread",
        deliveryId: deliveryIdOr(`pull_request_review_thread:${repository.full_name}#${String(pullRequest.number)}:${String(commentId)}:${action}`),
        action,
        commentId,
        senderLogin: parsed.data.sender?.login ?? null,
      });
      return reply.code(200).send(routedReply(routed));
    }

    if (event === "installation") {
      const parsed = installationEventSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(200).send({ status: "ignored", reason: "unsupported payload" });
      // "created" grants a fresh installation. "unsuspend" can restore access to repositories
      // granted while the installation was suspended. Both need a sync. "deleted" and "suspend"
      // must not sync: the installation's token can no longer be minted, so a sync would only
      // fail against GitHub. GitHub sends no default branch on this event, so the sync workflow
      // reads every granted repository of the installation instead, rather than a target here.
      if (parsed.data.action !== "created" && parsed.data.action !== "unsuspend") {
        return reply.code(200).send({ status: "ignored", reason: "unsupported action" });
      }
      const tenantId = await resolveTenantId(
        dependencies,
        parsed.data.installation.id,
        parsed.data.installation.account.login,
      );
      if (tenantId !== null) {
        await dependencies.startInstallationSync({
          tenantId,
          githubInstallationId: String(parsed.data.installation.id),
        });
      }
      return reply.code(200).send({ status: "handled" });
    }

    return reply.code(200).send({ status: "ignored", reason: "unsupported event" });
  });
};
