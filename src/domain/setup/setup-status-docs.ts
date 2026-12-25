import type { RepositorySetupStatus } from "./repository-setup.js";

/** docs/specs/docs-site.md. The outcome of a setup run on the reference page, total over the statuses. */
export const SETUP_STATUS_DOCS: Record<RepositorySetupStatus, { ended: boolean; meaning: string; action: string }> = {
  queued: { ended: false, meaning: "The setup run waits for its start.", action: "Wait." },
  running: { ended: false, meaning: "The setup agent writes the configuration, or Factoree proves it in a new sandbox.", action: "Wait." },
  proposed: { ended: true, meaning: "Every part passed its proof. The pull request is open.", action: "Review and merge the pull request." },
  partial: {
    ended: true,
    meaning: "At least the bootstrap and one verify command passed. The pull request holds the parts that passed.",
    action: "Read the setup report. Merge the pull request, or correct the failed part and start the setup again.",
  },
  failed: {
    ended: true,
    meaning:
      "No pull request opened. For example, the bootstrap failed, no verify command passed, a host refused a credential, the patch holds a secret, or the agent session failed.",
    action: "Read the message and the setup report. Correct the cause and start the setup again.",
  },
  merged: { ended: true, meaning: "A person merged the pull request. Runs use the new configuration.", action: "Do nothing." },
  unchanged: { ended: true, meaning: "The proven configuration equals the one on the default branch, so no pull request opened.", action: "Do nothing." },
  closed: {
    ended: true,
    meaning: "The pull request closed with no merge. A person closed it, or a newer setup replaced it.",
    action: "Do nothing after a newer setup. In the other case, start the setup again when you want a new proposal.",
  },
};
