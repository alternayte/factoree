/**
 * docs/specs/live-matrix.md. The Linear calls a live scenario makes as a human: it creates and
 * delegates an issue, replies in the agent session, reads the posts and the issue state, and
 * cancels its issues at the end.
 */
import { LinearClient } from "@linear/sdk";

/**
 * A personal API key goes in `apiKey`. The SDK sends an `accessToken` with a `Bearer` prefix, and
 * Linear rejects a personal API key that carries that prefix. An OAuth token still works through
 * `accessToken`, so the client selects the field by the key shape.
 */
export const linearClient = (credential: string): LinearClient =>
  new LinearClient(credential.startsWith("lin_api_") ? { apiKey: credential } : { accessToken: credential });

export interface LiveIssue {
  id: string;
  identifier: string;
  url: string;
}

export interface LiveComment {
  id: string;
  body: string;
  createdAt: Date;
  /** Set for a post of an agent session: Factoree posts through `createAgentActivity`. */
  agentSessionId: string | undefined;
}

/** The Linear app user of Factoree, which a delegation assigns. */
export const factoreeUserId = async (linear: LinearClient): Promise<string | null> => {
  const users = await linear.users({ filter: { name: { containsIgnoreCase: "Factoree" } } });
  return users.nodes.find((user) => user.app)?.id ?? users.nodes[0]?.id ?? null;
};

export const teamLabelId = async (linear: LinearClient, teamId: string, name: string): Promise<string | null> => {
  const labels = await linear.issueLabels({ filter: { name: { eqIgnoreCase: name } } });
  for (const label of labels.nodes) {
    const team = await label.team;
    // A workspace label has no team and applies to every team.
    if (team === undefined || team.id === teamId) return label.id;
  }
  return null;
};

/** Creates an issue in the live team and delegates it to Factoree by assigning its app user. */
export const delegateIssue = async (
  linear: LinearClient,
  input: { teamId: string; factoreeUserId: string; title: string; description: string; labelIds: string[] },
): Promise<LiveIssue> => {
  const created = await linear.createIssue({
    teamId: input.teamId,
    title: input.title,
    description: input.description,
    assigneeId: input.factoreeUserId,
    labelIds: input.labelIds,
  });
  const issue = await created.issue;
  if (issue === undefined) throw new Error("Linear accepted the issue create call but returned no issue");
  return { id: issue.id, identifier: issue.identifier, url: issue.url };
};

export const issueComments = async (linear: LinearClient, issueId: string): Promise<LiveComment[]> => {
  const issue = await linear.issue(issueId);
  const comments = await issue.comments({ first: 100 });
  return comments.nodes.map((comment) => ({
    id: comment.id,
    body: comment.body,
    createdAt: comment.createdAt,
    agentSessionId: comment.agentSessionId,
  }));
};

/** The posts of Factoree's agent session on the issue. A human comment has no session id. */
export const agentPosts = async (linear: LinearClient, issueId: string): Promise<LiveComment[]> =>
  (await issueComments(linear, issueId)).filter((comment) => comment.agentSessionId !== undefined);

/**
 * Replies in the agent session of the issue, as a human. Linear sends Factoree the reply as a
 * `prompted` agent session event when the comment answers the thread of the session.
 */
export const replyInSession = async (linear: LinearClient, issueId: string, body: string): Promise<void> => {
  const issue = await linear.issue(issueId);
  const comments = await issue.comments({ first: 100 });
  const post = comments.nodes.find((comment) => comment.agentSessionId !== undefined);
  if (post === undefined) throw new Error(`the issue ${issue.identifier} has no agent session post to reply to`);
  const session = await post.agentSession;
  const parentId = session?.commentId ?? post.parentId ?? post.id;
  await linear.createComment({ issueId, parentId, body });
};

/** The type of the issue's workflow state: backlog, unstarted, started, completed or canceled. */
export const issueStateType = async (linear: LinearClient, issueId: string): Promise<string | null> => {
  const issue = await linear.issue(issueId);
  return (await issue.state)?.type ?? null;
};

export const issueAttachmentUrls = async (linear: LinearClient, issueId: string): Promise<string[]> => {
  const issue = await linear.issue(issueId);
  return (await issue.attachments()).nodes.map((attachment) => attachment.url);
};

/** Moves the issue to the team's canceled state, so a later pass starts from no open issue. */
export const cancelIssue = async (linear: LinearClient, teamId: string, issueId: string): Promise<void> => {
  const team = await linear.team(teamId);
  const states = await team.states({ filter: { type: { eq: "canceled" } } });
  const canceled = states.nodes[0];
  if (canceled === undefined) return;
  await linear.updateIssue(issueId, { stateId: canceled.id });
};
