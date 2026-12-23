import type { StackFrame } from "./error-tool.js";
import type { RepositoryMatch, ServiceRule } from "./error-watch.js";

/** `owner/name` of a repository URL or slug, in lower case, or null for another text. */
export const repositoryNameOf = (value: string): string | null => {
  const text = value.trim().replace(/\.git$/i, "").replace(/\/+$/, "");
  const match = /^(?:(?:https?|ssh|git):\/\/(?:[^/@\s]+@)?[^/\s]+\/|git@[^:\s]+:|[a-z0-9.-]+\.[a-z]{2,}\/)?([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)$/i.exec(text);
  return match === null ? null : match[1]!.toLowerCase();
};

const segmentsOf = (path: string): string[] =>
  path
    .replace(/^[a-z][a-z0-9+.-]*:\/\/\/?/i, "")
    .replace(/^[A-Za-z]:/, "")
    .replace(/[?#].*$/, "")
    .split(/[/\\]+/)
    .filter((segment) => segment !== "" && segment !== "." && segment !== "~");

/** The paths of a repository by file name, so a stack trace needs no scan of the whole tree. */
export const indexPaths = (paths: Iterable<string>): Map<string, string[][]> => {
  const index = new Map<string, string[][]>();
  for (const path of paths) {
    const segments = segmentsOf(path);
    const name = segments.at(-1);
    if (name === undefined) continue;
    const same = index.get(name);
    if (same === undefined) index.set(name, [segments]);
    else same.push(segments);
  }
  return index;
};

/**
 * True when the file of a frame is a file of the repository. The build often puts the repository in
 * another folder, so one path must end with the other. A bare file name such as `index.js` is in most
 * repositories, so it names none.
 */
const holds = (index: Map<string, string[][]>, frame: string[]): boolean =>
  (index.get(frame.at(-1) ?? "") ?? []).some((path) => {
    const shared = Math.min(path.length, frame.length);
    return shared >= 2 && path.slice(-shared).every((segment, at) => segment === frame.slice(-shared)[at]);
  });

/** The one repository that holds paths of the stack trace which no other repository holds, or null. */
export const repositoryOfStack = (frames: readonly StackFrame[], trees: ReadonlyMap<string, Map<string, string[][]>>): string | null => {
  const named = new Set<string>();
  for (const frame of frames) {
    if (!frame.inApp) continue;
    const segments = segmentsOf(frame.file);
    const holders = [...trees].filter(([, index]) => holds(index, segments)).map(([repository]) => repository);
    if (holders.length === 1) named.add(holders[0]!);
  }
  return named.size === 1 ? [...named][0]! : null;
};

/**
 * docs/specs/error-watch.md. The repository of a service from the link of the tool, then from a
 * service rule. A link that names no repository of the product, or more than one, says nothing.
 */
export const repositoryOfService = (input: {
  service: string | null;
  linked: readonly string[];
  rules: readonly ServiceRule[];
  repositories: readonly string[];
}): { repository: string; match: RepositoryMatch } | null => {
  const known = (name: string | null): string | undefined => input.repositories.find((repository) => repository.toLowerCase() === name);
  const linked = new Set(input.linked.map((link) => known(repositoryNameOf(link))).filter((repository) => repository !== undefined));
  if (linked.size === 1) return { repository: [...linked][0]!, match: "link" };
  const service = input.service?.toLowerCase();
  const rule = input.rules.find((candidate) => candidate.service.toLowerCase() === service);
  const ruled = rule === undefined ? undefined : known(rule.repository.toLowerCase());
  return ruled === undefined ? null : { repository: ruled, match: "rule" };
};
