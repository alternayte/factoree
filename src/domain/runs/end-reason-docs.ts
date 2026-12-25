import type { RunFailureReason } from "./run-status.js";

export interface EndReasonDoc {
  meaning: string;
  /** What the operator does, one step per item. */
  steps: readonly string[];
}

const REPLY = "Reply in the Linear thread with guidance. The reply starts a follow-up run.";
const REPLY_RECOVERED = "If the recovery run fails too, reply in the Linear thread to start a follow-up run.";
const DRAFT = "To get the last patch as it is, reply `publish as draft`.";

/**
 * docs/specs/docs-site.md. The text of each end reason on the reference page. A new reason without
 * an entry fails the type check. The category and the recovery run come from their own maps.
 */
export const END_REASON_DOCS: Record<RunFailureReason, EndReasonDoc> = {
  RUN_TIMEOUT: {
    meaning: "The run used its whole time limit. Waits for an answer, for a run slot and for a sandbox do not count.",
    steps: [
      "Open the run page and find the stage that took the time.",
      "Split the issue, or raise **Run time limit (minutes)** on the product page.",
      REPLY,
      DRAFT,
    ],
  },
  STOPPED_BY_HUMAN: {
    meaning: "A person stopped the run in Linear or on the run page. The run ends as `CANCELLED`.",
    steps: ["Do nothing if the stop was intended.", "Delegate the issue again to start a new run. A reply starts nothing."],
  },
  CONFIGURATION_INVALID: {
    meaning:
      "The configuration of the repository, the product or the install stopped the run. Examples are a config file that is not valid, a bootstrap that fails, a host that is not on the allow list, and a sandbox with too little memory or disk. The run ends as `FAILED_CONFIGURATION`.",
    steps: [
      "Read the message. It names the fault, and each missing host with the place to add it.",
      "Repair what it names: `.factoree/config.yaml`, the product page or **Install settings**.",
      "If the message names memory or disk, wait for the setup run that Factoree starts, and merge its pull request.",
      "Reply in the Linear thread to start a follow-up run.",
    ],
  },
  IMPLEMENTATION_FAILED: {
    meaning: "The session of the implementer ended before it completed its work. The message holds the end of its output.",
    steps: [
      "Read the output in the message.",
      "If it names a credential or a model, correct the secret or the model on the product page.",
      REPLY,
    ],
  },
  AGENT_HUNG: {
    meaning: "An agent session wrote no output for the silence limit, and so did the second session of the step. The implementer gets a second session only with a repair left.",
    steps: [
      "Open the run page and read the last command of the session.",
      "If a slow command is the cause, make the command write output, or raise **Silence limit (minutes)** on the product page above 35. A session that uses the processor, and a Claude Code session with an open command, already get 35 minutes.",
      "If the model is the cause, select a different model for the role on the product page.",
      REPLY,
    ],
  },
  PROVIDER_UNREACHABLE: {
    meaning: "An agent session could not reach the model provider, three times in the same step.",
    steps: [
      "Wait for the recovery run. It starts after 10 minutes.",
      "Check the status page of the model provider.",
      "Check that the network of the sandbox provider can reach the model host.",
      REPLY_RECOVERED,
    ],
  },
  VERIFICATION_FAILED: {
    meaning: "A verify command of the repository failed, and the repair budget is spent.",
    steps: [
      "Read the output of the failed command on the run page.",
      "Run the command on the base branch. If it fails there too, repair the base branch first.",
      REPLY,
      DRAFT,
    ],
  },
  REFINEMENT_UNRESOLVED: {
    meaning: "Factoree asked a question about the issue and got no clear answer, in 24 hours or in five rounds.",
    steps: ["Read the last question in the Linear thread.", "Reply with the answer. The reply starts a follow-up run."],
  },
  REFINEMENT_UNAVAILABLE: {
    meaning:
      "The refiner did not finish, or it wrote no usable proposal. A proposal with more criteria than the limit also ends here, and then no recovery run starts.",
    steps: [
      "If the message names the criteria limit, split the issue or raise **Refiner criteria limit** on the product page. Then reply.",
      "In all other cases, wait for the recovery run.",
      REPLY_RECOVERED,
    ],
  },
  CONTEXT_UNRESOLVED: {
    meaning: "Two context sources with the same authority disagree, and nobody chose between them in time.",
    steps: [
      "Read the two quotes in the Linear thread.",
      "Reply and say which one is right.",
      "Correct the wrong source, so that the next run does not ask again.",
    ],
  },
  VALIDATION_UNRESOLVED: {
    meaning: "The issue gives no result that Factoree can check, or the run has no frozen validation contract to use.",
    steps: ["Write in the issue what a user or a caller sees when the change works.", "Reply in the Linear thread to start a follow-up run."],
  },
  TARGET_UNRESOLVED: {
    meaning:
      "Factoree does not know which repository to change. Nobody answered the question, or the repository is not an accepted member of the product.",
    steps: [
      "If the message names a repository that waits, accept it on the product page.",
      "Reply with the repository as `owner/repository`. The reply starts a follow-up run.",
      "To prevent the question, name the Linear project of the repository in `identity.linear.projects`.",
    ],
  },
  VALIDATION_FAILED: {
    meaning: "An assertion of the validation contract failed, and the repair budget is spent.",
    steps: [
      "Read the failed assertion and its evidence on the run page.",
      "If the assertion is wrong, reply `Drop <key>.` with its key, or describe the correct result.",
      "If the change is wrong, reply with guidance. The reply starts a follow-up run.",
      DRAFT,
    ],
  },
  VALIDATION_BLOCKED: {
    meaning: "Factoree could not run a check, so it proved nothing. A repair cannot help. A block that the configuration causes starts no recovery run.",
    steps: [
      "Read the reason of the blocked check on the run page.",
      "If the preview, the services or a sign-in did not start, correct that part of `.factoree/config.yaml`.",
      "In all other cases, wait for the recovery run.",
      REPLY_RECOVERED,
    ],
  },
  VALIDATION_MANUAL_REQUIRED: {
    meaning: "The contract holds an assertion that only a person can check.",
    steps: ["Reply with a result that a command, an HTTP request or a page can show. The reply starts a follow-up run.", "Or reply and drop the criterion."],
  },
  REVIEW_BLOCKING_FINDINGS: {
    meaning: "The reviewer, or Sayso, reported a finding that blocks the change, and the repair budget is spent. The run ends as `FAILED_REVIEW`.",
    steps: ["Read the finding on the run page.", REPLY, `${DRAFT} Factoree refuses the draft while the review names a finding with the severity \`blocker\`.`],
  },
  REVIEW_UNAVAILABLE: {
    meaning: "Factoree got no usable review, so it proved nothing about the change.",
    steps: ["Wait for the recovery run.", "If it fails too, select a different model for the reviewer on the product page.", REPLY_RECOVERED],
  },
  PATCH_HASH_MISMATCH: {
    meaning: "The clean checkout did not reproduce the verified patch, so Factoree published nothing. Factoree also publishes no draft of this run.",
    steps: ["Reply in the Linear thread to start a follow-up run.", "If it happens again, report a defect with the run page and the message."],
  },
  EMPTY_PATCH: {
    meaning: "All checks passed and no file changed. The code can already do what the issue asks.",
    steps: ["Check the behavior on the base branch. If it is correct, close the issue.", "If it is not, reply and say what is missing. The reply starts a follow-up run."],
  },
  PUBLICATION_FAILED: {
    meaning:
      "Factoree could not push the branch or open the pull request. When the repository or GitHub refuses the push for a fixed reason, no recovery run starts.",
    steps: [
      "Read the answer of GitHub in the message.",
      "If GitHub refused the access, open the settings of the GitHub App installation and accept the permissions.",
      "If a repository rule refused the push, permit the branches that start with `factoree/`.",
      "In all other cases, wait for the recovery run.",
      REPLY_RECOVERED,
    ],
  },
  SECRET_IN_PATCH: {
    meaning: "The patch adds a secret that Factoree holds, or a new string in a known credential format. Factoree pushed nothing.",
    steps: [
      "Read which file and which kind of secret the message names.",
      "If the secret is real, replace it at its provider.",
      "Reply and say how the code must get the value. The reply starts a follow-up run.",
    ],
  },
  MERGE_CONFLICT_UNPREPARED: {
    meaning: "A PR follow-up run could not prepare its sandbox on a merge with conflicts. The configuration is correct.",
    steps: ["Merge the base branch into the branch of the pull request and resolve the conflicts by hand.", "Push the merge."],
  },
  HOST_CREDENTIAL_REFUSED: {
    meaning: "A private host refused the host credential of the product while Factoree prepared a sandbox.",
    steps: ["Replace the secret of the host credential on the product page.", "Reply in the Linear thread to start a follow-up run."],
  },
  COMPLETION_INVARIANT_UNMET: {
    meaning: "Factoree could not prove that the change meets every condition of a finished run, so it did not report success.",
    steps: [
      "Look at the message for a pull request.",
      "If a pull request is open, review it by hand. No proof pack exists for it.",
      "If no pull request is open, reply in the Linear thread to start a follow-up run.",
      "Report a defect with the run page and the message.",
    ],
  },
  COST_CAP_REACHED: {
    meaning: "The agent sessions of the run spent the cost cap per run of the product.",
    steps: [
      "Read the cost of each session on the run page.",
      "Raise **Cost cap per run (USD)** on the product page, or split the issue.",
      "Reply in the Linear thread to start a follow-up run. It has its own cost cap.",
    ],
  },
  INTERNAL_ERROR: {
    meaning: "Factoree met an error that no other reason covers. The message gives the cause after `Cause:`.",
    steps: ["Wait for the recovery run.", "If it fails too, read the worker log of the same time.", REPLY_RECOVERED, "Report a defect with the cause."],
  },
};
