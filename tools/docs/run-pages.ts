import { END_REASON_DOCS } from "~/domain/runs/end-reason-docs.js";
import { failureCategoryOf } from "~/domain/runs/failure-category.js";
import { RECOVERY_DELAY_MS, recoversFrom, recoveryDelayMs } from "~/domain/runs/recovery-run.js";
import { HUMAN_WAIT_LIMIT_MS } from "~/domain/runs/run-limits.js";
import { RUN_FAILURE_REASONS, RUN_STATUSES, isTerminalRunStatus } from "~/domain/runs/run-status.js";
import { RUN_STATUS_DOCS } from "~/domain/runs/run-status-docs.js";
import { SETUP_STATUS_DOCS } from "~/domain/setup/setup-status-docs.js";
import { blocks, code, previewNote, steps, table, type Page } from "./markdown.js";

const minutes = (ms: number): string => `${String(ms / 60_000)} minutes`;

export const runStatesPage = (): Page => {
  const rows = (ended: boolean) =>
    RUN_STATUSES.filter((status) => isTerminalRunStatus(status) === ended).map((status) => {
      const doc = RUN_STATUS_DOCS[status];
      return [code(status), `${doc.meaning}${previewNote(doc.preview)}`, doc.action, doc.holds];
    });
  const head = ["State", "Meaning", "What you do", "What it holds"];
  return {
    slug: "run-states",
    title: "Run states",
    description: "Each state of a run, what it means, what you do about it and what the run holds while it is there.",
    body: blocks(
      "A run has one state at a time. The run page and the API show the names below. A run slot counts against **Parallel runs** of the product. Sandbox slots count against the live sandbox limit of the provider.",
      "## States of an open run",
      table(head, rows(false)),
      "## States of an ended run",
      "A failed run becomes `DRAFT_PUBLISHED` when a person publishes its last patch as a draft.",
      table(head, rows(true)),
    ),
  };
};

export const endReasonsPage = (): Page => ({
  slug: "end-reasons",
  title: "End reasons",
  description: "Each reason for which a run fails, with its category, its meaning and the steps that you take.",
  body: blocks(
    "The run page and the message in Linear name the reason. The category groups the reasons that need the same kind of action. The metric `factoree_runs_failed_total` has a label for each.",
    "## What you can do after a failed run",
    table(
      ["Action", "Effect"],
      [
        ["Reply in the Linear thread", "Starts a follow-up run. The refiner reads your reply as a decision. The run gets a new sandbox and a new repair budget."],
        ["Reply `publish as draft`, or select **Publish as draft** on the run page", "Opens a draft pull request from the last patch. Factoree refuses, and says why, when the run has no patch, when the review found a `blocker`, or when the patch did not reproduce its hash."],
        [
          "Wait",
          `After a fault outside the issue, the configuration and the change, Factoree starts one recovery run by itself. It starts at once, or after ${minutes(RECOVERY_DELAY_MS)} when the model provider was unreachable. A change set, a follow-up run on a pull request and a run at its cost cap get none.${previewNote("unattended-runs")}`,
        ],
      ],
    ),
    `A question in Linear waits ${String(HUMAN_WAIT_LIMIT_MS / 3_600_000)} hours for its answer. Then the run ends.`,
    "## Reasons",
    ...RUN_FAILURE_REASONS.flatMap((reason) => {
      const doc = END_REASON_DOCS[reason];
      const delay = recoveryDelayMs(reason);
      const recovery = recoversFrom(reason) ? ` Recovery run: ${delay === 0 ? "at once" : `after ${minutes(delay)}`}.` : "";
      return [`### \`${reason}\``, `Category: ${code(failureCategoryOf(reason))}.${recovery}`, doc.meaning, steps(doc.steps)];
    }),
    "## Outcomes of a setup run",
    "A setup run has its own list. The product page shows the outcome beside the repository.",
    table(
      ["Outcome", "Ended", "Meaning", "What you do"],
      Object.entries(SETUP_STATUS_DOCS).map(([status, doc]) => [code(status), doc.ended ? "Yes" : "No", doc.meaning, doc.action]),
    ),
  ),
});
