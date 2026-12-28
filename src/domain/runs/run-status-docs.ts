import type { RunStatus } from "./run-status.js";

export interface RunStatusDoc {
  meaning: string;
  /** What the person on the issue, or the operator, does. */
  action: string;
  holds: string;
  /** The spec slug of the feature. The page says "Preview" while the generated preview list holds it. */
  preview?: string;
}

const NOTHING = "Nothing";
const SLOTS = "A run slot and its sandbox slots";
/** `slotGrantedAt` on an open run holds the run slot. The end of the run, or a question, releases it with the sandbox slots. */
const RETAINED = "No slot. The work sandbox stays until its age passes the sandbox retention of the product.";
const WAIT = "Nothing. Factoree continues by itself.";

/**
 * docs/specs/docs-site.md. The text of each status on the reference page. A new status without an
 * entry fails the type check.
 */
export const RUN_STATUS_DOCS: Record<RunStatus, RunStatusDoc> = {
  RECEIVED: { meaning: "Factoree accepted the delegation and created the run.", action: WAIT, holds: NOTHING },
  REFINING: {
    meaning:
      "Factoree turns the issue into criteria and checks. The status appears twice: first while Factoree reads the issue, and again while the refiner reads the code.",
    action: `${WAIT} It can ask a question in Linear.`,
    holds: `Nothing at first. While the refiner works: ${SLOTS.toLowerCase()}.`,
  },
  WAITING_FOR_INPUT: {
    meaning: "Factoree asked a question in Linear and waits for the answer.",
    action: "Answer the question in the Linear thread. Without an answer in 24 hours, the run ends.",
    holds: "No slot. After preparation the work sandbox stays, until a run needs its room.",
  },
  RESOLVING_CONTEXT: { meaning: "Factoree collects and freezes the context of the run from its sources.", action: WAIT, holds: NOTHING },
  BUILDING_VALIDATION_CONTRACT: { meaning: "Factoree freezes the assertions that define success, before any code changes.", action: WAIT, holds: SLOTS },
  QUEUED: {
    meaning: "The product already runs its maximum number of parallel runs. The queue follows the order of delegation. A run that got its answer also waits here for a slot.",
    action: "Wait, or raise **Parallel runs** on the product page.",
    holds: NOTHING,
  },
  PREPARING: {
    meaning: "Factoree creates the work sandbox, checks out the code and runs the bootstrap. It also waits here when no sandbox provider has room.",
    action: `${WAIT} When it stays here, check the sandbox providers in **Install settings**.`,
    holds: SLOTS,
  },
  IMPLEMENTING: { meaning: "The implementer changes the code in the work sandbox.", action: WAIT, holds: SLOTS },
  VERIFYING: { meaning: "Factoree runs the verify commands of the repository on the captured patch, in a new check sandbox.", action: WAIT, holds: SLOTS },
  USER_VALIDATING: { meaning: "Factoree runs the checks of the validation contract against the change.", action: WAIT, holds: SLOTS },
  REVIEWING: { meaning: "A fresh reviewer reads the change, and Factoree waits for its report.", action: WAIT, holds: SLOTS },
  REPAIRING: { meaning: "A check failed. The implementer gets the failure and tries again within the repair budget.", action: WAIT, holds: SLOTS },
  PUBLISHING: { meaning: "Factoree reproduces the verified patch in a clean checkout, pushes it and opens the pull request.", action: WAIT, holds: SLOTS },
  READY_FOR_HUMAN: {
    meaning: "The run passed. The pull request is open, and the proof pack is in Linear.",
    action: "Review the pull request and merge it. At L4, the rules of the repository can merge it.",
    holds: RETAINED,
  },
  REPORTED: {
    meaning: "A run at L0 or L1 posted its report in Linear. These levels open no pull request.",
    action: "Read the report. To get a pull request, raise the autonomy level and delegate the issue again.",
    holds: RETAINED,
  },
  ANSWERED: {
    meaning: "A PR follow-up run answered the questions on the pull request, or found that a CI check failed for a reason that no change repairs. It pushed no commit.",
    action: "Read the answers on the pull request. For a failed check, remove the cause and run the check again.",
    holds: RETAINED,
  },
  STALE_BASE: {
    meaning: "The base branch moved and the patch no longer applied. Only an old release writes this status.",
    action: "Reply in the Linear thread to start a follow-up run on the new base.",
    holds: RETAINED,
  },
  FAILED_CONFIGURATION: {
    meaning: "The configuration of the repository, the product or the install stopped the run.",
    action: "Read the message and repair what it names. Then reply in the Linear thread to start a follow-up run.",
    holds: RETAINED,
  },
  FAILED: {
    meaning: "The run stopped. Its end reason says why.",
    action: "Find the end reason on the [End reasons](/reference/end-reasons/) page. A reply in the Linear thread starts a follow-up run.",
    holds: RETAINED,
  },
  FAILED_REVIEW: {
    meaning: "The review still has a blocking finding, and the repair budget is spent.",
    action: "Read the finding. Reply with guidance to start a follow-up run, or reply `publish as draft` to get the last patch. Factoree publishes no draft while the review names a `blocker`.",
    holds: RETAINED,
  },
  CANCELLED: { meaning: "A person stopped the run.", action: "Delegate the issue again to start a new run.", holds: RETAINED },
  BLOCKED_ROUTING: {
    meaning: "The configuration of the target repository names a different product than the one that owns the run.",
    action: "Correct the product or the team key in the `identity` block of the repository. Then delegate the issue again. A reply starts nothing.",
    holds: NOTHING,
  },
  BLOCKED_TARGET: {
    meaning: "The product has several repositories, and Factoree asked in Linear which one to change.",
    action: "Answer with the repository. Without an answer in 24 hours, the run ends.",
    holds: NOTHING,
  },
  DRAFT_PUBLISHED: {
    meaning: "The run failed, and a person asked for its last patch. Factoree published it as a draft pull request. The end reason stays.",
    action: "Finish the change on the draft by hand. Factoree never marks it ready.",
    holds: RETAINED,
  },
  WAITING_FOR_BLOCKERS: {
    meaning: "An open Linear issue blocks this one.",
    action: "Finish the blocker or remove the relation. Factoree then starts the run.",
    holds: NOTHING,
  },
  WAITING_FOR_UPDATE: {
    meaning: "Drain mode was on when the run arrived.",
    action: "Turn off drain mode or upgrade the worker. Factoree then starts the run.",
    holds: NOTHING,
  },
  WAITING_FOR_BUDGET: {
    meaning: "The product spent its monthly budget.",
    action: "Raise the monthly budget on the product page, or wait for the next month in UTC.",
    holds: NOTHING,
  },
  WAITING_FOR_RECOVERY: {
    preview: "unattended-runs",
    meaning:
      "Factoree starts this run by itself after a fault outside the issue. It starts at once, or 10 minutes after the model provider was unreachable.",
    action: WAIT,
    holds: NOTHING,
  },
};
