/**
 * A fault in the configuration of the Run, not in the infrastructure that carries it.
 *
 * A bad repository reference, a reference name collision, an unusable repository URL, and a
 * bootstrap command that fails are all faults an operator must repair. A retry repeats the same
 * fault and wastes the Run budget. SDD section 49 states that a semantic failure must not consume
 * the infrastructure retry policy, so the workflow marks this type non-retryable and maps it to
 * `FAILED_CONFIGURATION` with `CONFIGURATION_INVALID`.
 *
 * The Temporal failure converter reads the constructor name of the error and puts it in the
 * `type` field of the application failure. `RUN_CONFIGURATION_ERROR_TYPE` holds that name, so the
 * workflow and the retry policy never repeat the literal.
 */
export class RunConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RunConfigurationError";
  }
}

/**
 * DI-21.307. The start of the message of a configuration fault in the merge overlay of a conflict
 * follow-up or in its swap to the conflicted merge. Only such a fault ends a run
 * MERGE_CONFLICT_UNPREPARED; the workflow reads the mark, as it reads the sandbox fault mark.
 */
export const MERGE_PREPARATION_MARK = "Factoree could not prepare the merge of the pull request head:";

/**
 * docs/specs/host-credential-health.md, DI-21.581. The start of the message of a preparation that failed
 * because a host refused a host credential of the product. The workflow reads the mark and ends the
 * run HOST_CREDENTIAL_REFUSED, as it reads the merge preparation mark.
 */
export const HOST_CREDENTIAL_REFUSED_MARK = "Host credential refused:";

/** The Temporal application failure type of `RunConfigurationError`. */
export const RUN_CONFIGURATION_ERROR_TYPE = "RunConfigurationError";
