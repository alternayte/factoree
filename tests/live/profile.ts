/**
 * SDD section 66, docs/specs/live-matrix.md. A live scenario runs under one of three profiles.
 *
 * The `full` profile is the default, and the only one whose pass fills a row of
 * docs/build/live-matrix.md. It runs on a real sandbox provider: Fly Sprites, Kiln or E2B. The
 * `local` profile drives an install on the local sandbox provider. The `sprite` profile drives an
 * install on Fly Sprites, for an operator who debugs the Sprite integration. A `local` or `sprite`
 * pass proves the scenario code, not SDD section 66, and fills no row.
 *
 * Every profile requires the driver credentials of `required-credentials.ts`. Only the sandbox
 * provider requirement differs between the profiles. `install-facts.ts` reads the provider from
 * the administration API before the check.
 */
import {
  DRIVER_CREDENTIALS,
  E2B_SANDBOX_REQUIREMENTS,
  KILN_SANDBOX_REQUIREMENTS,
  INSTALL_SANDBOX_PROVIDER,
  LOCAL_SANDBOX_REQUIREMENTS,
  SPRITE_SANDBOX_REQUIREMENTS,
  type LiveRequirement,
} from "./required-credentials.js";

export type LiveProfile = "local" | "sprite" | "full";

/** The sandbox requirements of one profile, for the provider the install reports. */
export const sandboxRequirementsFor = (profile: LiveProfile, facts: NodeJS.ProcessEnv = {}): LiveRequirement[] => {
  if (profile === "local") return LOCAL_SANDBOX_REQUIREMENTS;
  if (profile === "sprite") return SPRITE_SANDBOX_REQUIREMENTS;
  switch (facts[INSTALL_SANDBOX_PROVIDER]) {
    case "kiln":
      return KILN_SANDBOX_REQUIREMENTS;
    case "e2b":
      return E2B_SANDBOX_REQUIREMENTS;
    default:
      return SPRITE_SANDBOX_REQUIREMENTS;
  }
};

/**
 * The requirement list of one profile. The full list is the anti-weakening guard. A `full` run
 * on Kiln or on E2B swaps the Sprite requirements for the ones of that provider, and keeps every
 * other requirement.
 */
export const credentialsFor = (profile: LiveProfile, facts: NodeJS.ProcessEnv = {}): LiveRequirement[] => [
  ...DRIVER_CREDENTIALS,
  ...sandboxRequirementsFor(profile, facts),
];

/**
 * Resolve the profile from the environment. A missing or empty variable resolves to `full`,
 * the strict profile. An unknown value throws, so a typo never downgrades the proof.
 */
export const resolveProfile = (env: NodeJS.ProcessEnv): LiveProfile => {
  const value = env.FACTOREE_LIVE_PROFILE;
  if (value === undefined || value.trim() === "") return "full";
  if (value === "local" || value === "sprite" || value === "full") return value;
  throw new Error(
    `FACTOREE_LIVE_PROFILE has the unknown value "${value}". Use "local", "sprite", or "full".`,
  );
};

export const PROFILE_BANNER: Record<LiveProfile, string> = {
  full: [
    "SDD SECTION 66 LIVE SCENARIOS",
    "",
    "This run drives the install at LIVE_FACTOREE_URL on a real sandbox provider.",
    "A pass on a tagged release or release candidate fills rows of docs/build/live-matrix.md.",
  ].join("\n"),
  local: [
    "LOCAL LIVE SCENARIO",
    "",
    "This run drives an install on the local sandbox provider.",
    "It proves the scenario code. It fills no row of docs/build/live-matrix.md.",
    "It is NOT SDD SECTION 66 PROOF.",
  ].join("\n"),
  sprite: [
    "SPRITE LIVE SCENARIO",
    "",
    "This run drives an install on Fly Sprites.",
    "It proves the Sprite integration and the scenario code. It fills no row of docs/build/live-matrix.md.",
    "It is NOT SDD SECTION 66 PROOF.",
  ].join("\n"),
};
