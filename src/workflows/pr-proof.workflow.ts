import { ApplicationFailure, CancellationScope, condition, continueAsNew, defineSignal, isCancellation, log, ParentClosePolicy, proxyActivities, setHandler, startChild, uuid4, workflowInfo } from "@temporalio/workflow";
import type { Activities, HeartbeatActivities } from "~/activities/index.js";
import type { ProofBrief, ProofFacts, ProofRequest } from "~/activities/pr-proof.activities.js";
import type { UserValidateActivityOutput } from "~/activities/validation.activities.js";
import type { FrozenRemarks, PrProofEvent } from "../domain/pr-proof/pr-proof.js";
import { PR_PROOF_QUIET_MS, prProofRunId, prProofRunWorkflowId } from "../domain/pr-proof/pr-proof.js";
import { readStopRequest, type StopRequest } from "../domain/runs/run-stop.js";
import { stopSignal } from "./agent-run.workflow.js";
import { refineActivities, validationActivities, workItemActivities } from "./agent-run/activities.js";
import { CostCapReached, Run, RunControl, RunEnded, type RunEnding } from "./agent-run/run.js";
import { endIfSessionFailed, runSession, runUserValidate } from "./agent-run/sessions.js";
import { proveOnBase, withRewritten } from "./agent-run/stages/base-run.js";
import { pinTargetBases, resolveFirstContext, type TargetBase } from "./agent-run/stages/context.js";
import { oneOffSpriteInput, prepareOneOffSprite } from "./agent-run/stages/one-off-sprite.js";
import { checkMergedTests } from "./agent-run/stages/original-tests.js";
import { prepareWorkspace, Workspace } from "./agent-run/stages/preparation.js";
import { refinementInputOf } from "./agent-run/stages/refinement.js";
import { runRefiner } from "./agent-run/stages/refiner.js";
import { freezeValidationContract } from "./agent-run/stages/validation-contract.js";
import type { WorkItemFacts } from "./agent-run/stages/work-item.js";
import { releaseMemo } from "./release.js";
import { messageOf, SLOT_POLL_MS } from "./sandbox-slot.js";

const steps = proxyActivities<HeartbeatActivities>({
  startToCloseTimeout: "30 minutes",
  heartbeatTimeout: "2 minutes",
  retry: { maximumAttempts: 12, initialInterval: "10 seconds", maximumInterval: "10 minutes" },
});
/** The steps with no heartbeat: each one reads and writes GitHub, the tracker and the database once. */
const calls = proxyActivities<Activities>({ startToCloseTimeout: "5 minutes", retry: { maximumAttempts: 8, initialInterval: "10 seconds", maximumInterval: "5 minutes" } });

export const prProofEventSignal = defineSignal<[PrProofEvent]>("prProofEvent");

/** A proof posts nothing through its run, and asks nobody. Its comment on the pull request says everything. */
const PROOF_ENDING: RunEnding = { failureNote: "", draftOnInternalError: false, silent: true };

/** The comments, the images and the links of the issue that the refiner reads, and what it could not read. */
const readIssueContent = async (run: Run, notes: string[]): Promise<WorkItemFacts> => {
  const { input } = run;
  const facts: WorkItemFacts = { labels: [], labelsUnreadable: false, linearProject: null, content: null };
  try {
    const content = await workItemActivities.readWorkItemContent({
      tenantId: input.tenantId,
      productId: input.productId,
      runId: run.id,
      issueId: null,
      description: input.workItem.description,
      delegatedAt: null,
      repositories: input.product.repositories.map(({ fullName, githubInstallationId }) => ({ fullName, githubInstallationId })),
    });
    if (content.skippedImages.length > 0) notes.push(`Factoree did not read ${String(content.skippedImages.length)} of the images of the issue.`);
    if (content.linksNotRead.length > 0) notes.push(`Factoree did not read ${String(content.linksNotRead.length)} of the links of the issue.`);
    if (content.visionFailure !== null) notes.push("An agent model of this product cannot read images, so Factoree did not read the images of the issue.");
    facts.content = content.visionFailure === null ? content : { ...content, images: [] };
  } catch (error) {
    if (isCancellation(error)) throw error;
    notes.push("Factoree could not read the images and the links of the issue.");
  }
  return facts;
};

interface FrozenProof {
  remarks: FrozenRemarks;
  goal: string;
  /** Null when no criterion has a check. */
  contract: Pick<Awaited<ReturnType<typeof validationActivities.buildValidationContract>>, "testPaths" | "onBase"> | null;
  workspace: Workspace | null;
  /** The images of the issue, which the validator of each proof sees. */
  images: NonNullable<WorkItemFacts["content"]>["images"];
  base: TargetBase;
}

/** The criteria of an earlier proof of the same issue, or new ones from the refiner, which reads the old code only. */
const freezeCriteria = async (run: Run, brief: ProofBrief): Promise<FrozenProof> => {
  const { input } = run;
  const { repository, mergeBaseSha, frozen } = brief;
  if (frozen !== null) {
    const base = { ...repository, slug: repository.fullName, sha: mergeBaseSha };
    if (frozen.contractRunId === null) {
      await calls.freezePrProof({ runId: run.id, remarks: frozen.remarks, contractRunId: null });
      return { remarks: frozen.remarks, goal: input.workItem.title, contract: null, workspace: null, images: [], base };
    }
    const adopted = await validationActivities.adoptValidationContract({ tenantId: input.tenantId, runId: run.id, fromRunId: frozen.contractRunId });
    if (adopted === null) throw ApplicationFailure.nonRetryable("the earlier proof holds no frozen Validation Contract");
    run.control.validationContractVersion = adopted.sha256;
    await calls.freezePrProof({ runId: run.id, remarks: frozen.remarks, contractRunId: run.id });
    const images = (await readIssueContent(run, [])).content?.images ?? [];
    return { remarks: frozen.remarks, goal: adopted.goal, contract: adopted, workspace: null, images, base };
  }

  const notes: string[] = [];
  const workItem = await readIssueContent(run, notes);
  await run.enter("REFINING");
  const read = await refineActivities.refine(refinementInputOf(run, { description: input.workItem.description, facts: workItem, primaryRepository: repository.fullName }));
  // An issue with a title alone states its goal there.
  const refined = read.goal === "" ? { ...read, goal: input.workItem.title } : read;
  const open = read.goal === "" ? [] : read.unresolvedQuestions.map(({ question }) => ({ question: "The issue leaves this question open.", quote: question }));
  const targets = [repository];
  const source = { refined, workItem, installationId: repository.githubInstallationId };
  const context = await resolveFirstContext(run, source, targets, () => mergeBaseSha);
  await run.checkpoint();
  const bases = await pinTargetBases(run, context, targets);
  const workspace = await prepareWorkspace(run, { context, bases, workItem, goal: refined.goal, startPoint: (base) => base, targetsOpen: false, background: true });
  const refiner = await runRefiner(run, { ...source, description: input.workItem.description, proof: true }, context, workspace);
  const remarks: FrozenRemarks = { unclear: [...open, ...refiner.unclear], forYourEye: refiner.forYourEye, unchecked: refiner.unchecked, notes };
  const contract = refiner.contractCriteria.length === 0 ? null : await freezeValidationContract(run, refined, refiner.contractCriteria);
  await calls.freezePrProof({ runId: run.id, remarks, contractRunId: contract === null ? null : run.id });
  return { remarks, goal: refined.goal, contract, workspace, images: workItem.content?.images ?? [], base: bases[0] ?? { ...repository, slug: repository.fullName, sha: mergeBaseSha } };
};

const proveRequirements = async (run: Run, brief: ProofBrief): Promise<ProofFacts> => {
  const { repository, mergeBaseSha, headSha } = brief;
  const { remarks, goal, contract, workspace, images, base } = await freezeCriteria(run, brief);
  if (contract === null) return { results: [], testFiles: [], weakened: [] };

  const baseInput = oneOffSpriteInput(run, repository, mergeBaseSha);
  const spriteInput = { ...(workspace === null ? { ...baseInput, workItemImages: images } : workspace.prepareInput), references: [] };
  await run.enter("PREPARING");
  const sprite = await prepareOneOffSprite(
    run,
    { repositoryUrl: spriteInput.primary.url },
    (sandbox) => sandbox.prepareProofSandbox({ ...spriteInput, pullRequestHead: headSha, testPaths: contract.testPaths ?? [] }),
    "Factoree could not prepare the sandbox with the code of the pull request.",
  );
  run.checkSprite = sprite;
  if (run.stopped) await run.cancel();

  await run.enter("USER_VALIDATING");
  let validation: UserValidateActivityOutput;
  try {
    const result = await runSession(run, "validator", (afterHang, unreachableRetry) =>
      runUserValidate(run, { prepared: sprite, goal, attempt: 1, forYourEye: remarks.forYourEye, edges: [], afterHang, unreachableRetry, proof: true }),
    );
    if (run.stopped) await run.cancel();
    await endIfSessionFailed(run, "validator", result);
    if (result === null) {
      await run.ensureTime();
      throw ApplicationFailure.nonRetryable("the userValidate activity returned no result");
    }
    validation = result;
  } catch (error) {
    return await run.failFrom(error, "Factoree could not start the validator. Check the validator runner, its model and its key on the product page.");
  }
  const first = validation.results.map(({ assertionId, result, reason }) => ({ assertionId, result, reason }));
  const proof = await proveOnBase(run, {
    // The base sprite takes its base commit from here and nothing else, so a proof with frozen criteria needs no work sprite.
    workspace: new Workspace(run, spriteInput, sprite, (input) => input, false, [base], goal),
    checked: sprite,
    attempt: 1,
    goal,
    testPaths: contract.testPaths ?? [],
    onBase: contract.onBase ?? {},
    changeResults: first,
    notProvenRoundUsed: false,
    proof: true,
  });
  const weakened = await checkMergedTests(run, sprite);
  return {
    results: withRewritten(first, proof.kind === "done" ? (proof.rewritten ?? []) : []),
    testFiles: sprite.testFiles ?? [],
    weakened: weakened.map(({ files, reason }) => ({ files, reason })),
  };
};

/** docs/specs/pr-proof.md. One start of a proof. True when a run took its sandbox, so it starts again. */
export const prProofRunWorkflow = async (input: { runId: string }): Promise<boolean> => {
  const { runId } = input;
  const control = new RunControl();
  control.runId = runId;
  setHandler(stopSignal, (request?: StopRequest) => {
    if (!control.stopRequested) control.stopRequest = readStopRequest(request);
    control.stopRequested = true;
  });
  let facts: ProofFacts | null = null;
  let fault: string | null = null;
  try {
    const brief = await calls.openPrProof({ runId });
    if (brief === null) fault = "The issue changed while the proof started. Ask for a new proof.";
    else {
      const run = new Run(runId, brief.input, control, PROOF_ENDING);
      try {
        await run.enter("RECEIVED", { startedAt: new Date(Date.now()).toISOString() });
        await run.checkpoint();
        facts = await proveRequirements(run, brief);
        await run.succeed();
      } catch (error) {
        if (error instanceof CostCapReached) await run.endAtCostCap(error);
        else if (!(error instanceof RunEnded)) await run.failInternally(error);
      }
    }
  } catch (error) {
    if (!(error instanceof RunEnded)) {
      fault = messageOf(error);
      log.warn("a PR proof failed", { run_id: runId, error: fault });
    }
  }
  return (await CancellationScope.nonCancellable(() => steps.finishPrProof({ runId, facts, fault }))).again;
};

interface PrProofWorkflowInput {
  repositoryId: string;
  number: number;
  /** After a continue-as-new: the proof that still waits for a sandbox. */
  proofId?: string;
}

const PUSHED = "A new push replaced this commit.";
const CLOSED = "The pull request closed.";

/**
 * docs/specs/pr-proof.md. The proofs of one pull request, one after the other. An event reaches the
 * workflow that runs, or starts it, and the workflow ends when nothing waits.
 */
export const prProofWorkflow = async (input: PrProofWorkflowInput): Promise<void> => {
  const { repositoryId, number } = input;
  const events: PrProofEvent[] = [];
  setHandler(prProofEventSignal, (event) => {
    events.push(event);
  });

  interface Live {
    proofId: string;
    stopped: boolean;
    /** True from the call that starts it until that start ended. The workflow does not begin anew in between. */
    started: boolean;
    done: boolean;
  }
  let live: Live | null = null;
  let wanted: { request: ProofRequest; at: number } | null = null;

  const prove = async (proof: Live): Promise<void> => {
    try {
      while (!proof.stopped) {
        const runId = prProofRunId(uuid4());
        proof.started = true;
        const next = await steps.startPrProof({ proofId: proof.proofId, runId });
        if (next.kind === "end") return;
        if (next.kind === "wait") {
          proof.started = false;
          await condition(() => proof.stopped, SLOT_POLL_MS);
          continue;
        }
        const child = await startChild(prProofRunWorkflow, { workflowId: prProofRunWorkflowId(runId), args: [{ runId }], memo: releaseMemo(), parentClosePolicy: ParentClosePolicy.ABANDON });
        void condition(() => proof.stopped || !proof.started)
          .then(() => (proof.started ? child.signal(stopSignal) : undefined))
          .catch(() => undefined);
        const again = await child.result().catch(async (error: unknown) => {
          // An operator can end the workflow of a start in Temporal. Its sandboxes and its result end here.
          log.warn("the workflow of a PR proof failed", { run_id: runId, error: messageOf(error) });
          return (await CancellationScope.nonCancellable(() => steps.finishPrProof({ runId, facts: null, fault: messageOf(error) }))).again;
        });
        proof.started = false;
        if (!again) return;
      }
    } catch (error) {
      log.warn("a PR proof ended with a fault", { proof_id: proof.proofId, error: messageOf(error) });
      await CancellationScope.nonCancellable(() => calls.failPrProof({ proofId: proof.proofId, reason: messageOf(error) })).catch(() => undefined);
    } finally {
      proof.started = false;
      proof.done = true;
    }
  };

  const begin = (proofId: string): void => {
    const proof: Live = { proofId, stopped: false, started: false, done: false };
    live = proof;
    void prove(proof);
  };
  /** Two proofs of one pull request never run at once, so the old one gives its sandboxes back first. */
  const stopLive = async (): Promise<void> => {
    const proof = live;
    if (proof === null) return;
    proof.stopped = true;
    await condition(() => proof.done);
    live = null;
  };
  const cancel = async (reason: string): Promise<void> => {
    try {
      await calls.cancelPrProof({ repositoryId, number, reason });
    } catch (error) {
      if (isCancellation(error)) throw error;
      // The proof stops also when GitHub does not take the news.
      log.warn("the end of a PR proof did not reach GitHub", { repository_id: repositoryId, number, error: messageOf(error) });
    }
    await stopLive();
  };
  const isLive = (): boolean => live !== null && !live.done;

  const handle = async (event: PrProofEvent): Promise<void> => {
    if (event.kind === "closed") {
      wanted = null;
      await cancel(CLOSED);
    } else if (event.kind === "pushed") {
      // A request that waits reads the head when it starts, so a push does not drop it.
      await cancel(PUSHED);
    } else if (event.kind === "automatic") {
      if (event.pushed) await cancel(PUSHED);
      if (wanted?.request.trigger !== "asked") wanted = { request: { repositoryId, number, trigger: "automatic", askedBy: null }, at: Date.now() + PR_PROOF_QUIET_MS };
    } else if (await calls.admitPrProof({ repositoryId, login: event.login })) {
      wanted = { request: { repositoryId, number, trigger: "asked", askedBy: event.login }, at: Date.now() };
    }
  };

  if (input.proofId !== undefined) begin(input.proofId);
  for (;;) {
    const event = events.shift();
    if (event !== undefined) {
      try {
        await handle(event);
      } catch (error) {
        if (isCancellation(error)) throw error;
        log.warn("an event of a pull request did not reach its proof", { repository_id: repositoryId, number, error: messageOf(error) });
      }
      continue;
    }
    const due = wanted as { request: ProofRequest; at: number } | null;
    if (due !== null) {
      const left = due.at - Date.now();
      if (left > 0) {
        await condition(() => events.length > 0, left);
        continue;
      }
      wanted = null;
      try {
        const planned = await calls.planPrProof({ ...due.request, proofId: uuid4(), liveProofId: isLive() ? ((live as Live | null)?.proofId ?? null) : null });
        if (planned.kind !== "skip") await stopLive();
        if (planned.kind === "start") begin(planned.proofId);
      } catch (error) {
        if (isCancellation(error)) throw error;
        log.warn("a PR proof was not planned", { repository_id: repositoryId, number, error: messageOf(error) });
      }
      continue;
    }
    if (!isLive()) return;
    const waiting = live as Live | null;
    const long = (): boolean => workflowInfo().continueAsNewSuggested && waiting !== null && !waiting.started;
    await condition(() => events.length > 0 || !isLive() || long());
    if (events.length === 0 && isLive() && long() && waiting !== null) {
      await continueAsNew<typeof prProofWorkflow>({ repositoryId, number, proofId: waiting.proofId });
    }
  }
};
