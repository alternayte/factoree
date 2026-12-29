import { hiddenTextLines, type HiddenText } from "~/domain/context/hidden-text.js";
import { checkFileItems, originalTestOutputLines } from "~/domain/evidence/check-file-lines.js";
import type { CheckFilePolicy } from "~/domain/products/check-file-policy.js";
import type { WeakenedTests } from "~/domain/validation/original-tests.js";
import { ALREADY_HELD, BASE_OUTCOME_WORDS, isNotProven, notProvenReason, proofLabelOf, type BaseOutcome, type ProofLabel } from "~/domain/validation/base-run.js";
import type { OnBase } from "~/domain/validation/validation-contract.js";
import { describeDecision, type FactoreeDecision } from "~/domain/runs/factoree-decision.js";
import { createHash } from "node:crypto";
import type { ValidationEvidenceKind, ValidationMethod } from "~/domain/validation/validation-contract.js";
import type { AssertionResult } from "~/domain/validation/validation-result.js";
import type { ReviewCategory, ReviewSeverity } from "~/domain/review/review-report.js";
import type { EvidenceKind } from "~/domain/evidence/evidence.js";
import type { AgentSessionOutcome, AgentUsageTotals } from "~/domain/runs/agent-session.js";
import { cleanSaysoLines, contestedSaysoLines, listedSaysoLines, missingEarlyReviewLines, openMajorLines, type EarlyReviewFacts } from "~/domain/review/sayso.js";

/**
 * SDD section 47, amended by docs/specs/proof-pack-and-visual-evidence.md. The Proof Pack has a
 * short body for a human and a full JSON document for an agent. Both come from one input, so they
 * cannot disagree. The body must not dump a raw log into Linear, so no type in this file carries
 * log text. A caller therefore cannot pass one, and the rule holds by construction.
 */

/** The largest number of changed files the document names one by one. */
export const MAX_LISTED_CHANGED_FILES = 50;

/** The largest number of characters one free text field contributes to the body. */
export const MAX_FIELD_CHARACTERS = 500;

/** docs/specs/proof-pack-and-visual-evidence.md fixes these body headings and this order. */
export const PROOF_PACK_HEADINGS = [
  "## Factoree delivery",
  "### Needs your attention",
  "### Visual evidence",
  "### Checks",
] as const;

/** docs/specs/draft-of-failed-run.md. The sentence that marks the proof pack of a draft. */
export const DRAFT_NOT_PROVEN = "Factoree did not prove this change.";

/** The file name of the JSON document, in Linear and in the body link. */
export const PROOF_PACK_DOCUMENT_NAME = "proof-pack.json";

/** One stored artefact of SDD section 39. The bytes stay in storage, and the reference travels. */
export interface ProofPackEvidenceRef {
  kind: EvidenceKind;
  source: string;
  sha256: string;
  storageRef: string | null;
}

export interface ProofPackAssertion {
  id: string;
  requirement: string;
  /** SDD section 24. The observable behavior. It is the success criterion a human audits. */
  statement: string;
  method: ValidationMethod;
  requiredEvidence: ValidationEvidenceKind[];
  result: AssertionResult;
  reason: string;
  evidence: ProofPackEvidenceRef[];
  /**
   * docs/specs/browser-network-control.md. True when the browser plan of the assertion used
   * failRequest: the error it checked came from Factoree, not from the backend.
   */
  injectedFailure?: boolean;
  /**
   * docs/specs/proof-without-a-page.md. The refiner's prediction of the check at the base SHA.
   * Absent in a contract frozen before it existed, whose line shows the base outcome and no label.
   */
  onBase?: OnBase;
  /** docs/specs/proof-without-a-page.md. The result of the check in the base sprite, with its evidence. */
  base?: ProofPackBaseOutcome;
  /** docs/specs/proof-without-a-page.md. What each side observed, such as "500" and "200". */
  observed?: { base: string | null; change: string | null };
}

/** docs/specs/proof-without-a-page.md. The base outcome of one assertion in the proof pack. */
export interface ProofPackBaseOutcome {
  outcome: BaseOutcome;
  reason: string;
  /** A test entry that failed on base with no verify command named build: "build not checked". */
  buildNotChecked: boolean;
  /** The redacted base evidence: §38 records the base request and response as it records the change. */
  evidence: Record<string, unknown>;
  /** docs/specs/clear-visual-evidence.md. The screenshots of the check in the base sprite. Absent in an older document. */
  pictures?: ProofPackEvidenceRef[];
}

export { BASE_RUN_NOT_AVAILABLE_FOR_SET, BASE_RUN_OFF } from "~/domain/validation/base-run.js";

/**
 * docs/specs/by-eye-criteria-and-selector-recheck.md. One criterion a person judges by eye, with
 * the screenshot of the last attempt, or the reason Factoree has none. It is no assertion and
 * counts in no total: it proves nothing by design.
 */
export interface ProofPackForYourEye {
  id: string;
  statement: string;
  route: string;
  screenshot: ProofPackEvidenceRef | null;
  /** Why no screenshot exists. Null when one does. */
  reason: string | null;
  /** What the browser saw: a blank page, console errors, failed requests. Absent in older documents. */
  notes?: string[];
}

/** The heading of the for-your-eye section. The body holds it only when a criterion exists. */
export const NEEDS_YOUR_EYE_HEADING = "### Needs your eye";

/** docs/specs/repository-setup-and-services.md. One compose service that answered for an external API. */
export interface ProofPackFake {
  service: string;
  name: string;
  /** docs/specs/change-sets.md. The target whose stack holds the fake. Absent for one target. */
  target?: string;
}

/** One line per fake. A reviewer must know which data was not real. */
export const fakeLine = (fake: ProofPackFake): string =>
  `- FAKE ${fake.name}: the compose service "${fake.service}"${fake.target === undefined ? "" : ` of ${fake.target}`} answered for this API, so its data is not real.`;

/** The mark one assertion line carries when its plan injected a failed request. */
export const INJECTED_FAILURE_NOTE =
  "(error injected by Factoree with failRequest, not returned by the backend)";

/** SDD section 35. One deterministic check. The retained log stays out of the Proof Pack. */
export interface ProofPackCheck {
  name: string;
  command: string;
  exitCode: number;
  passed: boolean;
  durationMs: number;
  stdoutSha256: string;
  stderrSha256: string;
}

export interface ProofPackFinding {
  id: string;
  severity: ReviewSeverity;
  category: ReviewCategory;
  requirement: string;
  evidence: string;
  description: string;
  /** Factoree's own decision. SDD section 41. A non-blocking finding needs a human. */
  blocking: boolean;
  decisionReason: string;
  attempt: number;
}

export interface ProofPackContextItem {
  ref: string;
  authority: string;
  classification: string;
  sourceVersion: string;
  contentSha256: string | null;
  reason: string;
}

export interface ProofPackConflict {
  id: string;
  subject: string;
  winnerRef: string | null;
  loserRef: string | null;
  reason: string;
}

/** One `RunTarget` row of SDD section 18. The commit the Run pushed to one routed repository. */
export interface ProofPackRoutingTarget {
  fullName: string;
  baseSha: string;
  pullRequestUrl: string;
}

/** One sibling repository the Run read but did not change. SDD section 18. */
export interface ProofPackRoutingSibling {
  fullName: string;
  commitSha: string;
}

/** SDD section 18. Routing information. Absent when a Run predates multi-repository routing. */
export interface ProofPackRouting {
  productSlug: string;
  linearTeamKey: string;
  targets: ProofPackRoutingTarget[];
  siblingsRead: ProofPackRoutingSibling[];
  selectionReason: string;
}

/**
 * DI-15.23. One pass in which Factoree rejected the first Validation Plan and asked the validator
 * once for a corrected one. `outcome` is the outcome of the correction session.
 */
export interface ProofPackPlanCorrection {
  attempt: number;
  outcome: AgentSessionOutcome;
}

/** docs/specs/skill-registry.md. One skill the implementer loaded. */
export interface ProofPackSkill {
  name: string;
  source: "repository" | "registry" | "organization";
  /** The registry version, or null for a skill from a checkout. */
  version: number | null;
  /** The page of the skill in its registry, or null. */
  url: string | null;
}

/** docs/specs/skill-registry.md. One skill proposal of the run. */
export interface ProofPackSkillProposal {
  name: string;
  source: "registry" | "organization";
  state: "submitted" | "refused" | "failed";
  /** Where a person reviews it, or null. */
  url: string | null;
  reason: string | null;
}

export interface ProofPackInput {
  runId: string;
  workItem: { title: string; url: string | null };
  pullRequestUrl: string;
  /** The Reviewer's description of the change. It is labelled as such, and it decides nothing. */
  changeDescription: string;
  assertions: ProofPackAssertion[];
  checks: ProofPackCheck[];
  /** The agent claim of SDD section 41. Factoree's own decision drove the Run. */
  reviewVerdict: "pass" | "fail";
  /** The number of Reviewer sessions this Run ran. */
  reviewPasses: number;
  findings: ProofPackFinding[];
  contextItems: ProofPackContextItem[];
  /** SDD section 21. A discoverable item stays available through a tool and is not preloaded. */
  discoverableItemCount: number;
  conflicts: ProofPackConflict[];
  changedFiles: string[];
  patchByteLength: number;
  /** The check sprite preview of the last pass. It ends with the Run, so only the document holds it. */
  checkPreviewUrl: string | null;
  baseSha: string;
  patchSha256: string;
  commitSha: string;
  repairCount: number;
  repairLimit: number;
  /** docs/specs/autonomy-levels.md. The level of the Run, and one sentence for each cap that applied. */
  autonomyLevel?: string;
  autonomyReasons?: string[];
  /** docs/specs/check-isolation.md. Changed files that define a check. A human reads them first. */
  checkDefiningFiles?: string[];
  /** docs/specs/check-file-policy.md. Why the change weakens test files of the base. */
  weakenedTests?: WeakenedTests[];
  /** docs/specs/sayso-early-review.md. The open Sayso findings of the patch, and each missing early review. */
  earlyReview?: EarlyReviewFacts;
  /** docs/specs/hidden-ticket-text.md. What Factoree removed from the ticket before an agent read it. */
  hiddenText?: HiddenText[];
  /** docs/specs/check-file-policy.md. The policy the run read at its start. Absent opens a draft. */
  checkFilePolicy?: CheckFilePolicy;
  /** The visual evidence gap Factoree accepted at refinement, or null. */
  visualEvidenceGap: string | null;
  /** docs/specs/by-eye-criteria-and-selector-recheck.md. The criteria a person judges by eye. */
  needsYourEye?: ProofPackForYourEye[];
  /** docs/specs/repository-setup-and-services.md. The fakes the last validation ran against. */
  fakes?: ProofPackFake[];
  /**
   * docs/specs/change-sets.md, DI-21.148. One line per pair of the set check that ran alone, with
   * the reason. "Needs your attention" lists each one.
   */
  setCheckNotes?: string[];
  /**
   * docs/specs/change-sets.md, DI-21.154. The result of each target of a change set, in set order,
   * with how far its base branch moved. Absent for one target.
   */
  targetResults?: ProofPackTargetResult[];
  /** SDD section 18. Present only for a Run that a routed Product produced. */
  routing?: ProofPackRouting;
  /** docs/specs/own-proposals-and-parallel-runs.md. Every proposal Factoree took without asking. */
  decisions?: FactoreeDecision[];
  /** docs/specs/own-proposals-and-parallel-runs.md. How far the base branch moved, or null. */
  baseMove?: ProofPackBaseMove | null;
  /** docs/specs/agent-session-usage-and-hangs.md. The usage of every agent session, per role. */
  agentUsage?: AgentUsageTotals;
  /** DI-21.56. The time the run waited for a run slot or a sandbox slot. */
  waitedMs?: number;
  /** docs/specs/sandbox-provider-spillover.md. The name of the sandbox provider the run ran on. */
  sandboxProvider?: string | null;
  /** Issue 6, DI-15.17. Why the model of the Run is a guess, or null. `defaultModelWarning` builds it. */
  modelWarning?: string | null;
  /** DI-15.23. The passes whose first Validation Plan Factoree rejected, in attempt order. */
  planCorrections?: ProofPackPlanCorrection[];
  /**
   * docs/specs/openspec.md. The OpenSpec change of each target that writes one, with the frozen
   * criterion each new scenario proves. Absent when the run writes none.
   */
  openSpec?: ProofPackOpenSpec[];
  /** docs/specs/skill-registry.md. The skills the implementer loaded, and its skill proposals. */
  skills?: ProofPackSkill[];
  skillProposals?: ProofPackSkillProposal[];
  /**
   * docs/specs/draft-of-failed-run.md. Present for the draft of a failed run: each assertion that
   * did not pass is not proven, and `reviewed` says whether a review of the patch finished.
   */
  draft?: { reviewed: boolean };
  /**
   * docs/specs/pr-review-merge-and-deploy.md. Present for a PR follow-up run: the contract revision of
   * the new head commit, what started the run, and the triage of the review app findings.
   */
  pullRequestFollowUp?: ProofPackPullRequestFollowUp;
  /**
   * docs/specs/pr-review-merge-and-deploy.md, slice 5, DI-21.123. What happened on the pull request
   * after the proof pack was first posted. An amendment renders the whole proof pack again with it.
   */
  afterPublication?: ProofPackAfterPublication;
  /**
   * docs/specs/proof-without-a-page.md. Why the run has no base run (a change set, or the product
   * setting), or absent when it ran one. Labels then show nothing.
   */
  baseRunNote?: string;
  /** docs/specs/proof-without-a-page.md. The coverage line of the added lines, or absent with no coverage command. */
  coverage?: string;
  /**
   * docs/specs/pr-body-for-humans.md, DI-21.220. The reviewer's reading guide and the pull requests
   * of the run, so a later preview rewrites each body from this input. The proof pack shows neither.
   */
  whereToLook?: Array<{ path: string; startLine: number | null; endLine: number | null; reason: string }>;
  /** docs/specs/check-file-policy.md. The criterion each edit of a test file serves, as the reviewer says. */
  testEdits?: Array<{ path: string; reason: string }>;
  bodyTargets?: Array<{
    repositorySlug: string;
    pullRequestNumber: number;
    pullRequestUrl: string;
    githubInstallationId: string;
    baseSha: string;
    patchSha256: string;
    changedFileCount: number;
    commitSha: string;
  }>;
}

/** DI-21.122. One deploy result of the merged change, as the repository CI reported it. */
export interface ProofPackDeploy {
  environment: string;
  state: "success" | "failure";
  sha: string;
  /** The commit of the previous successful deploy of a failed environment, or null. */
  previousSha: string | null;
  logUrl: string | null;
  environmentUrl: string | null;
  /** True when a later success of the environment resolved the failure. */
  resolved: boolean;
}

/** DI-21.123. The facts an amendment adds after publication. */
export interface ProofPackAfterPublication {
  /** One sentence: why Factoree posted the proof pack again. */
  amendedFor: string;
  /**
   * docs/specs/pr-feedback-loop.md, DI-21.213. The deploys of the merged change. The proof pack lists
   * no PR comment and no suggestion of a passed check any more: a stored input from before still holds
   * `comments` and `suggestions`, and the render ignores them.
   */
  deploys: ProofPackDeploy[];
}

export interface ProofPackPullRequestFollowUp {
  contractRevision: number;
  /** docs/specs/pr-feedback-loop.md. automatic and human replace reviewer, which a run from before the review apps holds. */
  trigger: "reviewer" | "automatic" | "human" | "base";
  /**
   * The humans who decided, the review apps and checks, the PR reviewer as `slug (check name)` of a
   * run from before the review apps, or the base branch.
   */
  startedBy: string;
  /**
   * docs/specs/sayso-integration.md, DI-21.677. `state` is set for a Sayso finding that the run did not
   * fix: Sayso did not close it, or it withdrew it.
   */
  kept: Array<{ evidence: string; defect: string; rule: string; key?: string; state?: "open" | "withdrawn" }>;
  dropped: number;
  /** docs/specs/pr-feedback-loop.md. Each dropped review app finding, with its place and the reason. Absent before the review apps. */
  droppedFindings?: Array<{ place: string; reason: string }>;
  /** DI-21.208. The CI checks that failed on the head the run read. They skip triage. */
  ciFailures?: string[];
}

/**
 * Issue 6, DI-15.17. With no product model, opencode runs with no `--model` and picks its own
 * default. With no runner credential either, that default can be a free model with a quota, which
 * hung a real Run (FAC-45). The warning names the models the sessions reported.
 */
export const defaultModelWarning = (input: {
  productModel: string | null;
  hasRunnerCredential: boolean;
  /** The runner and the reported model of each agent session of the Run. */
  sessions: ReadonlyArray<{ runner: string; model: string | null }>;
}): string | null => {
  if (input.productModel !== null || input.hasRunnerCredential) return null;
  const opencode = input.sessions.filter((session) => session.runner === "opencode");
  if (opencode.length === 0) return null;
  const models = [...new Set(opencode.map((session) => session.model).filter((model): model is string => model !== null))];
  const chosen =
    models.length === 0 ? "opencode did not report which model it chose" : `opencode chose ${models.map((model) => `\`${model}\``).join(", ")}`;
  return (
    `The product sets no model and holds no runner credential, so ${chosen}. ` +
    "That default can be a free model with a quota. Set a model and a runner credential on the product page."
  );
};

export interface ProofPackBaseMove {
  baseBranch: string;
  headSha: string;
  ahead: number;
  conflicts: string[];
}

/** docs/specs/change-sets.md, DI-21.154. What publication did with one target of a change set. */
export interface ProofPackTargetResult {
  repository: string;
  /** The verified base of the target. */
  baseSha: string;
  /** "published" with a pull request, or "unchanged" when its patch changed no file and it opened none. */
  result: "published" | "unchanged";
  pullRequestUrl: string | null;
  baseMove: ProofPackBaseMove | null;
}

/** The JSON document an agent reads. `GET /admin/runs/:id` returns the same value. */
export interface ProofPackDocument {
  version: 1;
  runId: string;
  /** docs/specs/draft-of-failed-run.md. DRAFT_PUBLISHED for the draft of a failed run. */
  status: "READY_FOR_HUMAN" | "DRAFT_PUBLISHED";
  /** docs/specs/pr-review-merge-and-deploy.md. The PR follow-up run, or null for any other run. */
  pullRequestFollowUp: ProofPackPullRequestFollowUp | null;
  /** DI-21.123. The deploys after publication, or null before any amendment. */
  afterPublication: ProofPackAfterPublication | null;
  workItem: { title: string; url: string | null };
  pullRequestUrl: string;
  changeDescription: string;
  needsAttention: string[];
  /** docs/specs/by-eye-criteria-and-selector-recheck.md. Outside `assertions` and every total. */
  needsYourEye: ProofPackForYourEye[];
  visualEvidenceGap: string | null;
  fakes: ProofPackFake[];
  assertions: ProofPackAssertion[];
  /** DI-15.23. The passes whose first Validation Plan Factoree rejected. */
  planCorrections: ProofPackPlanCorrection[];
  checks: ProofPackCheck[];
  /** docs/specs/proof-without-a-page.md. Why the run has no base run, or null when it ran one. */
  baseRunNote: string | null;
  /** docs/specs/proof-without-a-page.md. The coverage line of the added lines, or null. */
  coverage: string | null;
  review: { verdict: "pass" | "fail"; passes: number; findings: ProofPackFinding[] };
  /** docs/specs/sayso-early-review.md. The open Sayso findings and each missing early review, or null. */
  earlyReview: EarlyReviewFacts | null;
  context: {
    items: ProofPackContextItem[];
    discoverableItemCount: number;
    conflicts: ProofPackConflict[];
  };
  change: {
    changedFiles: string[];
    changedFileCount: number;
    patchByteLength: number;
    checkDefiningFiles: string[];
    /** docs/specs/check-file-policy.md. The test files the change weakens, each with its reason and output tail. */
    weakenedTests: WeakenedTests[];
    /** docs/specs/check-file-policy.md. The criterion each edit of a test file serves, as the reviewer says. */
    testEdits: Array<{ path: string; reason: string }>;
  };
  routing: ProofPackRouting | null;
  /** DI-21.154. Each target of a change set, or empty for one target. */
  targetResults: ProofPackTargetResult[];
  decisions: FactoreeDecision[];
  baseMove: ProofPackBaseMove | null;
  /** docs/specs/agent-session-usage-and-hangs.md. The totals per role, or null when none was recorded. */
  agentUsage: AgentUsageTotals | null;
  /** docs/specs/skill-registry.md. The skills the implementer loaded, and its skill proposals. */
  skills: { loaded: ProofPackSkill[]; proposals: ProofPackSkillProposal[] };
  run: {
    baseSha: string;
    patchSha256: string;
    commitSha: string;
    repairCount: number;
    repairLimit: number;
    autonomyLevel: string | null;
    autonomyReasons: string[];
    checkPreviewUrl: string | null;
  };
}

/** Keeps one field inside the cap. A truncated field says so, so a reader never guesses. */
const cap = (value: string): string =>
  value.length <= MAX_FIELD_CHARACTERS
    ? value
    : `${value.slice(0, MAX_FIELD_CHARACTERS)} [truncated]`;

/** One line of the body. A newline breaks a list item, so it becomes a space. */
const line = (value: string): string => cap(value).replace(/\r?\n/g, " ").trim();

/** A link a reader in Linear can open. A worker-local `file:` reference opens for nobody. */
const openable = (ref: string | null): ref is string => ref !== null && /^https:\/\//.test(ref);

/**
 * docs/specs/proof-pack-and-visual-evidence.md. Everything a human must weigh before a merge, in
 * one list. A non-blocking finding, a check-defining file, an assertion that did not pass, and an
 * accepted visual evidence gap each need a human, and none of them may sit at the bottom.
 */
export const needsAttention = (input: ProofPackInput): string[] => {
  const draft = input.draft;
  // docs/specs/sayso-early-review.md. An open confirmed major is a known defect, so it comes first.
  // docs/specs/check-file-policy.md. A change that can weaken its own checks comes next.
  // docs/specs/sayso-integration.md. A follow-up run leaves an open pull request open, so only a new one is a draft.
  const heldAs = input.pullRequestFollowUp === undefined ? "so the pull request is a draft" : "so Factoree does not turn on auto-merge";
  const items: string[] = [
    ...openMajorLines(input.earlyReview),
    // A person must see what the implementer argued away.
    ...contestedSaysoLines(input.earlyReview?.contests ?? []),
    ...checkFileItems({
      policy: input.checkFilePolicy,
      onOpenPullRequest: input.pullRequestFollowUp !== undefined,
      checkDefiningFiles: input.checkDefiningFiles ?? [],
      weakenedTests: input.weakenedTests ?? [],
    }),
  ];
  // docs/specs/proof-without-a-page.md. A check no change depends on needs a human, so it comes before the rest.
  for (const assertion of input.assertions) {
    if (labelOf(input, assertion) !== "Not proven" || assertion.onBase === undefined || assertion.base === undefined) continue;
    items.push(
      `${assertion.id} is Not proven, ${heldAs}: ${assertion.statement} ${sentenceOf(notProvenReason(assertion.onBase, assertion.base.outcome))}. ` +
        "No check shows that the change made it pass. Check it by hand before you merge.",
    );
  }
  // docs/specs/draft-of-failed-run.md. The draft of a failed run says first that nothing is proven.
  if (draft !== undefined) {
    items.push(`${DRAFT_NOT_PROVEN} The pull request is a draft of a failed run. Only a human marks it ready.`);
    if (!draft.reviewed) items.push("This patch was not reviewed.");
  }
  // docs/specs/run-recovery.md. An unstable assertion is the first thing a human must weigh: the
  // pull request is a draft because Factoree could not prove it.
  for (const assertion of input.assertions.filter((candidate) => draft === undefined && candidate.result === "UNSTABLE")) {
    items.push(
      `${assertion.id} is UNSTABLE, ${heldAs}: ${assertion.statement} ${assertion.reason} ` +
        "Check it by hand before you merge.",
    );
  }
  if (input.modelWarning !== undefined && input.modelWarning !== null) items.push(input.modelWarning);
  // docs/specs/change-sets.md, DI-21.148. A slow or tight host tests a wired pair alone, and says so.
  items.push(...(input.setCheckNotes ?? []));
  items.push(...missingEarlyReviewLines(input.earlyReview));
  items.push(...hiddenTextLines(input.hiddenText ?? [], false));
  // docs/specs/own-proposals-and-parallel-runs.md. A conflict with the moved branch comes first,
  // because the pull request cannot merge until a human resolves it.
  const move = input.baseMove ?? null;
  if (move !== null && move.conflicts.length > 0) {
    items.push(`Conflicts with ${move.baseBranch} in ${move.conflicts.map((file) => `\`${file}\``).join(", ")}.`);
  }
  if (move !== null) {
    items.push(
      `Verified on \`${input.baseSha.slice(0, 7)}\`. ${move.baseBranch} is now \`${move.headSha.slice(0, 7)}\`, ` +
        `${move.ahead} ${move.ahead === 1 ? "commit" : "commits"} ahead.`,
    );
  }
  // DI-21.154. A change set publishes each target on its verified base, and states each move.
  for (const target of input.targetResults ?? []) {
    const moved = target.baseMove;
    if (moved === null) continue;
    if (moved.conflicts.length > 0) {
      items.push(`${target.repository} conflicts with ${moved.baseBranch} in ${moved.conflicts.map((file) => `\`${file}\``).join(", ")}.`);
    }
    items.push(
      `${target.repository} was verified on \`${target.baseSha.slice(0, 7)}\`. ${moved.baseBranch} is now \`${moved.headSha.slice(0, 7)}\`, ` +
        `${moved.ahead} ${moved.ahead === 1 ? "commit" : "commits"} ahead.`,
    );
  }
  for (const decision of input.decisions ?? []) {
    // A person gave this answer, so nobody has to check it.
    if (decision.kind === "answer") continue;
    items.push(decision.kind === "not_built" ? `Not built: ${decision.statement.replace(/^did not build /, "")}.` : describeDecision(decision));
  }
  for (const finding of input.findings.filter((candidate) => !candidate.blocking)) {
    items.push(
      `Review finding ${finding.id} (${finding.severity}, ${finding.category}) at ${finding.evidence}: ` +
        `${finding.description} It did not block, because ${finding.decisionReason}`,
    );
  }
  items.push(...listedSaysoLines(input.earlyReview));
  for (const assertion of input.assertions.filter((candidate) => candidate.result !== "PASS" && (draft !== undefined || candidate.result !== "UNSTABLE"))) {
    items.push(
      draft === undefined
        ? `${assertion.id} is ${assertion.result}: ${assertion.statement} ${assertion.reason}`
        : `${assertion.id} is not proven (${assertion.result}): ${assertion.statement} ${assertion.reason}`,
    );
  }
  // A gap Factoree accepted is one of its decisions. Only a gap without one is listed here.
  const gapDecided = (input.decisions ?? []).some((decision) => decision.kind === "visual_evidence");
  if (input.visualEvidenceGap !== null && !gapDecided) items.push(input.visualEvidenceGap);
  return items;
};

/** Builds the full JSON document. It holds every fact, and the body holds a short view of it. */
export const buildProofPackDocument = (input: ProofPackInput): ProofPackDocument => ({
  version: 1,
  runId: input.runId,
  status: input.draft === undefined ? "READY_FOR_HUMAN" : "DRAFT_PUBLISHED",
  pullRequestFollowUp: input.pullRequestFollowUp ?? null,
  afterPublication: input.afterPublication ?? null,
  workItem: input.workItem,
  pullRequestUrl: input.pullRequestUrl,
  changeDescription: input.changeDescription,
  needsAttention: needsAttention(input),
  needsYourEye: input.needsYourEye ?? [],
  decisions: input.decisions ?? [],
  baseMove: input.baseMove ?? null,
  visualEvidenceGap: input.visualEvidenceGap,
  fakes: input.fakes ?? [],
  assertions: input.assertions,
  planCorrections: input.planCorrections ?? [],
  checks: input.checks,
  baseRunNote: input.baseRunNote ?? null,
  coverage: input.coverage ?? null,
  review: { verdict: input.reviewVerdict, passes: input.reviewPasses, findings: input.findings },
  earlyReview: input.earlyReview ?? null,
  context: {
    items: input.contextItems,
    discoverableItemCount: input.discoverableItemCount,
    conflicts: input.conflicts,
  },
  change: {
    changedFiles: input.changedFiles.slice(0, MAX_LISTED_CHANGED_FILES),
    changedFileCount: input.changedFiles.length,
    patchByteLength: input.patchByteLength,
    checkDefiningFiles: input.checkDefiningFiles ?? [],
    weakenedTests: input.weakenedTests ?? [],
    testEdits: input.testEdits ?? [],
  },
  routing: input.routing ?? null,
  targetResults: input.targetResults ?? [],
  agentUsage: input.agentUsage ?? null,
  skills: { loaded: input.skills ?? [], proposals: input.skillProposals ?? [] },
  run: {
    baseSha: input.baseSha,
    patchSha256: input.patchSha256,
    commitSha: input.commitSha,
    repairCount: input.repairCount,
    repairLimit: input.repairLimit,
    autonomyLevel: input.autonomyLevel ?? null,
    autonomyReasons: input.autonomyReasons ?? [],
    checkPreviewUrl: input.checkPreviewUrl,
  },
});

const pullRequestLines = (input: ProofPackInput): string[] => {
  // DI-21.154. A change set lists each target with its base and its result.
  const results = input.targetResults ?? [];
  if (results.length > 1) {
    return [
      "**Pull requests:**",
      ...results.map(
        (target) =>
          `- ${target.repository}: ${target.result === "published" ? (target.pullRequestUrl ?? "") : "unchanged, so no pull request"}, ` +
          `base \`${target.baseSha.slice(0, 7)}\`${target.baseMove === null ? "" : `, ${target.baseMove.baseBranch} moved ${String(target.baseMove.ahead)} ahead`}`,
      ),
    ];
  }
  const targets = input.routing?.targets.filter((target) => target.pullRequestUrl !== "") ?? [];
  if (targets.length <= 1) return [`**Pull request:** ${input.pullRequestUrl}`];
  return [
    "**Pull requests:**",
    ...targets.map((target) => `- ${target.fullName}: ${target.pullRequestUrl}`),
  ];
};

/** The name of a screenshot, from its source `browser:<assertion>:screenshot:<name>`. The driver takes `final` itself. */
const pictureNameOf = (item: ProofPackEvidenceRef): string => /:screenshot:(.+)$/.exec(item.source)?.[1] ?? "final";

/** The picture of one side that says the most: the one at the end of the check, or else the last one. */
const mainPicture = (items: readonly ProofPackEvidenceRef[]): string | null => {
  const pictures = items.filter((item) => item.kind === "screenshot" && openable(item.storageRef));
  // The Not proven round adds its own evidence after the evidence of the first plan.
  return (pictures.findLast((item) => pictureNameOf(item) === "final") ?? pictures.at(-1))?.storageRef ?? null;
};

/** docs/specs/clear-visual-evidence.md. What one check shows: the page before, the page after and the video. */
interface VisibleCheck {
  assertion: ProofPackAssertion;
  before: string | null;
  after: string | null;
  video: string | null;
}

const visibleChecks = (input: ProofPackInput): VisibleCheck[] =>
  input.assertions
    .map((assertion) => ({
      assertion,
      before: mainPicture(assertion.base?.pictures ?? []),
      after: mainPicture(assertion.evidence),
      video: assertion.evidence.findLast((item) => item.kind === "video" && openable(item.storageRef))?.storageRef ?? null,
    }))
    .filter((check) => check.after !== null || check.video !== null);

/**
 * docs/specs/clear-visual-evidence.md. One check with its two sides and its video, so a person decides
 * on one clear pair. Each other picture is a link on the line of its check.
 */
const visualSection = (input: ProofPackInput): string[] => {
  const checks = visibleChecks(input);
  const changed = (check: VisibleCheck): boolean => check.assertion.result === "PASS" && check.assertion.base?.outcome === "fails_on_base";
  const changes = checks.filter(changed);
  const lead =
    changes.find((check) => check.before !== null && check.after !== null && check.video !== null) ??
    changes.find((check) => check.before !== null && check.after !== null) ??
    changes.find((check) => check.after !== null) ??
    checks.find((check) => check.after !== null) ??
    checks[0];
  if (lead === undefined) return [];
  const { assertion, before, after, video } = lead;
  return [
    `**${assertion.id}:** ${line(assertion.statement)}`,
    "",
    ...(before === null ? [] : ["**Before**", "", `![${assertion.id} before](${before})`, ""]),
    ...(after === null ? [] : [...(before === null ? [] : ["**After**", ""]), `![${assertion.id}${before === null ? "" : " after"}](${after})`, ""]),
    ...(video === null ? [] : [`[Video of the check](${video})`, ""]),
    // A check that passes on base too shows no change.
    ...(checks.length === 1 ? [] : [`${changed(lead) ? `1 of ${String(changes.length)} visible ${changes.length === 1 ? "change" : "changes"}` : `1 of ${String(checks.length)} checks with a picture`}. The other pictures are links under Checks.`]),
  ];
};

/** docs/specs/by-eye-criteria-and-selector-recheck.md. One line per criterion a person judges by eye. */
export const needsYourEyeLine = (item: ProofPackForYourEye): string => {
  const head = `- ${line(item.statement)} (\`${line(item.route)}\`)`;
  const notes = item.notes ?? [];
  const seen = notes.length === 0 ? "" : `\n\n  The browser saw: ${notes.map((note) => line(note)).join("; ")}.`;
  if (item.screenshot === null) return `${head}: Factoree has no screenshot: ${line(item.reason ?? "no reason was recorded.")}${seen}`;
  if (!openable(item.screenshot.storageRef)) return `${head}: the screenshot is stored, and its link does not open here.${seen}`;
  return `${head}${seen}\n\n  ![${item.id}](${item.screenshot.storageRef})`;
};

/** The words of one evidence link: a screenshot that the plan named keeps its name. */
const evidenceLabel = (item: ProofPackEvidenceRef): string => {
  const kind = item.kind.replace(/_/g, " ");
  if (item.kind !== "screenshot" || pictureNameOf(item) === "final") return kind;
  return `${kind} ${line(pictureNameOf(item)).replace(/[[\]()`]/g, "")}`;
};

/** The evidence that opens in a browser. The picture at the end is often the same as a named one, and shows once. */
const openEvidence = (items: readonly ProofPackEvidenceRef[]): ProofPackEvidenceRef[] =>
  items.filter(
    (item, index) =>
      openable(item.storageRef) && !(item.kind === "screenshot" && items.slice(0, index).some((other) => other.kind === "screenshot" && other.sha256 === item.sha256 && openable(other.storageRef))),
  );

/** Each evidence link of one assertion: first the pictures of the old version, then the evidence of the change. */
export const evidenceLinksOf = (assertion: ProofPackAssertion): Array<{ label: string; url: string }> => [
  ...openEvidence(assertion.base?.pictures ?? []).map((item) => ({ label: `${evidenceLabel(item)} before`, url: item.storageRef ?? "" })),
  ...openEvidence(assertion.evidence).map((item) => ({ label: evidenceLabel(item), url: item.storageRef ?? "" })),
];

const evidenceLinks = (assertion: ProofPackAssertion): string => {
  const links = evidenceLinksOf(assertion).map(({ label, url }) => `[${label}](${url})`);
  return links.length === 0 ? "" : ` ${links.join(" ")}`;
};

/** DI-15.23. One line per pass whose first Validation Plan Factoree rejected. */
export const planCorrectionLine = (correction: ProofPackPlanCorrection): string =>
  `- Validation Plan, attempt ${correction.attempt}: Factoree rejected the validator's first plan ` +
  "and asked once for a corrected plan" +
  (correction.outcome === "hung"
    ? ". That session hung, and a fresh validator session wrote the plan that ran."
    : ". The corrected plan passed the plan rules and ran.");

/** docs/specs/secret-in-patch.md. The one proof pack line of the secret scan. */
export const SECRET_SCAN_LINE = "No secret that Factoree holds and no new credential-format string is in the patch.";

const sentenceOf = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** docs/specs/proof-without-a-page.md. The label of one assertion, or null when the run had no base run. */
export const labelOf = (input: Pick<ProofPackInput, "baseRunNote" | "draft">, assertion: ProofPackAssertion): ProofLabel | null =>
  input.baseRunNote !== undefined || input.draft !== undefined ? null : proofLabelOf(assertion.onBase, assertion.base?.outcome, assertion.result);

/** True when the proof pack holds a Not proven check, which keeps the pull request a draft. */
export const hasNotProven = (assertions: readonly ProofPackAssertion[]): boolean =>
  assertions.some((assertion) => assertion.result === "PASS" && isNotProven(assertion.onBase, assertion.base?.outcome));

/**
 * docs/specs/proof-without-a-page.md. The base side of one check line: what each side observed,
 * such as "500 on base, 200 on the change", or the base outcome words, and the facts a reader needs.
 */
const baseClause = (assertion: ProofPackAssertion): string => {
  const base = assertion.base;
  if (base === undefined) return "";
  const parts: string[] = [];
  const observed = assertion.observed;
  if (observed !== undefined && observed.base !== null && observed.change !== null && base.outcome !== "base_did_not_run") {
    parts.push(`${observed.base} on base, ${observed.change} on the change`);
  } else {
    parts.push(BASE_OUTCOME_WORDS[base.outcome]);
  }
  if (base.buildNotChecked) parts.push("build not checked");
  if (assertion.onBase === "fails" && base.outcome === "passes_on_base") parts.push(ALREADY_HELD);
  return ` (${parts.join("; ")})`;
};

const checkLines = (input: ProofPackInput): string[] => {
  const blocking = input.findings.filter((finding) => finding.blocking).length;
  return [
    ...input.checks.map(
      (check) => `- ${check.passed ? "PASS" : "FAIL"} ${line(check.name)}: \`${line(check.command)}\``,
    ),
    ...input.assertions.map(
      (assertion) =>
        `- ${labelOf(input, assertion) ?? (input.draft !== undefined && assertion.result !== "PASS" ? `NOT PROVEN (${assertion.result})` : assertion.result)} ${assertion.id}: ${line(assertion.statement)}` +
        `${line(baseClause(assertion)) === "" ? "" : ` ${line(baseClause(assertion))}`}` +
        `${assertion.injectedFailure === true ? ` ${INJECTED_FAILURE_NOTE}` : ""}${evidenceLinks(assertion)}`,
    ),
    ...(input.baseRunNote === undefined ? [] : [`- ${line(input.baseRunNote)}`]),
    ...(input.coverage === undefined ? [] : [`- ${line(input.coverage)}`]),
    ...(input.planCorrections ?? []).map(planCorrectionLine),
    ...(input.fakes ?? []).map(fakeLine),
    input.draft !== undefined && !input.draft.reviewed
      ? "- NOT PROVEN Independent review: this patch was not reviewed."
      : `- ${blocking === 0 ? "PASS" : "FAIL"} Independent review: ${input.reviewPasses} ` +
        `${input.reviewPasses === 1 ? "pass" : "passes"}, ${input.findings.length} ` +
        `${input.findings.length === 1 ? "finding" : "findings"}, ${blocking} blocking.`,
    // docs/specs/sayso-integration.md. Silence looks the same as no review.
    ...cleanSaysoLines(input.earlyReview).map((text) => `- PASS Sayso review: ${line(text)}`),
    // docs/specs/secret-in-patch.md. Every published patch passed the secret scan of the trusted checkout.
    `- PASS ${SECRET_SCAN_LINE}`,
  ];
};

/** A duration as a human reads it: hours and minutes, minutes and seconds, or seconds. */
const formatDuration = (milliseconds: number): string => {
  const seconds = Math.round(milliseconds / 1_000);
  const hours = Math.floor(seconds / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
  return `${seconds}s`;
};

/**
 * docs/specs/agent-session-usage-and-hangs.md. One line with the total cost, the tokens and the
 * model time. A session with no usage record is named, so a reader never takes a partial total
 * for the whole cost.
 */
/**
 * GitHub issue 90. The total with each token kind, by the labels of the run page. A cache read is
 * cheap and an uncached input is not, so a total alone hides what a run spent.
 */
const tokenLine = (usage: AgentUsageTotals): string => {
  const sum = (pick: (role: AgentUsageTotals["roles"][number]) => number): number =>
    usage.roles.reduce((total, role) => total + pick(role), 0);
  const count = (value: number): string => value.toLocaleString("en-US");
  const reasoning = sum((role) => role.reasoningTokens);
  const kinds = [
    `${count(sum((role) => role.inputTokens))} uncached input`,
    `${count(sum((role) => role.cacheReadTokens))} cache read`,
    `${count(sum((role) => role.cacheWriteTokens))} cache write`,
    `${count(sum((role) => role.outputTokens))} output`,
    ...(reasoning > 0 ? [`${count(reasoning)} reasoning`] : []),
  ];
  return `${count(usage.tokens)} tokens (${kinds.join(", ")})`;
};

export const agentUsageLine = (usage: AgentUsageTotals, waitedMs = 0): string => {
  const missing = usage.sessionsWithoutUsage;
  return [
    `**Agent usage:** $${usage.costUsd.toFixed(2)}`,
    tokenLine(usage),
    `${formatDuration(usage.modelTimeMs)} model time`,
    // DI-21.56. A wait for a run slot or a sandbox slot is not work, so it stands apart.
    ...(waitedMs >= 1_000 ? [`waited ${formatDuration(waitedMs)} for a free slot or an answer`] : []),
    ...(missing === 0 ? [] : [`${missing} ${missing === 1 ? "session" : "sessions"} without a usage record`]),
  ].join(" · ");
};

/** docs/specs/skill-registry.md. Each loaded skill with its source and version, and each proposal. */
export const skillLines = (input: ProofPackInput): string[] => {
  const lines: string[] = [];
  const loaded = input.skills ?? [];
  if (loaded.length > 0) {
    const named = loaded.map((skill) => {
      const label = `${skill.name}${skill.version === null ? "" : ` v${skill.version}`} (${skill.source})`;
      return openable(skill.url) ? `[${label}](${skill.url})` : label;
    });
    lines.push(`**Skills loaded:** ${named.join(", ")}`);
  }
  for (const proposal of input.skillProposals ?? []) {
    const target = proposal.source === "registry" ? "the skill registry" : "the organization skills repository";
    if (proposal.state === "submitted") {
      lines.push(
        `**Skill proposal:** ${proposal.name}, sent to ${target} for review` +
          (openable(proposal.url) ? `: ${proposal.url}` : "."),
      );
    } else {
      lines.push(
        `**Skill proposal:** ${proposal.name}, ${proposal.state === "refused" ? "refused by" : "not sent to"} ${target}: ` +
          line(proposal.reason ?? "no reason given"),
      );
    }
  }
  return lines;
};

/**
 * docs/specs/pr-review-merge-and-deploy.md, docs/specs/pr-feedback-loop.md. The PR follow-up section:
 * the commit and its contract revision, what started the run, and what happened to each finding:
 * fixed, or dropped with the reason.
 */
const followUpLines = (input: ProofPackInput): string[] => {
  const followUp = input.pullRequestFollowUp;
  if (followUp === undefined) return [];
  const fixed = followUp.kept.filter((finding) => finding.state === undefined);
  const kept = fixed.length;
  const others = followUp.kept.filter((finding) => finding.state !== undefined);
  const findings = (count: number) => `${String(count)} ${count === 1 ? "finding" : "findings"}`;
  const ciFailures = followUp.ciFailures ?? [];
  const dropped = followUp.droppedFindings;
  return [
    "### PR follow-up",
    "",
    `The commit \`${input.commitSha.slice(0, 7)}\` holds contract revision ${String(followUp.contractRevision)}.`,
    followUp.trigger === "human"
      ? `${line(followUp.startedBy)} decided on the pull request. Factoree followed each human decision, with no triage.`
      : followUp.trigger === "base"
        ? `Factoree brought the pull request current with ${line(followUp.startedBy)}, and the update conflicted or failed its check. ` +
          "This commit merges the new base into the branch."
        : followUp.trigger === "reviewer"
          ? `The PR reviewer ${line(followUp.startedBy)} failed its check. Factoree fixed ${findings(kept)} and dropped ${String(followUp.dropped)}.`
          : `The reviews of the head settled, and ${line(followUp.startedBy)} did not pass. Factoree fixed ${findings(kept)} of the review apps and dropped ${String(followUp.dropped)}.`,
    ...(followUp.trigger === "human" && (kept > 0 || followUp.dropped > 0)
      ? [`Factoree also triaged the review app findings of the same head: it fixed ${String(kept)} and dropped ${String(followUp.dropped)}.`]
      : []),
    ...(ciFailures.length === 0
      ? []
      : [`The CI ${ciFailures.length === 1 ? "check" : "checks"} ${ciFailures.map(line).join(", ")} failed on the head, and this commit repairs ${ciFailures.length === 1 ? "it" : "them"}.`]),
    ...fixed.map((finding) => `- Fixed at ${line(finding.evidence)}: ${line(finding.defect)} Rule: ${line(finding.rule)}.`),
    ...others.map((finding) =>
      finding.state === "withdrawn"
        ? `- Withdrawn by Sayso at ${line(finding.evidence)}: ${line(finding.defect)}`
        : `- Not closed by Sayso at ${line(finding.evidence)}: ${line(finding.defect)}`,
    ),
    ...(dropped ?? []).map((finding) => `- Dropped at ${line(finding.place)}: ${line(finding.reason)}`),
    ...(dropped === undefined && followUp.dropped > 0 ? ["Factoree answered each dropped finding on the pull request with the reason."] : []),
    "",
  ];
};

/** DI-21.122. One deploy result, as a human reads it. */
export const deployLine = (deploy: ProofPackDeploy): string => {
  if (deploy.state === "success") {
    return `- \`${line(deploy.environment)}\`: deployed at commit \`${deploy.sha.slice(0, 12)}\`.` + (openable(deploy.environmentUrl) ? ` ${deploy.environmentUrl}` : "");
  }
  const range = deploy.previousSha === null ? `up to \`${deploy.sha.slice(0, 12)}\`` : `\`${deploy.previousSha.slice(0, 12)}..${deploy.sha.slice(0, 12)}\``;
  return (
    `- \`${line(deploy.environment)}\`: the deploy of the commit range ${range} failed` +
    (openable(deploy.logUrl) ? `. Job log: ${deploy.logUrl}` : "") +
    (deploy.resolved ? ". A later deploy of this environment succeeded." : ".")
  );
};

/** docs/specs/pr-review-merge-and-deploy.md, DI-21.123. The section an amendment adds: the deploys of the merged change. */
export const afterPublicationLines = (after: ProofPackAfterPublication | undefined): string[] => {
  if (after === undefined) return [];
  return ["### After publication", "", ...(after.deploys.length === 0 ? ["Nothing yet.", ""] : ["**Deploys:**", ...after.deploys.map(deployLine), ""])];
};

const footer = (input: ProofPackInput, documentUrl: string | null): string =>
  [
    `Run ${input.runId}`,
    ...(input.autonomyLevel === undefined ? [] : [input.autonomyLevel]),
    `repairs ${input.repairCount} of ${input.repairLimit}`,
    documentUrl === null ? `${PROOF_PACK_DOCUMENT_NAME} not stored` : `[${PROOF_PACK_DOCUMENT_NAME}](${documentUrl})`,
  ].join(" · ");

/** docs/specs/openspec.md. The OpenSpec change of one target in the proof pack. */
export interface ProofPackOpenSpec {
  repository: string;
  change: string;
  archiveDate: string;
  scenarios: Array<{ capability: string; requirement: string; scenario: string; criterion: string }>;
}

/** docs/specs/openspec.md. One line per scenario, with the criterion of the frozen contract that proves it. */
const openSpecLines = (changes: ProofPackOpenSpec[]): string[] =>
  changes.length === 0
    ? []
    : [
        "### OpenSpec",
        "",
        ...changes.flatMap((change) => [
          `**${change.repository}:** \`openspec/changes/archive/${change.archiveDate}-${change.change}/\``,
          ...(change.scenarios.length === 0
            ? ["- No spec change."]
            : change.scenarios.map((entry) => `- \`${entry.capability}\` "${line(entry.requirement)}", scenario "${line(entry.scenario)}": proved by ${entry.criterion}`)),
          "",
        ]),
      ];

/** docs/specs/proof-pack-and-visual-evidence.md. The short body a human reads in Linear. */
export const renderProofPack = (input: ProofPackInput, documentUrl: string | null): string => {
  const attention = needsAttention(input);
  const eye = input.needsYourEye ?? [];
  const visual = visualSection(input);
  const description = line(input.changeDescription);
  return [
    "## Factoree delivery",
    "",
    ...(input.afterPublication === undefined ? [] : [`_Amended: ${line(input.afterPublication.amendedFor)}_`, ""]),
    `${input.draft === undefined ? "**Ready for human review.**" : `**Draft pull request. ${DRAFT_NOT_PROVEN}**`} ${line(input.workItem.title)}${
      input.workItem.url === null ? "" : ` (${input.workItem.url})`
    }`,
    "",
    description === "" ? "The Reviewer gave no description of the change." : `> ${description}`,
    "",
    "_The Reviewer's description of the change._",
    "",
    ...pullRequestLines(input),
    "**Preview:** the pull request preview link appears in this session's links when CI publishes it.",
    "",
    ...followUpLines(input),
    ...afterPublicationLines(input.afterPublication),
    "### Needs your attention",
    "",
    ...(attention.length === 0 ? ["Nothing."] : attention.map((item) => `- ${line(item)}`)),
    "",
    ...originalTestOutputLines(input.weakenedTests ?? []),
    ...(eye.length === 0
      ? []
      : [
          NEEDS_YOUR_EYE_HEADING,
          "",
          "Factoree does not check these. Look at each screenshot and judge it yourself.",
          "",
          ...eye.map(needsYourEyeLine),
          "",
        ]),
    "### Visual evidence",
    "",
    ...(visual.length === 0 ? ["None captured."] : visual),
    "",
    "### Checks",
    "",
    ...checkLines(input),
    "",
    ...openSpecLines(input.openSpec ?? []),
    ...(input.agentUsage === undefined || input.agentUsage.roles.length === 0 ? [] : [agentUsageLine(input.agentUsage, input.waitedMs ?? 0), ""]),
    ...(input.sandboxProvider === undefined || input.sandboxProvider === null ? [] : [`**Sandbox provider:** ${input.sandboxProvider}`, ""]),
    ...(skillLines(input).length === 0 ? [] : [...skillLines(input), ""]),
    "---",
    "",
    footer(input, documentUrl),
    "",
  ].join("\n");
};

/** The identity of one Proof Pack body. The Run row records it, so its existence is provable. */
export const hashProofPack = (body: string): string =>
  createHash("sha256").update(body, "utf8").digest("hex");
