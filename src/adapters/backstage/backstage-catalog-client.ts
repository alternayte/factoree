import { safeUrlForMessage } from "~/domain/runs/checkout.js";
import { readTextWithCap } from "~/adapters/http/capped-response-body.js";

/**
 * SDD section 19. The Backstage Catalog is a topology source. This client reads it over the
 * Backstage Catalog HTTP API. SDD section 14 keeps a provider client in `src/adapters`, so
 * nothing in `src/domain` imports this file except through the port below.
 */

/** The Backstage entity fields SDD section 19 names, in the shape the source needs. */
export interface BackstageEntity {
  /** `kind:namespace/name`, lower case. This is the stable reference of SDD section 21. */
  ref: string;
  kind: string;
  namespace: string;
  name: string;
  title: string | null;
  description: string | null;
  /** An entity reference, or null. */
  owner: string | null;
  /** An entity reference, or null. */
  system: string | null;
  dependsOn: string[];
  providesApis: string[];
  consumesApis: string[];
  /** The `owner/repo` slug of the source location, when the annotation gives one. */
  repositorySlug: string | null;
  /** The repository URL of the source location, without the tree path. */
  repositoryUrl: string | null;
  /** `spec.definition` of an API entity. */
  definition: string | null;
  /** SDD section 21 requires a source version. The catalog etag is that version. */
  sourceVersion: string;
}

export interface BackstageCatalogPort {
  getByRef(ref: string): Promise<BackstageEntity | null>;
  /**
   * `preferredHost` is the host of the primary repository URL, or `null` when the caller knows
   * no host. A slug alone is host-agnostic, so an entity whose repository URL sits on that host
   * wins over an entity with the same slug on another host.
   */
  findByRepositorySlug(slug: string, preferredHost: string | null): Promise<BackstageEntity | null>;
  /**
   * docs/specs/refiner-context-search.md. The entities whose name, title or description holds the
   * term, through the catalog's full-text filter. The catalog API exists on every Backstage, and the
   * search plugin does not.
   */
  search?(term: string, limit: number): Promise<BackstageEntity[]>;
}

export class BackstageCatalogError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "BackstageCatalogError";
  }
}

/** The longest one catalog request may take. A slow catalog must not hold a Run. */
export const BACKSTAGE_TIMEOUT_MS = 15_000;

/** SDD section 18. A filtered query never returns more than this. */
export const BACKSTAGE_QUERY_LIMIT = 5;

/**
 * SDD section 18. The exact `github.com/project-slug` query needs only one row, so it keeps the
 * tight cap above. The source-location fallback scan matches on a parsed URL rather than an
 * indexed field, so it needs a wider single page to find the entity in a larger catalog. This
 * cap stays a single bounded query; it never triggers a second page.
 */
export const BACKSTAGE_REPOSITORY_SCAN_LIMIT = 50;

/**
 * SDD section 18. The longest body one catalog answer may carry. A single entity is a few
 * kilobytes, and the widest query above returns fifty of them, so four mebibytes is generous for
 * a real catalog and small enough that a hostile catalog cannot exhaust the worker.
 */
export const BACKSTAGE_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const asString = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

const asStrings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

/**
 * Backstage writes a relation target either as a full reference or as a bare name. A bare name
 * takes the default kind of the relation, which is how the catalog itself reads it.
 */
const normalizeRef = (value: string, defaultKind: string, namespace: string): string => {
  const lower = value.trim().toLowerCase();
  if (lower.includes(":")) return lower.includes("/") ? lower : lower.replace(":", `:${namespace}/`);
  return `${defaultKind}:${namespace}/${lower}`;
};

/**
 * `backstage.io/source-location` is written as `url:https://host/owner/repo/tree/<ref>/<path>`.
 * The slug is the first two path segments. Anything else yields null, and the caller then simply
 * has no repository for that entity.
 */
const sourceLocationOf = (
  annotations: Record<string, unknown>,
): { slug: string | null; url: string | null } => {
  const raw =
    asString(annotations["backstage.io/source-location"]) ??
    asString(annotations["backstage.io/managed-by-location"]);
  if (raw === null) return { slug: null, url: null };
  const withoutScheme = raw.startsWith("url:") ? raw.slice(4) : raw;
  let parsed: URL;
  try {
    parsed = new URL(withoutScheme);
  } catch {
    return { slug: null, url: null };
  }
  const segments = parsed.pathname.split("/").filter((segment) => segment.length > 0);
  const owner = segments[0];
  const repository = segments[1];
  if (owner === undefined || repository === undefined) return { slug: null, url: null };
  const name = repository.replace(/\.git$/, "");
  return {
    slug: `${owner}/${name}`,
    url: `${parsed.protocol}//${parsed.host}/${owner}/${name}`,
  };
};

/**
 * `github.com/project-slug` holds exactly an `owner/repo` slug, with no URL to parse. It is the
 * exact-match field `findByRepositorySlug` queries on. When `backstage.io/source-location` is
 * missing or unparsable, this annotation still gives a usable slug, though never a URL.
 */
const projectSlugOf = (annotations: Record<string, unknown>): string | null =>
  asString(annotations["github.com/project-slug"]);

export const parseBackstageEntity = (document: unknown): BackstageEntity => {
  const entity = asRecord(document);
  const metadata = asRecord(entity["metadata"]);
  const spec = asRecord(entity["spec"]);
  const kind = asString(entity["kind"]);
  const name = asString(metadata["name"]);
  if (kind === null || name === null) {
    throw new BackstageCatalogError("the document is not a Backstage entity");
  }
  const namespace = asString(metadata["namespace"]) ?? "default";
  const sourceVersion = asString(metadata["etag"]) ?? asString(metadata["uid"]);
  if (sourceVersion === null) {
    // SDD section 21 requires a source version on every candidate. An entity without one cannot
    // be recorded with provenance, so it is not an entity Factoree can use.
    throw new BackstageCatalogError(`the entity "${kind}:${namespace}/${name}" has no version`);
  }
  const owner = asString(spec["owner"]);
  const system = asString(spec["system"]);
  const annotations = asRecord(metadata["annotations"]);
  const location = sourceLocationOf(annotations);
  const repositorySlug = location.slug ?? projectSlugOf(annotations);

  return {
    ref: `${kind.toLowerCase()}:${namespace}/${name}`,
    kind,
    namespace,
    name,
    title: asString(metadata["title"]),
    description: asString(metadata["description"]),
    owner: owner === null ? null : normalizeRef(owner, "group", namespace),
    system: system === null ? null : normalizeRef(system, "system", namespace),
    dependsOn: asStrings(spec["dependsOn"]).map((value) => normalizeRef(value, "component", namespace)),
    providesApis: asStrings(spec["providesApis"]).map((value) => normalizeRef(value, "api", namespace)),
    consumesApis: asStrings(spec["consumesApis"]).map((value) => normalizeRef(value, "api", namespace)),
    repositorySlug,
    repositoryUrl: location.url,
    definition: asString(spec["definition"]),
    sourceVersion,
  };
};

/** `new URL(url).host` inside a `try`, and `null` on a failure. */
const hostOf = (url: string): string | null => {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
};

/**
 * The first entity a host-aware match accepts. A slug is host-agnostic, so two hosts can hold one
 * `owner/repo`, and only the host tells them apart. An entity that carries no repository URL
 * keeps the slug match of today, because nothing about it contradicts the expected host.
 */
const onHost = (entities: BackstageEntity[], preferredHost: string | null): BackstageEntity | null => {
  if (preferredHost === null) return null;
  return (
    entities.find(
      (entity) => entity.repositoryUrl === null || hostOf(entity.repositoryUrl) === preferredHost,
    ) ?? null
  );
};

export interface BackstageCatalogClientOptions {
  endpoint: string;
  /** SDD section 30. A static Backstage token, or null for an unauthenticated catalog. */
  token: string | null;
  fetch?: typeof fetch;
}

export class BackstageCatalogClient implements BackstageCatalogPort {
  private readonly endpoint: string;
  private readonly fetch: typeof fetch;

  constructor(private readonly options: BackstageCatalogClientOptions) {
    this.endpoint = options.endpoint.replace(/\/+$/, "");
    this.fetch = options.fetch ?? fetch;
  }

  private async request(path: string): Promise<unknown> {
    const url = `${this.endpoint}${path}`;
    const safeUrl = safeUrlForMessage(url);
    const headers: Record<string, string> = { Accept: "application/json" };
    if (this.options.token !== null) headers["Authorization"] = `Bearer ${this.options.token}`;

    let response: Response;
    try {
      response = await this.fetch(url, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(BACKSTAGE_TIMEOUT_MS),
      });
    } catch (error) {
      // SDD section 60. The message names the URL and never the header. A configured endpoint
      // can carry a credential in its userinfo or in a query parameter, so only the origin and
      // the path of the URL reach a message.
      throw new BackstageCatalogError(`the Backstage request to ${safeUrl} failed`, { cause: error });
    }
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new BackstageCatalogError(
        `the Backstage request to ${safeUrl} answered ${response.status}`,
      );
    }
    // SDD section 18. The timeout bounds the duration of the answer, never its size, so the body
    // is read as a stream and stops at a cap.
    let text: string | null;
    try {
      text = await readTextWithCap(response, BACKSTAGE_MAX_RESPONSE_BYTES);
    } catch (error) {
      throw new BackstageCatalogError(`the Backstage answer from ${safeUrl} could not be read`, {
        cause: error,
      });
    }
    if (text === null) {
      throw new BackstageCatalogError(
        `the Backstage answer from ${safeUrl} is larger than ${BACKSTAGE_MAX_RESPONSE_BYTES} bytes`,
      );
    }
    try {
      return JSON.parse(text) as unknown;
    } catch (error) {
      throw new BackstageCatalogError(`the Backstage answer from ${safeUrl} is not JSON`, { cause: error });
    }
  }

  async getByRef(ref: string): Promise<BackstageEntity | null> {
    const match = /^([a-z0-9-]+):([^/]+)\/(.+)$/.exec(ref.trim().toLowerCase());
    if (match === null) return null;
    const [, kind, namespace, name] = match;
    const document = await this.request(
      `/api/catalog/entities/by-name/${encodeURIComponent(kind ?? "")}/${encodeURIComponent(namespace ?? "")}/${encodeURIComponent(name ?? "")}`,
    );
    return document === null ? null : parseBackstageEntity(document);
  }

  /**
   * SDD section 18 forbids unbounded retrieval. Every query below is filtered and capped, so the
   * catalog never streams its whole contents into Factoree.
   *
   * The first query filters on `github.com/project-slug`, an exact-match annotation that holds
   * only the `owner/repo` slug. The catalog does the matching, so a small limit is enough. When
   * that query answers nothing, this falls back to `backstage.io/source-location`, a URL
   * annotation almost every Component carries. That annotation cannot narrow to one candidate by
   * presence alone, so the fallback takes a wider single page and matches the parsed slug on the
   * client side.
   */
  async findByRepositorySlug(slug: string, preferredHost: string | null = null): Promise<BackstageEntity | null> {
    const exact = (
      await this.queryEntities(`kind=component,github.com/project-slug=${slug}`, BACKSTAGE_QUERY_LIMIT)
    ).filter((entity) => entity.repositorySlug === slug);
    // With no expected host, the exact query keeps its answer of today and no second query runs.
    if (preferredHost === null && exact[0] !== undefined) return exact[0];
    const exactOnHost = onHost(exact, preferredHost);
    if (exactOnHost !== null) return exactOnHost;

    const scanned = (
      await this.queryEntities(
        "kind=component,metadata.annotations.backstage.io/source-location",
        BACKSTAGE_REPOSITORY_SCAN_LIMIT,
      )
    ).filter((entity) => entity.repositorySlug === slug);
    const scannedOnHost = onHost(scanned, preferredHost);
    if (scannedOnHost !== null) return scannedOnHost;

    // No entity names the expected host, or the caller knows no host. The slug match of today
    // stays the answer, so a catalog that works now keeps working.
    return exact[0] ?? scanned[0] ?? null;
  }

  async search(term: string, limit: number): Promise<BackstageEntity[]> {
    return this.queryEntities(null, limit, term);
  }

  private async queryEntities(filter: string | null, limit: number, fullText: string | null = null): Promise<BackstageEntity[]> {
    const parameters = new URLSearchParams();
    if (filter !== null) parameters.set("filter", filter);
    if (fullText !== null) {
      parameters.set("fullTextFilterTerm", fullText);
      parameters.set("fullTextFilterFields", "metadata.name,metadata.title,metadata.description");
    }
    parameters.set("limit", String(limit));
    parameters.set("fields", "kind,metadata,spec");
    const document = await this.request(`/api/catalog/entities/by-query?${parameters.toString()}`);
    const rawItems = asRecord(document)["items"];
    const items = Array.isArray(rawItems) ? rawItems : [];
    const entities: BackstageEntity[] = [];
    for (const item of items) {
      try {
        entities.push(parseBackstageEntity(item));
      } catch {
        continue;
      }
    }
    return entities;
  }
}
