import { ApplicationFailure } from "@temporalio/workflow";
// The workflow bundler resolves a relative path only. These modules import nothing at run time.
import { HOST_CREDENTIAL_REFUSED_MARK, MERGE_PREPARATION_MARK, RUN_CONFIGURATION_ERROR_TYPE } from "../../domain/runs/run-configuration-error.js";
import { withCauseText } from "../../domain/runs/failure-cause.js";
import { SANDBOX_PROVIDER_DOWN_TYPE, SANDBOX_SLOT_UNAVAILABLE_TYPE } from "../../domain/runs/sandbox-slot-error.js";
import { COST_CAP_REACHED_TYPE } from "../../domain/runs/cost-limits.js";
import { SECRET_IN_PATCH_TYPE } from "../../domain/security/secret-in-patch-type.js";
import { PERSON_FILE_REMOVED_TYPE } from "../../domain/publishing/person-files-failure.js";
import { OPENSPEC_EDIT_TYPE } from "../../domain/openspec/openspec-failure-types.js";

/**
 * Reports whether a failure, or any cause below it, is an application failure of this type.
 * Temporal wraps an activity error, so the type appears on a cause rather than on the top error.
 */
const hasFailureType = (error: unknown, type: string): boolean => {
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    if (current instanceof ApplicationFailure && current.type === type) return true;
  }
  return false;
};

/** The configuration error of the domain. The Run ends FAILED_CONFIGURATION. */
export const isConfigurationFault = (error: unknown): boolean => hasFailureType(error, RUN_CONFIGURATION_ERROR_TYPE);
/** DI-15.14. Every sandbox provider of the run is full. */
export const isSandboxSlotUnavailable = (error: unknown): boolean => hasFailureType(error, SANDBOX_SLOT_UNAVAILABLE_TYPE);
/** docs/specs/cost-limits.md. An agent activity whose session its runner's spend limit stopped. */
export const isCostCapFailure = (error: unknown): boolean => hasFailureType(error, COST_CAP_REACHED_TYPE);
/**
 * DI-21.299. False when the activity ended at the cap before it started a session, true when the
 * runner's spend limit stopped one. A failure with no detail reads as a stop inside a session.
 */
export const costCapInSession = (error: unknown): boolean => {
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    if (current instanceof ApplicationFailure && current.type === COST_CAP_REACHED_TYPE) {
      const detail: unknown = current.details?.[0];
      return !(typeof detail === "object" && detail !== null && (detail as { inSession?: unknown }).inSession === false);
    }
  }
  return true;
};
/** docs/specs/sandbox-provider-spillover.md. The work sprite create failed at the provider of the run. */
export const isSandboxProviderDown = (error: unknown): boolean => hasFailureType(error, SANDBOX_PROVIDER_DOWN_TYPE);

/**
 * docs/specs/run-failure-detail.md. The error text that names the cause of a failure: the message
 * of the configuration error when the chain holds one, else the innermost message.
 */
export const causeOf = (error: unknown): string => {
  let innermost = "";
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    if (current instanceof ApplicationFailure && current.type === RUN_CONFIGURATION_ERROR_TYPE) return current.message;
    if (current.message.trim() !== "") innermost = current.message;
  }
  return innermost;
};

/** The fixed sentence of a failed step, then the cause of its error. */
export const withCause = (sentence: string, error: unknown): string => withCauseText(sentence, causeOf(error));

/** Maps a publication failure to its SDD failure reason. */
export const publicationFailureReasonOf = (error: unknown): "PATCH_HASH_MISMATCH" | "EMPTY_PATCH" | "PUBLICATION_FAILED" | "SECRET_IN_PATCH" =>
  hasFailureType(error, SECRET_IN_PATCH_TYPE)
    ? "SECRET_IN_PATCH"
    : hasFailureType(error, "PATCH_HASH_MISMATCH")
      ? "PATCH_HASH_MISMATCH"
      : hasFailureType(error, "EMPTY_PATCH")
        ? "EMPTY_PATCH"
        : "PUBLICATION_FAILED";

/**
 * docs/specs/unattended-runs.md, DI-21.522. False when the publication names a refusal that a new run
 * meets again, such as a missing permission or a rule of the branch.
 */
export const publicationRecovers = (error: unknown): boolean => {
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    if (current instanceof ApplicationFailure && (current.details?.[0] as { recovers?: unknown } | undefined)?.recovers === false) return false;
  }
  return true;
};

/** docs/specs/secret-in-patch.md. The sentence of a publication the secret scan refused. */
export const SECRET_IN_PATCH_SENTENCE = "The patch holds a secret, so Factoree pushed nothing. Check each place below, and rotate the credential if it is real.";

/** The findings an activity put in the details of a failure of this type, or null for any other failure. */
const editFindingsOf = (error: unknown, type: string): string[] | null => {
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    if (current instanceof ApplicationFailure && current.type === type) {
      const findings = current.details?.[0];
      return Array.isArray(findings) ? findings.filter((finding): finding is string => typeof finding === "string") : [current.message];
    }
  }
  return null;
};

/**
 * docs/specs/secret-in-patch.md. The repair findings of a captured patch that holds a secret, or null
 * for any other failure. The activity puts one redacted finding per hit in the failure details.
 */
export const secretFindingsOf = (error: unknown): string[] | null => editFindingsOf(error, SECRET_IN_PATCH_TYPE);

/** docs/specs/openspec.md. The repair findings of an implementer edit of `openspec/`, or null for any other error. */
export const openSpecEditFindingsOf = (error: unknown): string[] | null => editFindingsOf(error, OPENSPEC_EDIT_TYPE);

/** DI-21.724. The repair findings of a patch that removes a file a person added, or null for any other error. */
export const personFileFindingsOf = (error: unknown): string[] | null => editFindingsOf(error, PERSON_FILE_REMOVED_TYPE);

/** A Linear post or another best-effort call must not abort the workflow after the durable state is written. */
export const notify = async (send: () => Promise<unknown>): Promise<void> => {
  try {
    await send();
  } catch {
    // The durable state is already written. The call is best effort.
  }
};

/** docs/specs/sandbox-memory-and-size.md. The run sentence of a sandbox fault in a check sprite. */
export const SANDBOX_FAULT_SENTENCE = "A check stopped on a sandbox fault, so Factoree spent no repair.";

/** Part of every sandbox fault message (`sandboxFaultSentence` in src/domain/runs/sandbox-fault.ts). */
const SANDBOX_FAULT_MARK = "This is a sandbox fault, not a code failure";

/** True when a configuration fault is a sandbox fault, by the sentence its message carries. */
export const isSandboxFault = (error: unknown): boolean => isConfigurationFault(error) && causeOf(error).includes(SANDBOX_FAULT_MARK);

/**
 * DI-21.307. True for a configuration fault of the merge overlay of a conflict follow-up, or of its
 * swap to the conflicted merge, by the mark its message carries. Every other configuration fault is not.
 */
export const isMergePreparationFault = (error: unknown): boolean => isConfigurationFault(error) && causeOf(error).includes(MERGE_PREPARATION_MARK);

/**
 * docs/specs/host-credential-health.md, DI-21.581. True for a preparation that a refused host credential
 * failed, by the mark its message starts with.
 */
export const isHostCredentialRefusal = (error: unknown): boolean => isConfigurationFault(error) && causeOf(error).startsWith(HOST_CREDENTIAL_REFUSED_MARK);
