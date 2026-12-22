import { describe, expect, it } from "vitest";
import { PrismaAgentSessionStore } from "~/persistence/prisma/agent-session.prisma.js";
import { PrismaProductSpend } from "~/persistence/prisma/product-spend.prisma.js";
import { PrismaProductRegistry } from "~/persistence/prisma/product-registry.prisma.js";
import { PrismaCostOverview } from "~/persistence/prisma/cost-overview.prisma.js";
import { PrismaWaitingRunStore } from "~/persistence/prisma/waiting-run.prisma.js";
import { PrismaRunRepository } from "~/persistence/prisma/run-repository.prisma.js";
import { utcMonthOf } from "~/domain/runs/cost-limits.js";
import type { AgentRunWorkflowInput } from "~/workflows/agent-run.workflow.js";
import { withDatabase, seedTenantProjectAndRun } from "./support/database.js";

const usage = (costUsd: number | null) => ({
  inputTokens: 1,
  outputTokens: 1,
  reasoningTokens: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  costUsd,
  turns: 1,
  longestTurnMs: null,
});

/** docs/specs/cost-limits.md. The spend the cap and the budget read, and the history of the limits. */
describe("the cost limits in PostgreSQL", () => {
  it("sums the month's spend of a product from its runs, setup runs and retros, and leaves out other months", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId, runId } = await seedTenantProjectAndRun(prisma);
      const sessions = new PrismaAgentSessionStore(prisma);
      const record = (key: string, costUsd: number | null) =>
        sessions.record({ tenantId, runId, role: "implementer", attempt: 1, runner: "claude", cliSessionId: null, model: "sonnet", effort: null, usage: usage(costUsd), durationMs: 1, outcome: "finished", idempotencyKey: key });
      await record("a", 1.25);
      await record("b", null);
      await record("c", 0.5);
      await prisma.agentSession.update({ where: { tenantId_idempotencyKey: { tenantId, idempotencyKey: "c" } }, data: { createdAt: new Date("2026-11-30T23:59:59Z") } });
      await prisma.repositorySetup.create({
        data: { tenantId, productId, repositoryFullName: "acme/app", githubInstallationId: "1", workflowId: "w-1", status: "proposed", sessionUsage: { runner: "claude", model: null, effort: null, outcome: "finished", durationMs: 1, tokens: 1, costUsd: 2 }, createdAt: new Date("2026-12-02T00:00:00Z") },
      });
      await prisma.repositorySetup.create({
        data: { tenantId, productId, repositoryFullName: "acme/app", githubInstallationId: "1", workflowId: "w-2", status: "failed", sessionUsage: { runner: "claude", model: null, effort: null, outcome: "hung", durationMs: 1, tokens: null, costUsd: null }, createdAt: new Date("2026-12-03T00:00:00Z") },
      });
      const retro = await prisma.retro.create({ data: { tenantId, workflowId: `retro-${runId}`, trigger: "schedule", status: "succeeded", windowEnd: new Date(), promptVersion: "retro/1" } });
      await prisma.retroSession.create({ data: { tenantId, retroId: retro.id, productId, status: "finished", costUsd: 0.75, createdAt: new Date("2026-12-04T00:00:00Z") } });
      await prisma.product.update({ where: { id: productId }, data: { monthlyBudgetUsd: 10 } });
      await prisma.agentSession.updateMany({ where: { tenantId, idempotencyKey: { in: ["a", "b"] } }, data: { createdAt: new Date("2026-12-05T00:00:00Z") } });

      const month = await new PrismaProductSpend(prisma).monthOf(productId, utcMonthOf(new Date("2026-12-15T00:00:00Z")));

      expect(month).toEqual({ budgetUsd: 10, spentUsd: 4, parts: { runs: 1.25, setups: 2, retros: 0.75 } });
    });
  });

  it("reads the cap of the run's product now and leaves out the sessions the caller counts itself", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId, runId } = await seedTenantProjectAndRun(prisma);
      const sessions = new PrismaAgentSessionStore(prisma);
      for (const [key, cost] of [["a", 0.2], ["b", 0.3]] as const) {
        await sessions.record({ tenantId, runId, role: "validator", attempt: 1, runner: "opencode", cliSessionId: null, model: null, effort: null, usage: usage(cost), durationMs: 1, outcome: "finished", idempotencyKey: key });
      }
      expect(await sessions.runCost(tenantId, runId)).toEqual({ capUsd: null, spentUsd: 0.5 });
      await prisma.product.update({ where: { id: productId }, data: { maxRunCostUsd: 0.5 } });
      expect(await sessions.runCost(tenantId, runId, ["b"])).toEqual({ capUsd: 0.5, spentUsd: 0.2 });
    });
  });

  it("records who changed a cost limit, and the product page reads the change with the user's name", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId } = await seedTenantProjectAndRun(prisma);
      const user = await prisma.user.create({ data: { id: `user-${productId}`, name: "Ada Admin", email: `${productId}@example.com`, emailVerified: true, createdAt: new Date(), updatedAt: new Date() } });
      const products = new PrismaProductRegistry(prisma);
      await products.updatePolicy(tenantId, productId, { monthlyBudgetUsd: 50, maxRunCostUsd: 2 }, user.id);
      await products.updatePolicy(tenantId, productId, { monthlyBudgetUsd: 50 }, user.id);
      const updated = await products.updatePolicy(tenantId, productId, { maxRunCostUsd: null }, "api-key:key-1");

      expect(updated).toMatchObject({ monthlyBudgetUsd: 50, maxRunCostUsd: null });
      const history = await new PrismaCostOverview(prisma).history(tenantId, productId, ["maxRunCostUsd", "monthlyBudgetUsd"]);
      expect(history.map((change) => [change.field, change.oldValue, change.newValue, change.changedBy]).sort()).toEqual(
        [
          ["maxRunCostUsd", null, 2, "Ada Admin"],
          ["maxRunCostUsd", 2, null, "API key key-1"],
          ["monthlyBudgetUsd", null, 50, "Ada Admin"],
        ].sort(),
      );
    });
  });

  // docs/specs/check-file-policy.md.
  it("holds the merge by default for a change to a check, and records one history row per change of the policy", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId } = await seedTenantProjectAndRun(prisma);
      const products = new PrismaProductRegistry(prisma);
      expect((await products.findById(tenantId, productId))?.checkFilePolicy).toBe("hold");
      await products.updatePolicy(tenantId, productId, { checkFilePolicy: "draft" }, "api-key:key-1");
      const updated = await products.updatePolicy(tenantId, productId, { checkFilePolicy: "draft" }, "api-key:key-1");
      expect(updated?.checkFilePolicy).toBe("draft");
      const history = await prisma.productPolicyChange.findMany({ where: { tenantId, productId, field: "checkFilePolicy" } });
      expect(history.map((change) => [change.oldValue, change.newValue])).toEqual([["hold", "draft"]]);
    });
  });

  it("holds a run for the budget, starts it through the adoption of its workflow, and cancels it on a stop", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, productId } = await seedTenantProjectAndRun(prisma);
      const store = new PrismaWaitingRunStore(prisma);
      const input = (suffix: string) => ({
        tenantId,
        productId,
        linearIssueId: null,
        linearAgentSessionId: `session-budget-${suffix}-${productId}`,
        temporalWorkflowId: `workflow-budget-${suffix}-${productId}`,
        autonomyLevel: "L2",
        workItemTitle: "Budget",
        workItemUrl: null,
        startInput: { tenantId } as AgentRunWorkflowInput,
        blockers: null,
      });
      const held = await store.createWaiting({ ...input("a"), status: "WAITING_FOR_BUDGET" });
      const blocked = await store.createWaiting(input("b"));
      expect(await store.holdForBudget(blocked.runId, "WAITING_FOR_UPDATE")).toBe(false);
      expect(await store.holdForBudget(blocked.runId, "WAITING_FOR_BLOCKERS")).toBe(true);
      expect((await store.listBudgetHeld()).filter((run) => run.productId === productId).map((run) => [run.id, run.status])).toEqual([
        [held.runId, "WAITING_FOR_BUDGET"],
        [blocked.runId, "WAITING_FOR_BUDGET"],
      ]);
      expect(await store.cancel(tenantId, blocked.runId, { source: "linear" }, new Date())).not.toBeNull();
      const adopted = await new PrismaRunRepository(prisma).adoptWaiting(`workflow-budget-a-${productId}`);
      expect(adopted?.status).toBe("RECEIVED");
    });
  });
});
