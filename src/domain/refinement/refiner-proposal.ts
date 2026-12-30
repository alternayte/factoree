import { holdsQuote } from "~/domain/context/quote.js";
import { z } from "zod";
import type { ValidationCriterion } from "~/domain/validation/validation-contract-builder.js";
import { VALIDATION_METHODS, type ValidationMethod } from "~/domain/validation/validation-contract.js";
import type { FactoreeDecision } from "~/domain/runs/factoree-decision.js";
import type { MissingHost } from "~/domain/runs/egress.js";
import type { ForYourEyeCriterion } from "~/domain/validation/for-your-eye.js";
import type { TargetEdge } from "~/domain/runs/merge-order.js";
import { isPreviewRelativePath } from "~/domain/validation/preview-url.js";
import { COMMIT_TYPES, type CommitType } from "~/domain/publishing/commit-types.js";
import { SPEC_CHANGES_SCHEMA_LINE, specChangeProposalSchema } from "~/domain/openspec/spec-change.js";

/**
 * docs/specs/egress-honesty-and-issue-status.md, DI-21.47. One host the work needs and the sandbox
 * does not reach. The implementer result file holds the same shape.
 */
export const missingHostSchema = z.object({ host: z.string().min(1), reason: z.string() }).strict();

/** Issue #39, DI-21.66. The criteria cap of a Product that sets none. */
export const DEFAULT_REFINER_CRITERIA_LIMIT = 20;
/** Issue #39. The bounds of the Product setting `refinerCriteriaLimit`. */
export const REFINER_CRITERIA_LIMIT_MIN = 1;
export const REFINER_CRITERIA_LIMIT_MAX = 50;
/** The questions cap. No setting changes it. */
export const REFINER_QUESTIONS_LIMIT = 5;
/** docs/specs/change-sets.md, DI-21.139. The caps of the proposed targets and edges. */
export const REFINER_TARGETS_LIMIT = 10;
export const REFINER_EDGES_LIMIT = 20;
/** docs/specs/context-authority-and-cited-conflicts.md. The most conflicts one proposal reports. */
export const REFINER_CONFLICTS_LIMIT = 5;
/** DI-21.215. The most decision answers a proposal holds: the most decisions one PR follow-up run carries. */
export const REFINER_DECISION_ANSWERS_LIMIT = 50;
/** docs/specs/refiner-context-search.md. The most documents one proposal selects: the read cap of a session. */
export const REFINER_CONTEXT_LIMIT = 30;

/**
 * docs/specs/refiner-agent.md. The refiner writes one proposal file. It is data, never code, and
 * the gate below decides what of it reaches the Validation Contract. P-01: the refiner proposes,
 * Factoree decides. Issue #39, DI-21.66: the Product sets the criteria cap.
 */
const proposalSchemaOf = (criteriaLimit: number) =>
  z
    .object({
      criteria: z
        .array(
          z
            .object({
              statement: z.string().min(1),
              // docs/specs/own-proposals-and-parallel-runs.md. "stated": the ticket says it. "implied":
              // one ticket sentence directly implies it. "new": it adds behaviour no sentence implies.
              origin: z.enum(["stated", "implied", "new"]),
              // The exact ticket sentence the criterion restates or follows from, or null for a new one.
              quote: z.string().nullable(),
              method: z.enum(VALIDATION_METHODS),
              // What runs the check: a command, a test path, "METHOD /path", or a browser route.
              target: z.string().nullable(),
              // docs/specs/proof-pack-and-visual-evidence.md. True when the ticket names a page, a
              // screen or a UI element. An older proposal without the field is not visible.
              visible: z.boolean().default(false),
              // docs/specs/proof-without-a-page.md. Whether the check must fail or pass at the base
              // SHA, before any code exists. A proposal without it freezes no prediction (DI-21.330).
              onBase: z.enum(["fails", "passes"]).optional(),
              // docs/specs/pr-comments.md, DI-21.454. The keys of the human decisions the criterion comes
              // from. An older proposal, and a run with no human decision, names none.
              decisions: z.array(z.string().min(1)).max(REFINER_DECISION_ANSWERS_LIMIT).default([]),
            })
            .strict(),
        )
        .max(criteriaLimit),
      // A decision the refiner needs that the ticket leaves open, with the answer it proposes and why.
      // Factoree takes the proposal and records it. A human corrects it in the review.
      questions: z
        .array(
          z
            .object({
              question: z.string().min(1),
              proposal: z.string().min(1),
              reason: z.string().min(1),
              // docs/specs/missing-facts.md. The exact ticket sentence that needs a fact only a person
              // has, or null for a decision Factoree can take. An older proposal names none.
              missingFact: z.string().nullable().default(null),
            })
            .strict(),
        )
        .max(REFINER_QUESTIONS_LIMIT),
      patterns: z.array(z.string().min(1)).max(20),
      // docs/specs/egress-honesty-and-issue-status.md. The hosts the work needs and the sandbox does
      // not reach. An older proposal without the field names none.
      missingHosts: z.array(missingHostSchema).max(20).default([]),
      // docs/specs/change-sets.md, DI-21.139. Each other repository of the product the change needs,
      // with the file and line in it that needs the change. An older proposal names none.
      targets: z
        .array(
          z
            .object({ repository: z.string().min(1), file: z.string().min(1), line: z.number().int().min(1), reason: z.string().min(1) })
            .strict(),
        )
        .max(REFINER_TARGETS_LIMIT)
        .default([]),
      // Each provider-to-consumer edge between two targets, with the file and line in the consumer
      // that calls the provider.
      edges: z
        .array(
          z.object({ provider: z.string().min(1), consumer: z.string().min(1), file: z.string().min(1), line: z.number().int().min(1) }).strict(),
        )
        .max(REFINER_EDGES_LIMIT)
        .default([]),
      // docs/specs/context-authority-and-cited-conflicts.md. Two context items that disagree, each
      // with a passage quoted from it. The context resolver checks each quote against the pinned
      // content. An older proposal names none.
      conflicts: z
        .array(
          z
            .object({
              subject: z.string().min(1),
              left: z.object({ item: z.string().min(1), quote: z.string().min(1) }).strict(),
              right: z.object({ item: z.string().min(1), quote: z.string().min(1) }).strict(),
            })
            .strict(),
        )
        .default([])
        // More reports than the limit never fail a proposal. Factoree checks the first ones only.
        .transform((conflicts) => conflicts.slice(0, REFINER_CONFLICTS_LIMIT)),
      // docs/specs/pr-feedback-loop.md, DI-21.215. One entry per human decision of a PR follow-up
      // run: whether it asks for a change, and the answer to a question. An older proposal, and a
      // run with no human decision, names none.
      decisionAnswers: z
        .array(z.object({ key: z.string().min(1), changeRequested: z.boolean(), answer: z.string() }).strict())
        .max(REFINER_DECISION_ANSWERS_LIMIT)
        .default([]),
      // docs/specs/outside-failures.md. The failed CI checks that no change repairs, each with the line of
      // its output that states the cause. An older proposal names none.
      outsideFailures: z.array(z.object({ key: z.string().min(1), quote: z.string() }).strict()).max(100).default([]),
      // docs/specs/refiner-context-search.md. The documents the implementer needs, each a ref the
      // refiner read through the context gateway, with why. Factoree freezes only a ref it recorded.
      context: z
        .array(z.object({ ref: z.string().min(1), reason: z.string().min(1) }).strict())
        .default([])
        // More entries than the limit never fail a proposal. Factoree takes the first ones only.
        .transform((entries) => entries.slice(0, REFINER_CONTEXT_LIMIT)),
      // docs/specs/commit-format.md. The change type of the commit subject, with the ticket sentence
      // it follows from. Null when the repository asks for none, and in an older proposal.
      commitType: z.object({ type: z.enum(COMMIT_TYPES), quote: z.string() }).strict().nullable().default(null),
      // docs/specs/openspec.md. The spec deltas of each OpenSpec repository, as data. Factoree's gate
      // decides what freezes, and Factoree renders the files. An older proposal names none.
      specChanges: z.array(specChangeProposalSchema).max(REFINER_TARGETS_LIMIT).default([]),
    })
    .strict();

export type RefinerProposal = z.infer<ReturnType<typeof proposalSchemaOf>>;

/** One capped list of a proposal over its cap: how many items it holds, and the cap. */
export interface ProposalCount {
  count: number;
  limit: number;
}

/**
 * Issue #39, DI-21.66. A proposal whose only schema faults are too many criteria, too many
 * questions, or both. Each field is null when that list is within its cap.
 */
export interface ProposalOverLimit {
  criteria: ProposalCount | null;
  questions: ProposalCount | null;
}

export class RefinerProposalError extends Error {
  /** Set when the only schema faults are the criteria or questions caps. */
  readonly overLimit: ProposalOverLimit | null;

  constructor(message: string, overLimit: ProposalOverLimit | null = null) {
    super(message);
    this.name = "RefinerProposalError";
    this.overLimit = overLimit;
  }
}

const CAPPED_LISTS = ["criteria", "questions"] as const;

/** The over-limit lists, or null when any schema fault is something other than a capped list. */
const overLimitOf = (json: unknown, issues: readonly z.core.$ZodIssue[]): ProposalOverLimit | null => {
  const over: ProposalOverLimit = { criteria: null, questions: null };
  for (const issue of issues) {
    const list = issue.path.length === 1 ? CAPPED_LISTS.find((name) => name === issue.path[0]) : undefined;
    if (issue.code !== "too_big" || issue.origin !== "array" || list === undefined) return null;
    const value = (json as Record<string, unknown>)[list];
    over[list] = { count: Array.isArray(value) ? value.length : 0, limit: Number(issue.maximum) };
  }
  return over.criteria === null && over.questions === null ? null : over;
};

export const parseRefinerProposal = (text: string, criteriaLimit = DEFAULT_REFINER_CRITERIA_LIMIT): RefinerProposal => {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new RefinerProposalError("the refiner proposal is not JSON");
  }
  const parsed = proposalSchemaOf(criteriaLimit).safeParse(json);
  if (!parsed.success) {
    throw new RefinerProposalError(
      `the refiner proposal does not match the schema: ${parsed.error.message}`,
      overLimitOf(json, parsed.error.issues),
    );
  }
  return parsed.data;
};

/** Issue #39. The over-limit lists of a proposal text, or null when it parses or fails otherwise. */
export const proposalOverLimitOf = (text: string, criteriaLimit: number): ProposalOverLimit | null => {
  try {
    parseRefinerProposal(text, criteriaLimit);
    return null;
  } catch (error) {
    return error instanceof RefinerProposalError ? error.overLimit : null;
  }
};

/**
 * Issue #39, DI-21.66. The failure message of a Run whose proposal stays over a cap after the one
 * correction round. The human acts on it, so it names the cap and the way out, not the schema.
 */
export const overLimitMessage = (over: ProposalOverLimit): string =>
  over.criteria !== null
    ? `The Work Item needs more than ${String(over.criteria.limit)} acceptance criteria, the limit of this product. ` +
      "Split it into smaller issues, or raise the refiner criteria limit on the product page. Factoree published nothing."
    : `The Work Item leaves more than ${String(over.questions?.limit ?? REFINER_QUESTIONS_LIMIT)} decisions open, the limit of the Refiner. ` +
      "Split it into smaller issues, or answer the open decisions in the issue. Factoree published nothing.";

/** The schema text the refiner prompt shows, so the prompt and the parser cannot drift. */
export const REFINER_PROPOSAL_SCHEMA = [
  "{",
  '  "criteria": [{ "statement": string, "origin": "stated" | "implied" | "new", "quote": string | null, "method": "command" | "test" | "http" | "browser" | "code_review" | "manual", "target": string | null, "visible": boolean, "onBase": "fails" | "passes", "decisions": [string] }],',
  '  "questions": [{ "question": string, "proposal": string, "reason": string, "missingFact": string | null }],',
  '  "patterns": [string],',
  '  "missingHosts": [{ "host": string, "reason": string }],',
  '  "targets": [{ "repository": string, "file": string, "line": number, "reason": string }],',
  '  "edges": [{ "provider": string, "consumer": string, "file": string, "line": number }],',
  '  "conflicts": [{ "subject": string, "left": { "item": string, "quote": string }, "right": { "item": string, "quote": string } }],',
  '  "decisionAnswers": [{ "key": string, "changeRequested": boolean, "answer": string }],',
  '  "outsideFailures": [{ "key": string, "quote": string }],',
  '  "context": [{ "ref": string, "reason": string }],',
  `  "commitType": { "type": ${COMMIT_TYPES.map((type) => `"${type}"`).join(" | ")}, "quote": string } | null,`,
  SPEC_CHANGES_SCHEMA_LINE,
  "}",
].join("\n");

const HTTP_TARGET = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) \/\S*$/;

/** A target that names something runnable for its method. Otherwise the method is not executable. */
const runnable = (method: ValidationMethod, target: string | null): boolean => {
  if (target === null || target.trim() === "") return false;
  const value = target.trim();
  if (method === "http") return HTTP_TARGET.test(value);
  if (method === "browser") return value.startsWith("/");
  return method === "command" || method === "test";
};

/** DI-21.738. The `command` targets of a proposal that are shell text. A probe target names a probe, so no shell reads it. */
export const shellTargetsOf = (proposal: Pick<RefinerProposal, "criteria">): string[] => [
  ...new Set(proposal.criteria.filter((criterion) => criterion.method === "command").map((criterion) => (criterion.target ?? "").trim()).filter((target) => target !== "" && !target.startsWith("probe "))),
];

export interface GatedRefinement {
  /**
   * Criteria that freeze: each stated one whose quote the ticket holds, and each implied one whose
   * cited sentence the ticket holds. An implied criterion carries the source "implied by: <quote>".
   */
  accepted: ValidationCriterion[];
  /** The implied criteria among `accepted`. The proof pack lists each one for the reviewer. */
  implied: ValidationCriterion[];
  /**
   * Criteria that add behaviour no ticket sentence implies, or whose quote the ticket does not
   * hold. §7 forbids invented product behaviour, so they never freeze, and nobody is asked.
   */
  notBuilt: string[];
  /** The refiner's open decisions, each with the answer Factoree takes. */
  questions: RefinerProposal["questions"];
  /**
   * Criteria no automated check can prove: `manual`, `code_review`, or a target that does not
   * run. They never freeze, because the workflow ends a Run that holds one, and the independent
   * Reviewer still reads the code. A by-eye criterion is not among them.
   */
  unverifiable: string[];
  /**
   * docs/specs/by-eye-criteria-and-selector-recheck.md. Each cited `manual`, `visible` criterion
   * whose target is a page route. It never freezes, it is not dropped, and it is no visual
   * evidence gap: Factoree captures a screenshot of the route for the human.
   */
  forYourEye: ForYourEyeCriterion[];
  /**
   * docs/specs/requirements-without-a-check.md. Each criterion of the ticket that no check
   * proves: the by-eye ones and the unverifiable ones, in the order of the proposal. The implementer
   * and the reviewer get them.
   */
  unchecked: string[];
  /**
   * docs/specs/proof-pack-and-visual-evidence.md. Why a visible criterion has no visual evidence,
   * or null when every visible criterion has a browser check. The Proof Pack lists it under
   * "Needs your attention".
   */
  visualEvidenceGap: string | null;
  /** DI-21.47. The hosts the refiner named. The activity drops the ones the allow list holds. */
  missingHosts: MissingHost[];
  /**
   * docs/specs/pr-comments.md, DI-21.454. Each criterion that names a human decision, with what the
   * gate did with it. Empty when no criterion names one.
   */
  decisionCriteria: DecisionCriterion[];
}

/** DI-21.454. One criterion that cites human decisions, and its fate at the gate. */
export interface DecisionCriterion {
  statement: string;
  /** The keys of the decisions the criterion cites. */
  decisions: string[];
  /** frozen: it is in the contract. not_built: a new criterion. unverifiable: no check proves it. for_your_eye: a human judges it. */
  fate: "frozen" | "not_built" | "unverifiable" | "for_your_eye";
}

/** What the gate knows about the repository. */
export interface GateRepository {
  /** True when `.factoree/config.yaml` holds an enabled `preview` block. */
  previewConfigured: boolean;
}

/**
 * docs/specs/refiner-agent.md and docs/specs/own-proposals-and-parallel-runs.md. The deterministic
 * gate. A stated or implied criterion freezes only when its quote appears in the ticket text, and
 * only with a runnable target. A new criterion, or one whose quote the ticket does not hold, is
 * not built. A cited `manual` criterion that is `visible` with a page route is for your eye
 * (docs/specs/by-eye-criteria-and-selector-recheck.md). Any other one without a runnable target,
 * or with the method `manual` or `code_review`, is unverifiable and does not freeze.
 */
export const gateRefinerProposal = (
  proposal: RefinerProposal,
  ticketText: string,
  repository: GateRepository,
  /** DI-21.738. The `command` targets that the shell of the sandbox cannot parse. None of them runs. */
  unparseable: ReadonlySet<string> = new Set(),
): GatedRefinement => {
  const accepted: ValidationCriterion[] = [];
  const implied: ValidationCriterion[] = [];
  const notBuilt: string[] = [];
  const unproven: string[] = [];
  const unverifiable: string[] = [];
  const forYourEye: ForYourEyeCriterion[] = [];
  const unchecked: string[] = [];
  const decisionCriteria: DecisionCriterion[] = [];
  proposal.criteria.forEach((criterion, index) => {
    const statement = criterion.statement.trim();
    const quote = criterion.quote === null ? "" : criterion.quote.trim();
    const cited = holdsQuote(ticketText, quote);
    // DI-21.454. Each decision key once, in the order the refiner named them.
    const decisions = [...new Set((criterion.decisions ?? []).map((key) => key.trim()).filter((key) => key !== ""))];
    const fate = (value: DecisionCriterion["fate"]) => {
      if (decisions.length > 0) decisionCriteria.push({ statement, decisions, fate: value });
    };
    if (criterion.origin === "new" || !cited) {
      notBuilt.push(statement);
      fate("not_built");
      return;
    }
    // docs/specs/by-eye-criteria-and-selector-recheck.md. No automated check can judge a look,
    // so the criterion reaches the human with a screenshot of its page instead.
    const route = criterion.target === null ? "" : criterion.target.trim();
    if (criterion.method === "manual" && criterion.visible && isPreviewRelativePath(route)) {
      forYourEye.push({ id: `AC-R${String(index + 1)}`, statement, route });
      unchecked.push(statement);
      fate("for_your_eye");
      return;
    }
    if (!runnable(criterion.method, criterion.target) || (criterion.method === "command" && unparseable.has(route))) {
      unverifiable.push(statement);
      unchecked.push(statement);
      if (criterion.visible) unproven.push(statement);
      fate("unverifiable");
      return;
    }
    const method: ValidationMethod = criterion.method;
    const target = criterion.target === null ? null : criterion.target.trim();
    const gated: ValidationCriterion = {
      id: `AC-R${String(index + 1)}`,
      statement,
      source: criterion.origin === "implied" ? `implied by: ${quote}` : "ticket:quote",
      method,
      ...(target === null ? {} : { target }),
      ...(criterion.onBase === undefined ? {} : { onBase: criterion.onBase }),
      ...(decisions.length === 0 ? {} : { decisions }),
    };
    accepted.push(gated);
    fate("frozen");
    if (criterion.origin === "implied") implied.push(gated);
    if (criterion.visible && method !== "browser") unproven.push(gated.statement);
  });
  return {
    accepted,
    implied,
    notBuilt,
    questions: proposal.questions,
    unverifiable,
    forYourEye,
    unchecked,
    visualEvidenceGap: visualEvidenceGapOf(unproven, repository),
    missingHosts: proposal.missingHosts,
    decisionCriteria,
  };
};

/**
 * docs/specs/proof-pack-and-visual-evidence.md. A visible criterion needs a browser assertion,
 * because a browser assertion captures a screenshot. A visible change must not pass on unit tests
 * alone unless a human accepts the gap.
 */
const visualEvidenceGapOf = (unproven: string[], repository: GateRepository): string | null => {
  if (unproven.length === 0) return null;
  const reason = repository.previewConfigured
    ? "no browser check proves it"
    : "the repository has no preview";
  return `No visual evidence for ${unproven.map((statement) => `"${statement}"`).join(", ")}: ${reason}.`;
};


/** An agent sentence without its closing period, so the joined sentence ends with exactly one. */
const bare = (text: string): string => text.trim().replace(/[.\s]+$/, "");

/**
 * docs/specs/own-proposals-and-parallel-runs.md. Every proposal of the gate is determined, so
 * Factoree takes each one, and none reaches a human as a question. Each becomes one decision with
 * its reason, in the order a reviewer reads them.
 */
export const refinementDecisions = (gated: GatedRefinement): FactoreeDecision[] => [
  ...gated.implied.map((criterion): FactoreeDecision => ({
    kind: "criterion",
    statement: `added the implied criterion "${bare(criterion.statement)}"`,
    reason: `the ticket says "${bare(criterion.source.replace(/^implied by: /, ""))}"`,
  })),
  ...gated.notBuilt.map((statement): FactoreeDecision => ({
    kind: "not_built",
    statement: `did not build "${bare(statement)}"`,
    reason: "no ticket sentence states or implies it, and Factoree must not invent product behaviour",
  })),
  ...gated.unverifiable.map((statement): FactoreeDecision => ({
    kind: "dropped",
    statement: `froze no check for "${bare(statement)}"`,
    reason: "no automated check can prove it, so the implementer and the reviewer got it as a requirement",
  })),
  ...gated.questions.map((question): FactoreeDecision => ({
    kind: "refiner",
    statement: `answered "${bare(question.question)}" with "${bare(question.proposal)}"`,
    reason: bare(question.reason),
  })),
  ...(gated.visualEvidenceGap === null
    ? []
    : [
        {
          kind: "visual_evidence",
          statement: "proceeded with no screenshot",
          reason: `${bare(gated.visualEvidenceGap)}, and the other checks still prove the change`,
        } satisfies FactoreeDecision,
      ]),
];


/** docs/specs/change-sets.md. One repository the refiner read through `clone_sibling`. */
export interface SiblingRead {
  repository: string;
  /** The default-branch head SHA the clone read, which the `sibling_read` evidence records. */
  commitSha: string;
}

/** docs/specs/change-sets.md, DI-21.139. A target the gate accepts, at the SHA the refiner read. */
export interface AddedTarget {
  repository: string;
  file: string;
  line: number;
  reason: string;
  commitSha: string;
  /** The determined proposal Factoree records once the target joins the run. */
  decision: FactoreeDecision;
}

export interface GatedTargets {
  added: AddedTarget[];
  edges: TargetEdge[];
  /** Each proposed target or edge the gate refused, with its reason. */
  refused: FactoreeDecision[];
}

/**
 * The cited line of a file of one repository, or null when the repository is not checked out, the
 * file is not in it, or the file holds no such line.
 */
export type CitedLine = (repository: string, file: string, line: number) => string | null;

/** The citation key the activity reads before the gate runs. */
export const citationKey = (repository: string, file: string, line: number): string => `${repository.toLowerCase()}\n${file}\n${String(line)}`;

const quoteOf = (text: string): string => {
  const trimmed = text.trim().replace(/\s+/g, " ");
  return trimmed.length > 120 ? `${trimmed.slice(0, 117)}...` : trimmed;
};

/**
 * docs/specs/change-sets.md, DI-21.139. The deterministic gate of the proposed targets and edges.
 * A target joins only when it is a repository of the product that the refiner read, and its cited
 * line exists in that clone: a determined proposal, so nobody is asked. An edge joins only when
 * both ends are targets after the additions, and its cited line exists in the consumer. Every
 * other proposal is refused with its reason. Names match without case and keep the product name.
 */
export const gateTargetProposals = (
  proposal: Pick<RefinerProposal, "targets" | "edges">,
  context: { targets: readonly string[]; siblings: readonly SiblingRead[]; cited: CitedLine },
): GatedTargets => {
  const canonical = (name: string, among: readonly string[]): string | undefined =>
    among.find((candidate) => candidate.toLowerCase() === name.trim().toLowerCase());
  const added: AddedTarget[] = [];
  const refused: FactoreeDecision[] = [];
  const siblingNames = context.siblings.map((sibling) => sibling.repository);
  for (const target of proposal.targets) {
    const name = target.repository.trim();
    if (canonical(name, [...context.targets, ...added.map((entry) => entry.repository)]) !== undefined) continue;
    const repository = canonical(name, siblingNames);
    const sibling = context.siblings.find((entry) => entry.repository === repository);
    if (repository === undefined || sibling === undefined) {
      refused.push({
        kind: "target",
        statement: `did not add ${name} as a target`,
        reason: "it is no repository of the product that the refiner read, and a run changes only repositories of its product",
      });
      continue;
    }
    const line = context.cited(repository, target.file, target.line);
    if (line === null) {
      refused.push({
        kind: "target",
        statement: `did not add ${repository} as a target`,
        reason: `the refiner cited ${target.file} line ${String(target.line)}, and ${repository} at ${sibling.commitSha.slice(0, 7)} holds no such line`,
      });
      continue;
    }
    added.push({
      repository,
      file: target.file,
      line: target.line,
      reason: bare(target.reason),
      commitSha: sibling.commitSha,
      decision: {
        kind: "target",
        statement: `added ${repository} as a target at ${sibling.commitSha.slice(0, 7)}`,
        reason: `${target.file} line ${String(target.line)} ("${quoteOf(line)}") needs the change: ${bare(target.reason)}`,
      },
    });
  }
  const set = [...context.targets, ...added.map((entry) => entry.repository)];
  const edges: TargetEdge[] = [];
  for (const edge of proposal.edges) {
    const provider = canonical(edge.provider, set);
    const consumer = canonical(edge.consumer, set);
    const named = `${edge.provider.trim()} to ${edge.consumer.trim()}`;
    if (provider === undefined || consumer === undefined || provider === consumer) {
      refused.push({
        kind: "merge_order",
        statement: `did not record the edge from ${named}`,
        reason: "an edge joins two different targets of the run",
      });
      continue;
    }
    if (edges.some((known) => known.provider === provider && known.consumer === consumer)) continue;
    if (context.cited(consumer, edge.file, edge.line) === null) {
      refused.push({
        kind: "merge_order",
        statement: `did not record the edge from ${provider} to ${consumer}`,
        reason: `the refiner cited ${edge.file} line ${String(edge.line)} in ${consumer}, and it holds no such line`,
      });
      continue;
    }
    edges.push({ provider, consumer, file: edge.file, line: edge.line });
  }
  return { added, edges, refused };
};

/** docs/specs/pr-feedback-loop.md, DI-21.215. The refiner's reading of one human decision. */
export interface DecisionAnswer {
  key: string;
  /** True when the decision asks for a change of the code or its behaviour. */
  changeRequested: boolean;
  /** The answer to a question, with files and lines. Empty for a change request. */
  answer: string;
}

/**
 * DI-21.215. The answers the gate keeps: one per decision key the run carries, the first one of a
 * repeated key. A decision the refiner did not answer, or answered with an empty text as a
 * question, counts as a change request, so a misread never drops a change a human asked for.
 */
export const gateDecisionAnswers = (answers: readonly DecisionAnswer[], keys: readonly string[]): DecisionAnswer[] => {
  const byKey = new Map<string, DecisionAnswer>();
  for (const answer of answers) if (!byKey.has(answer.key)) byKey.set(answer.key, answer);
  return keys.map((key) => {
    const answer = byKey.get(key);
    if (answer === undefined) return { key, changeRequested: true, answer: "" };
    const text = answer.answer.trim();
    return { key, changeRequested: answer.changeRequested || text === "", answer: text };
  });
};


/** docs/specs/commit-format.md. The Linear labels that decide the type before any ticket sentence. */
const LABEL_TYPES: ReadonlyArray<{ label: string; type: CommitType }> = [
  { label: "bug", type: "fix" },
  { label: "feature", type: "feat" },
];

/** The type that freezes for the commit subject, and the decision that records why. */
export interface GatedCommitType {
  type: CommitType;
  decision: FactoreeDecision;
}

/**
 * docs/specs/commit-format.md. The change type is a determined proposal. A Linear label rule comes
 * first: Bug gives `fix`, Feature gives `feat`. Otherwise the refiner's type freezes when the ticket
 * holds its quote. With neither, the type is `chore`, which starts no release, and the decision says
 * so, so a human sets the title before the merge.
 */
export const gateCommitType = (
  proposed: RefinerProposal["commitType"],
  labels: readonly string[],
  ticketText: string,
): GatedCommitType => {
  const named = new Set(labels.map((label) => label.trim().toLowerCase()));
  const rule = LABEL_TYPES.find((entry) => named.has(entry.label));
  if (rule !== undefined) {
    const label = labels.find((entry) => entry.trim().toLowerCase() === rule.label)?.trim() ?? rule.label;
    return {
      type: rule.type,
      decision: { kind: "commit_type", statement: `chose the commit type "${rule.type}"`, reason: `the Linear issue has the label "${label}"` },
    };
  }
  const quote = proposed === null ? "" : proposed.quote.trim();
  if (proposed !== null && holdsQuote(ticketText, quote)) {
    return {
      type: proposed.type,
      decision: { kind: "commit_type", statement: `chose the commit type "${proposed.type}"`, reason: `the ticket says "${bare(quote)}"` },
    };
  }
  return {
    type: "chore",
    decision: {
      kind: "commit_type",
      statement: 'chose the commit type "chore"',
      reason:
        proposed === null
          ? "the refiner proposed no type and no label decides one, and chore starts no release, so a human sets the type in the title before the merge"
          : `the ticket does not hold the sentence the refiner cited for "${proposed.type}", and chore starts no release, so a human sets the type in the title before the merge`,
    },
  };
};
