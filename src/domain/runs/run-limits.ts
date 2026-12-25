/**
 * docs/specs/docs-site.md. The fixed limits of a run that no setting changes. The workflow and the
 * reference page both read them. The workflow imports this file, so it imports nothing at run time.
 */

/**
 * SDD section 8 and SDD section 23 put no bound on the elicitation loop. Five rounds cover a
 * realistic clarification, and then Factoree stops. Refinement and conflict resolution share the
 * five rounds. See DI-4.6.
 */
export const MAX_QUESTION_ROUNDS = 5;

/** docs/specs/unattended-runs.md. The longest one wait for a human answer. Then the Run ends on its question. */
export const HUMAN_WAIT_LIMIT_MS = 24 * 60 * 60_000;

/** docs/specs/provider-unreachable.md. The sessions of one step before the Run ends: the first and two retries. */
export const PROVIDER_UNREACHABLE_ATTEMPTS = 3;

/** DI-21.681. How long the end of a Run waits for the id of an early review that it asked for just now. */
export const EARLY_REQUEST_GRACE_MS = 30_000;
