import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { constructed } = vi.hoisted(() => ({
  constructed: [] as Array<Record<string, unknown>>,
}));

vi.mock("@linear/sdk", () => ({
  AgentActivitySignal: { Select: "select" },
  LinearClient: class {
    constructor(options: Record<string, unknown>) {
      constructed.push(options);
    }
  },
}));

import { createLinearAgentClient } from "~/adapters/linear/linear-agent-client.js";
import { createLinearFileUploadApi } from "~/adapters/linear/linear-evidence-storage.js";
import { createLinearTeamLookup } from "~/adapters/linear/team-lookup.js";

const GRAPHQL_URL = "https://linear.fake.test/graphql";
const PRODUCTION_GRAPHQL_URL = "https://api.linear.app/graphql";

describe("Linear SDK clients", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("with FACTOREE_LINEAR_GRAPHQL_URL set", () => {
    beforeEach(() => {
      constructed.length = 0;
      vi.stubEnv("FACTOREE_LINEAR_GRAPHQL_URL", GRAPHQL_URL);
    });

    it("points the agent client at FACTOREE_LINEAR_GRAPHQL_URL", () => {
      createLinearAgentClient("access-1");
      expect(constructed[0]).toEqual({ accessToken: "access-1", apiUrl: GRAPHQL_URL });
    });

    it("points the team lookup at FACTOREE_LINEAR_GRAPHQL_URL", () => {
      createLinearTeamLookup("access-1");
      expect(constructed[0]).toEqual({ accessToken: "access-1", apiUrl: GRAPHQL_URL });
    });

    it("points the file upload client at FACTOREE_LINEAR_GRAPHQL_URL", () => {
      createLinearFileUploadApi("access-1");
      expect(constructed[0]).toEqual({ accessToken: "access-1", apiUrl: GRAPHQL_URL });
    });
  });

  const defaultCases: Array<[string, string | undefined]> = [
    ["unset", undefined],
    ["empty", ""],
  ];

  describe.each(defaultCases)("when FACTOREE_LINEAR_GRAPHQL_URL is %s", (_label, value) => {
    beforeEach(() => {
      constructed.length = 0;
      vi.stubEnv("FACTOREE_LINEAR_GRAPHQL_URL", value);
    });

    it("points the agent client at the production Linear GraphQL URL", () => {
      createLinearAgentClient("access-1");
      expect(constructed[0]).toEqual({ accessToken: "access-1", apiUrl: PRODUCTION_GRAPHQL_URL });
    });

    it("points the team lookup at the production Linear GraphQL URL", () => {
      createLinearTeamLookup("access-1");
      expect(constructed[0]).toEqual({ accessToken: "access-1", apiUrl: PRODUCTION_GRAPHQL_URL });
    });

    it("points the file upload client at the production Linear GraphQL URL", () => {
      createLinearFileUploadApi("access-1");
      expect(constructed[0]).toEqual({ accessToken: "access-1", apiUrl: PRODUCTION_GRAPHQL_URL });
    });
  });
});
