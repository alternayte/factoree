import { WorkflowExecutionAlreadyStartedError, type Client } from "@temporalio/client";
import { describe, expect, it } from "vitest";
import { createRecoveryActivities } from "~/activities/recovery.activities.js";
import { createRunWaits } from "~/bin/blocker-wait-wiring.js";
import { createRecoverySweepPass } from "~/bin/recovery-sweep-wiring.js";
import { PrismaAgentSessionStore } from "~/persistence/prisma/agent-session.prisma.js";
import { PrismaRecoveryRunStore } from "~/persistence/prisma/recovery-run.prisma.js";
import { PrismaRunRepository } from "~/persistence/prisma/run-repository.prisma.js";
import { PrismaWaitingRunStore } from "~/persistence/prisma/waiting-run.prisma.js";
import type { FactoreePrismaClient } from "~/persistence/prisma/client.js";
import type { AgentRunWorkflowInput } from "~/workflows/agent-run.workflow.js";
import { PrismaRunViewReader } from "~/persistence/prisma/run-view.prisma.js";
import { createLogger } from "~/telemetry/logger.js";
import { Redactor } from "~/telemetry/redaction.js";
import { withDatabase, seedTenantProjectAndRun } from "./support/database.js";

const seedFailed = async (prisma: FactoreePrismaClient) => {
  const seeded = await seedTenantProjectAndRun(prisma);
  await prisma.run.update({ where: { id: seeded.runId }, data: { status: "FAILED", failureMessage: "The worker stopped.", completedAt: new Date() } });
  const store = new PrismaRecoveryRunStore(prisma);
  const dueAt = new Date(Date.now() + 10 * 60_000);
  const plan = (failedRunId = seeded.runId) =>
    store.plan({
      tenantId: seeded.tenantId,
      failedRunId,
      startInput: { tenantId: seeded.tenantId, autonomyLevel: "L2" } as AgentRunWorkflowInput,
      workflowId: `recovery:${failedRunId}`,
      dueAt,
    });
  return { ...seeded, store, dueAt, plan };
};

/** docs/specs/unattended-runs.md, DI-21.510 to DI-21.514. One failed run gets at most one recovery run. */
describe("the recovery run in PostgreSQL", () => {
  it("creates one row for concurrent plans, starts it when it is due, and never a third run", async () => {
    await withDatabase(async (prisma) => {
      const { runId, store, dueAt, plan } = await seedFailed(prisma);
      const plans = await Promise.all([plan(), plan(), plan()]);
      const [first] = plans;
      if (first?.kind !== "planned") throw new Error("no recovery run was planned");
      expect(plans).toEqual([first, first, first]);
      expect(await prisma.run.count({ where: { recoveryOfRunId: runId } })).toBe(1);

      expect(await store.listDue(new Date(), first.runId)).toEqual([]);
      expect((await store.listDue(dueAt, first.runId)).map((run) => run.id)).toEqual([first.runId]);
      expect((await new PrismaRunRepository(prisma).adoptWaiting(first.workflowId))?.status).toBe("RECEIVED");
      expect(await store.listDue(dueAt, first.runId)).toEqual([]);

      await prisma.run.update({ where: { id: first.runId }, data: { status: "FAILED", startedAt: new Date() } });
      expect(await plan(first.runId)).toEqual({ kind: "none", reason: "the run is a recovery run" });
    });
  });

  it("lets a reply and a plan exclude each other", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, runId, store, plan } = await seedFailed(prisma);
      const [planned, taken] = await Promise.all([plan(), store.takeReply(tenantId, runId, new Date())]);
      expect(taken?.id).toBe(runId);
      const pending = await prisma.run.count({ where: { recoveryOfRunId: runId, status: "WAITING_FOR_RECOVERY" } });
      expect(pending).toBe(0);
      expect(await prisma.run.count({ where: { recoveryOfRunId: runId } })).toBe(planned.kind === "planned" ? 1 : 0);
      // The reply took over, so no held failure post follows it.
      expect((await store.listHeldFailurePosts()).filter((held) => held.runId === runId)).toEqual([]);
    });
  });

  it("holds a failure post for a recovery run that a stop cancelled before its start, once", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, runId, store, plan } = await seedFailed(prisma);
      const planned = await plan();
      if (planned.kind !== "planned") throw new Error("no recovery run was planned");
      const held = async () => (await store.listHeldFailurePosts()).filter((post) => post.runId === runId);
      expect(await held()).toEqual([]);
      expect(await new PrismaWaitingRunStore(prisma).cancel(tenantId, planned.runId, { source: "linear" }, new Date())).not.toBeNull();
      expect((await held()).map((post) => post.failureMessage)).toEqual(["The worker stopped."]);
      expect(await store.sendHeldFailurePost(runId, () => Promise.resolve())).toBe(true);
      expect(await held()).toEqual([]);
    });
  });

  it("caps the recovery run at what the failed run left, and plans none when it left nothing", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId, runId, plan } = await seedFailed(prisma);
      await prisma.product.update({ where: { id: productId }, data: { maxRunCostUsd: 2 } });
      const spend = (id: string, costUsd: number) =>
        prisma.agentSession.create({ data: { tenantId, runId: id, role: "refiner", attempt: 1, runner: "claude", outcome: "finished", costUsd, idempotencyKey: `${id}-${String(costUsd)}` } });
      await spend(runId, 1.5);
      const planned = await plan();
      if (planned.kind !== "planned") throw new Error("no recovery run was planned");
      expect(await new PrismaAgentSessionStore(prisma).runCost(tenantId, planned.runId)).toEqual({ capUsd: 0.5, spentUsd: 0 });

      const spent = await seedFailed(prisma);
      await prisma.product.update({ where: { id: spent.productId }, data: { maxRunCostUsd: 1 } });
      await prisma.agentSession.create({ data: { tenantId: spent.tenantId, runId: spent.runId, role: "refiner", attempt: 1, runner: "claude", outcome: "finished", costUsd: 1, idempotencyKey: "all" } });
      expect(await spent.plan()).toEqual({ kind: "none", reason: "the run left nothing of its cost cap" });
    });
  });
});

/** docs/specs/unattended-runs.md, DI-21.510 and DI-21.513. The pass of the worker, with the ports it uses. */
describe("the recovery sweep of the worker", () => {
  const sweepOf = (prisma: FactoreePrismaClient, fail: (sessionId: string, message: string) => Promise<void>) => {
    const started: string[] = [];
    const policies: unknown[] = [];
    const client = {
      workflow: {
        // Temporal takes one workflow per id.
        start: async (_workflow: unknown, options: { workflowId: string; args: [AgentRunWorkflowInput] }) => {
          await Promise.resolve();
          if (started.includes(options.workflowId)) throw new WorkflowExecutionAlreadyStartedError("already started", options.workflowId, "agentRunWorkflow");
          started.push(options.workflowId);
          policies.push(options.args[0].product.checkFilePolicy);
        },
      },
    } as unknown as Client;
    const redactor = new Redactor();
    const logger = createLogger({ level: "error", redactor });
    const offers: string[] = [];
    // Each worker builds its own pass on the same database.
    const pass = () =>
      createRecoverySweepPass({
        sweep: createRunWaits({ prisma, linearToken: () => Promise.reject(new Error("not used")), client, taskQueue: "test", logger }).recoverySweep,
        describeRunFailure: (failed) => createRecoveryActivities({ runViews: new PrismaRunViewReader(prisma), redactor, logger }).describeRunFailure(failed),
        fail,
        offerDraft: ({ runId }) => Promise.resolve(void offers.push(runId)),
        logger,
      })();
    return { pass, started, policies, offers };
  };

  it("starts a due recovery run once with two sweeps at the same time", async () => {
    await withDatabase(async (prisma) => {
      const { runId, productId, plan } = await seedFailed(prisma);
      const planned = await plan();
      if (planned.kind !== "planned") throw new Error("no recovery run was planned");
      // DI-21.523. The run takes the policy of its start, not the one of the failed run.
      await prisma.product.update({ where: { id: productId }, data: { checkFilePolicy: "allow" } });
      const { pass, started, policies } = sweepOf(prisma, () => Promise.reject(new Error("no post is due")));
      await pass();
      expect(started).toEqual([]);
      await prisma.run.update({ where: { id: planned.runId }, data: { recoveryDueAt: new Date(Date.now() - 1_000) } });
      await Promise.all([pass(), pass()]);
      expect(started).toEqual([planned.workflowId]);
      expect(policies).toEqual(["allow"]);
      expect(await prisma.run.count({ where: { recoveryOfRunId: runId } })).toBe(1);
    });
  });

  it("sends a held failure post once with two sweeps at the same time, and again after a failed post", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, runId, plan } = await seedFailed(prisma);
      const planned = await plan();
      if (planned.kind !== "planned") throw new Error("no recovery run was planned");
      await new PrismaWaitingRunStore(prisma).cancel(tenantId, planned.runId, { source: "linear" }, new Date());
      const posts: string[] = [];
      let down = true;
      const { pass, started, offers } = sweepOf(prisma, async (_sessionId, message) => {
        posts.push(message);
        await new Promise((resolve) => setTimeout(resolve, 200));
        if (down) throw new Error("Linear is down");
      });
      await pass();
      expect([posts.length, offers]).toEqual([1, []]);
      down = false;
      await Promise.all([pass(), pass()]);
      await pass();
      expect(posts).toHaveLength(2);
      expect(posts[1]).toContain("The worker stopped.");
      expect(offers).toEqual([runId]);
      expect(started).toEqual([]);
    });
  });
});
