import { describe, expect, it } from "vitest";
import { PROFILE_BANNER, credentialsFor, resolveProfile } from "../live/profile.js";

/**
 * This anti-weakening guard changed deliberately twice. The env cleanup cut fourteen `LIVE_*` names
 * that nothing read. docs/specs/live-matrix.md (DI-21.397) drives the install through its
 * administration API, so the database and Temporal values left the check and the install URL and
 * its API key joined it. Every name on the list is load-bearing. A future edit must not shrink
 * what `full` demands below this list.
 */
describe("the live acceptance profile split", () => {
  it("keeps the full profile at exactly the current 7 requirements", () => {
    const names = credentialsFor("full")
      .map((entry) => entry.name)
      .sort();
    expect(names).toEqual(
      [
        "LIVE_FACTOREE_URL",
        "LIVE_FACTOREE_API_KEY",
        "LIVE_LINEAR_API_KEY",
        "LIVE_LINEAR_TEAM_ID",
        "LIVE_GITHUB_TOKEN",
        "install.sandbox.provider",
        "install.sandbox.apiKey",
      ].sort(),
    );
    expect(credentialsFor("full")).toHaveLength(7);
  });

  it("swaps only the Sprite requirements for the Kiln ones when the full profile runs on Kiln", () => {
    const names = credentialsFor("full", { "install.sandbox.provider": "kiln" })
      .map((entry) => entry.name)
      .sort();
    expect(names).toEqual(
      [
        "LIVE_FACTOREE_URL",
        "LIVE_FACTOREE_API_KEY",
        "LIVE_LINEAR_API_KEY",
        "LIVE_LINEAR_TEAM_ID",
        "LIVE_GITHUB_TOKEN",
        "install.sandbox.provider",
        "install.sandbox.url",
        "install.sandbox.apiKey",
        "install.sandbox.image",
      ].sort(),
    );
    const requirement = credentialsFor("full", { "install.sandbox.provider": "kiln" }).find((entry) => entry.name === "install.sandbox.provider");
    expect(requirement?.value).toBe("kiln");
  });

  it("swaps the Sprite requirements for the E2B ones in the full profile on E2B", () => {
    const names = credentialsFor("full", { "install.sandbox.provider": "e2b" })
      .filter((entry) => entry.dependency === "sandbox")
      .map((entry) => entry.name);
    expect(names.sort()).toEqual(["install.sandbox.apiKey", "install.sandbox.image", "install.sandbox.provider"].sort());
    const requirement = credentialsFor("full", { "install.sandbox.provider": "e2b" }).find((entry) => entry.name === "install.sandbox.provider");
    expect(requirement?.value).toBe("e2b");
  });

  it("requires the install settings to name fly-sprites in the full profile", () => {
    const requirement = credentialsFor("full").find((entry) => entry.name === "install.sandbox.provider");
    expect(requirement?.kind).toBe("equals");
    expect(requirement?.value).toBe("fly-sprites");
  });

  // docs/specs/live-matrix.md. The install accepts the local provider only with the worker's
  // FACTOREE_UNSAFE_LOCAL_SANDBOX, so the provider the API reports is the whole local requirement.
  it("keeps the local profile at exactly 6 requirements", () => {
    expect(credentialsFor("local")).toHaveLength(6);
  });

  it("requires the install settings to name local in the local profile", () => {
    const requirement = credentialsFor("local").find((entry) => entry.name === "install.sandbox.provider");
    expect(requirement?.kind).toBe("equals");
    expect(requirement?.value).toBe("local");
  });

  it("omits the sandbox key from the local profile", () => {
    const names = credentialsFor("local").map((entry) => entry.name);
    expect(names).not.toContain("install.sandbox.apiKey");
  });

  it("keeps the driver credentials in every profile", () => {
    for (const profile of ["local", "sprite", "full"] as const) {
      const names = credentialsFor(profile).map((entry) => entry.name);
      expect(names).toContain("LIVE_FACTOREE_URL");
      expect(names).toContain("LIVE_FACTOREE_API_KEY");
      expect(names).toContain("LIVE_LINEAR_API_KEY");
      expect(names).toContain("LIVE_LINEAR_TEAM_ID");
      expect(names).toContain("LIVE_GITHUB_TOKEN");
    }
  });

  it("keeps the sprite profile at exactly 7 requirements, the same shape as full", () => {
    expect(credentialsFor("sprite")).toHaveLength(7);
    const requirement = credentialsFor("sprite").find((entry) => entry.name === "install.sandbox.provider");
    expect(requirement?.kind).toBe("equals");
    expect(requirement?.value).toBe("fly-sprites");
  });

  it("resolves a missing profile variable to full, the strict profile", () => {
    expect(resolveProfile({})).toBe("full");
  });

  it("resolves the local profile when the variable states it", () => {
    expect(resolveProfile({ FACTOREE_LIVE_PROFILE: "local" })).toBe("local");
  });

  it("resolves the sprite profile when the variable states it", () => {
    expect(resolveProfile({ FACTOREE_LIVE_PROFILE: "sprite" })).toBe("sprite");
  });

  it("throws on an unknown profile value", () => {
    expect(() => resolveProfile({ FACTOREE_LIVE_PROFILE: "nonsense" })).toThrow();
  });

  it("marks the local banner as not SDD section 66 proof", () => {
    expect(PROFILE_BANNER.local).toContain("NOT SDD SECTION 66 PROOF");
  });

  it("marks the sprite banner as not SDD section 66 proof", () => {
    expect(PROFILE_BANNER.sprite).toContain("NOT SDD SECTION 66 PROOF");
  });

  it("keeps the full banner free of the local disclaimer", () => {
    expect(PROFILE_BANNER.full).not.toContain("NOT SDD SECTION 66 PROOF");
  });
});
