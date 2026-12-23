export const RUN_STATUSES = [
  "RECEIVED",
  "REFINING",
  "WAITING_FOR_INPUT",
  "RESOLVING_CONTEXT",
  "BUILDING_VALIDATION_CONTRACT",
  // docs/specs/release-0-1-0.md. The Product runs its maxConcurrentRuns already. The Run waits
  // here, before PREPARING, and starts in delegation order. DI-15.13.
  "QUEUED",
  "PREPARING",
  "IMPLEMENTING",
  "VERIFYING",
  "USER_VALIDATING",
  "REVIEWING",
  "REPAIRING",
  "PUBLISHING",
  "READY_FOR_HUMAN",
  // docs/specs/autonomy-levels.md. An L0 or L1 Run ends here. It posted its report, and by its
  // level it opens no pull request.
  "REPORTED",
  // docs/specs/pr-feedback-loop.md. A PR follow-up run whose human decisions only asked questions.
  // It answered each one and pushed no commit. The pull request stays open.
  "ANSWERED",
  "STALE_BASE",
  "FAILED_CONFIGURATION",
  "FAILED",
  "FAILED_REVIEW",
  "CANCELLED",
  // Specification section 9. No Product for the Linear team, or two Products claim it. An
  // operator must resolve the binding, so this state is terminal.
  "BLOCKED_ROUTING",
  // Specification section 10. Several repositories, and no confident target. The Run waits for
  // a Linear reply, the same way `WAITING_FOR_INPUT` does.
  "BLOCKED_TARGET",
  // docs/specs/draft-of-failed-run.md. A human asked for the last patch of a failed run, and
  // Factoree published it as a draft pull request. The run keeps its failure reason and message,
  // because the checks still failed, so this is not a success.
  "DRAFT_PUBLISHED",
  // docs/specs/blocked-by-wait.md. Linear marks the work item as blocked by an open issue. No
  // workflow exists yet: the sweep starts it once no blocker is open, and the workflow adopts the
  // row. The run holds no run slot, no held slot and no sandbox.
  "WAITING_FOR_BLOCKERS",
  // docs/specs/drain-mode.md. Drain mode was on when the run arrived. No workflow exists yet: the
  // sweep starts it once drain mode ends, and the workflow adopts the row.
  "WAITING_FOR_UPDATE",
  // docs/specs/cost-limits.md. The product spent its monthly budget when the run arrived. No workflow
  // exists yet: the sweep starts it once the spend is under the budget, and the workflow adopts the row.
  "WAITING_FOR_BUDGET",
  // docs/specs/unattended-runs.md. A recovery run before its start. No workflow exists yet: Factoree
  // starts it at once, or 10 minutes after an unreachable provider, and the workflow adopts the row.
  "WAITING_FOR_RECOVERY",
] as const;

export type RunStatus = (typeof RUN_STATUSES)[number];

export const TERMINAL_RUN_STATUSES = [
  "READY_FOR_HUMAN",
  "REPORTED",
  "ANSWERED",
  "STALE_BASE",
  "FAILED_CONFIGURATION",
  "FAILED",
  "FAILED_REVIEW",
  "CANCELLED",
  "BLOCKED_ROUTING",
  "DRAFT_PUBLISHED",
] as const satisfies readonly RunStatus[];

const terminal = new Set<string>(TERMINAL_RUN_STATUSES);

export const isTerminalRunStatus = (status: RunStatus): boolean => terminal.has(status);

export const RUN_FAILURE_REASONS = [
  "RUN_TIMEOUT",
  "STOPPED_BY_HUMAN",
  "CONFIGURATION_INVALID",
  "IMPLEMENTATION_FAILED",
  // docs/specs/agent-session-usage-and-hangs.md. An agent session wrote no output for the silence
  // limit twice in the same step. Two hangs are a pattern that a human must see.
  "AGENT_HUNG",
  // docs/specs/provider-unreachable.md. An agent session could not reach the model provider three
  // times in the same step: twice in its sandbox, once in a fresh one.
  "PROVIDER_UNREACHABLE",
  // SDD section 35. Deterministic verification did not pass, and the repair budget of SDD
  // section 42 is spent. SDD section 48 fixes the state names, not the failure reasons.
  "VERIFICATION_FAILED",
  // SDD section 8. A material product question stayed open after the bounded question rounds.
  "REFINEMENT_UNRESOLVED",
  // docs/specs/refiner-agent.md. The refiner wrote no valid proposal, or it changed the primary
  // worktree. A repair cannot fix either.
  "REFINEMENT_UNAVAILABLE",
  // SDD section 23. A conflict with no authority winner stayed open after the bounded rounds.
  "CONTEXT_UNRESOLVED",
  // SDD section 9 item 5. The Work Item states no observable success assertion, and the bounded
  // question rounds ended with no human answer. Implementation must not start.
  "VALIDATION_UNRESOLVED",
  // Specification section 10. The bounded question rounds ended with no confirmed target
  // repository.
  "TARGET_UNRESOLVED",
  // SDD section 36. At least one assertion is FAIL and the repair budget of SDD section 42 is
  // spent.
  "VALIDATION_FAILED",
  // SDD section 36. Factoree could not run a check, so it proved nothing. A repair cannot help.
  "VALIDATION_BLOCKED",
  // SDD section 36. An assertion needs a human, so an L3 Run cannot complete on its own.
  "VALIDATION_MANUAL_REQUIRED",
  // SDD section 41 and section 42. The review reported at least one blocking finding, and the
  // repair budget of SDD section 42 is spent.
  "REVIEW_BLOCKING_FINDINGS",
  // SDD section 40. Factoree could not obtain a usable review, so it proved nothing about the
  // change. A repair cannot help. See DI-8.7.
  "REVIEW_UNAVAILABLE",
  // SDD section 46 step 5. The patch of the trusted checkout did not reproduce the verified
  // hash, so publication is blocked. A repair cannot help.
  "PATCH_HASH_MISMATCH",
  // SDD section 44. Every check passed and the worktree holds no change against the base SHA,
  // so there is no verified artifact to publish.
  "EMPTY_PATCH",
  // SDD section 46. The trusted checkout, the push, or the pull request creation failed.
  "PUBLICATION_FAILED",
  // docs/specs/secret-in-patch.md. The patch adds a secret that Factoree holds, or a new string in a
  // known credential format, after the last repair or at publication. Factoree pushed nothing.
  "SECRET_IN_PATCH",
  // DI-21.303. A PR follow-up run of a bring-current conflict could not prepare its work sprite on the
  // conflicted merge. Nothing in the configuration is wrong, and a human resolves the conflict.
  "MERGE_CONFLICT_UNPREPARED",
  // docs/specs/host-credential-health.md, DI-21.581. A host refused the host credential of the product
  // while Factoree prepared a sandbox. The configuration is correct: an operator replaces the secret.
  "HOST_CREDENTIAL_REFUSED",
  // SDD section 68. A clause of the completion invariant did not hold at the moment the Run was
  // ready to complete. Factoree must never report success it cannot prove, so the Run fails.
  "COMPLETION_INVARIANT_UNMET",
  // docs/specs/cost-limits.md. The agent sessions of the run spent the product's cost cap per run.
  "COST_CAP_REACHED",
  "INTERNAL_ERROR",
] as const;

export type RunFailureReason = (typeof RUN_FAILURE_REASONS)[number];
