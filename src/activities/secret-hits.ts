import { ApplicationFailure } from "@temporalio/activity";
import { recordRunEvent, type RunEventRecorder, type RunEventSubject } from "~/domain/diagnostics/run-event.js";
import { describeHit, findingOfHit, SECRET_IN_PATCH_TYPE, type SecretHit } from "~/domain/security/secret-scan.js";
import type { Redactor } from "~/telemetry/redaction.js";

/** docs/specs/secret-in-patch.md. The secret name a run event shows for one hit. */
const secretOf = (hit: SecretHit): string => (hit.kind === "known" ? hit.name : `credential format ${hit.name} (starts "${hit.start ?? ""}")`);

/** What Factoree did about the hits, by the scan that found them. */
const OUTCOME: Record<"capture" | "publication" | "setup", string> = {
  capture: "The captured patch holds a secret, so Factoree built no check sandbox and asks the implementer to repair it.",
  publication: "The patch holds a secret, so Factoree pushed nothing.",
  setup: "The setup patch holds a secret, so Factoree opened no pull request.",
};

/** Records the `secret_in_patch` run event of one scan. It passes through the `Redactor` like every event. */
export const recordSecretHits = (
  events: RunEventRecorder | undefined,
  input: {
    tenantId: string;
    subject: RunEventSubject;
    stage: string;
    attempt: number;
    where: "capture" | "publication" | "setup";
    hits: SecretHit[];
    idempotencyKey: string;
  },
): Promise<void> =>
  recordRunEvent(events, {
    tenantId: input.tenantId,
    subject: input.subject,
    stage: input.stage,
    attempt: input.attempt,
    role: null,
    kind: "secret_in_patch",
    message: `${OUTCOME[input.where]} ${input.hits.map(describeHit).join("; ")}.`,
    detail: { where: input.where, hits: input.hits.map((hit) => ({ file: hit.file, line: hit.line, secret: secretOf(hit) })) },
    idempotencyKey: input.idempotencyKey,
  });

/**
 * The failure of a captured patch with a secret. Its details carry one repair finding per hit, each
 * redacted, so the workflow hands them to the implementer. It never retries: the patch stays the same.
 */
export const secretInPatchFailure = (redactor: Redactor, hits: SecretHit[]): ApplicationFailure =>
  ApplicationFailure.create({
    message: redactor.redactText(`The patch holds a secret, so Factoree checked nothing. ${hits.map(describeHit).join("; ")}.`),
    type: SECRET_IN_PATCH_TYPE,
    nonRetryable: true,
    details: [hits.map((hit) => redactor.redactText(findingOfHit(hit)))],
  });
