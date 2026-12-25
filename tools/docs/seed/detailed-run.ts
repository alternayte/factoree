// Writes one run with everything that the run page can show, from data in a file of its own. The story
// run (story.ts), the repaired run (repaired-run.ts) and the failed run (failed-run.ts) use it.
import { renderContextContract, hashContextContract, CONTEXT_CONTRACT_VERSION } from "~/domain/context/context-contract.js";
import type { SelectedContextItem } from "~/domain/context/conflicts.js";
import type { ContextGatewayHit } from "~/domain/context/context-gateway.js";
import type { NewRunEvent } from "~/domain/diagnostics/run-event.js";
import type { ReviewFinding } from "~/domain/review/review-report.js";
import type { AgentSessionRole } from "~/domain/runs/agent-session.js";
import { failureCategoryOf } from "~/domain/runs/failure-category.js";
import type { RunStageName } from "~/domain/runs/run-stage.js";
import type { RunFailureReason, RunStatus } from "~/domain/runs/run-status.js";
import { transcriptTextOf } from "~/domain/retro/transcript.js";
import { hashValidationContract, renderValidationContract, VALIDATION_CONTRACT_VERSION, type ValidationAssertion, type ValidationEvidenceKind } from "~/domain/validation/validation-contract.js";
import type { AssertionResult } from "~/domain/validation/validation-result.js";
import { PrismaBaseOutcomeStore } from "~/persistence/prisma/base-outcome.prisma.js";
import { PrismaContextContractStore } from "~/persistence/prisma/context-contract.prisma.js";
import { PrismaContextGatewayStore } from "~/persistence/prisma/context-gateway.prisma.js";
import { PrismaPullRequestStore } from "~/persistence/prisma/pull-request-store.prisma.js";
import { PrismaTranscriptStore } from "~/persistence/prisma/retro.prisma.js";
import { PrismaReviewFindingStore } from "~/persistence/prisma/review-finding.prisma.js";
import { PrismaRunEventStore } from "~/persistence/prisma/run-event.prisma.js";
import { PrismaValidationContractStore } from "~/persistence/prisma/validation-contract.prisma.js";
import { PrismaValidationResultStore } from "~/persistence/prisma/validation-result.prisma.js";
import { DAY, HOUR, SECOND, at } from "../clock.js";
import { RELEASE, sha, sha256, uuid } from "../ids.js";
import { PUBLIC_URL } from "../stack.js";
import type { DemoProduct } from "./products.js";
import { issueUrl, runIdOf } from "./runs.js";
import type { World } from "./world.js";

export interface DetailedSession {
  role: AgentSessionRole;
  model: string;
  effort: string | null;
  input: number;
  output: number;
  reasoning?: number;
  cacheRead: number;
  cacheWrite?: number;
  costUsd: number;
  turns: number;
  /** The seconds in model calls and in tool calls. */
  modelSeconds: number;
  toolSeconds: number;
  /** What the session wrote and did, when the product keeps transcripts. */
  transcript?: TranscriptStep[];
}

/** One step of a run, in order. The next step starts when it ends, beside it, or at its own `from`. */
export interface DetailedStep {
  status: RunStatus;
  /** The seconds from the start of the run, for steps with a gap before them or that run side by side. */
  from?: number;
  /** The step starts with the step before it, as the reviewer and its check sprite do. */
  beside?: boolean;
  seconds: number;
  attempt: number;
  stage?: RunStageName;
  session?: DetailedSession;
  /** The events at the end of the step. */
  events?: DetailedEvent[];
}

export type DetailedEvent = { [K in NewRunEvent["kind"]]: Pick<Extract<NewRunEvent, { kind: K }>, "kind" | "message" | "detail"> & { role?: string; stage?: string } }[NewRunEvent["kind"]];

export type TranscriptStep =
  | { after: number; say: string }
  | { after: number; think: string }
  | { after: number; tool: string; input: Record<string, unknown>; output: string; seconds: number; failed?: true };

export interface DetailedRun {
  key: string;
  title: string;
  repository: string;
  start: Date;
  autonomy: string;
  provider?: "kiln" | "e2b";
  baseSha: string;
  commitSha: string | null;
  patch: string | null;
  steps: DetailedStep[];
  end: { status: RunStatus; reason?: RunFailureReason; message?: string; lastStatus: RunStatus };
  repairs: number;
  repairLimit: number;
  goal: string;
  assertions: ValidationAssertion[];
  results: Array<{ attempt: number; key: string; result: AssertionResult; reason: string }>;
  base: Array<{ key: string; outcome: "fails_on_base" | "passes_on_base"; reason: string }>;
  findings: Array<ReviewFinding & { attempt: number; blocking: boolean; decision: string }>;
  context: SelectedContextItem[];
  search: Array<{ query: string | null; hits: ContextGatewayHit[] } | { read: ContextGatewayHit; bytes: number; contentSha256: string; version: string }>;
  artifacts: Array<{ kind: ValidationEvidenceKind | "proof_pack_document"; name: string; contentType: string; bytes: number; attempt: number; key?: string }>;
  pullRequest?: { number: number; title: string };
}

/** The event stream of `opencode run --format json`, which the transcript page reads. */
const openCodeStream = (start: Date, steps: readonly TranscriptStep[]): string => {
  const sessionID = "ses_demo";
  let time = start.getTime();
  const lines = steps.map((step, index) => {
    time += step.after * 1000;
    if ("say" in step) return { type: "text", timestamp: time, sessionID, part: { type: "text", text: step.say, time: { start: time, end: time } } };
    if ("think" in step) return { type: "reasoning", timestamp: time, sessionID, part: { type: "reasoning", text: step.think, time: { start: time, end: time } } };
    const from = time;
    time += step.seconds * 1000;
    const state = { status: step.failed === true ? "error" : "completed", input: step.input, time: { start: from, end: time }, ...(step.failed === true ? { error: step.output } : { output: step.output }) };
    return { type: "tool_use", timestamp: time, sessionID, part: { type: "tool", tool: step.tool, callID: `call_${index}`, state } };
  });
  return transcriptTextOf(lines.map((line) => JSON.stringify(line)).join("\n"), []);
};

export const seedDetailedRun = async (world: World, product: DemoProduct, run: DetailedRun): Promise<string> => {
  const { prisma, tenantId } = world;
  const issue = run.key;
  const runId = runIdOf(run.key);
  const provider = run.provider ?? "kiln";
  let clock = run.start.getTime();
  let previous = clock;
  const spans = run.steps.map((step) => {
    const from = step.from !== undefined ? run.start.getTime() + step.from * 1000 : step.beside === true ? previous + 20 : clock;
    previous = from;
    const to = from + step.seconds * 1000;
    clock = Math.max(clock, to);
    return { ...step, from: new Date(from), to: new Date(to) };
  });
  const end = new Date(clock);
  const endOf = (attempt: number, status: RunStatus): Date => spans.findLast((span) => span.attempt === attempt && span.status === status)?.to ?? end;
  const url = run.pullRequest === undefined ? null : `https://github.com/${run.repository}/pull/${run.pullRequest.number}`;
  const patch = run.patch === null ? null : Buffer.from(run.patch);
  const patchSha256 = run.patch === null ? null : sha256(run.patch);

  await prisma.run.create({
    data: {
      id: runId,
      tenantId,
      productId: product.id,
      linearIssueId: uuid(`issue-${issue}`),
      linearAgentSessionId: uuid(`session-${issue}`),
      temporalWorkflowId: `agent-run:${tenantId}:${uuid(`session-${issue}`)}`,
      status: run.end.status,
      failureReason: run.end.reason ?? null,
      failureCategory: run.end.reason === undefined ? null : failureCategoryOf(run.end.reason),
      failureMessage: run.end.message ?? null,
      workItemTitle: run.title,
      workItemUrl: issueUrl(issue),
      autonomyLevel: run.autonomy,
      implementerRunner: product.runner,
      validatorRunner: product.runner,
      reviewerRunner: product.runner,
      sandboxProviderId: provider,
      factoreeVersion: RELEASE.version,
      factoreeCommit: RELEASE.commit,
      repairCount: run.repairs,
      proofPackDocument: { run: { repairLimit: run.repairLimit } },
      proofPackPostedAt: run.pullRequest === undefined ? null : end,
      humanMessages: 0,
      createdAt: run.start,
      startedAt: run.start,
      slotGrantedAt: spans.find((span) => span.status === "PREPARING")?.from ?? null,
      completedAt: end,
    },
  });

  const changes: Array<[RunStatus, Date]> = [["RECEIVED", run.start]];
  for (const span of spans) if (changes.at(-1)![0] !== span.status) changes.push([span.status, span.from]);
  changes.push([run.end.status, end]);
  await prisma.runStatusChange.createMany({
    data: changes.map(([toStatus, createdAt], index) => ({ tenantId, runId, fromStatus: changes[index - 1]?.[0] ?? null, toStatus, createdAt: new Date(createdAt.getTime() + index) })),
  });
  await prisma.runStage.createMany({
    data: spans.flatMap((span, index) =>
      span.stage === undefined ? [] : [{ tenantId, runId, stage: span.stage, attempt: span.attempt, sandboxId: `sbx-${sha(`${run.key}-${index}`).slice(0, 12)}`, startedAt: span.from, endedAt: span.to }],
    ),
  });

  // The transcripts go to the database: with no bucket the store keeps them there.
  const transcripts = new PrismaTranscriptStore(prisma, () => Promise.resolve(null));
  for (const span of spans) {
    const session = span.session;
    if (session === undefined) continue;
    const key = `run:${runId}:${session.role}:${span.attempt}`;
    await prisma.agentSession.create({
      data: {
        tenantId,
        runId,
        role: session.role,
        attempt: span.attempt,
        runner: product.runner,
        model: session.model,
        effort: session.effort,
        inputTokens: session.input,
        outputTokens: session.output,
        reasoningTokens: session.reasoning ?? 0,
        cacheReadTokens: session.cacheRead,
        cacheWriteTokens: session.cacheWrite ?? 0,
        costUsd: session.costUsd,
        turns: session.turns,
        durationMs: span.to.getTime() - span.from.getTime(),
        modelMs: Math.round(session.modelSeconds * 1000),
        toolMs: Math.round(session.toolSeconds * 1000),
        outcome: "finished",
        idempotencyKey: key,
        createdAt: span.to,
      },
    });
    const steps = session.transcript;
    if (steps !== undefined) await at(span.to, () => transcripts.keep({ tenantId, productId: product.id, runId, role: session.role, text: openCodeStream(span.from, steps), idempotencyKey: key }));
  }

  const contextContract = { version: CONTEXT_CONTRACT_VERSION, runId, goal: run.goal, primaryRepository: { repo: run.repository, sha: run.baseSha }, referenceRepositories: [], items: run.context, conflicts: [] };
  const contextSha256 = hashContextContract(contextContract);
  const frozenAt = endOf(1, "RESOLVING_CONTEXT");
  await at(frozenAt, () => new PrismaContextContractStore(prisma).save({ tenantId, runId, contract: contextContract, sha256: contextSha256, document: renderContextContract(contextContract) }));

  const contract = { version: VALIDATION_CONTRACT_VERSION, runId, workItem: issue, goal: run.goal, assertions: run.assertions };
  const contractSha256 = hashValidationContract(contract);
  const contracts = new PrismaValidationContractStore(prisma);
  await at(endOf(1, "BUILDING_VALIDATION_CONTRACT"), () => contracts.save({ tenantId, runId, contract, sha256: contractSha256, document: renderValidationContract(contract) }));
  await prisma.run.update({ where: { id: runId }, data: { contextContractVersion: contextSha256, validationContractVersion: contractSha256 } });
  const assertionIds = new Map((await prisma.validationAssertion.findMany({ where: { tenantId, validationContract: { runId } } })).map((row) => [row.assertionKey, row.id]));
  const assertionId = (key: string): string => {
    const id = assertionIds.get(key);
    if (id === undefined) throw new Error(`the run ${run.key} froze no assertion ${key}`);
    return id;
  };
  const results = new PrismaValidationResultStore(prisma);
  for (const result of run.results) {
    await at(endOf(result.attempt, "USER_VALIDATING"), () => results.record({ tenantId, runId, validationAssertionId: assertionId(result.key), assertionKey: result.key, result: result.result, reason: result.reason, attempt: result.attempt }));
  }
  if (run.base.length > 0) {
    await new PrismaBaseOutcomeStore(prisma).save(
      tenantId,
      runId,
      run.base.map((row) => ({ validationAssertionId: assertionId(row.key), assertionKey: row.key, attempt: run.repairs + 1, round: 1, outcome: row.outcome, buildNotChecked: false, reason: row.reason, evidence: {} })),
    );
  }

  const findings = new PrismaReviewFindingStore(prisma);
  for (const finding of run.findings) {
    await at(endOf(finding.attempt, "REVIEWING"), () =>
      findings.record({
        ...{ tenantId, runId, attempt: finding.attempt, verdict: finding.blocking ? "fail" : "pass", findingKey: finding.id, severity: finding.severity, category: finding.category },
        ...{ requirement: finding.requirement, evidence: finding.evidence, description: finding.description, blocking: finding.blocking, decisionReason: finding.decision },
      }),
    );
  }

  const events = new PrismaRunEventStore(prisma);
  let causeEventId: string | null = null;
  for (const [index, span] of spans.entries()) {
    for (const [order, event] of (span.events ?? []).entries()) {
      const { role, stage, ...rest } = event;
      const idempotencyKey = `run:${runId}:event:${index}:${order}`;
      await at(new Date(span.to.getTime() + order), () => events.record({ tenantId, subject: { runId }, stage: stage ?? span.status, attempt: span.attempt, role: role ?? null, ...rest, idempotencyKey }));
      if (event.kind === "command_failed") causeEventId = (await prisma.runEvent.findUniqueOrThrow({ where: { tenantId_idempotencyKey: { tenantId, idempotencyKey } } })).id;
    }
  }
  // The page sorts by time, so the end comes after the last event of the last step.
  await at(new Date(end.getTime() + SECOND), () =>
    events.record({
      ...{ tenantId, subject: { runId }, stage: run.end.lastStatus, attempt: run.repairs + 1, role: null, kind: "run_ended", message: run.end.message ?? `The run ended ${run.end.status}.` },
      detail: { status: run.end.status, reason: run.end.reason ?? null, lastStatus: run.end.lastStatus, causeEventId },
      idempotencyKey: `run:${runId}:ended`,
    }),
  );

  const repositoryUrl = `https://github.com/${run.repository}`;
  const gateway = new PrismaContextGatewayStore(prisma);
  if (run.search.length > 0) {
    const session = await at(run.start, () =>
      gateway.open({ tenantId, productId: product.id, runId, tokenSha256: sha256(`${run.key}-gateway`), primaryRepository: { slug: run.repository, url: repositoryUrl, ref: "main" }, expiresAt: new Date(end.getTime() + HOUR) }),
    );
    for (const [index, entry] of run.search.entries()) {
      await at(new Date(run.start.getTime() + (12 + index * 9) * 1000), async () => {
        if ("read" in entry) await gateway.recordRead(session, { reference: entry.read.reference, title: entry.read.title, authority: entry.read.authority, sourceVersion: entry.version, contentSha256: entry.contentSha256, bytes: entry.bytes });
        else await gateway.recordHits(session, entry.query === null ? "suggestion" : "hit", entry.query, entry.hits);
      });
    }
    await gateway.end(session.id, end);
  }

  for (const [index, artifact] of run.artifacts.entries()) {
    const id = uuid(`${run.key}-artifact-${index}`);
    const digest = sha256(`${run.key}-${artifact.name}`);
    const createdAt = new Date(endOf(artifact.attempt, artifact.kind === "proof_pack_document" ? "PUBLISHING" : "USER_VALIDATING").getTime() - (run.artifacts.length - index) * 400);
    const openToken = sha256(`${id}-token`).slice(0, 43);
    await prisma.storedArtifact.create({ data: { id, tenantId, runId, kind: artifact.kind, name: artifact.name, contentType: artifact.contentType, objectKey: `evidence/${runId}/${artifact.name}`, bytes: artifact.bytes, sha256: digest, openToken, createdAt } });
    await prisma.evidence.create({
      data: {
        ...{ tenantId, runId, validationAssertionId: artifact.key === undefined ? null : assertionId(artifact.key), kind: artifact.kind, source: artifact.name, sha256: digest, metadata: {} },
        ...{ storageRef: `${PUBLIC_URL}/artifacts/${id}/${openToken}`, idempotencyKey: `run:${runId}:artifact:${index}`, createdAt },
      },
    });
  }

  const repositoryId = product.repositories[run.repository];
  if (repositoryId === undefined) throw new Error(`the demo product ${product.name} holds no repository ${run.repository}`);
  await prisma.runTarget.create({
    data: {
      ...{ tenantId, runId, repositoryId, selectionReason: "It is the only repository of the product that holds the files the issue names.", baseSha: run.baseSha, patchSha256, commitSha: run.commitSha },
      ...{ pullRequestUrl: url, pullRequestNumber: run.pullRequest?.number ?? null, pullRequestState: url === null ? null : "open", lastPatchBase64: patch?.toString("base64") ?? null, lastPatchAttempt: patch === null ? null : run.repairs + 1 },
    },
  });
  if (run.pullRequest !== undefined && url !== null && run.commitSha !== null) {
    const { commitSha, baseSha, pullRequest } = run;
    await at(new Date(end.getTime() - 2_000), () =>
      new PrismaPullRequestStore(prisma).recordPublished({ tenantId, runId, repositoryId, number: pullRequest.number, url, headBranch: `factoree/${issue.toLowerCase()}`, headSha: commitSha, baseBranch: "main", baseSha, autonomyLevel: run.autonomy }),
    );
  }
  await prisma.run.update({ where: { id: runId }, data: { spriteRetainUntil: new Date(end.getTime() + DAY) } });
  return runId;
};
