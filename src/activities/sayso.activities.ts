import { registerProjectSecrets } from "~/domain/products/redaction-loader.js";
import type { ProductRegistry } from "~/domain/products/product-registry.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import { recordRunEvent, type RunEventRecorder } from "~/domain/diagnostics/run-event.js";
import { readCapturedPatch } from "~/domain/publishing/patch.js";
import type { PullRequestStore } from "~/domain/pull-requests/pull-request-store.js";
import type { ReviewFindingStore } from "~/domain/review/review-finding-store.js";
import type { Sandbox } from "~/domain/runs/sandbox.js";
import {
  contestedFindingKey,
  isSaysoMode,
  MAX_EARLY_PATCH_BYTES,
  MAX_SAYSO_ANSWER_CHARACTERS,
  MAX_SAYSO_ANSWERS,
  MAX_SAYSO_BODY_CHARACTERS,
  MAX_SAYSO_DESCRIPTION_CHARACTERS,
  MAX_SAYSO_FINDINGS,
  MAX_SAYSO_PROOF_CHARACTERS,
  noVerdictReason,
  openSaysoFindings,
  saysoActs,
  saysoDescription,
  SaysoError,
  saysoMayAnswerLater,
  saysoMuted,
  saysoPending,
  saysoPlace,
  saysoTakesAnswers,
  unknownSaysoMode,
  unknownSaysoWord,
  type EarlyFinding,
  type InstallSayso,
  type SaysoAnswer,
  type SaysoIntent,
  type SaysoLedgerEntry,
} from "~/domain/review/sayso.js";
import type { Logger } from "~/telemetry/logger.js";
import type { Redactor } from "~/telemetry/redaction.js";

/** docs/specs/sayso-early-review.md. What the early review activities need. */
export interface SaysoActivityDependencies {
  /** The Sayso of the install, or null when the install has no connection. Read for each call. */
  sayso: () => Promise<InstallSayso | null>;
  products: Pick<ProductRegistry, "findById">;
  sandbox: Sandbox;
  secrets: SecretStore;
  redactor: Redactor;
  logger: Logger;
  events?: RunEventRecorder | undefined;
  /** DI-21.543. Keeps the acting findings with the run, for the draft rule and the follow-up run. */
  reviewFindings: Pick<ReviewFindingStore, "recordSayso">;
  /** docs/specs/sayso-integration.md, DI-21.676. The findings that a run contested on a pull request. */
  pullRequests: Pick<PullRequestStore, "find" | "addContestedFindings">;
  runPageUrl?: ((runId: string) => string) | undefined;
}

export interface RequestEarlyReviewInput {
  tenantId: string;
  productId: string;
  runId: string;
  attempt: number;
  /** The check sprite of the attempt, whose tree holds the verified patch. */
  spriteId: string;
  adapter: string;
  workspacePath: string;
  target: { repository: string; path: string; baseSha: string; treeSha: string; patchSha256: string };
  /** True for a target of a change set: the key then names the repository too. */
  changeSet: boolean;
  title: string;
  /** The early review of the attempt before, or null. */
  previousId: string | null;
  /** The number of the open pull request this run changes, or null. */
  pullRequest: number | null;
  /** The stored pull request of that number. Absent with no pull request, and in an older history. */
  pullRequestId?: string;
  /** docs/specs/sayso-integration.md. What the ticket asks for. Absent in an older history. */
  intent?: SaysoIntent;
  /**
   * docs/specs/sayso-integration.md. The answers of the implementer to findings of this target, each
   * with the key of its finding on the pull request. Absent when there is none.
   */
  answers?: Array<SaysoAnswer & { key: string }>;
}

export type RequestEarlyReviewOutput =
  /** The install, the product or the Sayso mode asks for no early review. Nothing is missing. */
  | { kind: "off" }
  /** `takesAnswers`: this Sayso takes an answer to a finding. `answered`: the request held the answers. */
  | { kind: "requested"; id: string; takesAnswers?: boolean; answered?: boolean }
  | { kind: "missing"; reason: string };

export type ReadEarlyReviewOutput =
  /** `fault` says why the last read gave no answer. `waitsFor` says what a queued round waits for. */
  | { kind: "pending"; fault?: string; waitsFor?: string }
  | {
      kind: "done";
      findings: EarlyFinding[];
      /** docs/specs/sayso-integration.md. Each finding of the round with its status. Absent in an older history. */
      ledger?: SaysoLedgerEntry[];
      roundUrl?: string | null;
      costUsd?: number;
    }
  | { kind: "missing"; reason: string };

export interface ReadEarlyReviewInput {
  tenantId: string;
  productId: string;
  runId: string;
  attempt: number;
  id: string;
  repository: string;
  changeSet: boolean;
  /** docs/specs/sayso-integration.md. True when this Sayso takes answers, so a finding can be contested. */
  takesAnswers?: boolean;
  /** The stored pull request that the run changes, whose contested findings stay contested. */
  pullRequestId?: string;
}

/** The most findings of a round whose status the run reads, open and closed together. */
const MAX_LEDGER_ENTRIES = 200;

/** The longest title Sayso takes. */
const MAX_TITLE_CHARACTERS = 500;

export const createSaysoActivities = (dependencies: SaysoActivityDependencies) => ({
  /**
   * docs/specs/sayso-early-review.md. Requests the early review of one verified patch. The patch goes
   * from the check sprite to Sayso, and never through a workflow payload. The key names the run and the
   * attempt, so a retry starts no second review. An outage throws, so Temporal tries again. DI-21.540: a
   * product that mutes the Sayso app gets no early review, and no call decides it.
   * docs/specs/sayso-integration.md: the intent of the ticket and the answers to findings go only to a
   * Sayso that knows the fields.
   */
  async requestEarlyReview(input: RequestEarlyReviewInput): Promise<RequestEarlyReviewOutput> {
    const sayso = await dependencies.sayso();
    if (sayso === null) return { kind: "off" };
    const product = await dependencies.products.findById(input.tenantId, input.productId);
    if (product === null || !product.earlySaysoReview || saysoMuted(sayso.appSlug, product.reviewAppDenyList)) return { kind: "off" };
    const { target } = input;
    try {
      const { mode, version, appSlug } = await sayso.client.connection(target.repository);
      if (appSlug !== undefined && appSlug !== sayso.appSlug) {
        await sayso.recordApp(appSlug).catch((error: unknown) => {
          dependencies.logger.warn("the Sayso app was not stored, so the next request stores it", { run_id: input.runId, error: String(error) });
        });
        if (saysoMuted(appSlug, product.reviewAppDenyList)) return { kind: "off" };
      }
      // DI-21.674. An unknown mode is no "off": the run says that its review is missing.
      if (mode !== null && !isSaysoMode(mode)) return { kind: "missing", reason: dependencies.redactor.redactText(unknownSaysoMode(mode)) };
      if (!saysoActs(mode)) return { kind: "off" };
      const patch = await readCapturedPatch(dependencies, {
        ref: { id: input.spriteId, adapter: input.adapter, workspacePath: input.workspacePath },
        primaryPath: target.path,
        baseSha: target.baseSha,
        treeSha: target.treeSha,
        patchSha256: target.patchSha256,
        maxBytes: MAX_EARLY_PATCH_BYTES,
      });
      if (patch === null) return { kind: "missing", reason: "the patch is larger than the 10 MiB that Sayso takes" };
      if (patch.byteLength === 0) return { kind: "off" };
      await registerProjectSecrets(dependencies.redactor, dependencies.secrets, input.tenantId, input.productId);
      const redact = (text: string): string => dependencies.redactor.redactText(text);
      const takesAnswers = saysoTakesAnswers(version);
      const description = !takesAnswers || input.intent === undefined ? "" : redact(saysoDescription(input.intent)).slice(0, MAX_SAYSO_DESCRIPTION_CHARACTERS);
      // Sayso refuses an answer that no ledger can hold.
      const answers = !takesAnswers || (input.previousId === null && input.pullRequest === null) ? [] : (input.answers ?? []).slice(0, MAX_SAYSO_ANSWERS);
      const { id } = await sayso.client.requestEarlyReview({
        idempotencyKey: `${input.runId}/${String(input.attempt)}${input.changeSet ? `/${target.repository.toLowerCase()}` : ""}`,
        repository: target.repository,
        baseSha: target.baseSha,
        treeSha: target.treeSha,
        patch,
        patchSha256: target.patchSha256,
        title: dependencies.redactor.redactText(input.title).replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_CHARACTERS) || "Factoree change",
        runUrl: dependencies.runPageUrl?.(input.runId) ?? null,
        previousId: input.previousId,
        pullRequest: input.pullRequest,
        ...(description === "" ? {} : { description }),
        ...(answers.length === 0
          ? {}
          : { answers: answers.map(({ finding, reason, citations }) => ({ finding, reason: redact(reason).slice(0, MAX_SAYSO_ANSWER_CHARACTERS), citations })) }),
      });
      if (answers.length > 0 && input.pullRequestId !== undefined) {
        await dependencies.pullRequests.addContestedFindings(input.tenantId, input.pullRequestId, answers.map(({ key }) => key));
      }
      dependencies.logger.info("the early review was requested", {
        tenant_id: input.tenantId,
        run_id: input.runId,
        attempt: input.attempt,
        repository: target.repository,
        early_review_id: id,
        patch_sha256: target.patchSha256,
        answers: answers.length,
      });
      return { kind: "requested", id, ...(takesAnswers ? { takesAnswers } : {}), ...(answers.length === 0 ? {} : { answered: true }) };
    } catch (error) {
      if (!(error instanceof SaysoError) || saysoMayAnswerLater(error.fault)) throw error;
      // Sayso does not act on a repository it does not know, as in the mode `off`.
      if (error.fault === "unknown_repository") return { kind: "off" };
      return { kind: "missing", reason: dependencies.redactor.redactText(error.message) };
    }
  },

  /**
   * One read of an early review. The workflow repeats it on a timer, so no worker holds the wait. The
   * text of each finding is redacted and clipped before it enters the history. DI-21.543: each acting
   * finding is stored with the run and its attempt, before the workflow decides on a repair.
   */
  async readEarlyReview(input: ReadEarlyReviewInput): Promise<ReadEarlyReviewOutput> {
    const sayso = await dependencies.sayso();
    if (sayso === null) return { kind: "missing", reason: "the install has no Sayso connection any more" };
    try {
      const review = await sayso.client.earlyReview(input.id);
      const redact = (text: string): string => dependencies.redactor.redactText(text);
      if (saysoPending(review.status) && unknownSaysoWord(review) === null) {
        return { kind: "pending", ...(review.waitsFor === undefined ? {} : { waitsFor: redact(review.waitsFor).replace(/\s+/g, " ").trim().slice(0, 200) }) };
      }
      await registerProjectSecrets(dependencies.redactor, dependencies.secrets, input.tenantId, input.productId);
      // DI-21.674. A word that Factoree does not know ends the wait at once, and the reason names it.
      if (review.status !== "done" || unknownSaysoWord(review) !== null) return { kind: "missing", reason: redact(noVerdictReason(review)) };
      const contested =
        input.pullRequestId === undefined ? [] : ((await dependencies.pullRequests.find(input.tenantId, input.pullRequestId))?.contestedFindings ?? []);
      const proof = (text: string | undefined): string => redact(text ?? "").slice(0, MAX_SAYSO_PROOF_CHARACTERS);
      const findings: EarlyFinding[] = [];
      for (const { finding, rank } of openSaysoFindings(review).slice(0, MAX_SAYSO_FINDINGS)) {
        const title = redact(finding.title).slice(0, 500);
        const answered = finding.answer !== undefined || contested.includes(contestedFindingKey({ place: redact(finding.path), title }));
        const shown: EarlyFinding = {
          id: finding.id.slice(0, 40),
          ...(input.changeSet ? { repository: input.repository } : {}),
          rank,
          severity: finding.severity.slice(0, 40),
          category: redact(finding.category).slice(0, 80),
          place: redact(saysoPlace(finding)).slice(0, 500),
          title,
          body: redact(finding.body).slice(0, MAX_SAYSO_BODY_CHARACTERS),
          ...(finding.evidenceDetail === undefined ? {} : { evidence: proof(finding.evidenceDetail) }),
          ...(finding.testPath === undefined ? {} : { testPath: proof(finding.testPath) }),
          ...(finding.challengeReason === undefined ? {} : { challengeReason: proof(finding.challengeReason) }),
          ...(answered ? { contested: true } : input.takesAnswers === true && rank !== "listed" ? { contestable: true } : {}),
          preExisting: finding.preExisting,
          roundUrl: review.roundUrl,
        };
        findings.push(shown);
        if (rank === "listed") continue;
        await dependencies.reviewFindings.recordSayso({
          tenantId: input.tenantId,
          runId: input.runId,
          attempt: input.attempt,
          findingKey: `sayso:${input.changeSet ? `${input.repository.toLowerCase()}:` : ""}${finding.id.slice(0, 100)}`,
          severity: shown.severity,
          category: shown.category,
          evidence: `${input.changeSet ? `${input.repository}/` : ""}${shown.place}`,
          description: `${shown.title}\n\n${shown.body}`,
          blocking: rank === "blocker",
        });
      }
      return {
        kind: "done",
        findings,
        ledger: review.findings.slice(0, MAX_LEDGER_ENTRIES).map((finding) => ({
          finding: finding.id.slice(0, 40),
          status: finding.status.slice(0, 40),
          ...(finding.answer === undefined
            ? {}
            : { decision: { outcome: finding.answer.outcome.slice(0, 40), reason: redact(finding.answer.reason).slice(0, MAX_SAYSO_PROOF_CHARACTERS) } }),
        })),
        roundUrl: review.roundUrl,
        ...(review.costUsd === undefined ? {} : { costUsd: review.costUsd }),
      };
    } catch (error) {
      if (!(error instanceof SaysoError)) throw error;
      const reason = dependencies.redactor.redactText(error.message);
      return saysoMayAnswerLater(error.fault) ? { kind: "pending", fault: reason } : { kind: "missing", reason };
    }
  },

  /**
   * docs/specs/sayso-integration.md, DI-21.681. Cancels the early reviews of a run that ended and reads
   * them no more. A Sayso from before the call has none, so its reviews end by themselves.
   */
  async cancelEarlyReviews(input: { tenantId: string; runId: string; ids: string[] }): Promise<void> {
    const sayso = await dependencies.sayso();
    if (sayso === null || input.ids.length === 0) return;
    const log = { tenant_id: input.tenantId, run_id: input.runId };
    const { version } = await sayso.client.connection();
    if (!saysoTakesAnswers(version)) return;
    for (const id of input.ids) {
      try {
        await sayso.client.cancelEarlyReview(id);
        dependencies.logger.info("the early review was cancelled", { ...log, early_review_id: id });
      } catch (error) {
        if (!(error instanceof SaysoError) || saysoMayAnswerLater(error.fault)) throw error;
        dependencies.logger.warn("the early review was not cancelled", { ...log, early_review_id: id, error: dependencies.redactor.redactText(error.message) });
      }
    }
  },

  /** Records each target of an attempt that got no early review. */
  async recordMissingEarlyReview(input: { tenantId: string; runId: string; stage: string; attempt: number; missing: Array<{ repository: string; reason: string; idUnknown?: boolean }> }): Promise<void> {
    for (const { repository, reason, idUnknown } of input.missing) {
      await recordRunEvent(dependencies.events, {
        tenantId: input.tenantId,
        subject: { runId: input.runId },
        stage: input.stage,
        attempt: input.attempt,
        role: null,
        kind: "early_review_missing",
        message:
          `The early Sayso review of ${repository} is missing: ${reason}.` +
          // DI-21.535. The ledger of a request without a known id is lost for this run, and the log says so.
          (idUnknown === true ? " Sayso can hold the request, but Factoree does not know its id, so the next early review of this run does not continue it." : ""),
        detail: { repository, reason, ...(idUnknown === true ? { idUnknown } : {}) },
        idempotencyKey: `run:${input.runId}:early_review_missing:${String(input.attempt)}:${repository.toLowerCase()}`,
      });
    }
  },
});
