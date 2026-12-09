import { createHash } from "node:crypto";
import type { RecordedDecision } from "~/domain/refinement/refinement-engine.js";
import type { CheckedConflict, ConflictReport, ContextConflictRecord, DroppedConflict, SelectedContextItem } from "./conflicts.js";
import { conflictsOf, firstUnresolved, normalizeQuote, pairOfReport } from "./conflicts.js";
import type {
  ContextCandidate,
  ContextClassification,
  RepositoryRef,
  WorkItemContextContent,
} from "./context-source.js";
import type { ContextSourceRegistry } from "./context-source-registry.js";
import type { RepositoryContextConfiguration } from "./repository-context-configuration.js";
import type { ContextContract } from "./context-contract.js";
import {
  CONTEXT_CONTRACT_VERSION,
  CONTEXT_REQUIRED_MAX_BYTES,
  CONTEXT_REQUIRED_MAX_ITEMS,
  hashContextContract,
  renderContextContract,
  validateContextContract,
} from "./context-contract.js";
import { topicsIn, topicsOf } from "./topics.js";

import { linearDecisionRef } from "./decision-ref.js";
import { hitOfCandidate, type ContextGatewayHit, type SelectedGatewayContext } from "./context-gateway.js";
import { RESERVED_CONTEXT_SOURCE_IDS } from "./context-source-configuration.js";
import { DISCOVERY_PRIORITY } from "./context-source.js";

/** docs/specs/refiner-context-search.md. The most context suggestions the refiner prompt lists. */
export const MAX_CONTEXT_SUGGESTIONS = 20;

/** A source a product configured, as opposed to the Linear and repository sources every run has. */
const isConfiguredSource = (sourceId: string): boolean => !(RESERVED_CONTEXT_SOURCE_IDS as readonly string[]).includes(sourceId);

export interface ResolveContextInput {
  runId: string;
  goal: string;
  acceptanceCriteria: string[];
  primaryRepository: RepositoryRef;
  referenceRepositories: RepositoryRef[];
  /** docs/specs/change-sets.md. The other targets of a change set. Absent for one target. */
  targetRepositories?: RepositoryRef[];
  workItemReferences: string[];
  decisions: RecordedDecision[];
  /** The sources of this Run. SDD section 53 makes the list per Project. */
  sources: ContextSourceRegistry;
  contextConfiguration: RepositoryContextConfiguration;
  /** docs/specs/work-item-images-and-links.md. Absent for a run that read none. */
  workItemContent?: WorkItemContextContent;
  /**
   * docs/specs/context-authority-and-cited-conflicts.md. The conflicts the refiner reported. Absent
   * before the refiner ran. Each one is a claim the resolver checks against the pinned content.
   */
  conflictReports?: ConflictReport[];
  /**
   * docs/specs/refiner-context-search.md. The documents the refiner selected and the context gateway
   * read. Absent before the refiner ran. Each freezes once its content still hashes to the read.
   */
  selectedContext?: SelectedGatewayContext[];
  /**
   * docs/specs/sandbox-url.md. True when the work sprite could not reach the context gateway: the
   * keyword hits of the configured sources freeze as they did before the gateway, within the budget.
   */
  freezeSuggestions?: boolean;
}

export interface ResolvedContext {
  contract: ContextContract;
  /** SDD section 21 requires immutability. This hash is the identity of the contract. */
  sha256: string;
  /** The human-readable contract. It reaches Linear and the Implementer prompt. */
  document: string;
  pinned: {
    primary: { slug: string; sha: string };
    references: Array<{ slug: string; sha: string }>;
    /** docs/specs/change-sets.md. The other targets of a change set, in input order. */
    targets: Array<{ slug: string; sha: string }>;
  };
  /** SDD section 23. A non-null value means implementation must not start. */
  unresolvedConflict: ContextConflictRecord | null;
  /** The reports the resolver dropped, each with its reason. The caller logs them. */
  droppedReports: DroppedConflict[];
  /**
   * docs/specs/refiner-context-search.md. The upfront hits of the configured sources, which the
   * refiner prompt lists. They never freeze by themselves.
   */
  suggestions: ContextGatewayHit[];
  /** docs/specs/refiner-context-search.md. True when a configured source of the run can search. */
  searchable: boolean;
}

/**
 * A total order over candidates. SDD section 18 ranks the discovery rules, so the rule decides
 * first. A candidate that carries more Work Item topics is more relevant, so it decides second.
 * The reference decides last, so the order never depends on the order a source returned.
 */
const compareCandidates = (a: ContextCandidate, b: ContextCandidate): number => {
  if (a.priority !== b.priority) return a.priority - b.priority;
  if (a.topics.length !== b.topics.length) return b.topics.length - a.topics.length;
  return a.reference.ref < b.reference.ref ? -1 : a.reference.ref > b.reference.ref ? 1 : 0;
};

const mergeTopics = (left: string[], right: string[]): string[] =>
  [...new Set([...left, ...right])].sort();

/** `new URL(url).host` inside a `try`, and `null` on a failure. */
const hostOf = (url: string): string | null => {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
};

/**
 * SDD section 20 and DI-5.7. A repository a source discovers becomes a real
 * reference repository of the Run, with an explicit SHA, so the checkout and the Context
 * Contract name the same commit. Each one costs a mirror clone, so the count is bounded.
 */
export const MAX_AUTOMATIC_REFERENCE_REPOSITORIES = 3;

/**
 * SDD section 14 names this module `ContextResolver`. SDD section 18 gives it the discovery
 * priority. SDD section 21 gives it the contract shape and the classification. SDD section 22
 * gives it the authority ladders. SDD section 23 gives it the conflict model.
 */
export class ContextResolver {
  async resolve(input: ResolveContextInput): Promise<ResolvedContext> {
    const topics = topicsOf({ goal: input.goal, acceptanceCriteria: input.acceptanceCriteria });
    const request = {
      runId: input.runId,
      goal: input.goal,
      topics,
      primaryRepository: input.primaryRepository,
      referenceRepositories: input.referenceRepositories,
      ...(input.targetRepositories === undefined || input.targetRepositories.length === 0 ? {} : { targetRepositories: input.targetRepositories }),
      workItemReferences: input.workItemReferences,
      decisions: input.decisions,
      contextConfiguration: input.contextConfiguration,
      ...(input.workItemContent === undefined ? {} : { workItemContent: input.workItemContent }),
    };

    const sources = input.sources.all();
    const candidates: ContextCandidate[] = [];
    // docs/specs/refiner-context-search.md. A keyword hit of a configured source is a guess, so it is
    // a suggestion for the refiner and never freezes by itself. A followed link of the Work Item
    // comes from the Linear source and still freezes: it is the author's intent.
    const suggested: ContextCandidate[] = [];
    // SDD section 21 keeps every `ref` in one contract unique, and DI-5.13 keeps a
    // source fault from failing a Run. A source that offers one reference twice would therefore
    // fail the contract validation and fail the Run, so the first occurrence wins here and the
    // duplicate is dropped.
    const collected = new Set<string>();
    // A ref the refiner selected freezes as a selection below, never as a suggestion.
    const selectedRefs = new Set((input.selectedContext ?? []).map((selection) => selection.reference.ref));
    for (const source of sources) {
      for (const candidate of await source.discover(request)) {
        if (collected.has(candidate.reference.ref)) continue;
        const configured = isConfiguredSource(source.id());
        if (configured && selectedRefs.has(candidate.reference.ref)) continue;
        collected.add(candidate.reference.ref);
        (configured && input.freezeSuggestions !== true ? suggested : candidates).push(candidate);
      }
    }
    candidates.sort(compareCandidates);
    suggested.sort(compareCandidates);

    // docs/specs/refiner-context-search.md. Each selected document freezes as a required file of the
    // contract, with the source's authority and the refiner's reason, once its content still hashes
    // to what the gateway read. An item Factoree cannot confirm stays out of the files.
    for (const selection of input.selectedContext ?? []) {
      if (collected.has(selection.reference.ref)) continue;
      collected.add(selection.reference.ref);
      let reason = `the refiner read "${selection.title}" through the context gateway and selected it: ${selection.reason}`;
      let confirmed = false;
      try {
        const document = await input.sources.get(selection.reference.sourceId).fetch(selection.reference);
        confirmed = createHash("sha256").update(document.content, "utf8").digest("hex") === selection.contentSha256;
        if (!confirmed) reason = `${reason}. Its content changed after the refiner read it, so it is not delivered`;
      } catch (error) {
        reason = `${reason}. The content could not be read again, so it is not delivered: ${String(error)}`;
      }
      candidates.push({
        reference: selection.reference,
        sourceVersion: selection.sourceVersion,
        authority: selection.authority,
        reason,
        priority: DISCOVERY_PRIORITY.scoped_semantic_search,
        topics: topicsIn(`${selection.title} ${selection.reason}`, topics),
        sizeBytes: selection.bytes,
        suggestedClassification: confirmed ? "required" : "discoverable",
        contentSha256: selection.contentSha256,
        outsideBudget: true,
      });
    }

    // The primary host is the only host the workflow can rebuild a clone URL for, because it
    // composes `repositoryBaseUrl` with a slug. A repository elsewhere stays a recorded item.
    // See DI-5.8. `hostOf` returns `null` on a parse failure, and `null === null`
    // in JavaScript, so a primary URL that fails to parse must be treated as trusting no host at
    // all. Otherwise an unparsable discovered URL would match it.
    const primaryHost = hostOf(input.primaryRepository.url);
    const known = new Set([
      input.primaryRepository.slug,
      ...(input.targetRepositories ?? []).map((repository) => repository.slug),
      ...input.referenceRepositories.map((repository) => repository.slug),
    ]);
    const nominated: RepositoryRef[] = [];
    if (input.contextConfiguration.automaticReferenceDiscovery) {
      // A suggestion still names a repository the catalog relates: the repository is pinned, not frozen as text.
      for (const candidate of [...candidates, ...suggested]) {
        if (nominated.length >= MAX_AUTOMATIC_REFERENCE_REPOSITORIES) break;
        const repository = candidate.discoveredRepository;
        if (repository === undefined) continue;
        if (known.has(repository.slug)) continue;
        if (primaryHost === null || hostOf(repository.url) !== primaryHost) continue;
        known.add(repository.slug);
        nominated.push({ slug: repository.slug, url: `${repository.url}.git`, ref: input.primaryRepository.ref });
      }
    }

    // The repository source reads each extra repository in its own second pass. It repeats the
    // primary, so the merge drops a reference it already holds. The reader caches one mirror per
    // URL, so the repeat costs no second clone.
    //
    // DI-5.13 and SDD section 19. A Backstage catalog entry can name a repository
    // that is private, archived, renamed, gone, or on another default branch. That repository is
    // not a repository the operator chose, so it must never fail the Run. One pass per repository
    // keeps a bad entry from losing the good ones: the failed repository drops out of the
    // discovered list, contributes no candidate, and the Run continues.
    const discovered: RepositoryRef[] = [];
    // The registry lookup stays outside the guard, because a missing repository source is a
    // configuration fault of Factoree itself, not a fault of one catalog entry.
    const repositorySource = nominated.length === 0 ? null : input.sources.get("repository");
    for (const repository of nominated) {
      if (repositorySource === null) break;
      let found: ContextCandidate[];
      try {
        found = await repositorySource.discover({
          ...request,
          referenceRepositories: [repository],
        });
      } catch {
        continue;
      }
      discovered.push(repository);
      for (const candidate of found) {
        if (collected.has(candidate.reference.ref)) continue;
        collected.add(candidate.reference.ref);
        candidates.push(candidate);
      }
    }

    // SDD section 18 ranks the discovery rules, and the second pass appended its candidates after
    // the first sort. The merged list is therefore sorted again, so a candidate of a discovered
    // repository competes for the preload budget at its own priority, not last.
    candidates.sort(compareCandidates);

    // The pinned SHA of each repository comes from the candidate that names the repository and no
    // path, so the resolver never guesses a SHA a source did not report. Built after the second
    // pass, so a discovered repository has its SHA too.
    const shaBySlug = new Map<string, string>();
    for (const candidate of [...candidates, ...suggested]) {
      const slug = candidate.reference.repository;
      const sha = candidate.reference.sha;
      if (slug !== null && sha !== null && !shaBySlug.has(slug)) shaBySlug.set(slug, sha);
    }

    // SDD section 21 and AT-09. Promotion stops at the budget. Everything past the budget stays
    // available through a tool and stays out of the prompt.
    let requiredCount = 0;
    let requiredBytes = 0;
    const items: SelectedContextItem[] = candidates.map((candidate) => {
      // SDD section 21. Factoree never preloads a repository itself. The Implementer reaches the
      // repository by path inside the sandbox, and AT-09 requires exactly that. A repository is
      // therefore `discoverable`: a tool reaches it, and the prompt never holds it. Every other
      // candidate a source offered as `required` or `reference` competes for the budget. A
      // candidate that does not fit becomes `reference`: the Context Contract document names it,
      // and the prompt never preloads its line. No candidate is ever dropped.
      const isRepository =
        candidate.reference.path === null && candidate.reference.repository !== null;
      const competes =
        !isRepository &&
        candidate.outsideBudget !== true &&
        (candidate.suggestedClassification === "required" ||
          candidate.suggestedClassification === "reference");

      let classification: ContextClassification = isRepository
        ? "discoverable"
        : candidate.suggestedClassification;
      if (competes) {
        const size = candidate.sizeBytes ?? 0;
        const fits =
          requiredCount < CONTEXT_REQUIRED_MAX_ITEMS &&
          requiredBytes + size <= CONTEXT_REQUIRED_MAX_BYTES;
        classification = fits ? "required" : "reference";
        if (fits) {
          requiredCount += 1;
          requiredBytes += size;
        }
      }

      return {
        reference: candidate.reference,
        sourceVersion: candidate.sourceVersion,
        authority: candidate.authority,
        reason: candidate.reason,
        classification,
        topics: candidate.topics,
        // DI-21.43. A hash the source already took is frozen as it is.
        contentSha256: candidate.contentSha256 ?? null,
      };
    });

    // SDD section 55. A required item is content Factoree made a promise to reproduce, so the
    // resolver reads it once and hashes it. An item the resolver cannot read becomes
    // `discoverable` instead of fatal, because one unreadable file must not fail a Run.
    //
    // The fetched text also carries topics, which the contract records for each required item.
    // docs/specs/context-authority-and-cited-conflicts.md: topics rank context and never make a
    // conflict.
    //
    // The resolver reads the content to hash it and to derive its topics, and then discards it on
    // purpose. SDD section 55 forbids a copy of repository content into the control plane. The
    // Implementer reaches a file by path inside the sandbox checkout, and `requiredContextLines`
    // gives the prompt the path, the authority, and the hash, which is all the prompt needs.
    for (const item of items) {
      if (item.classification !== "required") continue;
      // DI-21.43. The source read this content before resolution and holds only its hash.
      if (item.contentSha256 !== null) continue;
      const source = input.sources.get(item.reference.sourceId);
      try {
        const document = await source.fetch(item.reference);
        item.contentSha256 = createHash("sha256").update(document.content, "utf8").digest("hex");
        item.topics = mergeTopics(item.topics, topicsIn(document.content, topics));
      } catch (error) {
        item.classification = "discoverable";
        item.reason =
          `${item.reason}. The content could not be read, so it is not preloaded: ` +
          `${String(error)}`;
      }
    }

    // SDD section 23. Only a recorded human answer settles a conflict out of band. The Work Item
    // body carries the same authority class, but it answers no question, so it must not settle
    // one. The stable reference of an answer is the reliable key. A source version is not: the
    // Work Item body records the Run identifier, and a Run identifier can equal a question
    // identifier.
    const answers = new Map(
      input.decisions.map((decision) => {
        const ref = linearDecisionRef(decision);
        return [ref, { ref, answer: decision.answer }] as const;
      }),
    );

    // docs/specs/context-authority-and-cited-conflicts.md. A conflict exists only when the refiner
    // quoted two items that disagree. An agent claim is never evidence, so the resolver reads each
    // quote in the pinned content of its item, and drops a report that fails a check.
    const checked: CheckedConflict[] = [];
    const droppedReports: DroppedConflict[] = [];
    const contentOf = new Map<string, string | null>();
    const read = async (item: SelectedContextItem): Promise<string | null> => {
      if (contentOf.has(item.reference.ref)) return contentOf.get(item.reference.ref) ?? null;
      let text: string | null;
      try {
        text = normalizeQuote((await input.sources.get(item.reference.sourceId).fetch(item.reference)).content);
      } catch {
        text = null;
      }
      contentOf.set(item.reference.ref, text);
      return text;
    };
    for (const report of input.conflictReports ?? []) {
      const pair = pairOfReport(items, report);
      if ("dropped" in pair) {
        droppedReports.push({ report, reason: pair.dropped });
        continue;
      }
      const leftText = await read(pair.left);
      const rightText = await read(pair.right);
      if (leftText === null || rightText === null) {
        droppedReports.push({ report, reason: "Factoree could not read an item at its pinned version" });
        continue;
      }
      const leftQuote = normalizeQuote(report.left.quote);
      const rightQuote = normalizeQuote(report.right.quote);
      if (!leftText.includes(leftQuote) || !rightText.includes(rightQuote)) {
        droppedReports.push({ report, reason: "a quote does not occur in the pinned content of its item" });
        continue;
      }
      checked.push({ subject: report.subject.trim(), left: pair.left, right: pair.right, leftQuote, rightQuote });
    }

    const conflicts = conflictsOf(checked, answers);

    const contract: ContextContract = {
      version: CONTEXT_CONTRACT_VERSION,
      runId: input.runId,
      goal: input.goal,
      primaryRepository: {
        repo: input.primaryRepository.slug,
        sha: shaBySlug.get(input.primaryRepository.slug) ?? "",
      },
      // docs/specs/change-sets.md. Only a change set holds the field, so the contract of one target
      // and its hash stay as they were.
      ...((input.targetRepositories ?? []).length === 0
        ? {}
        : {
            targetRepositories: (input.targetRepositories ?? []).map((repository) => ({
              repo: repository.slug,
              sha: shaBySlug.get(repository.slug) ?? "",
            })),
          }),
      referenceRepositories: [
        ...input.referenceRepositories.map((repository) => ({
          repo: repository.slug,
          sha: shaBySlug.get(repository.slug) ?? "",
          reason: "a configured reference repository",
        })),
        // SDD section 20. A discovered repository reaches the contract only with an explicit
        // SHA. A repository the second pass could not pin carries no row at all, because a
        // reference row with an empty SHA is not a pinned repository.
        ...discovered
          .filter((repository) => (shaBySlug.get(repository.slug) ?? "").length > 0)
          .map((repository) => ({
            repo: repository.slug,
            sha: shaBySlug.get(repository.slug) ?? "",
            reason:
              "the Backstage catalog names this repository as a location of a related component",
          })),
      ],
      items,
      conflicts,
    };

    validateContextContract(contract);

    return {
      contract,
      sha256: hashContextContract(contract),
      document: renderContextContract(contract),
      pinned: {
        primary: {
          slug: input.primaryRepository.slug,
          sha: contract.primaryRepository.sha,
        },
        references: contract.referenceRepositories.map((repository) => ({
          slug: repository.repo,
          sha: repository.sha,
        })),
        targets: (contract.targetRepositories ?? []).map((repository) => ({ slug: repository.repo, sha: repository.sha })),
      },
      unresolvedConflict: firstUnresolved(conflicts),
      droppedReports,
      suggestions: suggested.slice(0, MAX_CONTEXT_SUGGESTIONS).map(hitOfCandidate),
      searchable: sources.some((source) => isConfiguredSource(source.id()) && source.search !== undefined),
    };
  }
}
