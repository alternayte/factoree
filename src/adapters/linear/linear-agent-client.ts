import { AgentActivitySignal, LinearClient } from "@linear/sdk";
import { linearGraphqlUrl } from "~/config/env.js";
import type { AgentSessionPort, WorkItemFacts } from "~/domain/runs/ports.js";

export type AgentActivityContent =
  | { type: "thought"; body: string }
  | { type: "elicitation"; body: string }
  | { type: "response"; body: string }
  | { type: "error"; body: string };

/** One label the Linear SDK reports on an issue. */
interface LinearIssueLabel {
  name: string;
}

/** The Linear SDK issue shape this adapter reads, narrowed to the fields it uses. */
interface LinearIssueWithLabels {
  labels(): Promise<{ nodes: LinearIssueLabel[] } | null>;
  /** The SDK resolves the project lazily. An issue in no project has none. */
  project?: PromiseLike<{ name: string } | undefined> | undefined;
  /** docs/specs/pr-review-merge-and-deploy.md. A PR follow-up run refines the issue text again. */
  title?: string;
  description?: string | null;
  url?: string;
}

export interface LinearApi {
  createAgentActivity(input: {
    agentSessionId: string;
    content: AgentActivityContent;
    signal?: AgentActivitySignal;
    signalMetadata?: Record<string, unknown>;
  }): Promise<unknown>;
  issue(issueId: string): Promise<LinearIssueWithLabels | null>;
  updateAgentSession(
    id: string,
    input: { addedExternalUrls: Array<{ label: string; url: string }> },
  ): Promise<unknown>;
  /** docs/specs/pr-live-state.md. The session, for its web URL. */
  agentSession(id: string): Promise<{ url?: string | null }>;
}

export class LinearAgentClient implements AgentSessionPort {
  constructor(private readonly client: LinearApi) {}

  private async emit(sessionId: string, content: AgentActivityContent): Promise<void> {
    await this.client.createAgentActivity({ agentSessionId: sessionId, content });
  }

  acknowledge(sessionId: string, message: string): Promise<void> {
    return this.emit(sessionId, { type: "thought", body: message });
  }

  progress(sessionId: string, message: string): Promise<void> {
    return this.emit(sessionId, { type: "thought", body: message });
  }

  /**
   * docs/specs/draft-of-failed-run.md. With options, the elicitation carries Linear's `select`
   * signal, so Linear shows each option as a choice and sends the chosen value back as a prompt.
   */
  async elicit(sessionId: string, question: string, options?: ReadonlyArray<{ label: string; value: string }>): Promise<void> {
    if (options === undefined || options.length === 0) return this.emit(sessionId, { type: "elicitation", body: question });
    await this.client.createAgentActivity({
      agentSessionId: sessionId,
      content: { type: "elicitation", body: question },
      signal: AgentActivitySignal.Select,
      signalMetadata: { options: options.map((option) => ({ label: option.label, value: option.value })) },
    });
  }

  respond(sessionId: string, body: string): Promise<void> {
    return this.emit(sessionId, { type: "response", body });
  }

  fail(sessionId: string, message: string): Promise<void> {
    return this.emit(sessionId, { type: "error", body: message });
  }

  async addLink(sessionId: string, label: string, url: string): Promise<void> {
    await this.client.updateAgentSession(sessionId, { addedExternalUrls: [{ label, url }] });
  }

  /** docs/specs/pr-live-state.md, DI-21.405. The web URL Linear gives the session, or null. */
  async url(sessionId: string): Promise<string | null> {
    const session = await this.client.agentSession(sessionId);
    return typeof session.url === "string" && session.url !== "" ? session.url : null;
  }

  /**
   * SDD section 28. A null issue and a null label list both yield an empty list, so the cap
   * never invents a label it did not see. The project name chooses the target
   * (docs/specs/own-proposals-and-parallel-runs.md).
   */
  async facts(issueId: string): Promise<WorkItemFacts> {
    const issue = await this.client.issue(issueId);
    if (issue === null) return { labels: [], project: null };
    const labels = await issue.labels();
    const project = issue.project === undefined ? undefined : await issue.project;
    return {
      labels: labels === null ? [] : labels.nodes.map((label) => label.name),
      project: project?.name ?? null,
      ...(issue.title === undefined ? {} : { title: issue.title }),
      ...(issue.description === undefined ? {} : { description: issue.description ?? "" }),
      ...(issue.url === undefined ? {} : { url: issue.url }),
    };
  }
}

export const createLinearAgentClient = (accessToken: string): LinearAgentClient =>
  new LinearAgentClient(new LinearClient({ accessToken, apiUrl: linearGraphqlUrl() }));
