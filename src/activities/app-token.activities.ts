import type { LinearTokenProvider } from "~/domain/products/linear-token-provider.js";
import type { AppTokenStates } from "~/domain/products/tenant-registry.js";
import type { Logger } from "~/telemetry/logger.js";

export interface AppTokenActivityDependencies {
  states: AppTokenStates;
  tokens: Pick<LinearTokenProvider, "check" | "tokenFor">;
  /** Asks Linear whether it accepts a token. */
  accepts: (token: string) => Promise<boolean>;
  /** Every active person of the workspace of a token. */
  people: (token: string) => Promise<Array<{ id: string; admin: boolean }>>;
  logger: Logger;
}

/** Issue #273 and DI-21.658. The activity of the `app-token-check` schedule. One workspace never stops the next. */
export const createAppTokenActivities = (dependencies: AppTokenActivityDependencies) => ({
  async checkAppTokens(): Promise<void> {
    for (const workspace of await dependencies.states.installedWorkspaces()) {
      try {
        const state = await dependencies.tokens.check(workspace, dependencies.accepts);
        await dependencies.states.markAppToken(workspace, state);
        if (state === "refused") {
          dependencies.logger.warn("Linear refuses the token of a workspace; an admin must reconnect it", { step: "linear_token", linear_workspace_id: workspace });
          continue;
        }
        const readAt = new Date();
        const { removed } = await dependencies.states.syncMembers(workspace, await dependencies.people(await dependencies.tokens.tokenFor(workspace)), readAt);
        if (removed > 0) dependencies.logger.info("people who left the workspace lost their access", { step: "members", linear_workspace_id: workspace, removed });
      } catch (error) {
        dependencies.logger.warn("the Linear token or the members of a workspace were not checked", { step: "linear_token", linear_workspace_id: workspace, error: String(error) });
      }
    }
  },
});
