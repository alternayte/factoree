import type { LinearTokenProvider } from "~/domain/products/linear-token-provider.js";
import type { AppTokenStates } from "~/domain/products/tenant-registry.js";
import type { Logger } from "~/telemetry/logger.js";

export interface AppTokenActivityDependencies {
  states: AppTokenStates;
  tokens: Pick<LinearTokenProvider, "check">;
  /** Asks Linear whether it accepts a token. */
  accepts: (token: string) => Promise<boolean>;
  logger: Logger;
}

/** Issue #273. The activity of the `app-token-check` schedule. One workspace never stops the next. */
export const createAppTokenActivities = (dependencies: AppTokenActivityDependencies) => ({
  async checkAppTokens(): Promise<void> {
    for (const workspace of await dependencies.states.installedWorkspaces()) {
      try {
        const state = await dependencies.tokens.check(workspace, dependencies.accepts);
        await dependencies.states.markAppToken(workspace, state);
        if (state === "refused") {
          dependencies.logger.warn("Linear refuses the token of a workspace; an admin must reconnect it", { step: "linear_token", linear_workspace_id: workspace });
        }
      } catch (error) {
        dependencies.logger.warn("the Linear token of a workspace was not checked", { step: "linear_token", linear_workspace_id: workspace, error: String(error) });
      }
    }
  },
});
