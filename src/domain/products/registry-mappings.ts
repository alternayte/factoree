/**
 * docs/specs/registry-mapping.md. A product setting that points a private package source the
 * sandbox cannot reach to a target it can reach. `url` maps a URL prefix to a URL prefix in the
 * files of every sandbox. `go` maps a Go module path prefix to a `GOPROXY` URL in the environment of
 * every exec, because a module path is a name, not a URL. Factoree never commits a mapping.
 */
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";

export const REGISTRY_MAPPING_KINDS = ["url", "go"] as const;
export type RegistryMappingKind = (typeof REGISTRY_MAPPING_KINDS)[number];

/** DI-21.381. The most mappings a product holds. Each URL mapping costs a pass per capture. */
export const MAX_REGISTRY_MAPPINGS = 16;
/** DI-21.381. The longest prefix, so a mapping fits one exec environment with room to spare. */
export const MAX_REGISTRY_PREFIX_LENGTH = 512;

export interface RegistryMapping {
  kind: RegistryMappingKind;
  /** `url`: the private URL prefix. `go`: the module path prefix, such as `git.acme.example/team`. */
  source: string;
  /** `url`: the reachable URL prefix. `go`: the `GOPROXY` URL. */
  target: string;
}

export interface RegistryMappingReader {
  list(tenantId: string, productId: string): Promise<RegistryMapping[]>;
}

/**
 * docs/specs/registry-mapping.md, DI-21.387. The mappings of one run: the first read stores the
 * product's list on the run, and every later read of that run returns the stored list. Every rewrite,
 * capture and exec environment of the run then uses one list, also when an operator changes the
 * product while the run is open. A run id with no run row reads the product's current list.
 */
export interface RegistryMappingSource extends RegistryMappingReader {
  forRun(tenantId: string, productId: string, runId: string): Promise<RegistryMapping[]>;
}

/**
 * docs/specs/registry-mapping.md, DI-21.392. The list a sandbox uses. A list that the save checks
 * refuse, such as a URL prefix without a closing `/` saved by an earlier build, fails the run or the
 * setup with the problems, so no rewrite runs with it.
 */
export const usableMappings = (mappings: readonly RegistryMapping[]): RegistryMapping[] => {
  const problems = validateRegistryMappings(mappings);
  if (problems.length > 0) {
    throw new RunConfigurationError(`The registry mappings of the product cannot apply. Edit them on the product page. ${problems.join(" ")}`);
  }
  return [...mappings];
};

export interface RegistryMappingStore extends RegistryMappingReader {
  /** Replaces the whole list of the product, in the given order. */
  replace(tenantId: string, productId: string, mappings: readonly RegistryMapping[]): Promise<void>;
}

/**
 * docs/specs/registry-mapping.md, DI-21.401. The characters that end a URL after a URL prefix
 * written without its closing `/`: a line end, whitespace, a quote, `<`, `>`, `#`, `,` or `}`. The
 * end of the text ends it too. The derived host reader cuts a URL at `,` and `}` too, so the reader
 * and the rewrite agree. A regular expression character class that JavaScript and perl read the same way,
 * so the TypeScript checks and the perl rewrite agree. A URL prefix holds none of them.
 */
export const URL_END_CLASS = String.raw`[\t\n\x0b\f\r '"<>#,}]`;
const URL_END = new RegExp(`^${URL_END_CLASS}`);
// The characters of URL_END_CLASS that SPACE_OR_CONTROL does not already refuse.
const URL_END_MARK = /['"<>#,}]/;

/** A URL prefix without its closing `/`. */
export const withoutClosingSlash = (prefix: string): string => prefix.replace(/\/$/, "");

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * DI-21.401. Each occurrence of a URL prefix: the prefix itself, or the prefix without its closing
 * `/` where the next character ends a URL or the text ends.
 */
const prefixPattern = (prefix: string): RegExp => new RegExp(`${escaped(withoutClosingSlash(prefix))}(?=/|${URL_END_CLASS}|$)`, "g");

/** The Go default that a `GOPROXY` mapping goes before when the environment sets none. */
export const GO_DEFAULT_PROXY = "https://proxy.golang.org,direct";

// Whitespace and control characters cannot be one literal prefix in a text file, and the Go
// variables split on a comma and a pipe.
const SPACE_OR_CONTROL = /[\s\u0000-\u001f\u007f]/;
const GO_SEPARATORS = /[,|]/;
/** A module path prefix: a host with at least one dot, then path elements. No wildcard. */
const MODULE_PATH = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(\/[A-Za-z0-9._~+-]+)*\/?$/;

const httpsUrlProblem = (value: string): string | null => {
  if (!value.startsWith("https://")) return "does not start with https://";
  if (SPACE_OR_CONTROL.test(value)) return "holds a space or a control character";
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return "is not a URL";
  }
  if (parsed.hostname === "" || !parsed.hostname.includes(".")) return "names no host with a dot";
  if (parsed.username !== "" || parsed.password !== "") return "holds a user name or a password";
  return null;
};

/** The normalised record of one input: trimmed, and a module path without its trailing slash. */
export const registryMappingOf = (input: RegistryMapping): RegistryMapping => {
  const source = input.source.trim();
  return {
    kind: input.kind,
    source: input.kind === "go" ? source.replace(/\/+$/, "") : source,
    target: input.target.trim(),
  };
};

/**
 * The checks of one save, in the order the operator reads them. An empty result means the list is
 * valid. DI-21.381: no URL source is a prefix of another source or of a target, and no target is a
 * prefix of another target, so the forward and the reverse rewrite each have one result and the
 * forward rewrite gives the same bytes when it runs twice.
 */
export const validateRegistryMappings = (inputs: readonly RegistryMapping[]): string[] => {
  const errors: string[] = [];
  if (inputs.length > MAX_REGISTRY_MAPPINGS) errors.push(`A product holds at most ${MAX_REGISTRY_MAPPINGS} registry mappings.`);
  const mappings = inputs.map(registryMappingOf);
  for (const [index, mapping] of mappings.entries()) {
    const label = `Registry mapping ${index + 1}`;
    if (mapping.source.length > MAX_REGISTRY_PREFIX_LENGTH || mapping.target.length > MAX_REGISTRY_PREFIX_LENGTH) {
      errors.push(`${label}: a prefix is longer than ${MAX_REGISTRY_PREFIX_LENGTH} characters.`);
      continue;
    }
    if (mapping.kind === "url") {
      const source = httpsUrlProblem(mapping.source);
      if (source !== null) errors.push(`${label}: the source "${mapping.source}" ${source}.`);
      // DI-21.392. Without a path boundary, https://npm.acme.internal would also match
      // https://npm.acme.internal-mirror.example.
      if (!mapping.source.endsWith("/")) errors.push(`${label}: the source "${mapping.source}" must end with "/", so it matches no other host or path.`);
      if (!mapping.target.endsWith("/")) errors.push(`${label}: the target "${mapping.target}" must end with "/", so it matches no other host or path.`);
      // DI-21.401. A prefix without its closing `/` matches only before one of these characters, so a
      // prefix that holds one could match inside another prefix.
      for (const [name, value] of [["source", mapping.source], ["target", mapping.target]] as const) {
        if (URL_END_MARK.test(value)) errors.push(`${label}: the ${name} "${value}" holds a quote, "<", ">", "#", "," or "}".`);
      }
    } else if (!MODULE_PATH.test(mapping.source)) {
      errors.push(`${label}: "${mapping.source}" is not a Go module path prefix, such as git.acme.example/team. A wildcard is not allowed.`);
    }
    const target = httpsUrlProblem(mapping.target);
    if (target !== null) errors.push(`${label}: the target "${mapping.target}" ${target}.`);
    if (mapping.kind === "go" && GO_SEPARATORS.test(mapping.target)) errors.push(`${label}: a GOPROXY target holds no comma and no pipe.`);
    if (mapping.source === mapping.target) errors.push(`${label}: the source and the target are the same.`);
  }
  for (const [index, mapping] of mappings.entries()) {
    const label = `Registry mapping ${index + 1}`;
    for (const [otherIndex, other] of mappings.entries()) {
      if (otherIndex === index || other.kind !== mapping.kind) continue;
      if (otherIndex > index && other.source === mapping.source) errors.push(`${label}: the source ${mapping.source} is listed twice.`);
      if (mapping.kind !== "url") continue;
      if (other.source !== mapping.source && other.source.startsWith(mapping.source)) {
        errors.push(`${label}: the source ${mapping.source} is a prefix of the source ${other.source}. Each rewrite must have one result.`);
      }
      if (otherIndex > index && other.target === mapping.target) errors.push(`${label}: the target ${mapping.target} is listed twice. Each reverse rewrite must have one result.`);
      if (other.target !== mapping.target && other.target.startsWith(mapping.target)) {
        errors.push(`${label}: the target ${mapping.target} is a prefix of the target ${other.target}. Each reverse rewrite must have one result.`);
      }
    }
    if (mapping.kind !== "url") continue;
    for (const other of mappings) {
      if (other.kind !== "url") continue;
      if (other.target.includes(mapping.source)) {
        errors.push(`${label}: the target ${other.target} holds the source ${mapping.source}, so a second rewrite would change it again.`);
      }
      if (mapping.source.includes(other.target)) {
        errors.push(`${label}: the source ${mapping.source} holds the target ${other.target}, so the reverse rewrite would change a source.`);
      }
    }
  }
  return [...new Set(errors)];
};

export const urlMappingsOf = (mappings: readonly RegistryMapping[]): RegistryMapping[] => mappings.filter((mapping) => mapping.kind === "url");
export const goMappingsOf = (mappings: readonly RegistryMapping[]): RegistryMapping[] => mappings.filter((mapping) => mapping.kind === "go");

/** A Go variable that is unset or empty. Go reads both the same way. */
const valueOf = (value: string | undefined): string | undefined => (value === undefined || value.trim() === "" ? undefined : value);

const joined = (values: ReadonlyArray<string | undefined>, separator = ","): string =>
  values.filter((value): value is string => value !== undefined && value !== "").join(separator);

/** One element of a Go glob pattern, as `path.Match` reads it, as a regular expression. */
const elementPattern = (element: string): RegExp =>
  new RegExp(
    `^${element
      .replace(/[.+^${}()|\\]/g, "\\$&")
      .replace(/\*/g, "[^/]*")
      .replace(/\?/g, "[^/]")}$`,
  );

/**
 * True when the Go pattern and the module path prefix name one module: each element of the shorter
 * one matches the same element of the other. A pattern then sends a mapped module direct, or covers
 * part of it.
 */
const overlaps = (pattern: string, prefix: string): boolean => {
  const left = pattern.split("/");
  const right = prefix.split("/");
  const count = Math.min(left.length, right.length);
  for (let index = 0; index < count; index += 1) {
    if (!elementPattern(left[index] ?? "").test(right[index] ?? "")) return false;
  }
  return true;
};

const GLOB = /[*?[\\]/;

/** True when every module the Go pattern names lies under the module path prefix. */
const coveredBy = (pattern: string, prefix: string): boolean => {
  const left = pattern.split("/");
  const right = prefix.split("/");
  if (left.length < right.length) return false;
  return right.every((element, index) => left[index] === element && !GLOB.test(left[index] ?? ""));
};

/**
 * docs/specs/registry-mapping.md, DI-21.391. An existing `GONOPROXY` or `GOPRIVATE` pattern that names
 * a mapped module and modules outside the mapped prefix. The run or the setup fails before any
 * restore, so no private module path reaches a public proxy.
 */
export class GoMappingConflictError extends RunConfigurationError {
  constructor(variable: string, pattern: string, prefix: string) {
    super(
      `The Go registry mapping of ${prefix} cannot apply: ${variable} holds the pattern ${pattern}, which also names modules outside ${prefix}. ` +
        `Map the wider prefix ${pattern} on the product page, or narrow ${variable} so that no pattern names more than a mapped prefix.`,
    );
  }
}

/**
 * docs/specs/registry-mapping.md, DI-21.383, DI-21.389, DI-21.391. The Go variables of every exec in a sandbox
 * of a product with a `go` mapping. `GOPROXY` is each target, then the existing value or the Go
 * default, joined with `|`, so a 401 or a 403 from a target falls through to the next entry as a 404
 * does. `GOPRIVATE` and `GONOSUMDB` add each module path prefix to their existing value, so the
 * checksum database is not asked about a private module, and `go.sum` still checks the content.
 * `GONOPROXY` is the existing `GONOPROXY`, else the existing `GOPRIVATE`, without each pattern that a
 * mapped prefix covers, else `none`: Go reads an unset `GONOPROXY` as `GOPRIVATE`, which would fetch
 * a mapped module direct from its private host. A pattern that names a mapped module and modules
 * outside it throws `GoMappingConflictError`. An empty variable counts as unset. An empty result
 * means the product has no `go` mapping.
 */
export const goEnvironmentOf = (mappings: readonly RegistryMapping[], existing: Readonly<Record<string, string>>): Record<string, string> => {
  const go = goMappingsOf(mappings);
  if (go.length === 0) return {};
  const prefixes = [...new Set(go.map((mapping) => mapping.source))];
  const existingPrivate = valueOf(existing.GOPRIVATE);
  const variable = valueOf(existing.GONOPROXY) === undefined ? "GOPRIVATE" : "GONOPROXY";
  const direct: string[] = [];
  for (const pattern of (valueOf(existing.GONOPROXY) ?? existingPrivate ?? "").split(",").map((entry) => entry.trim())) {
    if (pattern === "" || pattern === "none" || pattern === "off") continue;
    // DI-21.391. A pattern under a mapped prefix leaves the direct list. A pattern that also names
    // modules outside it cannot leave, because Go has no exception inside GONOPROXY, and it would send
    // those private module paths to the public proxy.
    if (prefixes.some((prefix) => coveredBy(pattern, prefix))) continue;
    const wider = prefixes.find((prefix) => overlaps(pattern, prefix));
    if (wider !== undefined) throw new GoMappingConflictError(variable, pattern, wider);
    direct.push(pattern);
  }
  return {
    GOPROXY: joined([...new Set(go.map((mapping) => mapping.target)), valueOf(existing.GOPROXY) ?? GO_DEFAULT_PROXY], "|"),
    GOPRIVATE: joined([...prefixes, existingPrivate]),
    GONOSUMDB: joined([...prefixes, valueOf(existing.GONOSUMDB) ?? existingPrivate]),
    GONOPROXY: direct.length === 0 ? "none" : direct.join(","),
  };
};

/**
 * docs/specs/registry-mapping.md, DI-21.385, DI-21.401. A configuration command string, such as the
 * bootstrap, the warm, a verify or a preview command, with each URL source replaced by its target, as
 * the forward rewrite replaces it in a file. A source without its closing `/` before the end of a URL
 * becomes the target without its closing `/`. The bootstrap key reads the command before this.
 */
export const forwardText = (text: string, mappings: readonly RegistryMapping[]): string =>
  urlMappingsOf(mappings).reduce((current, mapping) => current.replace(prefixPattern(mapping.source), () => withoutClosingSlash(mapping.target)), text);

/**
 * DI-21.401. True when a URL that a repository names starts with a URL source, or is the source
 * without its closing `/` up to the end of the URL, so the forward rewrite replaces it.
 */
export const urlIsMapped = (url: string, mappings: readonly RegistryMapping[]): boolean => {
  const text = url.trim().replace(/^(?:sparse|git)\+/, "");
  return urlMappingsOf(mappings).some((mapping) => {
    if (text.startsWith(mapping.source)) return true;
    const bare = withoutClosingSlash(mapping.source);
    return text.startsWith(bare) && (text.length === bare.length || URL_END.test(text.slice(bare.length)));
  });
};

/** True when a Go module pattern lies under a module path prefix of a `go` mapping. */
export const modulePatternIsMapped = (pattern: string, mappings: readonly RegistryMapping[]): boolean =>
  goMappingsOf(mappings).some((mapping) => pattern === mapping.source || pattern.startsWith(`${mapping.source}/`));

/** One line per mapping, as a prompt, a log line and the setup report name it. */
export const registryMappingLine = (mapping: RegistryMapping): string =>
  mapping.kind === "go" ? `Go modules under ${mapping.source} through GOPROXY ${mapping.target}` : `${mapping.source} to ${mapping.target}`;
