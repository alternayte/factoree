import { ActivityCancellationType, proxyActivities } from "@temporalio/workflow";
import type { Duration } from "@temporalio/common";
import type { Activities, HeartbeatActivities } from "~/activities/index.js";
import type { AgentSessionRef } from "~/domain/runs/agent-runner.js";
// The workflow bundler resolves a relative path only, so value imports do not use the `~/` alias.
import { RUN_CONFIGURATION_ERROR_TYPE } from "../../domain/runs/run-configuration-error.js";
import { SANDBOX_PROVIDER_DOWN_TYPE, SANDBOX_SLOT_UNAVAILABLE_TYPE } from "../../domain/runs/sandbox-slot-error.js";
import { SECRET_IN_PATCH_TYPE } from "../../domain/security/secret-in-patch-type.js";
import { PERSON_FILE_REMOVED_TYPE } from "../../domain/publishing/person-files-failure.js";
import { OPENSPEC_DEFECT_TYPE, OPENSPEC_EDIT_TYPE } from "../../domain/openspec/openspec-failure-types.js";

/** The activity options of the run workflow. Each proxy names the steps it serves. */

const retry = (maximumAttempts: number, initialInterval: Duration, nonRetryableErrorTypes?: string[]) => ({
  maximumAttempts,
  initialInterval,
  backoffCoefficient: 2,
  ...(nonRetryableErrorTypes === undefined ? {} : { nonRetryableErrorTypes }),
});

/**
 * GitHub issue 54. The heartbeat timeout of context resolution, preparation and verify. Each
 * heartbeats every 30 seconds (src/activities/heartbeat.ts), so a dead worker costs two minutes,
 * not the whole start-to-close timeout.
 */
const LONG_ACTIVITY_HEARTBEAT_TIMEOUT = "2 minutes";

export const activities = proxyActivities<Activities>({ startToCloseTimeout: "1 minute", retry: retry(5, "1 second") });

/** Refinement is a pure computation, so it is fast, and a retry costs nothing. */
export const refineActivities = proxyActivities<Activities>({ startToCloseTimeout: "1 minute", retry: retry(3, "1 second") });

/** The Validation Contract build is a pure computation plus one database write. */
export const validationActivities = proxyActivities<Activities>({ startToCloseTimeout: "1 minute", retry: retry(5, "1 second") });

/** The longest one context resolution attempt can take. */
const RESOLVE_ATTEMPT_TIMEOUT_MS = 30 * 60_000;

/**
 * Context resolution clones and reads repositories, so the remaining Run budget bounds it. SDD
 * section 49: a repository reference that resolves to nothing repeats on every attempt, so it
 * fails fast.
 */
export const buildContextActivities = (budgetMs: number) =>
  proxyActivities<HeartbeatActivities>({
    startToCloseTimeout: `${Math.min(RESOLVE_ATTEMPT_TIMEOUT_MS, budgetMs)} milliseconds`,
    scheduleToCloseTimeout: `${budgetMs} milliseconds`,
    heartbeatTimeout: LONG_ACTIVITY_HEARTBEAT_TIMEOUT,
    retry: retry(3, "5 seconds", [RUN_CONFIGURATION_ERROR_TYPE]),
  });

/** docs/specs/work-item-images-and-links.md. Up to 10 images of 10 MiB and up to 10 links. */
export const workItemActivities = proxyActivities<Activities>({ startToCloseTimeout: "10 minutes", retry: retry(3, "5 seconds") });

/** The longest one preparation attempt can take. A retry gets its own attempt of this length. */
const PREPARE_ATTEMPT_TIMEOUT_MS = 30 * 60_000;

/**
 * Preparation clones every repository and runs the bootstrap command. `scheduleToCloseTimeout`
 * keeps every attempt inside the remaining Run budget. A configuration fault fails fast. A full
 * sandbox provider is no fault: the workflow waits for a slot itself (DI-15.14).
 */
export const buildSandboxActivities = (budgetMs: number) =>
  proxyActivities<HeartbeatActivities>({
    startToCloseTimeout: `${Math.min(PREPARE_ATTEMPT_TIMEOUT_MS, budgetMs)} milliseconds`,
    scheduleToCloseTimeout: `${budgetMs} milliseconds`,
    heartbeatTimeout: LONG_ACTIVITY_HEARTBEAT_TIMEOUT,
    retry: retry(3, "5 seconds", [
      RUN_CONFIGURATION_ERROR_TYPE,
      SANDBOX_SLOT_UNAVAILABLE_TYPE,
      SANDBOX_PROVIDER_DOWN_TYPE,
      SECRET_IN_PATCH_TYPE,
      OPENSPEC_EDIT_TYPE,
      OPENSPEC_DEFECT_TYPE,
      PERSON_FILE_REMOVED_TYPE,
    ]),
  });

/** The margin an agent session keeps after the Run budget ends, for its cancel and its row. */
const SESSION_MARGIN_MS = 5 * 60_000;

/**
 * SDD sections 36, 42 and 50. An agent session (implementer, refiner, validator, reviewer,
 * triage) is bounded by the remaining Run budget, heartbeats so a cancel reaches it, and runs
 * once: a failed attempt is a result, never a retry. The workflow waits for the cancelled
 * activity, so its evidence still reaches the AgentExecution row.
 *
 * docs/specs/agent-reattach.md, superseding the worker-stop path of DI-21.241. The one exception is
 * a worker that stops or is lost: the activity then leaves its process running, and the next
 * attempt, on any worker, reattaches to it. Every other error the activity throws is not retryable.
 */
export const buildSessionActivities = (budgetMs: number) =>
  proxyActivities<Activities>({
    startToCloseTimeout: `${budgetMs + SESSION_MARGIN_MS} milliseconds`,
    scheduleToCloseTimeout: `${budgetMs + SESSION_MARGIN_MS} milliseconds`,
    heartbeatTimeout: "120000 milliseconds",
    cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
    retry: { maximumAttempts: 3, initialInterval: "5 seconds", nonRetryableErrorTypes: [RUN_CONFIGURATION_ERROR_TYPE] },
  });

/**
 * docs/specs/proof-without-a-page.md. The base checks and the coverage command return a result, so
 * a retry covers only a transport fault. The caller bounds the budget, so the run keeps time to publish.
 */
export const buildBaseRunActivities = (budgetMs: number) =>
  proxyActivities<HeartbeatActivities>({
    startToCloseTimeout: `${budgetMs} milliseconds`,
    scheduleToCloseTimeout: `${budgetMs} milliseconds`,
    heartbeatTimeout: LONG_ACTIVITY_HEARTBEAT_TIMEOUT,
    retry: retry(2, "5 seconds", [RUN_CONFIGURATION_ERROR_TYPE]),
  });

/** The longest one verification pass can take. */
const VERIFY_ATTEMPT_TIMEOUT_MS = 60 * 60_000;

/**
 * Verification returns a failing check as a result, so a retry covers only a transport fault. A
 * sandbox fault is a configuration fault and fails fast.
 */
export const buildVerifyActivities = (budgetMs: number) =>
  proxyActivities<HeartbeatActivities>({
    startToCloseTimeout: `${Math.min(VERIFY_ATTEMPT_TIMEOUT_MS, budgetMs)} milliseconds`,
    scheduleToCloseTimeout: `${budgetMs} milliseconds`,
    heartbeatTimeout: LONG_ACTIVITY_HEARTBEAT_TIMEOUT,
    // docs/specs/sandbox-memory-and-size.md. A sandbox fault repeats on a retry.
    retry: retry(3, "5 seconds", [RUN_CONFIGURATION_ERROR_TYPE]),
  });

/**
 * docs/specs/sayso-early-review.md. The request reads the patch from the check sprite and sends it to
 * Sayso. A retry covers a short outage and repeats the same key. The caller waits 30 minutes at most.
 * The request and the read send no heartbeat, so neither can see a cancel. A stop leaves them behind,
 * and the end of the workflow drops them.
 */
export const earlyReviewActivities = proxyActivities<Activities>({
  startToCloseTimeout: "3 minutes",
  scheduleToCloseTimeout: "10 minutes",
  retry: retry(5, "5 seconds"),
  cancellationType: ActivityCancellationType.ABANDON,
});
export const earlyReviewReads = proxyActivities<Activities>({
  startToCloseTimeout: "1 minute",
  retry: retry(2, "5 seconds"),
  cancellationType: ActivityCancellationType.ABANDON,
});

const PUBLICATION_FAILURE_TYPES = [RUN_CONFIGURATION_ERROR_TYPE, "PATCH_HASH_MISMATCH", "EMPTY_PATCH", "PUBLICATION_FAILED", SECRET_IN_PATCH_TYPE];

/**
 * SDD section 46. Every publication step is idempotent, so a retry is safe. DI-9.8 keeps the
 * branch name and the pull request lookup deterministic. The semantic types fail fast.
 */
export const publishingActivities = proxyActivities<HeartbeatActivities>({
  startToCloseTimeout: "15 minutes",
  heartbeatTimeout: "2 minutes",
  retry: retry(3, "2 seconds", PUBLICATION_FAILURE_TYPES),
});

/** SDD section 47. A missing input is the only Proof Pack failure a retry cannot repair. */
export const proofPackActivities = proxyActivities<Activities>({
  startToCloseTimeout: "5 minutes",
  retry: retry(3, "1 second", [RUN_CONFIGURATION_ERROR_TYPE, "PROOF_PACK_INPUT_MISSING"]),
});

/** The replies to the dropped PR reviewer findings make one GitHub call per finding. */
export const pullRequestReplyActivities = proxyActivities<Activities>({ startToCloseTimeout: "10 minutes", retry: retry(3, "5 seconds") });

/** Slice 4. The trusted merge of the base clones the repository and sends no heartbeat. */
export const bringCurrentActivities = proxyActivities<Activities>({ startToCloseTimeout: "15 minutes", retry: retry(3, "2 seconds", PUBLICATION_FAILURE_TYPES) });

/** The cancel of a live session and the release of a sprite run after the budget, so they get their own timeout. */
export const cancelActivities = proxyActivities<Activities>({ startToCloseTimeout: "1 minute", retry: retry(3, "1 second") });

/**
 * docs/specs/agent-reattach.md. The implementer cancel of release 0.26.0 and earlier. Only the replay
 * of a history from before the `agent-reattach` patch schedules it; no worker registers it any more.
 */
export const legacyCancelActivities = proxyActivities<{
  cancelImplementer(input: { runnerName: string; session: AgentSessionRef }): Promise<void>;
}>({ startToCloseTimeout: "1 minute", retry: retry(3, "1 second") });
