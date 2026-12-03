import { describe, expect, it } from "vitest";
import {
  DRIVER_CREDENTIALS,
  LOCAL_SANDBOX_REQUIREMENTS,
  PR_FOLLOW_UP_CREDENTIALS,
  SPRITE_SANDBOX_REQUIREMENTS,
  unmetRequirementsFor,
} from "../live/required-credentials.js";
import { credentialsFor } from "../live/profile.js";

const fillPresent = (env: NodeJS.ProcessEnv, requirements: { name: string; kind: string; value?: string }[]): void => {
  for (const entry of requirements) {
    env[entry.name] = entry.kind === "equals" ? (entry.value ?? "value") : "value";
  }
};

describe("the live scenario driver credentials", () => {
  // docs/specs/live-matrix.md. A scenario drives the install through its API, Linear and GitHub.
  it("names exactly the five values every scenario reads", () => {
    const names = DRIVER_CREDENTIALS.map((entry) => entry.name).sort();
    expect(names).toEqual(
      ["LIVE_FACTOREE_URL", "LIVE_FACTOREE_API_KEY", "LIVE_LINEAR_API_KEY", "LIVE_LINEAR_TEAM_ID", "LIVE_GITHUB_TOKEN"].sort(),
    );
  });

  it("documents every driver and pr-follow-up credential in .env.example", async () => {
    const { readFile } = await import("node:fs/promises");
    const example = await readFile(new URL("../../.env.example", import.meta.url), "utf8");
    for (const entry of [...DRIVER_CREDENTIALS, ...PR_FOLLOW_UP_CREDENTIALS]) {
      expect(example, `${entry.name} is absent from .env.example`).toContain(entry.name);
    }
  });
});

describe("unmetRequirementsFor", () => {
  it("reports every absent requirement", () => {
    expect(unmetRequirementsFor({}, DRIVER_CREDENTIALS)).toHaveLength(DRIVER_CREDENTIALS.length);
  });

  it("reports nothing when every present requirement is supplied", () => {
    const env: NodeJS.ProcessEnv = {};
    fillPresent(env, DRIVER_CREDENTIALS);
    expect(unmetRequirementsFor(env, DRIVER_CREDENTIALS)).toEqual([]);
  });

  it("treats an empty string as absent", () => {
    const env: NodeJS.ProcessEnv = {};
    fillPresent(env, DRIVER_CREDENTIALS);
    env[DRIVER_CREDENTIALS[0]!.name] = "";
    expect(unmetRequirementsFor(env, DRIVER_CREDENTIALS).map((entry) => entry.requirement.name)).toEqual([
      DRIVER_CREDENTIALS[0]!.name,
    ]);
  });

  const providerRequirement = LOCAL_SANDBOX_REQUIREMENTS[0]!;

  it("reports an equals requirement as unmet when the value is absent", () => {
    const unmet = unmetRequirementsFor({}, [providerRequirement]);
    expect(unmet).toHaveLength(1);
    expect(unmet[0]!.actual).toBeUndefined();
  });

  it("reports an equals requirement as unmet, with the actual value, when the value is wrong", () => {
    const unmet = unmetRequirementsFor({ "install.sandbox.provider": "fly-sprites" }, [providerRequirement]);
    expect(unmet).toHaveLength(1);
    expect(unmet[0]!.actual).toBe("fly-sprites");
  });

  it("reports an equals requirement as met when the value matches", () => {
    const unmet = unmetRequirementsFor({ "install.sandbox.provider": "local" }, [providerRequirement]);
    expect(unmet).toEqual([]);
  });

  it("keeps the sprite sandbox requirements at the install provider and its key", () => {
    const names = SPRITE_SANDBOX_REQUIREMENTS.map((entry) => entry.name).sort();
    expect(names).toEqual(["install.sandbox.apiKey", "install.sandbox.provider"]);
  });

  it("documents every driver and pr-follow-up credential in docs/live-acceptance.md", async () => {
    const { readFile } = await import("node:fs/promises");
    const document = await readFile(new URL("../../docs/live-acceptance.md", import.meta.url), "utf8");
    for (const entry of [...DRIVER_CREDENTIALS, ...PR_FOLLOW_UP_CREDENTIALS]) {
      expect(document, `${entry.name} is absent from docs/live-acceptance.md`).toContain(entry.name);
    }
  });
});

describe("no invented LIVE_ variable remains", () => {
  it("keeps credentialsFor(full) to exactly the driver credentials plus the sprite sandbox requirements", () => {
    expect(credentialsFor("full")).toHaveLength(DRIVER_CREDENTIALS.length + SPRITE_SANDBOX_REQUIREMENTS.length);
  });
});
