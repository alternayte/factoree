// The pull requests of acme/shop-web that people and other agents wrote, and their proofs.
import { prProofRunId, prProofRunWorkflowId } from "~/domain/pr-proof/pr-proof.js";
import { ago, DAY, HOUR, MINUTE, SECOND } from "../clock.js";
import { sha, sha256, uuid } from "../ids.js";
import type { Products } from "./products.js";
import { issueUrl } from "./runs.js";
import type { World } from "./world.js";

interface Plan {
  number: number;
  title: string;
  issue: { reference: string; title: string } | null;
  askedBy?: string;
  start: Date;
  /** Null while it runs. */
  seconds: number | null;
  conclusion: "success" | "neutral" | null;
  result: string | null;
  costUsd: number;
}

const PLANS: Plan[] = [
  { number: 612, title: "Show the delivery date in the cart", issue: { reference: "SHOP-241", title: "Delivery date in the cart" }, start: ago(3 * MINUTE), seconds: null, conclusion: null, result: null, costUsd: 0.19 },
  { number: 609, title: "Keep the filter when a customer goes back", issue: { reference: "SHOP-238", title: "The filter is lost on Back" }, askedBy: "ben-acme", start: ago(4 * HOUR), seconds: 412, conclusion: "neutral", result: "3 of 4 requirements proven: 1 failed", costUsd: 0.94 },
  { number: 604, title: "Bump the icon package", issue: null, start: ago(DAY + 2 * HOUR), seconds: 2, conclusion: "neutral", result: "No requirements found", costUsd: 0 },
  { number: 601, title: "Add a gift note to the order", issue: { reference: "SHOP-229", title: "Gift note" }, start: ago(2 * DAY), seconds: 538, conclusion: "success", result: "5 of 5 requirements proven", costUsd: 1.12 },
];

export const seedPrProofs = async ({ prisma, tenantId }: World, { shop }: Products): Promise<{ shopWeb: string }> => {
  const repositoryId = shop.repositories["acme/shop-web"];
  if (repositoryId === undefined) throw new Error("the demo holds no repository acme/shop-web");
  await prisma.repository.update({ where: { id: repositoryId }, data: { prProofMode: "automatic" } });
  for (const plan of PLANS) {
    const id = uuid(`pr-proof-${plan.number}`);
    const endedAt = plan.seconds === null ? null : new Date(plan.start.getTime() + plan.seconds * SECOND);
    await prisma.prProof.create({
      data: {
        ...{ id, tenantId, productId: shop.id, repositoryId, number: plan.number, title: plan.title, url: `https://github.com/acme/shop-web/pull/${plan.number}` },
        ...{ headSha: sha(`pr-${plan.number}`), mergeBaseSha: sha("shop-web-main"), trigger: plan.askedBy === undefined ? "automatic" : "asked", askedBy: plan.askedBy ?? null },
        ...(plan.issue === null ? {} : { issue: { ...plan.issue, url: issueUrl(plan.issue.reference), author: "Ada Park", editedAt: plan.start.toISOString(), sha256: sha256(plan.issue.title), whole: true } }),
        ...{ status: endedAt === null ? "running" : "finished", conclusion: plan.conclusion, result: plan.result, createdAt: plan.start, endedAt },
      },
    });
    if (plan.costUsd === 0) continue;
    const runId = prProofRunId(uuid(`pr-proof-run-${plan.number}`));
    await prisma.run.create({
      data: {
        ...{ id: runId, tenantId, productId: shop.id, prProofId: id, linearAgentSessionId: runId, temporalWorkflowId: prProofRunWorkflowId(runId) },
        ...{ status: endedAt === null ? "VALIDATING" : "READY_FOR_HUMAN", autonomyLevel: "L3", createdAt: plan.start },
        agentSessions: { create: { tenantId, role: "validator", attempt: 1, runner: shop.runner, outcome: "finished", costUsd: plan.costUsd, idempotencyKey: `pr-proof:${runId}:validator`, createdAt: endedAt ?? plan.start } },
      },
    });
  }
  return { shopWeb: repositoryId };
};
