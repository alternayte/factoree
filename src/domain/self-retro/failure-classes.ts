/**
 * docs/specs/self-retro.md, DI-21.435. The fixed list of failure classes, per role and stage. Each
 * slug is `<role>.<cause>`. The list derives from what Factoree records: the run event kinds of
 * src/domain/diagnostics/run-event.ts, the failure reasons of src/domain/runs/run-status.ts, and the
 * repair causes of `repair_started` (VERIFICATION, VALIDATION, REVIEW, AGENT_HUNG, SECRET).
 *
 * A self finding names one slug. The slug is a typed field: it leaves the install as it is, so it
 * holds no install data. `match` says which runs show the class, so the prediction check counts it.
 */

export const SELF_FINDING_KINDS = ["defect", "behaviour", "diet"] as const;
export type SelfFindingKind = (typeof SELF_FINDING_KINDS)[number];

export const FAILURE_CLASS_ROLES = ["refiner", "implementer", "validator", "reviewer", "triage", "factoree"] as const;
export type FailureClassRole = (typeof FAILURE_CLASS_ROLES)[number];

export const FAILURE_CLASS_STAGES = [
  "refinement",
  "context",
  "implementation",
  "verification",
  "validation",
  "review",
  "triage",
  "publication",
  "sandbox",
  "run",
] as const;
export type FailureClassStage = (typeof FAILURE_CLASS_STAGES)[number];

/** What one run of the export shows, as the matchers read it. */
export interface FailureClassEvidence {
  failureReason: string | null;
  events: ReadonlyArray<{ stage: string; role: string | null; kind: string; detail: unknown }>;
  /** The `repair_started` causes of the run, in order. */
  repairCauses: readonly string[];
  /** The roles of the sessions that hung. */
  hungRoles: readonly string[];
}

export interface FailureClass {
  slug: string;
  role: FailureClassRole;
  stage: FailureClassStage;
  /** The finding kinds that may name this class. */
  kinds: readonly SelfFindingKind[];
  /** What the class means, for the prompt and the report. */
  description: string;
  /** True when the run shows the class. A diet class matches no run: it names a cost, not a fault. */
  match: (run: FailureClassEvidence) => boolean;
}

const deniedHostsOf = (detail: unknown): string[] => {
  if (detail === null || typeof detail !== "object") return [];
  const hosts = (detail as { deniedHosts?: unknown }).deniedHosts;
  return Array.isArray(hosts) ? hosts.filter((host): host is string => typeof host === "string") : [];
};

const hasEvent = (run: FailureClassEvidence, kind: string, role?: string): boolean =>
  run.events.some((event) => event.kind === kind && (role === undefined || event.role === role));

const reason = (...reasons: string[]) => (run: FailureClassEvidence): boolean => run.failureReason !== null && reasons.includes(run.failureReason);

const repair = (cause: string) => (run: FailureClassEvidence): boolean => run.repairCauses.includes(cause);

const hung = (role: string) => (run: FailureClassEvidence): boolean => run.hungRoles.includes(role);

const sessionFault = (kind: "session_failed" | "provider_unreachable", role: string) => (run: FailureClassEvidence): boolean => hasEvent(run, kind, role);

const never = (): boolean => false;

const ALL_KINDS: readonly SelfFindingKind[] = ["behaviour"];
const DEFECT: readonly SelfFindingKind[] = ["defect"];
const DIET: readonly SelfFindingKind[] = ["diet"];

/** A check that the egress allow list blocked: a command fault with denied hosts in the check stages. */
const egressBlockedCheck = (run: FailureClassEvidence): boolean =>
  run.events.some(
    (event) => event.kind === "command_failed" && /VALIDAT|VERIF/.test(event.stage) && deniedHostsOf(event.detail).length > 0,
  );

export const FAILURE_CLASSES: readonly FailureClass[] = [
  // The refiner.
  { slug: "refiner.egress-blocked-check", role: "refiner", stage: "refinement", kinds: ALL_KINDS, description: "The refiner froze a check that the egress allow list blocks.", match: egressBlockedCheck },
  { slug: "refiner.proposal-rejected", role: "refiner", stage: "refinement", kinds: ALL_KINDS, description: "Factoree refused a refiner proposal (run event proposal_rejected).", match: (run) => hasEvent(run, "proposal_rejected") },
  { slug: "refiner.unavailable", role: "refiner", stage: "refinement", kinds: ALL_KINDS, description: "The refiner wrote no valid proposal (REFINEMENT_UNAVAILABLE).", match: reason("REFINEMENT_UNAVAILABLE") },
  { slug: "refiner.question-unresolved", role: "refiner", stage: "refinement", kinds: ALL_KINDS, description: "A refinement question stayed open (REFINEMENT_UNRESOLVED, VALIDATION_UNRESOLVED).", match: reason("REFINEMENT_UNRESOLVED", "VALIDATION_UNRESOLVED") },
  { slug: "refiner.session-hung", role: "refiner", stage: "refinement", kinds: ALL_KINDS, description: "A refiner session hung.", match: hung("refiner") },
  { slug: "refiner.session-failed", role: "refiner", stage: "refinement", kinds: ALL_KINDS, description: "A refiner session failed.", match: sessionFault("session_failed", "refiner") },
  { slug: "refiner.unused-rule", role: "refiner", stage: "refinement", kinds: DIET, description: "A refiner prompt rule that changed no outcome in the window.", match: never },
  // The context stage.
  { slug: "factoree.context-unresolved", role: "factoree", stage: "context", kinds: [...ALL_KINDS, "defect"], description: "A context conflict stayed open (CONTEXT_UNRESOLVED) or no target resolved (TARGET_UNRESOLVED).", match: reason("CONTEXT_UNRESOLVED", "TARGET_UNRESOLVED") },
  // The implementer.
  { slug: "implementer.verification-failed", role: "implementer", stage: "verification", kinds: ALL_KINDS, description: "A repair started after deterministic verification failed.", match: repair("VERIFICATION") },
  { slug: "implementer.validation-failed", role: "implementer", stage: "validation", kinds: ALL_KINDS, description: "A repair started after user validation failed.", match: repair("VALIDATION") },
  { slug: "implementer.review-blocked", role: "implementer", stage: "review", kinds: ALL_KINDS, description: "A repair started after the review blocked.", match: repair("REVIEW") },
  { slug: "implementer.secret-in-patch", role: "implementer", stage: "implementation", kinds: ALL_KINDS, description: "The patch added a secret (repair SECRET or SECRET_IN_PATCH).", match: (run) => repair("SECRET")(run) || reason("SECRET_IN_PATCH")(run) },
  { slug: "implementer.session-hung", role: "implementer", stage: "implementation", kinds: ALL_KINDS, description: "An implementer session hung (repair AGENT_HUNG or AGENT_HUNG).", match: (run) => hung("implementer")(run) || reason("AGENT_HUNG")(run) },
  { slug: "implementer.session-failed", role: "implementer", stage: "implementation", kinds: ALL_KINDS, description: "The implementer session failed (IMPLEMENTATION_FAILED).", match: (run) => reason("IMPLEMENTATION_FAILED")(run) || sessionFault("session_failed", "implementer")(run) },
  { slug: "implementer.empty-patch", role: "implementer", stage: "implementation", kinds: ALL_KINDS, description: "Every check passed and the change held no file (EMPTY_PATCH).", match: reason("EMPTY_PATCH") },
  { slug: "implementer.cost-cap", role: "implementer", stage: "implementation", kinds: ALL_KINDS, description: "The run spent its cost cap (COST_CAP_REACHED).", match: (run) => reason("COST_CAP_REACHED")(run) || hasEvent(run, "cost_cap_reached") },
  { slug: "implementer.verification-exhausted", role: "implementer", stage: "verification", kinds: ALL_KINDS, description: "Verification failed after the last repair (VERIFICATION_FAILED).", match: reason("VERIFICATION_FAILED") },
  { slug: "implementer.unused-rule", role: "implementer", stage: "implementation", kinds: DIET, description: "An implementer prompt rule that changed no outcome in the window.", match: never },
  // The user validator.
  { slug: "validator.egress-blocked-check", role: "validator", stage: "validation", kinds: ALL_KINDS, description: "A validator check failed on a host that egress blocks.", match: egressBlockedCheck },
  { slug: "validator.preview-not-ready", role: "validator", stage: "validation", kinds: ALL_KINDS, description: "The validator checked a preview that was not ready (VALIDATION_BLOCKED).", match: reason("VALIDATION_BLOCKED") },
  { slug: "validator.plan-rejected", role: "validator", stage: "validation", kinds: ALL_KINDS, description: "Factoree refused the validation plan (run event plan_rejected).", match: (run) => hasEvent(run, "plan_rejected") },
  { slug: "validator.selector-recheck", role: "validator", stage: "validation", kinds: ALL_KINDS, description: "A browser entry failed only on its selector (run event selector_recheck).", match: (run) => hasEvent(run, "selector_recheck") },
  { slug: "validator.unstable-assertion", role: "validator", stage: "validation", kinds: ALL_KINDS, description: "A re-run gave a different result (run event check_unstable).", match: (run) => hasEvent(run, "check_unstable") },
  { slug: "validator.not-proven", role: "validator", stage: "validation", kinds: ALL_KINDS, description: "A check passed on the base too (run event not_proven_round).", match: (run) => hasEvent(run, "not_proven_round") },
  { slug: "validator.validation-failed", role: "validator", stage: "validation", kinds: ALL_KINDS, description: "Validation failed after the last repair (VALIDATION_FAILED).", match: reason("VALIDATION_FAILED") },
  { slug: "validator.manual-required", role: "validator", stage: "validation", kinds: ALL_KINDS, description: "An assertion needed a human (VALIDATION_MANUAL_REQUIRED).", match: reason("VALIDATION_MANUAL_REQUIRED") },
  { slug: "validator.session-hung", role: "validator", stage: "validation", kinds: ALL_KINDS, description: "A validator session hung.", match: hung("validator") },
  { slug: "validator.unused-rule", role: "validator", stage: "validation", kinds: DIET, description: "A validator prompt rule that changed no outcome in the window.", match: never },
  // The reviewer.
  { slug: "reviewer.blocking-findings", role: "reviewer", stage: "review", kinds: ALL_KINDS, description: "The review blocked after the last repair (REVIEW_BLOCKING_FINDINGS).", match: reason("REVIEW_BLOCKING_FINDINGS") },
  { slug: "reviewer.unavailable", role: "reviewer", stage: "review", kinds: ALL_KINDS, description: "Factoree got no usable review (REVIEW_UNAVAILABLE).", match: reason("REVIEW_UNAVAILABLE") },
  { slug: "reviewer.report-trimmed", role: "reviewer", stage: "review", kinds: ALL_KINDS, description: "Factoree cut the reviewer's change description (run event review_report_trimmed).", match: (run) => hasEvent(run, "review_report_trimmed") },
  { slug: "reviewer.session-hung", role: "reviewer", stage: "review", kinds: ALL_KINDS, description: "A reviewer session hung.", match: hung("reviewer") },
  { slug: "reviewer.unused-rule", role: "reviewer", stage: "review", kinds: DIET, description: "A reviewer prompt rule that changed no outcome in the window.", match: never },
  // The finding triage.
  { slug: "triage.skipped", role: "triage", stage: "triage", kinds: ALL_KINDS, description: "The triage did not run or gave no usable report (run event triage_skipped).", match: (run) => hasEvent(run, "triage_skipped") },
  // Factoree's own code.
  { slug: "factoree.internal-error", role: "factoree", stage: "run", kinds: DEFECT, description: "Factoree stopped the run on an internal error (INTERNAL_ERROR).", match: reason("INTERNAL_ERROR") },
  { slug: "factoree.completion-invariant", role: "factoree", stage: "run", kinds: DEFECT, description: "Factoree broke its own completion invariant (COMPLETION_INVARIANT_UNMET).", match: reason("COMPLETION_INVARIANT_UNMET") },
  { slug: "factoree.publication-failed", role: "factoree", stage: "publication", kinds: DEFECT, description: "The publication failed (PUBLICATION_FAILED).", match: reason("PUBLICATION_FAILED") },
  { slug: "factoree.patch-hash-mismatch", role: "factoree", stage: "publication", kinds: DEFECT, description: "The trusted checkout did not reproduce the verified patch (PATCH_HASH_MISMATCH).", match: reason("PATCH_HASH_MISMATCH") },
  { slug: "factoree.run-timeout", role: "factoree", stage: "run", kinds: [...DEFECT, "behaviour"], description: "The run reached its maximum duration (RUN_TIMEOUT).", match: reason("RUN_TIMEOUT") },
  { slug: "factoree.provider-unreachable", role: "factoree", stage: "sandbox", kinds: DEFECT, description: "A session could not reach the model provider (PROVIDER_UNREACHABLE).", match: (run) => reason("PROVIDER_UNREACHABLE")(run) || hasEvent(run, "provider_unreachable") },
  { slug: "factoree.sandbox-out-of-memory", role: "factoree", stage: "sandbox", kinds: DEFECT, description: "The kernel killed a Factoree check out of memory (run event sandbox_out_of_memory).", match: (run) => hasEvent(run, "sandbox_out_of_memory") },
  { slug: "factoree.sandbox-disk-full", role: "factoree", stage: "sandbox", kinds: DEFECT, description: "A Factoree check hit a full disk (run event sandbox_disk_full).", match: (run) => hasEvent(run, "sandbox_disk_full") },
  { slug: "factoree.unused-stage", role: "factoree", stage: "run", kinds: DIET, description: "A check or a stage that changed no outcome in the window.", match: never },
];

const BY_SLUG = new Map(FAILURE_CLASSES.map((entry) => [entry.slug, entry]));

export const failureClassOf = (slug: string): FailureClass | null => BY_SLUG.get(slug) ?? null;

/** The prompt list: one line per class, with the kinds that may name it. */
export const failureClassLines = (): string[] =>
  FAILURE_CLASSES.map((entry) => `${entry.slug} (${entry.kinds.join(", ")}; stage ${entry.stage}): ${entry.description}`);
