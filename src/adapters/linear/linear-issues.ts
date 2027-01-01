import { linearGraphqlUrl } from "~/config/env.js";
import type { AppChangeIssuePort } from "~/domain/setup/app-change-issues.js";

/** docs/specs/retro-agent.md. An issue Factoree creates from a retro finding, delegated to Factoree or not. */
export interface LinearIssueCreator extends AppChangeIssuePort {
  createIssue(input: {
    teamId: string;
    title: string;
    description: string;
    delegate: boolean;
    /** docs/specs/self-retro.md. Label names. A name the team does not hold yet is created in the team. */
    labels?: readonly string[];
    /** docs/specs/error-watch.md. A UUID that names the issue, so a second call finds the first issue. */
    id?: string;
  }): Promise<{ id: string; identifier: string; url: string }>;
  /** docs/specs/error-watch.md. A comment with an own UUID, so a second call writes no second comment. */
  comment(input: { id: string; issueId: string; body: string }): Promise<void>;
}

const TIMEOUT_MS = 15_000;

const graphql = async <T>(accessToken: string, query: string, variables: Record<string, unknown>, call: typeof fetch): Promise<T> => {
  const response = await call(linearGraphqlUrl(), {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = (await response.json()) as { data?: T; errors?: Array<{ message?: unknown }> };
  if (!response.ok || body.errors !== undefined || body.data === undefined) {
    const said = body.errors?.map((error) => (typeof error.message === "string" ? error.message : "")).filter(Boolean).join("; ") ?? "";
    throw new Error(`the Linear API answered ${response.status}${said === "" ? "" : `: ${said}`}`);
  }
  return body.data;
};

/**
 * docs/specs/setup-app-change-issues.md. The token acts as the Factoree app (`actor=app`), so the
 * viewer is the app user, and an issue delegated to it starts a run like a human delegation.
 */
export const createLinearIssues = (accessToken: string, call: typeof fetch = fetch): LinearIssueCreator => {
  /** The id of a label by name: a workspace label, or one of the team, else a new label of the team. */
  const labelId = async (teamId: string, name: string): Promise<string> => {
    const found = await graphql<{ issueLabels: { nodes: Array<{ id: string; team: { id: string } | null }> } }>(
      accessToken,
      "query($name: String!) { issueLabels(filter: { name: { eqIgnoreCase: $name } }) { nodes { id team { id } } } }",
      { name },
      call,
    );
    const usable = found.issueLabels.nodes.find((label) => label.team === null || label.team.id === teamId);
    if (usable !== undefined) return usable.id;
    const created = await graphql<{ issueLabelCreate: { success: boolean; issueLabel: { id: string } | null } }>(
      accessToken,
      "mutation($input: IssueLabelCreateInput!) { issueLabelCreate(input: $input) { success issueLabel { id } } }",
      { input: { name, teamId } },
      call,
    ).catch((failure: unknown) => {
      // DI-21.709. The risk cap reads the label, so no issue goes out without it.
      if (!/not allowed/i.test(String(failure))) throw failure;
      throw new Error(`Linear does not let the Factoree app create the label "${name}". Create a label with this name in the Linear team, and Factoree uses it.`, { cause: failure });
    });
    if (!created.issueLabelCreate.success || created.issueLabelCreate.issueLabel === null) throw new Error(`Linear did not create the label ${name}`);
    return created.issueLabelCreate.issueLabel.id;
  };

  /** Linear answers an unknown id with an error, not with null. */
  const find = async <T>(query: string, id: string): Promise<T | null> => {
    try {
      return await graphql<T>(accessToken, query, { id }, call);
    } catch (error) {
      if (/entity not found|could not find/i.test(String(error))) return null;
      throw error;
    }
  };

  const comment = async (input: { id: string; issueId: string; body: string }): Promise<void> => {
    if ((await find<{ comment: { id: string } | null }>("query($id: String!) { comment(id: $id) { id } }", input.id))?.comment != null) return;
    const created = await graphql<{ commentCreate: { success: boolean } }>(accessToken, "mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }", { input }, call);
    if (!created.commentCreate.success) throw new Error("Linear did not create the comment");
  };

  const createIssue = async (input: { teamId: string; title: string; description: string; delegate: boolean; labels?: readonly string[]; id?: string }) => {
    if (input.id !== undefined) {
      const known = await find<{ issue: { id: string; identifier: string; url: string } | null }>("query($id: String!) { issue(id: $id) { id identifier url } }", input.id);
      if (known?.issue != null) return known.issue;
    }
    const labelIds = [];
    for (const name of input.labels ?? []) labelIds.push(await labelId(input.teamId, name));
    const delegateId = input.delegate ? (await graphql<{ viewer: { id: string } }>(accessToken, "{ viewer { id } }", {}, call)).viewer.id : undefined;
    const created = await graphql<{ issueCreate: { success: boolean; issue: { id: string; identifier: string; url: string } | null } }>(
      accessToken,
      "mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier url } } }",
      {
        input: {
          ...(input.id === undefined ? {} : { id: input.id }),
          teamId: input.teamId,
          title: input.title,
          description: input.description,
          ...(labelIds.length === 0 ? {} : { labelIds }),
          ...(delegateId === undefined ? {} : { delegateId }),
        },
      },
      call,
    );
    if (!created.issueCreate.success || created.issueCreate.issue === null) throw new Error("Linear did not create the issue");
    return created.issueCreate.issue;
  };
  return {
    createIssue,
    comment,
    createDelegatedIssue: (input) => createIssue({ ...input, delegate: true }),
  };
};
