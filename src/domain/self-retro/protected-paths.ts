/**
 * docs/specs/self-retro.md. The protected core: the verifier and its permissions sit outside the
 * loop. Factoree refuses a self pull request that changes one of these paths (DI-21.437), and a
 * self finding that cites one becomes an issue that is not delegated (DI-21.436). This file is
 * protected too. An entry that ends in `/` covers its directory. Any other entry is one file.
 *
 * Workflow code imports this module, so it stays pure.
 */
export const PROTECTED_PATHS: readonly string[] = [
  // The validation contract, its freeze and hash, the plan rules and the gate.
  "src/domain/validation/",
  "src/domain/runs/completion-invariant.ts",
  "src/domain/runs/check-defining-files.ts",
  // Check isolation.
  "src/workflows/agent-run/stages/checks.ts",
  // docs/specs/check-file-policy.md. The original tests run and the policy that reads its result.
  "src/activities/original-tests.activities.ts",
  "src/workflows/agent-run/stages/original-tests.ts",
  "src/domain/products/check-file-policy.ts",
  // The action policy.
  "src/domain/policy/",
  // Egress.
  "src/domain/runs/egress.ts",
  "src/domain/runs/credential-egress.ts",
  // The redactor and the secret scan.
  "src/telemetry/redaction.ts",
  "src/domain/security/",
  // Autonomy and risk caps.
  "src/domain/refinement/risk.ts",
  // Evidence capture.
  "src/domain/evidence/",
  // The outward scrub, the self retro's own finding check and metrics, and this list.
  "src/domain/self-retro/",
  // DI-21.444. The code that enforces the veto, the cap, the refusal and the scrub: the refusal at
  // publication and its patch gate, the flag the refiner sets and the reviewer and publication
  // read, the reviewer veto prompt, the locked cap of the products route, and the self retro
  // activities, store and routes that apply the finding check and the scrub.
  "src/workflows/agent-run/stages/publication.ts",
  "src/workflows/agent-run/stages/refinement.ts",
  "src/workflows/agent-run/patches.ts",
  "src/workflows/agent-run/sessions.ts",
  "src/domain/refinement/refinement-engine.ts",
  "src/domain/review/reviewer-input.ts",
  "src/prompts/reviewer.ts",
  "src/activities/review.activities.ts",
  "src/activities/publishing.activities.ts",
  "src/activities/self-retro.activities.ts",
  "src/http/admin/products.routes.ts",
  "src/http/admin/self-retro.routes.ts",
  "src/persistence/prisma/self-retro.prisma.ts",
  // The checks of the repository and CI.
  "checks/",
  "justfile",
  ".github/workflows/",
];

const normalise = (path: string): string => path.trim().replace(/^\.\/+/, "").replace(/^\/+/, "");

/** True when the path is in the protected core. */
export const isProtectedPath = (path: string): boolean => {
  const file = normalise(path);
  return PROTECTED_PATHS.some((entry) => (entry.endsWith("/") ? file.startsWith(entry) : file === entry));
};

/** The protected paths among some changed files, in their order. */
export const protectedPathsOf = (paths: readonly string[]): string[] => paths.filter(isProtectedPath);
