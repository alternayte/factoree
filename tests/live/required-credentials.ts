/**
 * SDD section 66, docs/specs/live-matrix.md (DI-21.397). Every entry below names one value a live
 * scenario reads.
 *
 * The driver credentials let a scenario act as the human: it writes in Linear and GitHub, and it
 * reads Factoree's records through the administration API of the install at LIVE_FACTOREE_URL.
 * The install keeps its own Linear and GitHub credentials. The scenario never opens the install
 * database or its Temporal service, so FACTOREE_DATABASE_URL and FACTOREE_TEMPORAL_* are not here.
 *
 * The sandbox requirements name `install.*` facts that `install-facts.ts` reads from the
 * administration API. A requirement can demand a value be present, or equal one exact value. The
 * sandbox provider is the second kind, because the wrong provider must be reported as wrong, not
 * as absent.
 */
export type RequirementKind = "present" | "equals";

export interface LiveRequirement {
  /** The environment variable name, or an `install.*` name of `install-facts.ts`. */
  name: string;
  /** The dependency this requirement reaches. */
  dependency: "factoree" | "linear" | "github" | "sandbox";
  /** "present" demands a non-empty value. "equals" demands the value named by `value`. */
  kind: RequirementKind;
  /** The exact value an "equals" requirement demands. Absent for a "present" requirement. */
  value?: string;
  /** What an operator must put in it. */
  description: string;
}

/** The values every scenario reads. */
export const DRIVER_CREDENTIALS: LiveRequirement[] = [
  {
    name: "LIVE_FACTOREE_URL",
    dependency: "factoree",
    kind: "present",
    description: "The public URL of the install the scenarios drive, such as https://factoree.example.com.",
  },
  {
    name: "LIVE_FACTOREE_API_KEY",
    dependency: "factoree",
    kind: "present",
    description: "A fct_ API key of a Linear admin of the live workspace, from the API keys page of that install.",
  },
  {
    name: "LIVE_LINEAR_API_KEY",
    dependency: "linear",
    kind: "present",
    description: "A personal API key of the Linear workspace of the live team.",
  },
  {
    name: "LIVE_LINEAR_TEAM_ID",
    dependency: "linear",
    kind: "present",
    description: "The id of the Linear team of the fixture product. It must not be the team of a real product.",
  },
  {
    name: "LIVE_GITHUB_TOKEN",
    dependency: "github",
    kind: "present",
    description: "The driver token: write access to the fixture repositories, and a bypass of their rulesets.",
  },
];

/** docs/specs/live-matrix.md. A human decision and its refusal need two more GitHub accounts. */
export const PR_FOLLOW_UP_CREDENTIALS: LiveRequirement[] = [
  {
    name: "LIVE_GITHUB_WRITE_TOKEN",
    dependency: "github",
    kind: "present",
    description: "A token of a second GitHub account with write access to alternayte/factoree-live-fixture.",
  },
  {
    name: "LIVE_GITHUB_READ_TOKEN",
    dependency: "github",
    kind: "present",
    description: "A token of a third GitHub account with read access only to alternayte/factoree-live-fixture.",
  },
];

/**
 * docs/specs/release-0-1-0.md. The sandbox provider is an install setting. `install-facts.ts`
 * reads the first provider of the list and the sandbox image from the administration API under
 * these names, so a requirement checks what the worker uses.
 */
export const INSTALL_SANDBOX_PROVIDER = "install.sandbox.provider";
export const INSTALL_SANDBOX_API_KEY = "install.sandbox.apiKey";
export const INSTALL_SANDBOX_URL = "install.sandbox.url";
export const INSTALL_SANDBOX_IMAGE = "install.sandbox.image";

/** The `local` profile proves the scenario code against an install on the local sandbox provider. */
export const LOCAL_SANDBOX_REQUIREMENTS: LiveRequirement[] = [
  {
    name: INSTALL_SANDBOX_PROVIDER,
    dependency: "sandbox",
    kind: "equals",
    value: "local",
    description: "The install settings must name the local sandbox provider for this profile.",
  },
];

/** The `sprite` profile, and the `full` profile on Fly, prove a real Fly Sprite. */
export const SPRITE_SANDBOX_REQUIREMENTS: LiveRequirement[] = [
  {
    name: INSTALL_SANDBOX_PROVIDER,
    dependency: "sandbox",
    kind: "equals",
    value: "fly-sprites",
    description: "The install settings must name the Fly Sprites sandbox provider for this profile.",
  },
  {
    name: INSTALL_SANDBOX_API_KEY,
    dependency: "sandbox",
    kind: "present",
    description: "The Fly.io token, stored in Settings > Install.",
  },
];

/** docs/specs/kiln-sandbox-provider.md. The `full` profile on Kiln proves a real Kiln sandbox. */
export const KILN_SANDBOX_REQUIREMENTS: LiveRequirement[] = [
  {
    name: INSTALL_SANDBOX_PROVIDER,
    dependency: "sandbox",
    kind: "equals",
    value: "kiln",
    description: "The install settings must name the Kiln sandbox provider for this profile.",
  },
  {
    name: INSTALL_SANDBOX_URL,
    dependency: "sandbox",
    kind: "present",
    description: "The Kiln host, stored in Settings > Install.",
  },
  {
    name: INSTALL_SANDBOX_API_KEY,
    dependency: "sandbox",
    kind: "present",
    description: "A key of the Factoree tenant on the Kiln host, stored in Settings > Install.",
  },
  {
    name: INSTALL_SANDBOX_IMAGE,
    dependency: "sandbox",
    kind: "present",
    description: "The Factoree sandbox image by digest: the image override, or the image the release pins.",
  },
];

/** docs/specs/e2b-sandbox-provider.md. The `full` profile on E2B proves a real E2B sandbox. */
export const E2B_SANDBOX_REQUIREMENTS: LiveRequirement[] = [
  {
    name: INSTALL_SANDBOX_PROVIDER,
    dependency: "sandbox",
    kind: "equals",
    value: "e2b",
    description: "The install settings must name the E2B sandbox provider for this profile.",
  },
  {
    name: INSTALL_SANDBOX_API_KEY,
    dependency: "sandbox",
    kind: "present",
    description: "The E2B API key, stored in Settings > Install.",
  },
  {
    name: INSTALL_SANDBOX_IMAGE,
    dependency: "sandbox",
    kind: "present",
    description: "The Factoree sandbox image by digest: the image override, or the image the release pins.",
  },
];

/** One requirement the environment does not meet, with the actual value it found, if any. */
export interface UnmetRequirement {
  requirement: LiveRequirement;
  /** The trimmed environment value, or undefined when the variable is absent or empty. */
  actual: string | undefined;
}

/** Every requirement of the given list the environment does not meet. An empty value counts as
 * absent. A wrong value on an "equals" requirement counts as unmet too, and carries its actual
 * value, so the report can tell an operator the value is wrong rather than absent. */
export const unmetRequirementsFor = (
  env: NodeJS.ProcessEnv,
  requirements: LiveRequirement[],
): UnmetRequirement[] => {
  const unmet: UnmetRequirement[] = [];
  for (const requirement of requirements) {
    const raw = env[requirement.name];
    const value = raw === undefined || raw.trim() === "" ? undefined : raw;
    if (value === undefined) {
      unmet.push({ requirement, actual: undefined });
      continue;
    }
    if (requirement.kind === "equals" && value !== requirement.value) {
      unmet.push({ requirement, actual: value });
    }
  }
  return unmet;
};

/** One line of the BLOCKED_EXTERNAL report for an unmet requirement. */
export const describeUnmet = ({ requirement, actual }: UnmetRequirement): string => {
  const state = actual === undefined ? "is absent" : `is "${actual}", but it must equal "${requirement.value}"`;
  return `${requirement.name} (${requirement.dependency}) ${state}: ${requirement.description}`;
};
