// The runs of the last 30 days: what each one worked on, how it ended and what it cost. The story run
// (story.ts) and the failed run (failed-run.ts) have files of their own, because the docs open them.
import type { AgentSessionRole } from "~/domain/runs/agent-session.js";
import { failureCategoryOf } from "~/domain/runs/failure-category.js";
import type { RunStageName } from "~/domain/runs/run-stage.js";
import type { RunFailureReason, RunStatus } from "~/domain/runs/run-status.js";
import type { ToolKind } from "~/domain/runs/session-pulse.js";
import type { PullRequestEvent } from "~/domain/pull-requests/pull-request-event.js";
import { PrismaPullRequestStore } from "~/persistence/prisma/pull-request-store.prisma.js";
import { DAY, DEMO_NOW, HOUR, MINUTE, ago, at } from "../clock.js";
import { RELEASE, sha, sha256, uuid } from "../ids.js";
import type { DemoProduct, Products } from "./products.js";
import type { World } from "./world.js";


/** A factor around 1 that depends only on the name, so two runs differ and a retake does not. */
export const vary = (name: string, spread = 0.25): number => 1 - spread + (parseInt(sha(name).slice(0, 6), 16) / 0xffffff) * 2 * spread;

export const issueUrl = (key: string): string => `https://linear.app/acme/issue/${key}`;
export const runIdOf = (key: string): string => uuid(`run-${key}`);

const ACTIVE: RunStatus[] = ["REFINING", "RESOLVING_CONTEXT", "BUILDING_VALIDATION_CONTRACT", "QUEUED", "PREPARING", "IMPLEMENTING", "VERIFYING", "USER_VALIDATING", "REVIEWING", "PUBLISHING"];

export interface RunPlan {
  /** The issue, such as SHOP-198. A follow-up of the same issue adds a suffix, such as SHOP-198/2. */
  key: string;
  title: string;
  repository: string;
  start: Date;
  /** The active minutes, or the minutes so far of a live run. */
  minutes: number;
  costUsd: number;
  repairs?: number;
  /** The status the run ended in, or the stage a live run is in. */
  status: RunStatus;
  failure?: { reason: RunFailureReason; message: string; stage: RunStatus };
  pullRequest?: { number: number; mergedAfter?: number; closedAfter?: number; failedDeploy?: boolean; changesRequested?: string };
  /** The minutes that the run waited for a human answer. */
  answeredAfter?: number;
  /** The minutes that the run waited for a run slot. */
  slotWait?: number;
  blockers?: Array<{ identifier: string; state: string; pullRequestUrls: string[] }>;
  /** The run that this one follows, and the human reply that started it. */
  followUp?: { of: string; reply: string } | { ofPullRequest: string };
  /** The failed run that Factoree recovers with this one. */
  recovers?: string;
  provider?: "kiln" | "e2b";
  /** The labels of the assertions, which the run passed. */
  assertions?: number;
}

interface Step {
  status: RunStatus;
  stage: RunStageName | null;
  role: AgentSessionRole | null;
  share: number;
  /** The step starts with the step before it. */
  beside?: boolean;
}

interface Span extends Omit<Step, "share"> {
  attempt: number;
  from: Date;
  to: Date;
  /** The step where a live run is now. */
  running: boolean;
}

const PREPARATION: Step[] = [
  { status: "PREPARING", stage: "prepare_sandbox", role: null, share: 3 },
  { status: "REFINING", stage: "refiner", role: "refiner", share: 14 },
  { status: "RESOLVING_CONTEXT", stage: null, role: null, share: 1 },
  { status: "BUILDING_VALIDATION_CONTRACT", stage: null, role: null, share: 1 },
];
/** The check sprite of the reviewer builds beside verify, and the reviewer works beside the validator. */
const ATTEMPT: Step[] = [
  { status: "IMPLEMENTING", stage: "implementer", role: "implementer", share: 38 },
  { status: "IMPLEMENTING", stage: "prepare_check_sprite", role: null, share: 2 },
  { status: "VERIFYING", stage: "verify", role: null, share: 12 },
  { status: "VERIFYING", stage: "prepare_check_sprite", role: null, share: 2, beside: true },
  { status: "USER_VALIDATING", stage: "validator", role: "validator", share: 16 },
  { status: "USER_VALIDATING", stage: "reviewer", role: "reviewer", share: 12, beside: true },
];
/** What follows the attempt that passed. */
const PROOF: Step[] = [
  { status: "REVIEWING", stage: null, role: null, share: 1 },
  { status: "REVIEWING", stage: "base_run", role: null, share: 5 },
  { status: "PUBLISHING", stage: "publish", role: null, share: 2 },
];

/** The stages of a run, cut where the run ended or where a live run is now. */
const spansOf = (plan: RunPlan, startedAt: Date): Span[] => {
  const attempts = (plan.repairs ?? 0) + 1;
  const live = plan.failure === undefined && ACTIVE.includes(plan.status);
  const last = plan.failure?.stage ?? (live ? plan.status : "PUBLISHING");
  const steps = [
    ...PREPARATION.map((step) => ({ ...step, attempt: 1 })),
    // A repair is shorter than the first attempt.
    ...Array.from({ length: attempts }, (_, index) =>
      ATTEMPT.map((step) => ({ ...step, status: index > 0 && step.status === "IMPLEMENTING" ? ("REPAIRING" as const) : step.status, attempt: index + 1, share: step.share * (index === 0 ? 1 : 0.5) })),
    ).flat(),
    ...PROOF.map((step) => ({ ...step, attempt: attempts })),
  ];
  const isLast = (step: Step): boolean => step.beside !== true && step.stage !== "prepare_check_sprite" && step.stage !== "base_run" && (step.status === last || (last === "IMPLEMENTING" && step.status === "REPAIRING"));
  const end = steps.findLastIndex(isLast);
  const taken = steps.slice(0, steps[end + 1]?.beside === true ? end + 2 : end + 1);
  // The times first count in shares. The minutes of the plan then set their length.
  let clock = 0;
  let previous = 0;
  const parts = taken.map((step, index) => {
    const from = step.beside === true ? previous + 0.01 : clock;
    const to = from + step.share * vary(`${plan.key}-${index}`);
    previous = from;
    clock = Math.max(clock, to);
    return { ...step, from, to, running: live && index === end };
  });
  if (live && last === "REVIEWING") {
    // The reviewer still works after the validator ended.
    const reviewer = parts.findLast((part) => part.stage === "reviewer");
    if (reviewer !== undefined) Object.assign(reviewer, { to: clock, running: true });
  }
  const dateOf = (share: number): Date => new Date(startedAt.getTime() + (share / clock) * plan.minutes * MINUTE);
  return parts.map(({ from, to, ...part }) => ({ ...part, from: dateOf(from), to: part.running ? dateOf(clock) : dateOf(to) }));
};

const PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  "claude-opus-5-6": { input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5 },
  "claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  "deepseek/deepseek-v4-pro": { input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0 },
  "deepseek/deepseek-flash": { input: 0.15, output: 0.6, cacheRead: 0.015, cacheWrite: 0 },
  "zai/glm-5.4": { input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 },
};

/** Token counts that give the cost at the price of the model. */
export const usageOf = (model: string, costUsd: number) => {
  const price = PRICES[model];
  if (price === undefined) throw new Error(`the demo has no price for ${model}`);
  const tokens = (share: number, usd: number): number => (usd === 0 ? 0 : Math.round(((costUsd * share) / usd) * 1_000_000));
  const cached = price.cacheWrite === 0;
  return {
    inputTokens: tokens(cached ? 0.35 : 0.12, price.input),
    outputTokens: tokens(0.4, price.output),
    reasoningTokens: 0,
    cacheReadTokens: tokens(0.25, price.cacheRead),
    cacheWriteTokens: tokens(cached ? 0 : 0.23, price.cacheWrite),
    costUsd,
  };
};

const MODELS: Record<string, Record<"refiner" | "implementer" | "validator" | "reviewer", { model: string; effort: string | null }>> = {
  Anthology: {
    refiner: { model: "deepseek/deepseek-flash", effort: "high" },
    implementer: { model: "deepseek/deepseek-flash", effort: "max" },
    validator: { model: "deepseek/deepseek-flash", effort: "low" },
    reviewer: { model: "deepseek/deepseek-flash", effort: "high" },
  },
  Shop: {
    refiner: { model: "claude-sonnet-5-6", effort: "medium" },
    implementer: { model: "claude-opus-5-6", effort: "high" },
    validator: { model: "claude-haiku-5-5", effort: "low" },
    reviewer: { model: "claude-sonnet-5-6", effort: "high" },
  },
  Payments: {
    refiner: { model: "claude-sonnet-5-6", effort: null },
    implementer: { model: "claude-opus-5-6", effort: "xhigh" },
    validator: { model: "claude-sonnet-5-6", effort: null },
    reviewer: { model: "claude-sonnet-5-6", effort: "high" },
  },
};
const COST_SHARE: Partial<Record<AgentSessionRole, number>> = { refiner: 1, implementer: 6, validator: 1, reviewer: 1.6 };

const productOf = (products: Products, key: string): DemoProduct => {
  const product = Object.values(products).find((entry: DemoProduct) => key.startsWith(`${entry.teamKey}-`)) as DemoProduct | undefined;
  if (product === undefined) throw new Error(`no demo product holds the issue ${key}`);
  return product;
};

/** Writes one run with its stages, sessions, status history, target and pull request. */
export const seedRun = async (world: World, products: Products, plan: RunPlan): Promise<string> => {
  const { prisma, tenantId } = world;
  const product = productOf(products, plan.key);
  const issue = plan.key.split("/")[0]!;
  const runId = runIdOf(plan.key);
  const answerWait = (plan.answeredAfter ?? 0) * MINUTE;
  const slotWait = (plan.slotWait ?? 0) * MINUTE;
  const waiting = plan.status.startsWith("WAITING_FOR_") || plan.status === "QUEUED";
  const live = waiting || (ACTIVE.includes(plan.status) && plan.failure === undefined);
  const spans = plan.status === "WAITING_FOR_BLOCKERS" ? [] : spansOf(plan, plan.start);
  // The wait of a slot comes before the sandbox, and the wait of an answer after the refiner.
  for (const [status, wait] of [["PREPARING", slotWait], ["RESOLVING_CONTEXT", answerWait]] as const) {
    const waitAt = spans.findIndex((span) => span.status === status);
    if (wait > 0 && waitAt >= 0) for (const span of spans.slice(waitAt)) Object.assign(span, { from: new Date(span.from.getTime() + wait), to: new Date(span.to.getTime() + wait) });
  }
  const end = new Date(Math.max(plan.start.getTime(), ...spans.map((span) => span.to.getTime())));
  const provider = plan.provider ?? "kiln";
  const reached = (status: RunStatus): boolean => spans.some((span) => span.status === status);
  const published = plan.pullRequest;
  const url = published === undefined ? null : `https://github.com/${plan.repository}/pull/${published.number}`;
  const state = published === undefined ? null : published.mergedAfter !== undefined ? "merged" : published.closedAfter !== undefined ? "closed" : "open";
  const commitSha = published === undefined ? null : sha(`${plan.key}-commit`);

  await prisma.run.create({
    data: {
      id: runId,
      tenantId,
      productId: product.id,
      linearIssueId: uuid(`issue-${issue}`),
      linearAgentSessionId: uuid(`session-${issue}`),
      temporalWorkflowId: `agent-run:${tenantId}:${uuid(`session-${plan.key}`)}${plan.followUp !== undefined && "ofPullRequest" in plan.followUp ? ":pr-follow-up:1" : ""}`,
      status: plan.status,
      failureReason: plan.failure?.reason ?? null,
      failureCategory: plan.failure === undefined ? null : failureCategoryOf(plan.failure.reason),
      failureMessage: plan.failure?.message ?? null,
      workItemTitle: plan.title,
      workItemUrl: issueUrl(issue),
      workItemSha256: sha256(plan.title),
      autonomyLevel: product.name === "Shop" ? "L4" : product.name === "Payments" ? "L2" : "L3",
      implementerRunner: product.runner,
      validatorRunner: product.runner,
      reviewerRunner: product.runner,
      sandboxProviderId: reached("PREPARING") ? provider : null,
      spriteAdapter: live && reached("PREPARING") ? provider : null,
      spriteId: live && reached("PREPARING") ? `sbx-${sha(plan.key).slice(0, 12)}` : null,
      factoreeVersion: RELEASE.version,
      factoreeCommit: RELEASE.commit,
      contextContractVersion: reached("BUILDING_VALIDATION_CONTRACT") ? sha256(`${plan.key}-context`) : null,
      validationContractVersion: reached("IMPLEMENTING") ? sha256(`${plan.key}-contract`) : null,
      repairCount: plan.repairs ?? 0,
      proofPackDocument: { run: { repairLimit: product.name === "Payments" ? 3 : 2 } },
      ...(plan.blockers === undefined ? {} : { blockers: plan.blockers.map((blocker) => ({ issueId: uuid(`issue-${blocker.identifier}`), url: issueUrl(blocker.identifier), ...blocker })) }),
      ...(plan.followUp !== undefined && "of" in plan.followUp ? { followUpReply: plan.followUp.reply, followUpOfRunId: runIdOf(plan.followUp.of) } : {}),
      ...(plan.recovers === undefined ? {} : { recoveryOfRunId: runIdOf(plan.recovers) }),
      humanMessages: plan.answeredAfter === undefined ? 0 : 1,
      createdAt: plan.start,
      startedAt: plan.status === "WAITING_FOR_BLOCKERS" ? null : plan.start,
      slotGrantedAt: spans.find((span) => span.status === "PREPARING")?.from ?? null,
      completedAt: live ? null : end,
      waitedMs: answerWait + slotWait,
    },
  });

  // The status history, as the trigger of the database writes it.
  const changes: Array<[RunStatus, Date]> = [["RECEIVED", plan.start]];
  if (plan.status === "WAITING_FOR_BLOCKERS" || plan.status === "QUEUED") changes.push([plan.status, plan.start]);
  for (const [index, span] of spans.entries()) {
    if (span.status === spans[index - 1]?.status) continue;
    if (span.status === "PREPARING" && slotWait > 0) changes.push(["QUEUED", plan.start]);
    if (span.status === "RESOLVING_CONTEXT" && answerWait > 0) changes.push(["WAITING_FOR_INPUT", new Date(span.from.getTime() - answerWait)]);
    changes.push([span.status, span.from]);
  }
  if (!ACTIVE.includes(plan.status) && plan.status !== "WAITING_FOR_BLOCKERS") changes.push([plan.status, end]);
  await prisma.runStatusChange.createMany({
    data: changes.map(([toStatus, createdAt], index) => ({ tenantId, runId, fromStatus: changes[index - 1]?.[0] ?? null, toStatus, createdAt: new Date(createdAt.getTime() + index) })),
  });

  const done = spans.filter((span) => !span.running);
  const recorded = done.flatMap((span, index) =>
    span.stage === null ? [] : [{ tenantId, runId, stage: span.stage, attempt: span.attempt, sandboxId: `sbx-${sha(`${plan.key}-${index}`).slice(0, 12)}`, startedAt: span.from, endedAt: span.to }],
  );
  await prisma.runStage.createMany({ data: recorded });

  const sessions = spans.filter((span) => span.role !== null);
  const weight = sessions.reduce((sum, span) => sum + (COST_SHARE[span.role!] ?? 1) * (span.attempt > 1 ? 0.5 : 1), 0);
  for (const span of sessions) {
    const running = span.running;
    const role = span.role as "refiner" | "implementer" | "validator" | "reviewer";
    const { model, effort } = MODELS[product.name]![role];
    const durationMs = span.to.getTime() - span.from.getTime();
    const cost = (plan.costUsd * (COST_SHARE[role] ?? 1) * (span.attempt > 1 ? 0.5 : 1)) / weight;
    await prisma.agentSession.create({
      data: {
        tenantId,
        runId,
        role,
        attempt: span.attempt,
        runner: product.runner,
        model,
        effort,
        ...(running ? {} : { ...usageOf(model, cost), durationMs, modelMs: Math.round(durationMs * 0.68), toolMs: Math.round(durationMs * 0.27), turns: Math.max(4, Math.round(durationMs / 21_000)) }),
        outcome: running ? "running" : "finished",
        idempotencyKey: `run:${runId}:${role}:${span.attempt}`,
        ...(running ? { processId: "proc-1", sandboxId: `sbx-${sha(plan.key).slice(0, 12)}`, processStartedAt: span.from } : {}),
        createdAt: running ? span.from : span.to,
      },
    });
  }

  const repositoryId = product.repositories[plan.repository];
  if (repositoryId === undefined) throw new Error(`the demo product ${product.name} holds no repository ${plan.repository}`);
  if (reached("RESOLVING_CONTEXT")) {
    await prisma.runTarget.create({
      data: {
        tenantId,
        runId,
        repositoryId,
        selectionReason: "It is the only repository of the product that holds the files the issue names.",
        baseSha: sha(`${plan.key}-base`),
        patchSha256: commitSha === null ? null : sha256(`${plan.key}-patch`),
        commitSha,
        pullRequestUrl: url,
        pullRequestNumber: published?.number ?? null,
        pullRequestState: state,
      },
    });
  }

  if (published !== undefined && url !== null && commitSha !== null) {
    const pulls = new PrismaPullRequestStore(prisma);
    const opened = new Date(end.getTime() - 20_000);
    const pull = await at(opened, () =>
      pulls.recordPublished({
        tenantId,
        runId,
        repositoryId,
        number: published.number,
        url,
        headBranch: `factoree/${issue.toLowerCase()}`,
        headSha: commitSha,
        baseBranch: "main",
        baseSha: sha(`${plan.key}-base`),
        autonomyLevel: product.name === "Shop" ? "L4" : product.name === "Payments" ? "L2" : "L3",
      }),
    );
    if (published.changesRequested !== undefined) {
      const review: PullRequestEvent = {
        kind: "review",
        deliveryId: uuid(`delivery-${plan.key}`),
        action: "submitted",
        reviewId: published.number * 1000,
        state: "changes_requested",
        commitSha,
        reviewerLogin: "mina-costa",
        reviewerType: "User",
        authorAssociation: "MEMBER",
        body: published.changesRequested,
      };
      await at(new Date(opened.getTime() + 50 * MINUTE), () => pulls.recordEvent(tenantId, pull.id, review));
    }
    const closeAfter = published.mergedAfter ?? published.closedAfter;
    if (closeAfter !== undefined) {
      const merged = published.mergedAfter !== undefined;
      const closedAt = new Date(opened.getTime() + closeAfter * HOUR);
      await pulls.markClosed(tenantId, pull.id, { merged, mergeCommitSha: merged ? sha(`${plan.key}-merge`) : null, closedAt });
      if (merged && published.failedDeploy === true) {
        await prisma.pullRequestDeploy.create({
          data: {
            ...{ tenantId, pullRequestId: pull.id, runId, key: `failure:${published.number}00`, environment: "production", state: "failure", deploymentId: `${published.number}00` },
            ...{ sha: sha(`${plan.key}-merge`), createdAt: new Date(closedAt.getTime() + 9 * MINUTE), resolvedAt: new Date(closedAt.getTime() + 3 * HOUR) },
          },
        });
      }
    }
  }
  return runId;
};

/** A time of day in UTC, a number of days ago. */
const day = (daysAgo: number, clock: string): Date => {
  const [hours, minutes] = clock.split(":").map(Number) as [number, number];
  return new Date(Math.floor(DEMO_NOW.getTime() / DAY) * DAY - daysAgo * DAY + hours * HOUR + minutes * MINUTE);
};

type Row = [key: string, title: string, repository: string, daysAgo: number, clock: string, minutes: number, costUsd: number, repairs: number, pull: number, openHours: number, extra?: Partial<RunPlan>];
const WEB = "acme/shop-web";
const API = "acme/shop-api";
const PAY = "acme/payments";
const ANT = "alternayte/anthology";

/** Runs with a pull request. An open pull request has 0 open hours. */
const MERGED: Row[] = [
  ["SHOP-151", "Show the delivery date in the order confirmation email", API, 29, "09:12", 24, 3.1, 0, 402, 3.2],
  ["FAC-71", "Sort the library by the date a title was added", ANT, 29, "18:40", 11, 0.11, 0, 12, 14.5],
  ["SHOP-154", "Keep the selected filters when a visitor goes back to the product list", WEB, 28, "10:05", 31, 4.4, 1, 511, 5.1],
  ["PAY-31", "Return a clear error for a refund above the paid amount", PAY, 28, "13:20", 42, 5.6, 1, 208, 22],
  ["SHOP-157", "Add a unit price to products that sell by weight", WEB, 27, "08:50", 27, 3.6, 0, 514, 2.4],
  ["FAC-74", "Import ratings from a CSV file with half stars", ANT, 26, "19:15", 16, 0.17, 1, 14, 12],
  ["SHOP-160", "Return 404 for a deleted product, not an empty page", API, 25, "11:30", 18, 2.3, 0, 405, 1.8],
  ["SHOP-162", "Announce the cart count to a screen reader after each change", WEB, 25, "14:10", 22, 2.9, 0, 518, 4.6],
  ["PAY-34", "Retry a webhook delivery with a longer pause each time", PAY, 24, "09:40", 47, 6.2, 1, 211, 19],
  ["SHOP-165", "Load the product images in the size of the screen", WEB, 23, "10:20", 29, 3.8, 0, 521, 3.3, { pullRequest: { number: 521, mergedAfter: 3.3, failedDeploy: true } }],
  ["FAC-79", "Show the year next to the title in the search results", ANT, 22, "20:05", 9, 0.08, 0, 17, 10.5],
  ["SHOP-168", "Limit the coupon field to one coupon per order", API, 22, "13:45", 26, 3.4, 1, 409, 6.2],
  ["SHOP-171", "Add the VAT number to the invoice of a company", API, 21, "09:05", 38, 5.2, 1, 411, 7.5, { answeredAfter: 41 }],
  ["PAY-37", "Store the card network next to each payment", PAY, 20, "10:55", 35, 4.9, 0, 214, 26, { slotWait: 18 }],
  ["SHOP-174", "Fix the price filter that ignores the lower limit", WEB, 19, "11:15", 19, 2.2, 0, 526, 1.4],
  ["SHOP-176", "Show the stock per size on the product page", WEB, 18, "08:35", 33, 4.7, 1, 529, 5.9],
  ["FAC-83", "Add a dark theme that follows the system setting", ANT, 18, "18:20", 21, 0.21, 1, 21, 15],
  ["SHOP-179", "Send the order number in the page title of the status page", WEB, 17, "15:00", 14, 1.7, 0, 531, 0.9],
  ["PAY-41", "Reject a payment session that is older than 30 minutes", PAY, 15, "09:30", 44, 5.8, 1, 217, 21],
  ["SHOP-183", "Sort the search results by relevance, then by stock", API, 15, "13:10", 36, 4.9, 1, 417, 8.4],
  ["SHOP-186", "Let a customer download all invoices of a year", API, 14, "10:40", 41, 5.7, 1, 419, 6.6, { answeredAfter: 23 }],
  ["FAC-88", "Keep the search text when the reader opens a title and goes back", ANT, 14, "19:50", 12, 0.12, 0, 24, 13],
  ["SHOP-189", "Show the return address for the country of the order", WEB, 13, "09:25", 23, 3, 0, 538, 2.7],
  ["SHOP-191", "Stop the double submit of the address form", WEB, 12, "14:35", 17, 2.1, 0, 540, 1.1],
  ["PAY-44", "Write the reason of a declined card to the audit log", PAY, 12, "10:15", 39, 6.4, 0, 220, 17],
  ["SHOP-194", "Add a filter for products that are in stock", WEB, 11, "08:45", 28, 3.7, 0, 543, 3.6],
  ["FAC-92", "Group the statistics page by month", ANT, 11, "18:30", 18, 0.19, 1, 27, 11],
  ["SHOP-196", "Round the tax per line, not per order", API, 10, "11:05", 34, 4.8, 1, 424, 9.2, { answeredAfter: 64 }],
  ["SHOP-198", "Show an estimated delivery date in the cart", WEB, 9, "09:50", 32, 4.5, 1, 547, 4.2, { pullRequest: { number: 547, mergedAfter: 4.2, changesRequested: "The date ignores the public holidays of the destination country. Use the calendar of the shipping service." } }],
  ["PAY-47", "Add an idempotency key to the capture endpoint", PAY, 9, "13:25", 52, 8.9, 1, 223, 23, { slotWait: 31 }],
  ["SHOP-201", "Focus the first field with an error after a failed checkout", WEB, 8, "10:30", 21, 2.6, 0, 550, 1.6],
  ["FAC-96", "Show a clear message when the film service does not answer", ANT, 8, "20:10", 13, 0.13, 0, 30, 12.5],
  ["SHOP-203", "Keep a guest cart for 30 days", API, 7, "09:15", 37, 5.1, 1, 431, 5.4],
  ["SHOP-206", "Group the order history by year", WEB, 6, "13:55", 20, 2.5, 0, 554, 2.2],
  ["PAY-50", "Show the settlement date in the payout report", PAY, 6, "10:05", 33, 7.4, 0, 226, 20],
  ["SHOP-209", "Add the gift message to the packing slip", API, 5, "11:20", 25, 3.3, 0, 435, 3.9, { slotWait: 9 }],
  ["FAC-101", "Mark a title as finished from the list", ANT, 5, "18:55", 14, 0.14, 0, 33, 9.5],
  ["SHOP-213", "CartTotalException for a cart that expired", API, 3, "16:40", 27, 3.5, 0, 437, 2.6],
  ["SHOP-212", "Return the shop to the language of the visitor after the login", WEB, 4, "09:35", 24, 3.2, 1, 558, 2.9],
  ["SHOP-215", "Hide a coupon that expired from the account page", WEB, 2, "10:50", 16, 1.9, 0, 561, 1.3],
  ["PAY-53", "Log each change of a payout account", PAY, 2, "09:10", 40, 9.3, 1, 229, 18],
];
const OPEN: Row[] = [
  ["SHOP-218", "Show the price per litre in the product list", WEB, 1, "13:30", 22, 2.8, 0, 564, 0],
  ["PAY-55", "Refuse a second refund while the first one is pending", PAY, 1, "14:05", 46, 9.8, 1, 232, 0],
  ["SHOP-227", "Saving an empty address name answers 500", API, 0, "06:10", 18, 2.1, 0, 438, 0],
  ["FAC-104", "Add a shortcut key that opens the search", ANT, 1, "19:25", 10, 0.09, 0, 34, 0],
];
const CLOSED: Row[] = [
  ["SHOP-169", "Move the newsletter form to the footer", WEB, 23, "15:40", 15, 1.8, 0, 523, 30],
  ["SHOP-199", "Show a banner for free delivery on every page", WEB, 9, "15:15", 19, 2.3, 0, 548, 21],
];

const FAILED: RunPlan[] = [
  {
    ...{ key: "SHOP-173", title: "Replace the image carousel of the home page", repository: WEB, start: day(19, "14:20"), minutes: 63, costUsd: 8.7, repairs: 2, status: "FAILED" },
    failure: { reason: "VALIDATION_FAILED", stage: "USER_VALIDATING", message: "The run spent its 2 repairs. The carousel still moves while a reader holds the keyboard focus on a slide (AC-3)." },
  },
  {
    ...{ key: "PAY-39", title: "Move the payout job to the new queue", repository: PAY, start: day(17, "10:40"), minutes: 58, costUsd: 11.2, repairs: 1, status: "FAILED_REVIEW" },
    failure: { reason: "REVIEW_BLOCKING_FINDINGS", stage: "REVIEWING", message: "The reviewer found that the job marks a payout as sent before the bank accepts it. The run spent its repairs." },
  },
  {
    ...{ key: "SHOP-181", title: "Speed up the category page", repository: API, start: day(16, "09:55"), minutes: 71, costUsd: 12, repairs: 1, status: "FAILED" },
    failure: { reason: "COST_CAP_REACHED", stage: "IMPLEMENTING", message: "The run spent 12.03 USD and the cost cap of the product is 12.00 USD. Raise the cap or split the issue." },
  },
  {
    ...{ key: "FAC-94", title: "Import a list from a public profile page", repository: ANT, start: day(9, "19:05"), minutes: 6, costUsd: 0.03, status: "FAILED" },
    failure: { reason: "REFINEMENT_UNRESOLVED", stage: "REFINING", message: "The question \"Which sites must the import read?\" had no answer after 3 rounds." },
  },
  {
    ...{ key: "SHOP-205", title: "Try a new order of the checkout steps", repository: WEB, start: day(7, "15:30"), minutes: 12, costUsd: 1.4, status: "CANCELLED" },
    failure: { reason: "STOPPED_BY_HUMAN", stage: "IMPLEMENTING", message: "Sam Okafor stopped the run in Linear." },
  },
  {
    ...{ key: "PAY-49", title: "Read the exchange rates from the new provider", repository: PAY, start: day(7, "10:10"), minutes: 3, costUsd: 0, status: "FAILED_CONFIGURATION" },
    failure: { reason: "CONFIGURATION_INVALID", stage: "PREPARING", message: "The bootstrap command failed: the sandbox could not resolve rates.fxfeed.example. The host is not on the allow list of the product." },
  },
];

/** The runs that follow another run: a human reply, a review of the pull request, or a recovery. */
const FOLLOWING: RunPlan[] = [
  {
    ...{ key: "SHOP-173/2", title: "Replace the image carousel of the home page", repository: WEB, start: day(18, "09:10"), minutes: 34, costUsd: 4.9, status: "READY_FOR_HUMAN" },
    followUp: { of: "SHOP-173", reply: "Drop the carousel. Show the 4 images in a grid that does not move." },
    pullRequest: { number: 527, mergedAfter: 2.8 },
  },
  { key: "SHOP-198/2", title: "Show an estimated delivery date in the cart", repository: WEB, start: day(9, "11:20"), minutes: 17, costUsd: 1.9, status: "READY_FOR_HUMAN", followUp: { ofPullRequest: "SHOP-198" } },
  { key: "SHOP-196/2", title: "Round the tax per line, not per order", repository: API, start: day(10, "14:05"), minutes: 12, costUsd: 1.3, status: "READY_FOR_HUMAN", followUp: { ofPullRequest: "SHOP-196" } },
  {
    ...{ key: "PAY-46", title: "Show the fee of each payout", repository: PAY, start: day(11, "13:05"), minutes: 8, costUsd: 0.7, status: "FAILED" },
    failure: { reason: "PROVIDER_UNREACHABLE", stage: "IMPLEMENTING", message: "The sandbox could not reach api.anthropic.com 3 times in the same step. Factoree planned one recovery run." },
  },
  { key: "PAY-46/2", title: "Show the fee of each payout", repository: PAY, start: day(11, "13:24"), minutes: 37, costUsd: 5.6, status: "READY_FOR_HUMAN", recovers: "PAY-46", pullRequest: { number: 221, mergedAfter: 15 } },
];

/** Each live run, in the stage where a person finds it now. */
const LIVE: RunPlan[] = [
  { key: "SHOP-231", title: "Let a customer change the delivery address before the parcel leaves", repository: API, start: ago(19 * MINUTE), minutes: 19, costUsd: 1.3, status: "IMPLEMENTING" },
  { key: "SHOP-233", title: "Show the cart total with the delivery cost", repository: WEB, start: ago(26 * MINUTE), minutes: 26, costUsd: 3.4, status: "VERIFYING" },
  { key: "FAC-118", title: "Show the covers in a grid on a wide screen", repository: ANT, start: ago(14 * MINUTE), minutes: 14, costUsd: 0.12, status: "REVIEWING" },
  { key: "PAY-57", title: "Send a receipt for a partial refund", repository: PAY, start: ago(38 * MINUTE), minutes: 38, costUsd: 3.6, status: "USER_VALIDATING", provider: "e2b" },
  { key: "PAY-58", title: "Show the bank reference on the refund page", repository: PAY, start: ago(11 * MINUTE), minutes: 4, costUsd: 0.4, status: "QUEUED" },
  {
    ...{ key: "SHOP-236", title: "Show the free delivery limit under the cart total", repository: WEB, start: ago(52 * MINUTE), minutes: 0, costUsd: 0, status: "WAITING_FOR_BLOCKERS" },
    blockers: [
      { identifier: "SHOP-233", state: "started", pullRequestUrls: [] },
      { identifier: "SHOP-215", state: "completed", pullRequestUrls: ["https://github.com/acme/shop-web/pull/561"] },
    ],
  },
];

export const seedRuns = async (world: World, products: Products): Promise<void> => {
  const plan = ([key, title, repository, daysAgo, clock, minutes, costUsd, repairs, number, , extra]: Row, pullRequest: RunPlan["pullRequest"]): RunPlan => ({
    ...{ key, title, repository, start: day(daysAgo, clock), minutes: minutes * vary(`${key}-time`, 0.08), costUsd: costUsd * vary(`${key}-cost`, 0.06), repairs, status: "READY_FOR_HUMAN" as const },
    pullRequest: { number, ...pullRequest },
    ...extra,
  });
  for (const row of MERGED) await seedRun(world, products, plan(row, { number: row[8], mergedAfter: row[9] }));
  for (const row of OPEN) await seedRun(world, products, plan(row, { number: row[8] }));
  for (const row of CLOSED) await seedRun(world, products, plan(row, { number: row[8], closedAfter: row[9] }));
  for (const other of [...FAILED, ...FOLLOWING, ...LIVE]) await seedRun(world, products, other);
  // What each agent did last. The factory floor shows it.
  const pulses: Array<[key: string, role: AgentSessionRole, toolKind: ToolKind]> = [
    ["SHOP-231", "implementer", "edit"],
    ["FAC-118", "reviewer", "read"],
    ["PAY-57", "validator", "browser"],
  ];
  for (const [key, role, toolKind] of pulses) {
    await world.prisma.sessionPulse.create({ data: { tenantId: world.tenantId, runId: runIdOf(key), role, toolKind, lastOutputAt: ago(2_000), createdAt: ago(2_000) } });
  }
  // The live sandboxes of each provider, with the held slots of each run.
  for (const [adapter, key, live] of [["kiln", "SHOP-231", 1], ["kiln", "SHOP-233", 3], ["kiln", "FAC-118", 3], ["e2b", "PAY-57", 3]] as const) {
    for (let slot = 0; slot < 3; slot += 1) {
      await world.prisma.sandboxLease.create({ data: { adapter, runId: runIdOf(key), held: slot >= live, memoryMb: 4096, sandboxId: slot < live ? `sbx-${sha(`${key}-${slot}`).slice(0, 12)}` : null, createdAt: ago(8 * MINUTE) } });
    }
  }
};
