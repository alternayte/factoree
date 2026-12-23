import { registerProjectSecrets } from "~/domain/products/redaction-loader.js";
import type { ProductRegistry } from "~/domain/products/product-registry.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import { recordRunEvent, type RunEventRecorder } from "~/domain/diagnostics/run-event.js";
import { readCapturedPatch } from "~/domain/publishing/patch.js";
import type { Sandbox } from "~/domain/runs/sandbox.js";
import {
  MAX_EARLY_PATCH_BYTES,
  MAX_SAYSO_BODY_CHARACTERS,
  MAX_SAYSO_FINDINGS,
  noVerdictReason,
  openSaysoFindings,
  saysoActs,
  SaysoError,
  saysoPending,
  saysoPlace,
  type EarlyFinding,
  type SaysoClient,
} from "~/domain/review/sayso.js";
import type { Logger } from "~/telemetry/logger.js";
import type { Redactor } from "~/telemetry/redaction.js";

/** docs/specs/sayso-early-review.md. What the early review activities need. */
export interface SaysoActivityDependencies {
  /** The Sayso of the install, or null when the install has no connection. Read for each call. */
  sayso: () => Promise<SaysoClient | null>;
  products: Pick<ProductRegistry, "findById">;
  sandbox: Sandbox;
  secrets: SecretStore;
  redactor: Redactor;
  logger: Logger;
  events?: RunEventRecorder | undefined;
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
}

export type RequestEarlyReviewOutput =
  /** The install, the product or the Sayso mode asks for no early review. Nothing is missing. */
  | { kind: "off" }
  | { kind: "requested"; id: string }
  | { kind: "missing"; reason: string };

export type ReadEarlyReviewOutput =
  /** `fault` says why the last read gave no answer. */
  | { kind: "pending"; fault?: string }
  | { kind: "done"; findings: EarlyFinding[] }
  | { kind: "missing"; reason: string };

/** The longest title Sayso takes. */
const MAX_TITLE_CHARACTERS = 500;

export const createSaysoActivities = (dependencies: SaysoActivityDependencies) => ({
  /**
   * docs/specs/sayso-early-review.md. Requests the early review of one verified patch. The patch goes
   * from the check sprite to Sayso, and never through a workflow payload. The key names the run and the
   * attempt, so a retry starts no second review. An outage throws, so Temporal tries again.
   */
  async requestEarlyReview(input: RequestEarlyReviewInput): Promise<RequestEarlyReviewOutput> {
    const sayso = await dependencies.sayso();
    if (sayso === null) return { kind: "off" };
    const product = await dependencies.products.findById(input.tenantId, input.productId);
    if (product === null || !product.earlySaysoReview) return { kind: "off" };
    const { target } = input;
    try {
      const { mode } = await sayso.connection(target.repository);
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
      const { id } = await sayso.requestEarlyReview({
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
      });
      dependencies.logger.info("the early review was requested", {
        tenant_id: input.tenantId,
        run_id: input.runId,
        attempt: input.attempt,
        repository: target.repository,
        early_review_id: id,
        patch_sha256: target.patchSha256,
      });
      return { kind: "requested", id };
    } catch (error) {
      if (!(error instanceof SaysoError) || error.fault === "unavailable") throw error;
      // Sayso does not act on a repository it does not know, as in the mode `off`.
      if (error.fault === "unknown_repository") return { kind: "off" };
      return { kind: "missing", reason: dependencies.redactor.redactText(error.message) };
    }
  },

  /**
   * One read of an early review. The workflow repeats it on a timer, so no worker holds the wait. The
   * text of each finding is redacted and clipped before it enters the history.
   */
  async readEarlyReview(input: { tenantId: string; productId: string; id: string; repository: string; changeSet: boolean }): Promise<ReadEarlyReviewOutput> {
    const sayso = await dependencies.sayso();
    if (sayso === null) return { kind: "missing", reason: "the install has no Sayso connection any more" };
    try {
      const review = await sayso.earlyReview(input.id);
      if (saysoPending(review.status)) return { kind: "pending" };
      await registerProjectSecrets(dependencies.redactor, dependencies.secrets, input.tenantId, input.productId);
      const redact = (text: string): string => dependencies.redactor.redactText(text);
      if (review.status !== "done") return { kind: "missing", reason: redact(noVerdictReason(review)) };
      return {
        kind: "done",
        findings: openSaysoFindings(review)
          .slice(0, MAX_SAYSO_FINDINGS)
          .map(({ finding, rank }) => ({
            ...(input.changeSet ? { repository: input.repository } : {}),
            rank,
            severity: finding.severity.slice(0, 40),
            category: redact(finding.category).slice(0, 80),
            place: redact(saysoPlace(finding)).slice(0, 500),
            title: redact(finding.title).slice(0, 500),
            body: redact(finding.body).slice(0, MAX_SAYSO_BODY_CHARACTERS),
            preExisting: finding.preExisting,
            roundUrl: review.roundUrl,
          })),
      };
    } catch (error) {
      if (!(error instanceof SaysoError)) throw error;
      const reason = dependencies.redactor.redactText(error.message);
      return error.fault === "unavailable" ? { kind: "pending", fault: reason } : { kind: "missing", reason };
    }
  },

  /** Records each target of an attempt that got no early review. */
  async recordMissingEarlyReview(input: { tenantId: string; runId: string; stage: string; attempt: number; missing: Array<{ repository: string; reason: string }> }): Promise<void> {
    for (const { repository, reason } of input.missing) {
      await recordRunEvent(dependencies.events, {
        tenantId: input.tenantId,
        subject: { runId: input.runId },
        stage: input.stage,
        attempt: input.attempt,
        role: null,
        kind: "early_review_missing",
        message: `The early Sayso review of ${repository} is missing: ${reason}.`,
        detail: { repository, reason },
        idempotencyKey: `run:${input.runId}:early_review_missing:${String(input.attempt)}:${repository.toLowerCase()}`,
      });
    }
  },
});
