import { describe, expect, it } from "vitest";
import { PrismaPullRequestStore } from "~/persistence/prisma/pull-request-store.prisma.js";
import { PrismaRunRepository } from "~/persistence/prisma/run-repository.prisma.js";
import type { PullRequestEvent } from "~/domain/pull-requests/pull-request-event.js";
import { withDatabase, seedTenantProjectAndRun } from "./support/database.js";

const synchronize = (deliveryId: string, headSha: string): PullRequestEvent => ({
  kind: "synchronized",
  deliveryId,
  headSha,
  beforeSha: "head-1",
  senderLogin: "dana",
});

/** docs/specs/pr-review-merge-and-deploy.md, D3, DI-21.99, DI-21.100. */
describe("PrismaPullRequestStore", () => {
  // GitHub issue 144, DI-21.242. A failed-run draft opened before 0.25.2 has no record.
  it("records the pull request of a draft-published run from its run target, and no other", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId, runId } = await seedTenantProjectAndRun(prisma);
      const repository = await prisma.repository.create({
        data: { tenantId, productId, fullName: "Acme/API", configSha: "c", githubInstallationId: "42", defaultBranch: "trunk" },
      });
      await prisma.runTarget.create({
        data: {
          tenantId,
          runId,
          repositoryId: repository.id,
          selectionReason: "only",
          baseSha: "base-1",
          commitSha: "head-1",
          pullRequestUrl: "https://github.com/Acme/API/pull/9",
        },
      });
      const store = new PrismaPullRequestStore(prisma);
      await prisma.run.update({ where: { id: runId }, data: { status: "FAILED" } });
      expect(await store.recordDraftPullRequest(tenantId, "acme/api", 9)).toBeNull();

      await prisma.run.update({ where: { id: runId }, data: { status: "DRAFT_PUBLISHED" } });
      expect(await store.recordDraftPullRequest(tenantId, "acme/api", 19)).toBeNull();
      expect(await store.recordDraftPullRequest("another-tenant", "acme/api", 9)).toBeNull();
      const recorded = await store.recordDraftPullRequest(tenantId, "acme/api", 9);
      expect(recorded).toMatchObject({
        number: 9,
        originRunId: runId,
        headBranch: `factoree/run-${runId}`,
        headSha: "head-1",
        baseBranch: "trunk",
        autonomyLevel: "L2",
        verifiedBaseSha: "base-1",
        workflowId: `pr:${tenantId}:Acme/API#9`,
      });
      expect((await store.findByNumber(tenantId, "Acme/API", 9))?.id).toBe(recorded?.id);
    });
  });

  it("records a published pull request, takes each delivery once, and closes through the origin run", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId, runId } = await seedTenantProjectAndRun(prisma);
      const repository = await prisma.repository.create({
        data: { tenantId, productId, fullName: "Acme/API", configSha: "c", githubInstallationId: "42" },
      });
      await prisma.runTarget.create({
        data: { tenantId, runId, repositoryId: repository.id, selectionReason: "only", pullRequestNumber: 12, pullRequestUrl: "u", pullRequestState: "open" },
      });
      const store = new PrismaPullRequestStore(prisma);

      const publication = {
        tenantId,
        runId,
        repositoryId: repository.id,
        number: 12,
        url: "https://github.com/Acme/API/pull/12",
        headBranch: "factoree/run-1",
        headSha: "head-1",
        baseBranch: "main",
        autonomyLevel: "L4",
        baseSha: "base-1",
        checkFiles: ["package.json"],
      };
      const recorded = await store.recordPublished(publication);
      expect(recorded).toMatchObject({
        state: "open",
        contractRevision: 1,
        reviewerFollowUps: 0,
        autoMerge: "off",
        originRunId: runId,
        verifiedHeadSha: "head-1",
        autonomyLevel: "L4",
        autoMergeGateBase: null,
        verifiedBaseSha: "base-1",
        verifiedRunId: runId,
        checkFiles: ["package.json"],
        checkFilesHeadSha: "head-1",
      });
      expect(recorded.workflowId).toBe(`pr:${tenantId}:Acme/API#12`);
      // DI-9.8. A second publication of the same pull request keeps the record and its origin run.
      expect((await store.recordPublished(publication)).id).toBe(recorded.id);

      // docs/specs/sayso-integration.md, DI-21.676. A retried activity stores a contested finding once.
      await store.addContestedFindings(tenantId, recorded.id, ["src/a.ts the parser reads null"]);
      await store.addContestedFindings(tenantId, recorded.id, ["src/a.ts the parser reads null", "src/b.ts a key leaks"]);
      expect((await store.find(tenantId, recorded.id))?.contestedFindings).toEqual(["src/a.ts the parser reads null", "src/b.ts a key leaks"]);

      const first = await store.recordEvent(tenantId, recorded.id, synchronize("github:d-1", "head-2"));
      expect(first.isNew).toBe(true);
      expect(first.pullRequest.headSha).toBe("head-2");
      // docs/specs/check-file-policy.md. The files stay those of the head Factoree checked.
      expect(first.pullRequest).toMatchObject({ checkFiles: ["package.json"], checkFilesHeadSha: "head-1" });
      // The files of a set check go on the head they belong to, and the verified head and level stay.
      expect(await store.recordCheckFiles(tenantId, recorded.id, { headSha: "head-1", checkFiles: ["acme/web/a.test.ts"] })).toBe(false);
      expect(await store.recordCheckFiles(tenantId, recorded.id, { headSha: "head-2", checkFiles: ["acme/web/a.test.ts"] })).toBe(true);
      expect(await store.findByNumber(tenantId, "acme/api", 12)).toMatchObject({
        checkFiles: ["acme/web/a.test.ts"],
        checkFilesHeadSha: "head-2",
        verifiedHeadSha: "head-1",
        autonomyLevel: "L4",
      });
      const again = await store.recordEvent(tenantId, recorded.id, synchronize("github:d-1", "head-3"));
      expect(again.isNew).toBe(false);
      expect(again.pullRequest.headSha).toBe("head-2");
      expect(await prisma.pullRequestEvent.count({ where: { pullRequestId: recorded.id } })).toBe(1);

      expect((await store.findByNumber(tenantId, "acme/api", 12))?.id).toBe(recorded.id);
      expect((await store.findByCommit(tenantId, "acme/api", "head-2")).map((entry) => entry.id)).toEqual([recorded.id]);

      // DI-21.104, DI-21.106. The L4 gate state answers the record before the write, and the product
      // page lists only the open pull requests of that product whose gate failed.
      expect(await store.steeringFacts(tenantId, recorded.id)).toMatchObject({ productId, githubInstallationId: "42" });
      const before = await store.setAutoMerge(tenantId, recorded.id, { state: "unavailable", reason: "no rule", gateBase: "main" });
      expect(before.autoMerge).toBe("off");
      expect((await store.listAutoMergeUnavailable(tenantId, productId)).map((entry) => [entry.id, entry.autoMergeGateBase])).toEqual([
        [recorded.id, "main"],
      ]);

      // DI-21.114. The count takes each run id once, so a retry after a successful write counts nothing.
      expect(await store.countReviewerFollowUp(tenantId, recorded.id, "run-2")).toBe(1);
      expect(await store.countReviewerFollowUp(tenantId, recorded.id, "run-2")).toBe(1);
      expect(await store.countReviewerFollowUp(tenantId, recorded.id, "run-3")).toBe(2);
      // DI-21.117. A push to the base branch reaches each open pull request that targets it.
      expect((await store.listOpenByBase(tenantId, "acme/api", "main")).map((entry) => entry.id)).toEqual([recorded.id]);
      expect(await store.listOpenByBase(tenantId, "acme/api", "develop")).toEqual([]);

      const closed = await store.markClosed(tenantId, recorded.id, { merged: true, mergeCommitSha: "merge-1", closedAt: new Date() });
      expect(closed.state).toBe("merged");
      expect((await store.findByCommit(tenantId, "acme/api", "merge-1")).map((entry) => entry.id)).toEqual([recorded.id]);

      // A closed pull request takes no more files.
      expect(await store.recordCheckFiles(tenantId, recorded.id, { headSha: "head-2", checkFiles: [] })).toBe(false);

      const run = await new PrismaRunRepository(prisma).closePullRequest(tenantId, "acme/api", 12, "merged", runId);
      expect(run?.runId).toBe(runId);
      expect(run?.pullRequestStates).toEqual(["merged"]);
    });
  });

  // docs/specs/sayso-early-review.md, DI-21.541. A merge of the base asks for no early review, and the major is still in the change.
  it("keeps the open majors on the head of a clean merge, and drops them with a new verified patch", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId, runId } = await seedTenantProjectAndRun(prisma);
      const repository = await prisma.repository.create({ data: { tenantId, productId, fullName: "acme/api", configSha: "c", githubInstallationId: "42" } });
      const store = new PrismaPullRequestStore(prisma);
      const publication = { tenantId, runId, repositoryId: repository.id, number: 12, url: "u", headBranch: "b", headSha: "head-1", baseBranch: "main", autonomyLevel: "L4", baseSha: "base-1" };
      const { id } = await store.recordPublished({ ...publication, openMajors: ["a major"] });
      await store.recordEvent(tenantId, id, synchronize("github:m-1", "merge-1"));
      expect(await store.recordPublished({ ...publication, headSha: "merge-1" })).toMatchObject({ verifiedHeadSha: "merge-1", openMajors: ["a major"], openMajorsHeadSha: "merge-1" });
      expect(await store.recordPublished({ ...publication, headSha: "head-2", openMajors: [] })).toMatchObject({ openMajors: [], openMajorsHeadSha: "head-2" });
    });
  });

  it("keeps the preview of the head from its successful deployment, and a new head clears it (DI-21.220)", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId, runId } = await seedTenantProjectAndRun(prisma);
      const repository = await prisma.repository.create({
        data: { tenantId, productId, fullName: "acme/web", configSha: "c", githubInstallationId: "42" },
      });
      const store = new PrismaPullRequestStore(prisma);
      const recorded = await store.recordPublished({
        tenantId,
        runId,
        repositoryId: repository.id,
        number: 7,
        url: "https://github.com/acme/web/pull/7",
        headBranch: "factoree/run-7",
        headSha: "head-1",
        baseBranch: "main",
        autonomyLevel: "L3",
        baseSha: "base-1",
      });
      const deployment = (deliveryId: string, sha: string, state: string, environmentUrl: string | null): PullRequestEvent => ({
        kind: "deployment_status",
        deliveryId,
        deploymentId: 1,
        environment: "preview",
        state,
        sha,
        ref: "factoree/run-7",
        environmentUrl,
        logUrl: null,
      });

      // A deployment of another commit, a failed one, and one with no URL are no preview.
      for (const event of [
        deployment("github:p-1", "other", "success", "https://old.example"),
        deployment("github:p-2", "head-1", "failure", "https://bad.example"),
        deployment("github:p-3", "head-1", "success", null),
      ]) {
        expect((await store.recordEvent(tenantId, recorded.id, event)).pullRequest.previewUrl).toBeNull();
      }
      const taken = await store.recordEvent(tenantId, recorded.id, deployment("github:p-4", "head-1", "success", "https://pr-7.preview.example"));
      expect(taken.pullRequest).toMatchObject({ previewUrl: "https://pr-7.preview.example", previewHeadSha: "head-1" });

      const moved = await store.recordEvent(tenantId, recorded.id, synchronize("github:p-5", "head-2"));
      expect(moved.pullRequest).toMatchObject({ headSha: "head-2", previewUrl: null, previewHeadSha: null });
    });
  });
});
