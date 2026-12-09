import type {
  BackstageCatalogPort,
  BackstageEntity,
} from "~/adapters/backstage/backstage-catalog-client.js";
import type { BackstageSourceSettings } from "./context-source-configuration.js";
import type {
  ContextCandidate,
  ContextDiscoveryRequest,
  ContextDocument,
  ContextReference,
  ContextSource,
} from "./context-source.js";
import { DISCOVERY_PRIORITY } from "./context-source.js";
import { topicsIn } from "./topics.js";

/** The stable reference of one catalog entity inside one Context Contract. */
export const backstageEntityRef = (entityRef: string): string => `backstage:${entityRef}`;

export interface BackstageContextSourceOptions {
  sourceId: string;
  catalog: BackstageCatalogPort;
  settings: BackstageSourceSettings;
}

/** `new URL(url).host` inside a `try`, and `null` on a failure. */
const hostOf = (url: string): string | null => {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
};

/** The bare name of an entity reference, for a sentence a human reads. */
const nameOf = (ref: string): string => ref.slice(ref.lastIndexOf("/") + 1);

/** The text a Context Item of this source carries. It is catalog metadata, never repository code. */
const renderEntity = (entity: BackstageEntity): string => {
  const lines = [
    `${entity.kind}: ${entity.name}`,
    entity.title === null ? null : `Title: ${entity.title}`,
    entity.description === null ? null : `Description: ${entity.description}`,
    entity.owner === null ? null : `Owner: ${entity.owner}`,
    entity.system === null ? null : `System: ${entity.system}`,
    entity.repositorySlug === null ? null : `Repository: ${entity.repositorySlug}`,
    entity.dependsOn.length === 0 ? null : `Depends on: ${entity.dependsOn.join(", ")}`,
    entity.providesApis.length === 0 ? null : `Provides APIs: ${entity.providesApis.join(", ")}`,
    entity.consumesApis.length === 0 ? null : `Consumes APIs: ${entity.consumesApis.join(", ")}`,
    entity.definition === null ? null : `Definition:\n${entity.definition}`,
  ];
  return lines.filter((line): line is string => line !== null).join("\n");
};

/**
 * SDD section 19. Backstage is a topology source: it helps Factoree decide where to look. SDD
 * section 18 gives an ownership or dependency relation priority 3 and an API relation priority 4,
 * and it forbids organization-wide unbounded retrieval, so discovery is one hop from the entity
 * of the primary repository and stops at a hard cap. See DI-5.5 and DI-5.6.
 */
/** docs/specs/refiner-context-search.md. The most entities one search returns, and the most query words it sends. */
export const BACKSTAGE_SEARCH_HITS = 10;
const BACKSTAGE_SEARCH_WORDS = 6;

export class BackstageContextSource implements ContextSource {
  private readonly documents = new Map<string, { content: string; sourceVersion: string }>();

  constructor(private readonly options: BackstageContextSourceOptions) {}

  id(): string {
    return this.options.sourceId;
  }

  private candidate(
    entity: BackstageEntity,
    reason: string,
    priority: number,
    request: ContextDiscoveryRequest,
  ): ContextCandidate {
    const content = renderEntity(entity);
    const ref = backstageEntityRef(entity.ref);
    this.documents.set(ref, { content, sourceVersion: entity.sourceVersion });

    const candidate: ContextCandidate = {
      reference: { sourceId: this.id(), ref, repository: null, sha: null, path: null },
      sourceVersion: entity.sourceVersion,
      // SDD section 19 and SDD section 22. The catalog is declarative topology. It never
      // outranks executable code or an accepted architecture decision.
      authority: "declarative_catalog",
      reason,
      priority,
      topics: topicsIn(content, request.topics),
      sizeBytes: Buffer.byteLength(content, "utf8"),
      // The catalog explains where to look. The Implementer prompt does not need it preloaded,
      // and the Context Contract names it, so `reference` is the honest classification.
      suggestedClassification: "reference",
      title: entity.title ?? entity.name,
    };

    // SDD section 20 and DI-5.7. A repository location becomes a reference
    // repository only when the primary repository asked for automatic discovery.
    if (
      request.contextConfiguration.automaticReferenceDiscovery &&
      entity.repositorySlug !== null &&
      entity.repositoryUrl !== null &&
      entity.repositorySlug !== request.primaryRepository.slug
    ) {
      candidate.discoveredRepository = { slug: entity.repositorySlug, url: entity.repositoryUrl };
    }

    return candidate;
  }

  async discover(request: ContextDiscoveryRequest): Promise<ContextCandidate[]> {
    this.documents.clear();
    try {
      return await this.walk(request);
    } catch {
      // DI-5.13. Backstage is not required for a Run to proceed, so a catalog
      // fault degrades the Run and never fails it.
      return [];
    }
  }

  private async walk(request: ContextDiscoveryRequest): Promise<ContextCandidate[]> {
    const root =
      this.options.settings.primaryComponent === null
        ? // A slug alone is host-agnostic, so the catalog also receives the host of the primary
          // repository. An entity with the same slug on another host is then not preferred.
          await this.options.catalog.findByRepositorySlug(
            request.primaryRepository.slug,
            hostOf(request.primaryRepository.url),
          )
        : await this.options.catalog.getByRef(this.options.settings.primaryComponent);
    if (root === null) return [];

    const cap = this.options.settings.maxEntities;
    const candidates: ContextCandidate[] = [
      this.candidate(
        root,
        `the Backstage catalog entity of the primary repository "${request.primaryRepository.slug}"`,
        DISCOVERY_PRIORITY.backstage_relation,
        request,
      ),
    ];
    const seen = new Set([root.ref]);

    // One hop only. Each list keeps the order the catalog reported, so discovery is repeatable.
    const relations: Array<{ ref: string; reason: string; priority: number }> = [];
    for (const ref of root.dependsOn) {
      relations.push({
        ref,
        reason: `the Backstage catalog records that "${root.name}" depends on "${nameOf(ref)}"`,
        priority: DISCOVERY_PRIORITY.backstage_relation,
      });
    }
    for (const ref of root.providesApis) {
      relations.push({
        ref,
        reason: `the Backstage catalog records that "${root.name}" provides the API "${nameOf(ref)}"`,
        priority: DISCOVERY_PRIORITY.backstage_api_relation,
      });
    }
    for (const ref of root.consumesApis) {
      relations.push({
        ref,
        reason: `the Backstage catalog records that "${root.name}" consumes the API "${nameOf(ref)}"`,
        priority: DISCOVERY_PRIORITY.backstage_api_relation,
      });
    }
    if (this.options.settings.includeOwnership) {
      if (root.system !== null) {
        relations.push({
          ref: root.system,
          reason: `the Backstage catalog places "${root.name}" in the system "${nameOf(root.system)}"`,
          priority: DISCOVERY_PRIORITY.backstage_relation,
        });
      }
      if (root.owner !== null) {
        relations.push({
          ref: root.owner,
          reason: `the Backstage catalog records that "${nameOf(root.owner)}" owns "${root.name}"`,
          priority: DISCOVERY_PRIORITY.backstage_relation,
        });
      }
    }

    for (const relation of relations) {
      if (candidates.length >= cap) break;
      if (seen.has(relation.ref)) continue;
      seen.add(relation.ref);
      const entity = await this.options.catalog.getByRef(relation.ref);
      if (entity === null) continue;
      candidates.push(this.candidate(entity, relation.reason, relation.priority, request));
    }

    return candidates;
  }

  /**
   * docs/specs/refiner-context-search.md. Each query word through the catalog's full-text filter,
   * so an entity that names any word is found. An entity that names more words ranks first. A
   * catalog with no search throws, so the gateway reports it.
   */
  async search(request: ContextDiscoveryRequest): Promise<ContextCandidate[]> {
    const search = this.options.catalog.search?.bind(this.options.catalog);
    if (search === undefined) throw new Error(`The Backstage source "${this.id()}" cannot search its catalog.`);
    const found = new Map<string, { entity: BackstageEntity; words: string[] }>();
    for (const word of request.topics.slice(0, BACKSTAGE_SEARCH_WORDS)) {
      for (const entity of await search(word, BACKSTAGE_SEARCH_HITS)) {
        const entry = found.get(entity.ref) ?? { entity, words: [] };
        entry.words.push(word);
        found.set(entity.ref, entry);
      }
    }
    return [...found.values()]
      .sort((a, b) => b.words.length - a.words.length || (a.entity.ref < b.entity.ref ? -1 : a.entity.ref > b.entity.ref ? 1 : 0))
      .slice(0, BACKSTAGE_SEARCH_HITS)
      .map(({ entity, words }) =>
        this.candidate(
          entity,
          `the Backstage catalog entity "${entity.title ?? entity.name}" (${entity.kind}) names ${words.map((word) => `"${word}"`).join(", ")}`,
          DISCOVERY_PRIORITY.scoped_semantic_search,
          request,
        ),
      );
  }

  /**
   * docs/specs/external-context-delivery.md and DI-21.37. Works on a new instance without an
   * earlier `discover`: the reference names the entity, so the catalog reads it by ref.
   */
  async fetch(reference: ContextReference): Promise<ContextDocument> {
    const known = this.documents.get(reference.ref);
    if (known !== undefined) {
      return { reference, sourceVersion: known.sourceVersion, content: known.content };
    }
    const prefix = backstageEntityRef("");
    if (!reference.ref.startsWith(prefix)) {
      throw new Error(`The Backstage context source never offers "${reference.ref}".`);
    }
    const entity = await this.options.catalog.getByRef(reference.ref.slice(prefix.length));
    if (entity === null) {
      throw new Error(`The Backstage catalog holds no entity "${reference.ref.slice(prefix.length)}" now.`);
    }
    return { reference, sourceVersion: entity.sourceVersion, content: renderEntity(entity) };
  }
}
