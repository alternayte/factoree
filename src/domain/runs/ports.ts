export interface AgentSessionPort {
  acknowledge(sessionId: string, message: string): Promise<void>;
  progress(sessionId: string, message: string): Promise<void>;
  /**
   * A question to the human. docs/specs/draft-of-failed-run.md: options make Linear show each one
   * as a choice, and the chosen value comes back as a prompt.
   */
  elicit(sessionId: string, question: string, options?: ReadonlyArray<{ label: string; value: string }>): Promise<void>;
  respond(sessionId: string, body: string): Promise<void>;
  fail(sessionId: string, message: string): Promise<void>;
  /**
   * docs/specs/proof-pack-and-visual-evidence.md. Adds one link to the session, for example the
   * pull request or the pull request preview. Linear shows it as an Open button.
   */
  addLink(sessionId: string, label: string, url: string): Promise<void>;
  /**
   * docs/specs/pr-live-state.md, DI-21.405. The web URL of the session, which the state check of a
   * pull request links. Null when the tracker names none. Absent from an adapter that reads none.
   */
  url?(sessionId: string): Promise<string | null>;
}

/**
 * SDD section 28. The agent session webhook carries no label, so the cap needs a read against
 * the Linear API. The worker resolves the workspace client from the session identifier, in the
 * same way it already does for `AgentSessionPort`, and the issue identifier names the Work Item.
 */
export interface WorkItemPort {
  /**
   * The labels of the Work Item, and the name of its Linear project or null.
   * docs/specs/own-proposals-and-parallel-runs.md uses the project to choose the target.
   */
  facts(sessionId: string, issueId: string): Promise<WorkItemFacts>;
}

export interface WorkItemFacts {
  labels: string[];
  project: string | null;
  /**
   * docs/specs/pr-review-merge-and-deploy.md. The text of the issue now, which a PR follow-up run
   * refines again. Absent from an adapter that does not read it.
   */
  title?: string;
  description?: string;
  url?: string | null;
}
